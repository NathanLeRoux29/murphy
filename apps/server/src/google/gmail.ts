import { MAX_DOCUMENT_BYTES } from '@murphy/shared';
import {
  array,
  number,
  object,
  string,
  union,
  unknown,
  type ZodType,
  lazy,
  enum as zodEnum,
} from 'zod';

import { cleanText } from '../web/pageText.js';
import type { Extractor } from '../web/extraction.js';
import { authorizedRequests, type GoogleAccess } from './access.js';
import { GoogleError, type GoogleHttp } from './http.js';
import { decodeHeader, isMessageId, parseAddresses, type MailAddress } from './mailMessage.js';

/** Gmail's API for the connected account, unless a test gives its fake's (`startFakeGoogle`). */
const GMAIL_API_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** The most mails a search reads. */
const MAX_SEARCH_RESULTS = 20;

/** The longest text kept of one mail of a thread, in characters. */
export const MAX_MAIL_TEXT = 8_000;

/** The longest text kept of a whole thread, in characters: the later mails get what is left. */
export const MAX_THREAD_TEXT = 40_000;

/** The largest answer of an attachment: 20 MB of document, about 27 MB in base64url, a margin. */
export const MAX_ATTACHMENT_RESPONSE_BYTES = 28 * 1024 * 1024;

/** How long the download of an attachment may take. */
const ATTACHMENT_TIMEOUT_MS = 60_000;

/** The most mails one `batchModify` changes, as Gmail allows. */
const MAX_MODIFY_IDS = 1_000;

/** The most pages of the history read at once: the rest waits for the next read. */
const MAX_HISTORY_PAGES = 10;

/** The headers a read in `metadata` asks for. */
const SUMMARY_HEADERS = ['From', 'To', 'Cc', 'Subject', 'Date'] as const;

/** A mail as a search, or a read in `metadata`, gives it. */
interface MailSummary {
  id: string;
  threadId: string;
  /** Who sent it; `null` when its `From` holds no address that reads. */
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  /** When Gmail received it (ISO, UTC); `null` when Gmail gave no date that reads. */
  date: string | null;
  /** The beginning of its text, as Gmail gives it, its HTML entities decoded. */
  snippet: string;
  unread: boolean;
  /** It holds attachments, as far as the shape of the mail tells (`multipart/mixed`). */
  hasAttachment: boolean;
  labelIds: string[];
}

/** An attachment of a mail: what `attachment()` needs, and what the owner sees of it. */
interface MailAttachmentInfo {
  attachmentId: string;
  filename: string;
  mimeType: string;
  /** Its size in bytes, as Gmail gives it. */
  size: number;
}

/** A mail of a thread, read in full. */
interface ThreadMail extends MailSummary {
  /** Where an answer goes instead of `from`, when the mail says so. */
  replyTo: MailAddress[];
  /** Its `Message-ID`, what a reply's `In-Reply-To` gives back; `null` without one. */
  messageIdHeader: string | null;
  /** Its `References`, what a reply's `References` starts with. */
  references: string[];
  /** Its text: the plain part, or the HTML part read by the extractor; cleaned and cut. */
  text: string;
  /** The text was cut (`MAX_MAIL_TEXT`, or what the thread had left of `MAX_THREAD_TEXT`). */
  textTruncated: boolean;
  attachments: MailAttachmentInfo[];
}

/** A thread, its mails from the oldest to the newest. */
interface MailThread {
  id: string;
  mails: ThreadMail[];
}

/** A mail added to the inbox, as the history tells it. */
interface AddedMail {
  id: string;
  threadId: string;
  labelIds: string[];
}

/** What the history of the account holds since a history id. */
interface MailHistory {
  /** Where the next read starts: the account's, or the last record read when cut short. */
  historyId: string;
  added: AddedMail[];
  /** More pages remained past `MAX_HISTORY_PAGES`: the next read gives them. */
  more: boolean;
}

/** A label of the account. */
interface GmailLabel {
  id: string;
  name: string;
  type: 'system' | 'user';
}

