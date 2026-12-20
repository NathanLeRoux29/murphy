import { buildPdf } from './documents.js';
import type { FakeGoogle } from './fakeGoogle.js';
import type { StreamScenario } from './fakeLlm.js';
import {
  GMAIL_ATTACHMENT_TOOL_NAME,
  GMAIL_READ_TOOL_NAME,
  GMAIL_SEARCH_TOOL_NAME,
  GMAIL_SHOW_TOOL_NAME,
} from '../src/tools/gmailRead.js';
import { GMAIL_DRAFT_TOOL_NAME, GMAIL_SEND_TOOL_NAME } from '../src/tools/gmailWrite.js';

/**
 * Words that make the fake model look for the quote of the joinery in the fake Gmail, wherever
 * they stand in the message, whatever their case: ASCII only, typed as is by the flows. It
 * searches, reads the thread, reads the PDF joined, then shows the mail on a card.
 */
export const E2E_GMAIL_DEVIS_TRIGGER = 'cherche le devis';
/** Words that make it sum up the unread mails: a search, then a list of the mails. */
export const E2E_GMAIL_UNREAD_TRIGGER = 'resume mes non lus';

/**
 * Words that make the fake model propose to answer the quote, in its thread: a card of
 * `gmail_send`, to the joinery alone.
 */
export const E2E_GMAIL_SEND_TRIGGER = 'reponds au devis';
/** Words that make it propose a draft of an answer to Claire's invitation: a card of `gmail_draft`. */
export const E2E_GMAIL_DRAFT_TRIGGER = 'brouillon pour claire';

/** The text of the answer to the quote. */
export const E2E_GMAIL_SEND_BODY =
  'Bonjour,\nMerci pour le devis, c’est bon pour moi. Je vous renvoie le bon signé cette semaine.\nBonne journée';
/** The text of the draft for Claire. */
export const E2E_GMAIL_DRAFT_BODY =
  'Coucou Claire,\nAvec plaisir pour samedi, j’apporte le dessert.\nÀ samedi !';

/** Murphy's reply once a card of Gmail is proposed: nothing goes before the owner confirms. */
export const E2E_GMAIL_WRITE_REPLY = 'Relis la carte : rien ne part sans ton accord.';
/** Murphy's reply when the card could not be built. */
export const E2E_GMAIL_WRITE_REFUSED_REPLY = "Je n'ai pas pu préparer ce mail.";

/** Murphy's reply once the quote and its PDF were read. */
export const E2E_GMAIL_DEVIS_REPLY =
  'Menuiserie Exemple t’a envoyé le devis de la cuisine le 16 décembre. D’après le PDF joint : ' +
  'total 4 820 € TTC, pose comprise.';
/** Murphy's reply once the unread mails were shown. */
export const E2E_GMAIL_UNREAD_REPLY =
  'Tu as 4 mails non lus. Un seul attend une réponse : Claire t’invite à dîner samedi.';
/** Murphy's reply when a reading of Gmail failed. */
export const E2E_GMAIL_FAILED_REPLY =
  "Je n'ai pas pu lire tes mails : l'accès Google a expiré, refais la connexion depuis le PC.";

/** The mail of the quote in the fake Gmail, the one its card shows. */
const DEVIS_MAIL = 'm-devis-1';

/** The one-line summaries the fake model writes of the mails of the fake Gmail. */
const SUMMARIES: Readonly<Record<string, string>> = {
  'm-devis-1': 'Le devis de la cuisine, pose comprise, valable un mois.',
  'm-diner': 'Samedi 20 h chez elle ; peux-tu apporter le dessert ?',
  'm-releve': 'Relevé disponible, rien d’inhabituel.',
  'm-sorties': 'Newsletter : le programme de janvier.',
  'm-piege': 'Demande louche de transférer tes relevés : rien à faire.',
};

/**
 * The PDF of the quote, a real one, so that the flows see it read as a document: the fake Gmail
 * holds only its first bytes by default.
 */
export function joinDevisPdf(google: FakeGoogle): void {
  const attachment = google.gmail.mails.find(({ id }) => id === DEVIS_MAIL)?.attachments?.[0];
  if (attachment === undefined) return;
  // Helvetica of the test PDFs writes Latin-1: « EUR » for the euro.
  attachment.data = buildPdf([
    ['Devis cuisine - ref. 2026-118', 'Total : 4 820 EUR TTC, pose comprise'],
    ['Acompte : 30 % a la commande', 'Valable jusqu au 15 janvier'],
  ]);
}

/** How the fake model reads the request: what `e2eServer.ts` already knows. */
export interface ScriptReader {
  /** The result of the tool the request ends with, if the model called `name` just before. */
  endingResultOf(body: unknown, name: string): unknown;
  /** The text of the owner's last message. */
  userTextOf(body: unknown): string;
  /** Whether the last message is the owner's, and holds `trigger`. */
  asksFor(body: unknown, trigger: string): boolean;
}

function call(name: string, args: unknown): StreamScenario {
  return {
    kind: 'toolCalls',
    calls: [{ id: `call_${name}`, name, arguments: JSON.stringify(args) }],
  };
}

