import {
  cleanLine,
  MAX_MAIL_SENDER_LENGTH,
  MAX_MAIL_SUBJECT_LENGTH,
  MAX_MAIL_SUMMARY_LENGTH,
  MAX_MAILS_SHOWN,
  type MailCardMail,
} from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import { MEDIA_TYPE_READINGS } from '../documents/bounds.js';
import type { DocumentExtraction, DocumentExtractor } from '../documents/extraction.js';
import { documentName, sniffDocument } from '../documents/sniff.js';
import { gmailThreadLink, type GmailClient } from '../google/gmail.js';
import type { MailAddress } from '../google/mailMessage.js';
import { GoogleError } from '../google/http.js';
import { neutralized } from '../llm/history.js';
import { shortened } from '../text.js';
import { absentIfBlank } from './blankArgument.js';
import { MAX_READ_CHARACTERS } from './documents.js';
import {
  GMAIL_UNTRUSTED,
  gmailFailure,
  mailAddressText,
  type GmailAccount,
} from './gmailCommon.js';
import { LABEL_PART_LENGTH } from './labels.js';
import type { ToolDefinition, ToolLabels, ToolResult, ToolWording } from './registry.js';

/** The tools' names, as the model calls them. */
export const GMAIL_SEARCH_TOOL_NAME = 'gmail_search';
export const GMAIL_READ_TOOL_NAME = 'gmail_read';
export const GMAIL_ATTACHMENT_TOOL_NAME = 'gmail_attachment';
export const GMAIL_SHOW_TOOL_NAME = 'gmail_show';

/** The longest search, in Gmail's syntax. */
const MAX_QUERY_LENGTH = 300;

/** How many mails a search gives unless the model asks for another number, and at most. */
const DEFAULT_SEARCH_RESULTS = 10;
const MAX_SEARCH_RESULTS = 20;

/** The name an attachment the reply never saw is read under: its bytes tell what it is. */
const UNNAMED_ATTACHMENT = 'piece-jointe';

/** The newest mails of a thread gmail_read gives: a long thread leaves the oldest out. */
export const MAX_THREAD_MAILS = 30;

/** The people of To, and of Cc, gmail_read names: the others are counted (« et N autres »). */
const MAX_LISTED_PEOPLE = 20;

/**
 * The labels of Gmail itself the model is told of, by their id: the others are the owner's own,
 * named under `untrustedLabels`. `UNREAD` is already `unread`.
 */
const SYSTEM_LABELS = new Set(['INBOX', 'STARRED', 'IMPORTANT', 'SENT', 'DRAFT', 'SPAM', 'TRASH']);

/** An id of Gmail, a mail's, a thread's or an attachment's: never a path. */
const gmailId = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

// For the model, which may relay them: fixed, without anything of the mails.
const NOTHING_FOUND =
  'No mail matches this search. Try other words or a wider search in Gmail’s syntax, or tell ' +
  'the owner none was found.';
const TEXT_CUT =
  'The texts marked textTruncated were cut: never claim to have read the rest; Gmail shows the ' +
  'whole mail (the card of gmail_show opens it).';
const PEOPLE_LEFT_OUT =
  `Only the first ${String(MAX_LISTED_PEOPLE)} people of To and of Cc are named: the last entry ` +
  'counts the others.';
const mailsLeftOut = (count: number): string =>
  `This thread is long: its ${String(count)} oldest mails are left out; Gmail shows them.`;
const PARTS_LEFT_OUT = 'Pages or sheets without any text are left out.';
const NOT_A_DOCUMENT =
  'This attachment is not a document Murphy reads here (PDF, Word, spreadsheet, text): tell ' +
  'the owner, and that it can be opened in Gmail.';
const PROTECTED =
  'This attachment is protected by a password: Murphy cannot read it. Tell the owner.';
const UNREADABLE =
  'This attachment could not be read (damaged, or too complex). Tell the owner, and that it can ' +
  'be opened in Gmail.';
const TOO_LARGE =
  'This attachment could not be downloaded: larger than 20 MB, or unreadable. Tell the owner, ' +
  'and that it can be opened in Gmail.';
