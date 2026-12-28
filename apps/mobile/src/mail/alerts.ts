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
  /**
   * Whether the phone lets the app notify. Without it Android drops the notification silently:
   * nothing is claimed then, and the alerts wait on the server.
   */
  canNotify(): Promise<boolean>;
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

/** The app's word before the system's question of the notification permission (#443). */
export const MAIL_PERMISSION_EXPLANATION =
  'Murphy a besoin des notifications pour te prévenir de tes mails importants.';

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

  /**
   * Shows what the answer holds. The batch shown is written down at once, the claim kept: should
   * the notice of expiry fail after it, the next check (same claim, same answer) shows only that.
   */
  async function show(
    answer: MailAlertsClaimResponse,
    stored: Stored,
    claimId: string,
  ): Promise<{ shown: boolean; ids: string[] }> {
    let shown = false;
    let ids = stored.shown;
    const { batch } = answer;
    if (answer.accessExpired || (batch !== null && !ids.includes(batch.id))) {
      await ensureMailChannel(deps);
    }
    if (batch !== null && !ids.includes(batch.id)) {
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
      ids = [...new Set([...ids, batch.id])].slice(-SHOWN_LIMIT);
      await writeStored(deps.storage, { claimId, shown: ids });
    }
    if (answer.accessExpired) {
      await deps.notifications.scheduleNotificationAsync({
        identifier: GOOGLE_EXPIRED_MARK,
        content: {
          title: 'Murphy n’a plus accès à Gmail',
          // Réglages › Google says how, from the app or from the PC (#570).
          body: 'Refais la connexion dans Réglages › Google.',
          data: { murphy: GOOGLE_EXPIRED_MARK },
        },
        trigger: { channelId: MAIL_CHANNEL },
      });
      shown = true;
    }
    return { shown, ids };
  }

  async function run(): Promise<MailCheckResult> {
    if (isQuietHour(deps.now())) return 'quiet';
    if (!(await deps.canNotify())) return 'none';
    const stored = readStored(deps.storage);
    let { claimId } = stored;
    if (claimId === null) {
      claimId = deps.newClaimId();
      await writeStored(deps.storage, { ...stored, claimId });
    }
    try {
      const answer = await deps.claim({ claimId });
      // La nuit a pu commencer pendant la requête : rien ne sonne, le claimId reste rangé, et la
      // relève de 7 h retrouve le même lot.
      if (isQuietHour(deps.now())) return 'quiet';
      const { shown, ids } = await show(answer, stored, claimId);
      await writeStored(deps.storage, { claimId: null, shown: ids });
      return shown ? 'shown' : 'none';
    } catch {
      // Le claimId reste rangé : la prochaine relève le renvoie et récupère la même réponse.
      return 'failed';
    }
  }

  return () => {
    running ??= run().finally(() => {
      running = null;
    });
    return running;
  };
}