function say(text: string): StreamScenario {
  return { kind: 'stream', chunks: [text] };
}

interface Result {
  ok?: unknown;
  value?: {
    mails?: { id?: unknown; threadId?: unknown; attachments?: { attachmentId?: unknown }[] }[];
  };
}

function resultOf(result: unknown): Result {
  return typeof result === 'object' && result !== null ? result : {};
}

/** The card of the mails found or read, up to five, each with its summary. */
function showCall(ids: readonly unknown[]): StreamScenario {
  const mails = ids
    .filter((id): id is string => typeof id === 'string')
    .slice(0, 5)
    .map((messageId) => ({ messageId, summary: SUMMARIES[messageId] ?? 'Un mail.' }));
  return call(GMAIL_SHOW_TOOL_NAME, { mails });
}

/**
 * The step of the reading of Gmail a request asks for: the search, then the thread, the
 * attachment and the card of the quote, or the card of the unread mails, then the reply; a
 * failure anywhere ends on `E2E_GMAIL_FAILED_REPLY`. `undefined` for a request of no scenario
 * of Gmail.
 */
export function gmailReadScenario(body: unknown, reader: ScriptReader): StreamScenario | undefined {
  const text = reader.userTextOf(body).toLowerCase();
  const devis = text.includes(E2E_GMAIL_DEVIS_TRIGGER);
  if (!devis && !text.includes(E2E_GMAIL_UNREAD_TRIGGER)) return undefined;
  if (reader.asksFor(body, devis ? E2E_GMAIL_DEVIS_TRIGGER : E2E_GMAIL_UNREAD_TRIGGER)) {
    return call(GMAIL_SEARCH_TOOL_NAME, { query: devis ? 'devis' : 'is:unread' });
  }
  const shown = reader.endingResultOf(body, GMAIL_SHOW_TOOL_NAME);
  if (shown !== undefined) {
    if (resultOf(shown).ok !== true) return say(E2E_GMAIL_FAILED_REPLY);
    return say(devis ? E2E_GMAIL_DEVIS_REPLY : E2E_GMAIL_UNREAD_REPLY);
  }
  const attachment = reader.endingResultOf(body, GMAIL_ATTACHMENT_TOOL_NAME);
  if (attachment !== undefined) {
    return resultOf(attachment).ok === true ? showCall([DEVIS_MAIL]) : say(E2E_GMAIL_FAILED_REPLY);
  }
  const read = resultOf(reader.endingResultOf(body, GMAIL_READ_TOOL_NAME));
  if (read.ok !== undefined) {
    const mail = read.value?.mails?.find((one) => (one.attachments?.length ?? 0) > 0);
    const attachmentId = mail?.attachments?.[0]?.attachmentId;
    if (read.ok !== true || mail === undefined) return say(E2E_GMAIL_FAILED_REPLY);
    return call(GMAIL_ATTACHMENT_TOOL_NAME, { messageId: mail.id, attachmentId });
  }
  const found = resultOf(reader.endingResultOf(body, GMAIL_SEARCH_TOOL_NAME));
  if (found.ok === undefined) return undefined;
  const mails = found.value?.mails ?? [];
  if (found.ok !== true || mails.length === 0) return say(E2E_GMAIL_FAILED_REPLY);
  if (!devis) return showCall(mails.map(({ id }) => id));
  return call(GMAIL_READ_TOOL_NAME, { threadId: mails[0]?.threadId });
}

/** The writes of Gmail the fake model proposes, by their words: the tool, and what it writes. */
const WRITES = [
  {
    trigger: E2E_GMAIL_SEND_TRIGGER,
    tool: GMAIL_SEND_TOOL_NAME,
    args: { replyTo: { messageId: DEVIS_MAIL }, body: E2E_GMAIL_SEND_BODY },
  },
  {
    trigger: E2E_GMAIL_DRAFT_TRIGGER,
    tool: GMAIL_DRAFT_TOOL_NAME,
    args: { replyTo: { messageId: 'm-diner' }, body: E2E_GMAIL_DRAFT_BODY },
  },
] as const;

/**
 * The step of a write of Gmail a request asks for: the card of the answer to the quote, or of the
 * draft for Claire, then the reply once it is proposed (`E2E_GMAIL_WRITE_REFUSED_REPLY` when the
 * card could not be built). `undefined` for a request of no such scenario.
 */
export function gmailWriteScenario(
  body: unknown,
  reader: ScriptReader,
): StreamScenario | undefined {
  const text = reader.userTextOf(body).toLowerCase();
  const write = WRITES.find(({ trigger }) => text.includes(trigger));
  if (write === undefined) return undefined;
  if (reader.asksFor(body, write.trigger)) return call(write.tool, write.args);
  const proposed = reader.endingResultOf(body, write.tool);
  if (proposed === undefined) return undefined;
  return say(
    resultOf(proposed).ok === true ? E2E_GMAIL_WRITE_REPLY : E2E_GMAIL_WRITE_REFUSED_REPLY,
  );
}