const SCANNED =
  'This attachment is a scanned PDF: it has no text Murphy can read from Gmail. Tell the owner, ' +
  'and offer to share it with Murphy from Gmail (the share menu of the attachment): Murphy then ' +
  'reads its pages as images. Never guess its content.';
const BUSY = 'Too many documents are being read right now: try again in a moment.';
const ATTACHMENT_CUT = `Only the first ${String(MAX_READ_CHARACTERS)} characters were read: say so, never claim to have read the rest.`;
const NONE_LEFT =
  'These mails are no longer in Gmail (deleted, or moved): say so, or search again.';

/** A subject or a name as a bubble shows it: one line, short. */
function labelPart(text: string): string | undefined {
  const line = cleanLine(text);
  return line === '' ? undefined : shortened(line, LABEL_PART_LENGTH);
}

// ---------------------------------------------------------------------------------------------
// gmail_search

const searchParameters = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .max(MAX_QUERY_LENGTH)
    .describe(
      "What to look for, in Gmail's search syntax: words, from:, to:, subject:, is:unread, " +
        'has:attachment, newer_than:7d, after:2026/12/01, label:, in:anywhere…',
    ),
  max: z
    .preprocess(absentIfBlank, z.int().min(1).max(MAX_SEARCH_RESULTS).nullish())
    .describe(
      `How many mails, the newest first: ${String(DEFAULT_SEARCH_RESULTS)} when absent, ` +
        `${String(MAX_SEARCH_RESULTS)} at most.`,
    ),
});

function searchWording(template: (query: string) => ToolLabels): ToolWording {
  return (args) =>
    template(`« ${shortened((args as { query: string }).query, LABEL_PART_LENGTH)} »`);
}

const SEARCH_WORDINGS: readonly ToolWording[] = [
  searchWording((query) => ({
    running: `cherche ${query} dans tes mails`,
    done: `a cherché ${query} dans tes mails`,
    failed: `n'a pas pu chercher ${query} dans tes mails`,
  })),
  searchWording((query) => ({
    running: `fouille tes mails pour ${query}`,
    done: `a fouillé tes mails pour ${query}`,
    failed: `n'a pas pu fouiller tes mails pour ${query}`,
  })),
];

function createSearchTool(
  gmail: GmailClient,
  appConnect: boolean,
): ToolDefinition<typeof searchParameters> {
  return {
    name: GMAIL_SEARCH_TOOL_NAME,
    description:
      "Search the owner's Gmail, in Gmail's search syntax. Gives the mails found, newest first: " +
      'id, thread, sender, date, subject, the beginning of the text, unread, attachment, labels. ' +
      'Read a mail with gmail_read before answering on what it says. Searching never marks a ' +
      `mail as read. ${GMAIL_UNTRUSTED}`,
    parameters: searchParameters,
    kind: 'read',
    labels: SEARCH_WORDINGS,
    modelValue: neutralized,
    async execute(args, { signal, sources }): Promise<ToolResult> {
      let mails: Awaited<ReturnType<GmailClient['search']>>;
      try {
        mails = await gmail.search(args.query, args.max ?? DEFAULT_SEARCH_RESULTS, signal);
      } catch (error) {
        return gmailFailure(error, signal, appConnect);
      }
      const userLabels = await labelNames(gmail, mails, signal);
      for (const mail of mails) {
        sources.mails.add({ id: mail.id, threadId: mail.threadId, subject: mail.subject });
      }
      return {
        ok: true,
        value: {
          notice: GMAIL_UNTRUSTED,
          mails: mails.map((mail) => {
            const own = mail.labelIds.flatMap((id) => {
              const name = userLabels.get(id);
              return name === undefined ? [] : [name];
            });
            return {
              id: mail.id,
              threadId: mail.threadId,
              untrustedFrom: mailAddressText(mail.from),
              date: mail.date,
              untrustedSubject: mail.subject,
              untrustedSnippet: mail.snippet,
              unread: mail.unread,
              attachment: mail.hasAttachment,
              labels: mail.labelIds.filter((id) => SYSTEM_LABELS.has(id)),
              ...(own.length === 0 ? {} : { untrustedLabels: own }),
            };
          }),
          ...(mails.length === 0 ? { note: NOTHING_FOUND } : {}),
        },
      };
    },
  };
}