/** A mail Murphy may have written: its `X-Murphy-Action`, `null` without one. */
interface MarkedMail {
  id: string;
  threadId: string;
  murphyAction: string | null;
}

/** A draft of the account, and its mail. */
interface DraftMail extends MarkedMail {
  draftId: string;
}

/**
 * The owner's Gmail. Everything rejects with a `GoogleError` (`disconnected` once the connection
 * is lost or Gmail withdrawn, `notFound` on a mail, a thread or a history gone, `refused` on a
 * sending Gmail will refuse again), or with the reason of `signal` once it aborts.
 *
 * Only `modify` and `trash` change the labels of a mail: reading never marks a mail as read. No
 * method deletes anything for good, nor empties the trash.
 */
export interface GmailClient {
  /** The address of the account and its history id now (`users.getProfile`). */
  profile(signal: AbortSignal): Promise<{ emailAddress: string; historyId: string }>;
  /**
   * The mails of a query in Gmail's syntax, newest first, `max` of them (1 to 20), each read in
   * `metadata`; a mail gone between the listing and its read is left aside.
   */
  search(query: string, max: number, signal: AbortSignal): Promise<MailSummary[]>;
  /** One mail, read in `metadata`. */
  message(id: string, signal: AbortSignal): Promise<MailSummary>;
  /**
   * One mail read in full, its text cut at `maxText` characters, `MAX_MAIL_TEXT` at most: what the
   * judgement of a new mail reads of it.
   */
  mail(id: string, maxText: number, signal: AbortSignal): Promise<ThreadMail>;
  /** A thread read in full, its texts cut (`MAX_MAIL_TEXT`, `MAX_THREAD_TEXT`). */
  thread(id: string, signal: AbortSignal): Promise<MailThread>;
  /** The bytes of an attachment, 20 MB at most once decoded (`unreadable` past it). */
  attachment(messageId: string, attachmentId: string, signal: AbortSignal): Promise<Uint8Array>;
  /** The mails added to the inbox since `startHistoryId`; `notFound` when it is too old. */
  history(startHistoryId: string, signal: AbortSignal): Promise<MailHistory>;
  labels(signal: AbortSignal): Promise<GmailLabel[]>;
  createLabel(name: string, signal: AbortSignal): Promise<GmailLabel>;
  /** Adds and removes labels of the mails, `MAX_MODIFY_IDS` per call. */
  modify(
    ids: readonly string[],
    change: { add?: readonly string[]; remove?: readonly string[] },
    signal: AbortSignal,
  ): Promise<void>;
  /** Puts one mail in the trash, where Gmail keeps it 30 days. */
  trash(id: string, signal: AbortSignal): Promise<void>;
  /** Keeps `raw` (`mailRaw`) as a draft, in the thread given. */
  createDraft(
    raw: string,
    threadId: string | undefined,
    signal: AbortSignal,
  ): Promise<{ draftId: string; id: string; threadId: string }>;
  /**
   * The mails of a thread, drafts and mails sent included, oldest first, each with its
   * `X-Murphy-Action`: one read in `metadata`, whatever the length of the thread.
   */
  threadMarks(id: string, signal: AbortSignal): Promise<(MarkedMail & { labelIds: string[] })[]>;
  /** The latest drafts, `max` of them, each with its `X-Murphy-Action`. */
  drafts(max: number, signal: AbortSignal): Promise<DraftMail[]>;
  /** Sends `raw` (`mailRaw`), in the thread given. A refusal of Gmail fails as `refused`. */
  send(
    raw: string,
    threadId: string | undefined,
    signal: AbortSignal,
  ): Promise<{ id: string; threadId: string }>;
  /**
   * The latest mails sent, newest first, `max` of them, each with its `X-Murphy-Action`: a
   * listing of the label, not a search, whose index may lag behind.
   */
  sent(max: number, signal: AbortSignal): Promise<MarkedMail[]>;
}

/** The base of the links to Gmail, for the account given. */
function gmailBase(account: string): string {
  return `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}`;
}

/** The address that opens a thread in Gmail, in the account given: for the app, never the model. */
export function gmailThreadLink(account: string, threadId: string): string {
  return `${gmailBase(account)}#all/${encodeURIComponent(threadId)}`;
}

