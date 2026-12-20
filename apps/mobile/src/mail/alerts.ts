import type { MailAlert, MailAlertsClaimRequest, MailAlertsClaimResponse } from '@murphy/shared';
import { AndroidImportance } from 'expo-notifications';
import { z } from 'zod';

import type { NotificationsModule } from '../reminders/notifier';
import type { QueueStorage } from '../reminders/queue';

/**
 * The check of the important mails (#443): the phone asks the server for the alerts it has not
 * delivered yet, and shows one notification for the whole batch. The server cannot push: the
 * check runs in the background task, about every 15 minutes, and at the start-up and the return to
 * the foreground of the app — never at night.
 */

/** The name of the background task that checks the important mails. */
export const MAIL_TASK = 'murphy-mail-alerts';

/** The Android channel of the important mails, set apart in the phone's settings. */
export const MAIL_CHANNEL = 'mail-alerts';

/** The mark of the app's notification of a batch, in its data. */
export const MAIL_MARK = 'mail';

/** The mark of the app's notification of an expired Google access, in its data. */
export const GOOGLE_EXPIRED_MARK = 'google-expired';

/** The night: from 22:00 to 07:00 on the phone's clock, nothing is asked nor shown. */
const QUIET_FROM_HOUR = 22;
const QUIET_UNTIL_HOUR = 7;

/** The batches already shown, kept at most this many. */
const SHOWN_LIMIT = 20;

/** Whether `date` falls in the silence of the night: the alerts wait for the morning, together. */
export function isQuietHour(date: Date): boolean {
  const hour = date.getHours();
  return hour >= QUIET_FROM_HOUR || hour < QUIET_UNTIL_HOUR;
}

/** « Expéditeur · Objet », one line of a mail in the notification. */
function mailLine({ sender, subject }: MailAlert): string {
  return `${sender} · ${subject}`;
}

/**
 * The body of the notification of a batch: for one mail, its sender and subject, then the
 * summary Murphy wrote; for several, « 3 mails importants », then a line per mail.
 */
export function mailNotificationBody(alerts: readonly MailAlert[]): string {
  const [only] = alerts;
  if (alerts.length === 1 && only !== undefined) return `${mailLine(only)}\n${only.summary}`;
  return [`${String(alerts.length)} mails importants`, ...alerts.map(mailLine)].join('\n');
}

/** What the phone keeps between two checks: the claim in flight, and the batches shown. */
const storedSchema = z.object({
  claimId: z.string().nullable().catch(null),
  shown: z.array(z.string()).catch([]),
});
type Stored = z.infer<typeof storedSchema>;

/** The stored state, read loosely: anything unreadable reads as empty. */
function readStored(storage: QueueStorage): Stored {
  const value = storage.get();
  if (typeof value !== 'string') return { claimId: null, shown: [] };
  try {
    const parsed = storedSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : { claimId: null, shown: [] };
  } catch {
    return { claimId: null, shown: [] };
  }
}

function writeStored(storage: QueueStorage, stored: Stored): Promise<void> {
  return storage.set(JSON.stringify(stored));
}

export interface MailCheckDeps {
  /** The phone's clock: read at each check, for the silence of the night. */
  now(): Date;
  /** A new uuid for a claim. */
  newClaimId(): string;
  /** `POST /mail/alerts/claim`. */
  claim(request: MailAlertsClaimRequest): Promise<MailAlertsClaimResponse>;
  /** Where the claim in flight and the batches shown are kept, on the phone. */
  storage: QueueStorage;
  notifications: Pick<
    NotificationsModule,
    'setNotificationChannelAsync' | 'scheduleNotificationAsync'
  >;
}

/**
 * What a check did: nothing at night (`quiet`), nothing to show (`none`), a notification shown
 * (`shown`), or a failure (`failed`: the server out of reach, the notification refused) — the
 * claim is then kept, and the next check gets the same answer back.
 */
export type MailCheckResult = 'quiet' | 'none' | 'shown' | 'failed';

/** The channel « Mails importants »: high importance, the phone's sound. Idempotent. */
export function ensureMailChannel({
  notifications,
}: Pick<MailCheckDeps, 'notifications'>): Promise<unknown> {
  return notifications.setNotificationChannelAsync(MAIL_CHANNEL, {
    name: 'Mails importants',
    importance: AndroidImportance.HIGH,
    sound: 'default',
    enableVibrate: true,
  });
}

/**
 * The check, one at a time: a call while one runs gets its answer. The `claimId` is drawn and
 * stored **before** the request, and forgotten only **after** the notification is shown: after a
 * cut, the same `claimId` goes again and the server gives back the same batch — nothing is lost,
 * nothing doubled. A batch already shown is never shown again; its notification's identifier is
 * the batch's, so showing it again would replace it rather than add one.
 */
export function createMailCheck(deps: MailCheckDeps): () => Promise<MailCheckResult> {
  let running: Promise<MailCheckResult> | null = null;

  async function show(answer: MailAlertsClaimResponse, stored: Stored): Promise<boolean> {
    let shown = false;
    const { batch } = answer;
    if (answer.accessExpired || (batch !== null && !stored.shown.includes(batch.id))) {
      await ensureMailChannel(deps);
    }
    if (batch !== null && !stored.shown.includes(batch.id)) {
      await deps.notifications.scheduleNotificationAsync({
        identifier: `mail-${batch.id}`,
        content: {
          title: 'Murphy',
          body: mailNotificationBody(batch.alerts),
          data: { murphy: MAIL_MARK, batchId: batch.id },
        },
        trigger: { channelId: MAIL_CHANNEL },
      });
      shown = true;
    }
    if (answer.accessExpired) {
      await deps.notifications.scheduleNotificationAsync({
        identifier: GOOGLE_EXPIRED_MARK,
        content: {
          title: 'Murphy n’a plus accès à Gmail',
          body: 'Refais la connexion Google depuis le PC.',
          data: { murphy: GOOGLE_EXPIRED_MARK },
        },
        trigger: { channelId: MAIL_CHANNEL },
      });
      shown = true;
    }
    return shown;
  }

  async function run(): Promise<MailCheckResult> {
    if (isQuietHour(deps.now())) return 'quiet';
    const stored = readStored(deps.storage);
    let { claimId } = stored;
    if (claimId === null) {
      claimId = deps.newClaimId();
      await writeStored(deps.storage, { ...stored, claimId });
    }
    let shown: boolean;
    let answer: MailAlertsClaimResponse;
    try {
      answer = await deps.claim({ claimId });
      shown = await show(answer, stored);
    } catch {
      // Le claimId reste rangé : la prochaine relève le renvoie et récupère la même réponse.
      return 'failed';
    }
    const ids = answer.batch === null ? stored.shown : [...stored.shown, answer.batch.id];
    await writeStored(deps.storage, {
      claimId: null,
      shown: [...new Set(ids)].slice(-SHOWN_LIMIT),
    });
    return shown ? 'shown' : 'none';
  }

  return () => {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  };
}