/**
 * The names of the owner's labels the mails carry, by id: read only when one carries any. A
 * failure leaves them unnamed: the search stands without them.
 */
async function labelNames(
  gmail: GmailClient,
  mails: readonly { labelIds: readonly string[] }[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const carried = mails.some(({ labelIds }) =>
    labelIds.some((id) => id !== 'UNREAD' && !SYSTEM_LABELS.has(id) && !id.startsWith('CATEGORY_')),
  );
  if (!carried) return new Map();
  try {
    const labels = await gmail.labels(signal);
    return new Map(
      labels.filter(({ type }) => type === 'user').map(({ id, name }) => [id, name] as const),
    );
  } catch {
    if (signal.aborted) throw signal.reason as Error;
    return new Map();
  }
}

// ---------------------------------------------------------------------------------------------
// gmail_read

/** One flat object: some providers refuse a JSON Schema whose root is not an object. */
const readParameters = z
  .object({
    threadId: z
      .preprocess(absentIfBlank, gmailId(256).nullish())
      .describe('The thread to read, from a search (threadId).'),
    messageId: z
      .preprocess(absentIfBlank, gmailId(256).nullish())
      .describe('Or a mail, from a search (id): its whole thread is read.'),
  })
  .refine((args) => args.threadId != null || args.messageId != null, {
    error: 'threadId or messageId is required',
    path: ['threadId'],
  });

function readWording(some: (subject: string) => ToolLabels, none: ToolLabels): ToolWording {
  return (rawArgs, context) => {
    const args = rawArgs as z.output<typeof readParameters>;
    const subject = context?.sources?.mails.subjectOf(
      args.threadId != null ? { threadId: args.threadId } : { messageId: args.messageId ?? '' },
    );
    const part = subject === undefined ? undefined : labelPart(subject);
    return part === undefined ? none : some(`« ${part} »`);
  };
}

/** The people of To or Cc, MAX_LISTED_PEOPLE at most, then how many others (« et 5 autres »). */
function peopleText(people: readonly MailAddress[]): string[] {
  const named = people.slice(0, MAX_LISTED_PEOPLE).map(mailAddressText);
  const others = people.length - named.length;
  return others === 0
    ? named
    : [...named, `et ${String(others)} ${others === 1 ? 'autre' : 'autres'}`];
}

const READ_WORDINGS: readonly ToolWording[] = [
  readWording(
    (subject) => ({
      running: `lit le mail ${subject}`,
      done: `a lu le mail ${subject}`,
      failed: `n'a pas pu lire le mail ${subject}`,
    }),
    { running: 'lit un mail', done: 'a lu un mail', failed: "n'a pas pu lire un mail" },
  ),
];

function createReadTool(
  gmail: GmailClient,
  appConnect: boolean,
): ToolDefinition<typeof readParameters> {
  return {
    name: GMAIL_READ_TOOL_NAME,
    description:
      'Read a whole thread of Gmail, by its id or by the id of one of its mails, oldest mail ' +
      `first (the ${String(MAX_THREAD_MAILS)} newest of a long thread): sender, recipients, ` +
      'date, subject, text (cut when very long: textTruncated), ' +
      'attachments (read one with gmail_attachment). Reading never marks a mail as read. ' +
      GMAIL_UNTRUSTED,
    parameters: readParameters,
    kind: 'read',
    labels: READ_WORDINGS,
    modelValue: neutralized,
    async execute(args, { signal, sources }): Promise<ToolResult> {
      let thread: Awaited<ReturnType<GmailClient['thread']>>;
      try {
        const threadId =
          args.threadId ?? (await gmail.message(args.messageId ?? '', signal)).threadId;
        thread = await gmail.thread(threadId, signal);
      } catch (error) {
        return gmailFailure(error, signal, appConnect);
      }
      const left = Math.max(0, thread.mails.length - MAX_THREAD_MAILS);
      const mails = thread.mails.slice(left);
      for (const mail of mails) {
        sources.mails.add({ id: mail.id, threadId: mail.threadId, subject: mail.subject });
        for (const attachment of mail.attachments) {
          sources.mails.addAttachment(mail.id, attachment.attachmentId, attachment.filename);
        }
      }
      const crowded = mails.some(
        ({ to, cc }) => to.length > MAX_LISTED_PEOPLE || cc.length > MAX_LISTED_PEOPLE,
      );
      const notes = [
        ...(left > 0 ? [mailsLeftOut(left)] : []),
        ...(mails.some(({ textTruncated }) => textTruncated) ? [TEXT_CUT] : []),
        ...(crowded ? [PEOPLE_LEFT_OUT] : []),
      ];
      return {
        ok: true,
        value: {
          notice: GMAIL_UNTRUSTED,
          threadId: thread.id,
          mails: mails.map((mail) => ({
            id: mail.id,
            untrustedFrom: mailAddressText(mail.from),
            untrustedTo: peopleText(mail.to),
            untrustedCc: peopleText(mail.cc),
            date: mail.date,
            untrustedSubject: shortened(cleanLine(mail.subject), MAX_MAIL_SUBJECT_LENGTH),
            unread: mail.unread,
            untrustedText: mail.text,
            ...(mail.textTruncated ? { textTruncated: true } : {}),
            attachments: mail.attachments.map((attachment) => ({
              attachmentId: attachment.attachmentId,
              untrustedName: attachment.filename,
              size: attachment.size,
            })),
          })),
          ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// gmail_attachment

const attachmentParameters = z.object({
  messageId: gmailId(256).describe('The id of the mail, as gmail_read gave it.'),
  attachmentId: gmailId(4096).describe(
    'The attachmentId of the attachment, as gmail_read gave it.',
  ),
});

function attachmentWording(): ToolWording {
  return (rawArgs, context) => {
    const args = rawArgs as z.output<typeof attachmentParameters>;
    const name = context?.sources?.mails.attachmentName(args.messageId, args.attachmentId);
    const part = name === undefined ? undefined : labelPart(name);
    if (part === undefined) {
      return {
        running: 'lit la pièce jointe',
        done: 'a lu la pièce jointe',
        failed: "n'a pas pu lire la pièce jointe",
      };
    }
    return {
      running: `lit la pièce jointe ${part}`,
      done: `a lu la pièce jointe ${part}`,
      failed: `n'a pas pu lire la pièce jointe ${part}`,
    };
  };
}

/** Why a document cannot be read, as the model gets it. */
const REFUSALS: Readonly<Record<Exclude<DocumentExtraction, { ok: true }>['reason'], ToolResult>> =
  {
    unsupported: { ok: false, error: NOT_A_DOCUMENT },
    password: { ok: false, error: PROTECTED },
    unreadable: { ok: false, error: UNREADABLE },
    too_complex: { ok: false, error: UNREADABLE },
    busy: { ok: false, error: BUSY, outage: true },
  };

/** The text of a document read, as the model gets it: by pages, by sheets, or whole; bounded. */
function documentValue(
  extraction: Extract<DocumentExtraction, { ok: true }>,
  name: string,
): Record<string, JSONValue> {
  // What is left to read, whether a text was cut (changed by `take` as it reads),
  // and whether a page or a sheet without text was left out.
  const read = { left: MAX_READ_CHARACTERS, cut: false, empty: false };
  const take = (text: string): string => {
    if (text.length <= read.left) {
      read.left -= text.length;
      return text;
    }
    read.cut = true;
    const kept = text.slice(0, read.left).replace(/[\ud800-\udbff]$/u, '');
    read.left = 0;
    return kept;
  };
  const { kind } = extraction;
  const unit = kind === 'pdf' ? 'page' : kind === 'sheet' ? 'sheet' : undefined;
  const body: Record<string, JSONValue> =
    unit === undefined
      ? { untrustedText: take(extraction.parts.map(({ text }) => text).join('\n')) }
      : {
          parts: extraction.parts.flatMap((part) => {
            if (part.text.trim() === '') {
              read.empty = true;
              return [];
            }
            if (read.left === 0) {
              read.cut = true;
              return [];
            }
            return [
              {
                [unit]: part.position,
                ...(unit === 'sheet' ? { untrustedSheetName: part.title ?? '' } : {}),
                untrustedText: take(part.text),
              },
            ];
          }),
        };
  return {
    untrustedName: name,
    kind,
    ...(extraction.pages === undefined ? {} : { pages: extraction.pages }),
    ...(extraction.sheets === undefined ? {} : { sheets: extraction.sheets }),
    ...body,
    notice: GMAIL_UNTRUSTED,
    ...(read.cut ? { truncated: true } : {}),
    ...(read.cut || read.empty
      ? {
          note: [
            ...(read.empty ? [PARTS_LEFT_OUT] : []),
            ...(read.cut ? [ATTACHMENT_CUT] : []),
          ].join(' '),
        }
      : {}),
  };
}

function createAttachmentTool(
  gmail: GmailClient,
  documents: DocumentExtractor,
  appConnect: boolean,
): ToolDefinition<typeof attachmentParameters> {
  return {
    name: GMAIL_ATTACHMENT_TOOL_NAME,
    description:
      'Read an attachment of a mail (PDF, Word, spreadsheet, text), by the ids gmail_read gave: ' +
      `its text, by pages or sheets, ${String(MAX_READ_CHARACTERS)} characters at most. A ` +
      'scanned PDF cannot be read this way. Nothing is kept. ' +
      GMAIL_UNTRUSTED,
    parameters: attachmentParameters,
    kind: 'read',
    labels: [attachmentWording()],
    modelValue: neutralized,
    async execute(args, { signal, sources }): Promise<ToolResult> {
      let bytes: Uint8Array;
      try {
        bytes = await gmail.attachment(args.messageId, args.attachmentId, signal);
      } catch (error) {
        if (!signal.aborted && error instanceof GoogleError && error.reason === 'unreadable') {
          return { ok: false, error: TOO_LARGE };
        }
        return gmailFailure(error, signal, appConnect);
      }
      // Its name tells a CSV from a text; the bytes tell the rest. Read in memory alone.
      const seen = sources.mails.attachmentName(args.messageId, args.attachmentId);
      const name = documentName(encodeURIComponent(seen ?? UNNAMED_ATTACHMENT));
      const sniffed = sniffDocument(bytes, name);
      if (sniffed.format === 'unknown') return REFUSALS.unsupported;
      if (sniffed.format === 'encrypted-office') return REFUSALS.password;
      if (sniffed.format === 'empty') return REFUSALS.unreadable;
      const extraction = await documents.extract(bytes, name, signal);
      if (!extraction.ok) return REFUSALS[extraction.reason];
      // Read as another format than its bytes have: not believed (the process read what came in).
      if (MEDIA_TYPE_READINGS[extraction.mediaType].format !== sniffed.format) {
        return REFUSALS.unreadable;
      }
      if (extraction.kind === 'pdf-scanned') return { ok: false, error: SCANNED };
      return { ok: true, value: documentValue(extraction, seen ?? name) };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// gmail_show

const showParameters = z.object({
  mails: z
    .array(
      z.object({
        messageId: gmailId(256).describe('The id of a mail a search or a read of this reply gave.'),
        summary: z
          .string()
          .transform(cleanLine)
          .pipe(z.string().min(1))
          .transform((summary) => shortened(summary, MAX_MAIL_SUMMARY_LENGTH))
          .describe(
            `One line, ${String(MAX_MAIL_SUMMARY_LENGTH)} characters at most, in French: what ` +
              'the mail says or wants, for the owner.',
          ),
      }),
    )
    .min(1)
    .max(MAX_MAILS_SHOWN)
    .describe(
      `The mails to show, 1 to ${String(MAX_MAILS_SHOWN)}, in the order you speak of them.`,
    ),
});

const SHOW_WORDINGS: readonly ToolWording[] = [
  (rawArgs) => {
    const { mails } = rawArgs as z.output<typeof showParameters>;
    return mails.length === 1
      ? {
          running: 'prépare la carte du mail',
          done: 'a montré le mail',
          failed: "n'a pas pu montrer le mail",
        }
      : {
          running: 'prépare la liste des mails',
          done: `a montré ${String(mails.length)} mails`,
          failed: "n'a pas pu montrer les mails",
        };
  },
];

/** A sender as the card shows it: the name, else the address. */
function senderOf(from: { name?: string; address: string } | null): string {
  if (from === null) return '';
  const name = cleanLine(from.name ?? '');
  return shortened(name === '' ? cleanLine(from.address) : name, MAX_MAIL_SENDER_LENGTH);
}

/** What the model learns of the card: the mails shown, and those gone; never the links. */
function shownForModel(value: JSONValue): JSONValue {
  const { mails, gone } = value as { mails: { id: string }[]; gone?: string[] };
  return { shown: mails.map(({ id }) => id), ...(gone === undefined ? {} : { gone }) };
}

function createShowTool(
  gmail: GmailClient,
  account: GmailAccount,
  appConnect: boolean,
): ToolDefinition<typeof showParameters> {
  return {
    name: GMAIL_SHOW_TOOL_NAME,
    description:
      'Show the owner, under your reply, the mails you speak of: one card per mail (sender, ' +
      'date, subject, your one-line summary, « Ouvrir dans Gmail »), a list for several. Only ' +
      'mails a search or a read of this reply gave. Call it once, after reading, with up to ' +
      `${String(MAX_MAILS_SHOWN)} mails; tell the rest in your text.`,
    parameters: showParameters,
    kind: 'read',
    labels: SHOW_WORDINGS,
    resultCard: 'mail',
    modelValue: shownForModel,
    async execute(args, { db, signal, sources }): Promise<ToolResult> {
      const wanted = args.mails.filter(
        (mail, i) => args.mails.findIndex(({ messageId }) => messageId === mail.messageId) === i,
      );
      const unknown = wanted.filter(({ messageId }) => !sources.mails.has(messageId));
      if (unknown.length > 0) {
        return {
          ok: false,
          error:
            `Unknown mails: ${unknown.map(({ messageId }) => messageId).join(', ')}. Show only ` +
            'mails a search or a read of this reply gave: search or read them first.',
        };
      }
      let address: string;
      let read: (Awaited<ReturnType<GmailClient['message']>> | undefined)[];
      try {
        address = await account.address(db, signal);
        read = await Promise.all(
          wanted.map(({ messageId }) =>
            gmail.message(messageId, signal).catch((error: unknown) => {
              if (error instanceof GoogleError && error.reason === 'notFound') return undefined;
              throw error;
            }),
          ),
        );
      } catch (error) {
        return gmailFailure(error, signal, appConnect);
      }
      const mails: MailCardMail[] = [];
      const gone: string[] = [];
      wanted.forEach(({ messageId, summary }, i) => {
        const mail = read[i];
        if (mail === undefined) {
          gone.push(messageId);
          return;
        }
        mails.push({
          id: mail.id,
          threadId: mail.threadId,
          from: senderOf(mail.from),
          date: mail.date,
          subject: shortened(cleanLine(mail.subject), MAX_MAIL_SUBJECT_LENGTH),
          unread: mail.unread,
          attachment: mail.hasAttachment,
          summary,
          url: gmailThreadLink(address, mail.threadId),
        });
      });
      if (mails.length === 0) return { ok: false, error: NONE_LEFT };
      return {
        ok: true,
        value: {
          mails: mails.map((mail) => ({ ...mail })),
          ...(gone.length === 0 ? {} : { gone }),
        },
      };
    },
  };
}

/**
 * The tools that read the owner's Gmail: search, read a thread, read an attachment, and show the
 * mails Murphy speaks of under his reply. None changes a mail: reading never marks one as read.
 * Offered only while the connection holds the right of Gmail (`gmailOffered`). The attachments
 * are read by `documents`, in its sandbox, in memory; the links of the cards carry the address
 * of the account (`account`), for the app alone.
 */
export function createGmailReadTools({
  gmail,
  documents,
  account,
  appConnect = false,
}: {
  gmail: GmailClient;
  documents: DocumentExtractor;
  account: GmailAccount;
  /** Google can be connected again from the app: Gmail's access lost says so (#570). */
  appConnect?: boolean;
}): ToolDefinition[] {
  return [
    createSearchTool(gmail, appConnect),
    createReadTool(gmail, appConnect),
    createAttachmentTool(gmail, documents, appConnect),
    createShowTool(gmail, account, appConnect),
  ] as ToolDefinition[];
}