/** The address that opens the drafts in Gmail, in the account given. */
export function gmailDraftsLink(account: string): string {
  return `${gmailBase(account)}#drafts`;
}

const headerSchema = object({ name: string(), value: string() });

interface Part {
  mimeType?: string | undefined;
  filename?: string | undefined;
  headers?: { name: string; value: string }[] | undefined;
  body?:
    | {
        size?: number | undefined;
        data?: string | undefined;
        attachmentId?: string | undefined;
      }
    | undefined;
  parts?: Part[] | undefined;
}

const partSchema: ZodType<Part> = lazy(() =>
  object({
    mimeType: string().optional(),
    filename: string().optional(),
    headers: array(headerSchema).optional(),
    body: object({
      size: number().optional(),
      data: string().optional(),
      attachmentId: string().optional(),
    }).optional(),
    parts: array(partSchema).optional(),
  }),
);

const messageSchema = object({
  id: string().min(1),
  threadId: string().min(1),
  labelIds: array(string()).default([]),
  snippet: string().default(''),
  internalDate: string().optional(),
  payload: partSchema.optional(),
});
type GmailMessage = ReturnType<typeof messageSchema.parse>;

const listSchema = object({
  messages: array(object({ id: string().min(1), threadId: string() })).default([]),
});

const profileSchema = object({
  emailAddress: string().min(1),
  historyId: union([string(), number()]),
});

const threadSchema = object({ id: string().min(1), messages: array(unknown()).default([]) });

const attachmentSchema = object({ data: string() });

const historySchema = object({
  historyId: union([string(), number()]),
  nextPageToken: string().optional(),
  history: array(
    object({
      id: union([string(), number()]),
      messagesAdded: array(
        object({
          message: object({
            id: string().min(1),
            threadId: string(),
            labelIds: array(string()).default([]),
          }),
        }),
      ).default([]),
    }),
  ).default([]),
});

const labelSchema = object({
  id: string().min(1),
  name: string(),
  type: zodEnum(['system', 'user']).default('user'),
});

const draftsSchema = object({
  drafts: array(object({ id: string().min(1), message: object({ id: string().min(1) }) })).default(
    [],
  ),
});

const draftSchema = object({
  id: string().min(1),
  message: object({ id: string().min(1), threadId: string().min(1) }),
});

const sentSchema = object({ id: string().min(1), threadId: string().min(1) });

/** The value of a header of a part, by name whatever its case; `undefined` without it. */
function headerOf(part: Part | undefined, name: string): string | undefined {
  const wanted = name.toLowerCase();
  return part?.headers?.find((header) => header.name.toLowerCase() === wanted)?.value;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};

/** A snippet of Gmail, its HTML entities decoded. */
function decodedSnippet(snippet: string): string {
  return snippet.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' || name[1] === 'X'
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      // A lone surrogate is no character: the entity stays as Gmail wrote it.
      const character = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return character ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

/** When Gmail received the mail (ISO), from `internalDate`, else from its `Date` header. */
function dateOf(message: GmailMessage): string | null {
  const internal = Number(message.internalDate);
  if (message.internalDate !== undefined && Number.isFinite(internal) && internal > 0) {
    return new Date(internal).toISOString();
  }
  const header = Date.parse(headerOf(message.payload, 'Date') ?? '');
  return Number.isNaN(header) ? null : new Date(header).toISOString();
}

/** Every part of a mail, depth first, the mail itself included. */
function allParts(part: Part | undefined): Part[] {
  if (part === undefined) return [];
  return [part, ...(part.parts ?? []).flatMap(allParts)];
}

/** The attachments of a mail: its parts with a name and an attachment id. */
function attachmentsOf(payload: Part | undefined): MailAttachmentInfo[] {
  return allParts(payload).flatMap((part) => {
    const filename = part.filename?.trim() ?? '';
    const attachmentId = part.body?.attachmentId;
    if (filename === '' || attachmentId === undefined) return [];
    return [
      {
        attachmentId,
        filename,
        mimeType: part.mimeType ?? 'application/octet-stream',
        size: part.body?.size ?? 0,
      },
    ];
  });
}

/** The mail as a summary: the headers that read, the rest tolerant. */
function summaryOf(message: GmailMessage): MailSummary {
  const header = (name: string) => decodeHeader(headerOf(message.payload, name) ?? '');
  const parts = allParts(message.payload);
  return {
    id: message.id,
    threadId: message.threadId,
    from: parseAddresses(header('From'))[0] ?? null,
    to: parseAddresses(header('To')),
    cc: parseAddresses(header('Cc')),
    subject: header('Subject').trim(),
    date: dateOf(message),
    snippet: decodedSnippet(message.snippet),
    unread: message.labelIds.includes('UNREAD'),
    hasAttachment:
      message.payload?.mimeType?.toLowerCase() === 'multipart/mixed' ||
      parts.some((part) => (part.filename?.trim() ?? '') !== ''),
    labelIds: message.labelIds,
  };
}

/** The text of a part, decoded from base64url in its charset (UTF-8 unless it says another). */
function partText(part: Part): string {
  const bytes = Buffer.from(part.body?.data ?? '', 'base64url');
  const charset = /charset="?([^";\s]+)"?/i.exec(headerOf(part, 'Content-Type') ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** The first part of the type, a text of the mail and not an attachment, with its data. */
