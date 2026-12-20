import Database from 'better-sqlite3';
import { desc, isNotNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { FastifyPluginCallback } from 'fastify';
import { mailAlerts } from '../src/db/schema.js';
import type { MailWatch } from '../src/gmail/watch.js';
import { MAIL_TRIAGE_END, MAIL_TRIAGE_MARKER, MAIL_TRIAGE_START } from '../src/gmail/triage.js';
import { MAIL_TURN_MARK, MAIL_TURN_NOTES_END, MAIL_TURN_NOTES_START } from '../src/llm/mailTurn.js';
import { GMAIL_READ_TOOL_NAME, GMAIL_SHOW_TOOL_NAME } from '../src/tools/gmailRead.js';
import type { ScriptReader } from './e2eGmail.js';
import type { FakeGoogle } from './fakeGoogle.js';
import type { StreamScenario } from './fakeLlm.js';

/**
 * The word that makes the fake model judge a mail important, in its subject, whatever its case:
 * none of the mails of the fake Gmail holds it.
 */
const E2E_MAIL_IMPORTANT_WORD = 'urgent';

/** The important mail the test route drops in the fake Gmail: invented, `exemple.test`. */
export const E2E_IMPORTANT_MAIL = {
  from: 'Banque Exemple <alerte@banque.exemple.test>',
  subject: 'Urgent : prélèvement inhabituel',
  text: 'Un prélèvement de 480 € a été demandé sur votre compte. Contactez-nous si ce n’est pas vous.',
} as const;

/** The summary the fake model writes of an important mail, from its subject. */
function e2eMailSummary(subject: string): string {
  return `À regarder : ${subject}`.slice(0, 120);
}

/** The reason the fake model gives of an important mail. */
const E2E_MAIL_REASON = 'il est marqué urgent';

/** Murphy's reply in the conversation of a notification, once the mails are read and shown. */
export const E2E_MAIL_TURN_REPLY =
  'La banque te signale un prélèvement inhabituel de 480 €. Je t’ai prévenu parce qu’il est marqué urgent. Veux-tu que je prépare une réponse, ou un rappel pour vérifier ton compte ?';

/** Murphy's reply there when Gmail failed. */
const E2E_MAIL_TURN_FAILED_REPLY =
  "Je n'ai pas pu relire ces mails : l'accès Google a expiré, refais la connexion depuis le PC.";

/** The address of the test route that drops an important mail, then reads the inbox at once. */
export const E2E_IMPORTANT_MAIL_ROUTE = '/e2e/mails/important';

/**
 * The address of the test route that gives the batch of the last alert claimed, by the phone or
 * by the flow itself: the flows open its conversation by the link `murphy://mails/<batch>`, as the
 * touch on the notification does.
 */
export const E2E_MAIL_BATCH_ROUTE = '/e2e/mails/batch';

/** Whether the request asks for the judgement of new mails: only its instructions hold the marker. */
export function isMailTriageRequest(body: unknown): boolean {
  return JSON.stringify(body).includes(MAIL_TRIAGE_MARKER);
}

/** The JSON objects of the lines between `start` and `end` of a text. */
function framed(text: string, start: string, end: string): Record<string, unknown>[] {
  const lines = text.split('\n');
  const from = lines.indexOf(start);
  const to = lines.indexOf(end);
  if (from === -1 || to <= from) return [];
  return lines.slice(from + 1, to).flatMap((line): Record<string, unknown>[] => {
    try {
      const value = JSON.parse(line) as Record<string, unknown> | null;
      return typeof value === 'object' && value !== null ? [value] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The judgement of the fake model: a mail whose subject holds `E2E_MAIL_IMPORTANT_WORD` is
 * important, with a summary and a reason; the others are ordinary.
 */
export function e2eTriageAnswer(prompt: string): string {
  return JSON.stringify(
    framed(prompt, MAIL_TRIAGE_START, MAIL_TRIAGE_END).map(({ id, untrustedSubject }) => {
      const subject = typeof untrustedSubject === 'string' ? untrustedSubject : '';
      return subject.toLowerCase().includes(E2E_MAIL_IMPORTANT_WORD)
        ? { id, important: true, summary: e2eMailSummary(subject), reason: E2E_MAIL_REASON }
        : { id, important: false, summary: '', reason: '' };
    }),
  );
}

function resultOk(result: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true;
}

/**
 * The step of the turn of a notification a request asks for: the reading of each mail of the
 * batch, then their card with the summaries noted, then the reply; a failure ends on
 * `E2E_MAIL_TURN_FAILED_REPLY`. `undefined` for a request of no such turn.
 */
export function mailTurnScenario(body: unknown, reader: ScriptReader): StreamScenario | undefined {
  const turn = reader.userTextOf(body);
  if (!turn.startsWith('[Server note') || !turn.includes(MAIL_TURN_MARK)) return undefined;
  const notes = framed(turn, MAIL_TURN_NOTES_START, MAIL_TURN_NOTES_END).flatMap(
    ({ messageId, untrustedSummary }) =>
      typeof messageId === 'string' && typeof untrustedSummary === 'string'
        ? [{ messageId, summary: untrustedSummary }]
        : [],
  );
  const shown = reader.endingResultOf(body, GMAIL_SHOW_TOOL_NAME);
  if (shown !== undefined) {
    return {
      kind: 'stream',
      chunks: [resultOk(shown) ? E2E_MAIL_TURN_REPLY : E2E_MAIL_TURN_FAILED_REPLY],
    };
  }
  const read = reader.endingResultOf(body, GMAIL_READ_TOOL_NAME);
  if (read !== undefined) {
    if (!resultOk(read)) return { kind: 'stream', chunks: [E2E_MAIL_TURN_FAILED_REPLY] };
    return {
      kind: 'toolCalls',
      calls: [
        {
          id: 'call_mail_show',
          name: GMAIL_SHOW_TOOL_NAME,
          arguments: JSON.stringify({ mails: notes.slice(0, 5) }),
        },
      ],
    };
  }
  const [first, ...others] = notes;
  if (first === undefined) return { kind: 'stream', chunks: [E2E_MAIL_TURN_FAILED_REPLY] };
  return {
    kind: 'toolCalls',
    calls: [first, ...others].map(({ messageId }, index) => ({
      id: `call_mail_read_${String(index)}`,
      name: GMAIL_READ_TOOL_NAME,
      arguments: JSON.stringify({ messageId }),
    })) as [
      { id: string; name: string; arguments: string },
      ...{ id: string; name: string; arguments: string }[],
    ],
  };
}

/** The batch of the last alert a claim delivered, read in the base of the server; `null` for none. */
function lastClaimedBatch(dbPath: string): string | null {
  const sqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const last = drizzle(sqlite)
      .select({ batchId: mailAlerts.batchId })
      .from(mailAlerts)
      .where(isNotNull(mailAlerts.batchId))
      .orderBy(desc(mailAlerts.seq))
      .limit(1)
      .get();
    return last?.batchId ?? null;
  } finally {
    sqlite.close();
  }
}

/**
 * The test routes of the end-to-end server, behind the access code like every route, never in
 * production:
 * - `E2E_IMPORTANT_MAIL_ROUTE` drops `E2E_IMPORTANT_MAIL` in the fake Gmail, then reads the inbox
 *   at once, after the reading in progress if any (the first one, after the switch is turned on,
 *   starts from now);
 * - `E2E_MAIL_BATCH_ROUTE` gives the batch of the last alert claimed, in the base at `dbPath`;
 *   `null` for none. A flow cannot read the notification: this is how it opens the same batch.
 */
export function e2eMailRoutes(
  google: FakeGoogle,
  dbPath: string,
): FastifyPluginCallback<{ mailWatch: MailWatch }> {
  return (app, { mailWatch }, done) => {
    app.post(E2E_IMPORTANT_MAIL_ROUTE, async () => {
      await mailWatch.poll();
      google.gmail.receive({ ...E2E_IMPORTANT_MAIL });
      await mailWatch.poll();
      return { ok: true };
    });
    app.get(E2E_MAIL_BATCH_ROUTE, () => ({ batchId: lastClaimedBatch(dbPath) }));
    done();
  };
}