function textPartOf(payload: Part | undefined, type: string): Part | undefined {
  return allParts(payload).find(
    (part) =>
      part.mimeType?.toLowerCase() === type &&
      (part.filename?.trim() ?? '') === '' &&
      part.body?.data !== undefined,
  );
}

/** The message ids of a `References` header. */
function messageIds(header: string | undefined): string[] {
  // An id Murphy could not write back (too long, a control character) is left aside.
  return ((header ?? '').match(/<[^<>\s]*>/g) ?? []).filter(isMessageId);
}

/** `text` cut at `max` code units, never between the two halves of a surrogate pair. */
function cutAt(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/** At most `max` mails per call. */
function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let at = 0; at < items.length; at += size) result.push(items.slice(at, at + size));
  return result;
}

/**
 * The client of Gmail's REST API, with the access tokens of `access` (shared with the calendar:
 * one renewal for both) and the requests of `http` (delay, no redirect, bounded answers, fixed
 * errors). The HTML of a mail without plain text is read by `extractor`, in its sandbox.
 */
export function createGmailClient({
  access,
  http,
  extractor,
  apiUrl = GMAIL_API_URL,
}: {
  access: GoogleAccess;
  http: GoogleHttp;
  extractor: Extractor;
  apiUrl?: string;
}): GmailClient {
  const { json, send: requestVoid } = authorizedRequests(access, http);
  const messageUrl = (id: string): string => `${apiUrl}/messages/${encodeURIComponent(id)}`;

  /** One mail in `metadata`, with the headers named. */
  function metadata(id: string, headers: readonly string[], signal: AbortSignal) {
    const query = new URLSearchParams({ format: 'metadata' });
    for (const name of headers) query.append('metadataHeaders', name);
    return json({ url: `${messageUrl(id)}?${query.toString()}` }, messageSchema, signal);
  }

  /** Each item read, at the same time; those gone meanwhile (404) left aside. */
  async function readEach<I, T>(items: readonly I[], read: (item: I) => Promise<T>): Promise<T[]> {
    const answers = await Promise.all(
      items.map((item) =>
        read(item).then(
          (value) => ({ value }),
          (error: unknown) => {
            if (error instanceof GoogleError && error.reason === 'notFound') return undefined;
            throw error;
          },
        ),
      ),
    );
    return answers.flatMap((answer) => (answer === undefined ? [] : [answer.value]));
  }

  /** The mails of a listing, newest first. */
  async function listIds(query: URLSearchParams, signal: AbortSignal): Promise<string[]> {
    const { messages } = await json(
      { url: `${apiUrl}/messages?${query.toString()}` },
      listSchema,
      signal,
    );
    return messages.map(({ id }) => id);
  }

  /**
   * The text of a mail, cleaned: its plain part, else its HTML read by the extractor; '' without
   * either. `truncated` when the cleaning already cut it.
   */
  async function textOf(
    payload: Part | undefined,
    signal: AbortSignal,
  ): Promise<{ text: string; truncated: boolean }> {
    const none = { text: '', truncated: false };
    const plain = textPartOf(payload, 'text/plain');
    if (plain !== undefined) return cleanText(partText(plain));
    const html = textPartOf(payload, 'text/html');
    if (html === undefined) return none;
    try {
      return (await extractor.extractArticle(partText(html), signal)) ?? none;
    } catch {
      if (signal.aborted) throw signal.reason as Error;
      // The extraction failed (its process killed, out of memory): the mail reads without text.
      return none;
    }
  }

  /** A mail read in full, its text cut at `maxText` characters. */
  async function fullMail(
    message: GmailMessage,
    maxText: number,
    signal: AbortSignal,
  ): Promise<ThreadMail> {
    const full = await textOf(message.payload, signal);
    const text = cutAt(full.text, maxText);
    return {
      ...summaryOf(message),
      replyTo: parseAddresses(decodeHeader(headerOf(message.payload, 'Reply-To') ?? '')),
      messageIdHeader: messageIds(headerOf(message.payload, 'Message-ID'))[0] ?? null,
      references: messageIds(headerOf(message.payload, 'References')),
      text,
      textTruncated: full.truncated || text.length < full.text.length,
      attachments: attachmentsOf(message.payload),
    };
  }

  /** The mail marked by Murphy, read in `metadata` for its `X-Murphy-Action`. */
  async function marked(id: string, signal: AbortSignal): Promise<MarkedMail> {
    const message = await metadata(id, ['X-Murphy-Action'], signal);
    return {
      id: message.id,
      threadId: message.threadId,
      murphyAction: headerOf(message.payload, 'X-Murphy-Action')?.trim() ?? null,
    };
  }

  return {
    async profile(signal) {
      const { emailAddress, historyId } = await json(
        { url: `${apiUrl}/profile` },
        profileSchema,
        signal,
      );
      return { emailAddress, historyId: String(historyId) };
    },

    async search(query, max, signal) {
      const count = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Math.trunc(max)));
      const ids = await listIds(
        new URLSearchParams({ q: query, maxResults: String(count) }),
        signal,
      );
      const messages = await readEach(ids, (id) => metadata(id, SUMMARY_HEADERS, signal));
      return messages.map(summaryOf);
    },

    async message(id, signal) {
      return summaryOf(await metadata(id, SUMMARY_HEADERS, signal));
    },

    async mail(id, maxText, signal) {
      const message = await json({ url: `${messageUrl(id)}?format=full` }, messageSchema, signal);
      return fullMail(message, Math.min(MAX_MAIL_TEXT, Math.max(0, Math.trunc(maxText))), signal);
    },

    async thread(id, signal) {
      const answer = await json(
        { url: `${apiUrl}/threads/${encodeURIComponent(id)}?format=full` },
        threadSchema,
        signal,
      );
      const messages = answer.messages
        .flatMap((raw) => messageSchema.safeParse(raw).data ?? [])
        .sort((left, right) => (dateOf(left) ?? '').localeCompare(dateOf(right) ?? ''));
      const mails: ThreadMail[] = [];
      let left = MAX_THREAD_TEXT;
      for (const message of messages) {
        const mail = await fullMail(message, Math.min(MAX_MAIL_TEXT, left), signal);
        left -= mail.text.length;
        mails.push(mail);
      }
      return { id: answer.id, mails };
    },

    async attachment(messageId, attachmentId, signal) {
      const { data } = await json(
        {
          url: `${messageUrl(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
          maxBytes: MAX_ATTACHMENT_RESPONSE_BYTES,
          timeoutMs: ATTACHMENT_TIMEOUT_MS,
        },
        attachmentSchema,
        signal,
      );
      const bytes = Buffer.from(data, 'base64url');
      // Gmail answered well: the bound passed is Murphy's own, there is no status to give.
      if (bytes.length > MAX_DOCUMENT_BYTES) throw new GoogleError('unreadable');
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    },

    async history(startHistoryId, signal) {
      const added: AddedMail[] = [];
      let pageToken: string | undefined;
      let historyId = startHistoryId;
      for (let page = 0; page < MAX_HISTORY_PAGES; page += 1) {
        const query = new URLSearchParams({
          startHistoryId,
          historyTypes: 'messageAdded',
          labelId: 'INBOX',
          ...(pageToken === undefined ? {} : { pageToken }),
        });
        const answer = await json(
          { url: `${apiUrl}/history?${query.toString()}` },
          historySchema,
          signal,
        );
        for (const record of answer.history) {
          for (const { message } of record.messagesAdded) {
            added.push({ id: message.id, threadId: message.threadId, labelIds: message.labelIds });
          }
          historyId = String(record.id);
        }
        pageToken = answer.nextPageToken;
        if (pageToken === undefined) {
          return { historyId: String(answer.historyId), added, more: false };
        }
      }
      return { historyId, added, more: true };
    },

    async labels(signal) {
      const { labels } = await json(
        { url: `${apiUrl}/labels` },
        object({ labels: array(unknown()).default([]) }),
        signal,
      );
      return labels.flatMap((raw) => labelSchema.safeParse(raw).data ?? []);
    },

    async createLabel(name, signal) {
      return json(
        {
          url: `${apiUrl}/labels`,
          method: 'POST',
          json: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
        },
        labelSchema,
        signal,
      );
    },

    async modify(ids, { add = [], remove = [] }, signal) {
      for (const chunk of chunks(ids, MAX_MODIFY_IDS)) {
        await requestVoid(
          {
            url: `${apiUrl}/messages/batchModify`,
            method: 'POST',
            json: { ids: chunk, addLabelIds: add, removeLabelIds: remove },
          },
          signal,
        );
      }
    },

    async trash(id, signal) {
      await requestVoid({ url: `${messageUrl(id)}/trash`, method: 'POST' }, signal);
    },

    async createDraft(raw, threadId, signal) {
      const draft = await json(
        {
          url: `${apiUrl}/drafts`,
          method: 'POST',
          json: { message: { raw, ...(threadId === undefined ? {} : { threadId }) } },
        },
        draftSchema,
        signal,
      );
      return { draftId: draft.id, id: draft.message.id, threadId: draft.message.threadId };
    },

    async threadMarks(id, signal) {
      const query = new URLSearchParams({ format: 'metadata', metadataHeaders: 'X-Murphy-Action' });
      const answer = await json(
        { url: `${apiUrl}/threads/${encodeURIComponent(id)}?${query.toString()}` },
        threadSchema,
        signal,
      );
      return answer.messages
        .flatMap((raw) => messageSchema.safeParse(raw).data ?? [])
        .sort((left, right) => (dateOf(left) ?? '').localeCompare(dateOf(right) ?? ''))
        .map((message) => ({
          id: message.id,
          threadId: message.threadId,
          murphyAction: headerOf(message.payload, 'X-Murphy-Action')?.trim() ?? null,
          labelIds: message.labelIds,
        }));
    },

    async drafts(max, signal) {
      const query = new URLSearchParams({ maxResults: String(Math.max(1, Math.trunc(max))) });
      const { drafts } = await json(
        { url: `${apiUrl}/drafts?${query.toString()}` },
        draftsSchema,
        signal,
      );
      return readEach(drafts, async (draft) => ({
        draftId: draft.id,
        ...(await marked(draft.message.id, signal)),
      }));
    },

    async send(raw, threadId, signal) {
      return json(
        {
          url: `${apiUrl}/messages/send`,
          method: 'POST',
          json: { raw, ...(threadId === undefined ? {} : { threadId }) },
          refusable: true,
        },
        sentSchema,
        signal,
      );
    },

    async sent(max, signal) {
      const ids = await listIds(
        new URLSearchParams({ labelIds: 'SENT', maxResults: String(Math.max(1, Math.trunc(max))) }),
        signal,
      );
      return readEach(ids, (id) => marked(id, signal));
    },
  };
}
