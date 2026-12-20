/**
 * The mails Murphy writes, built by hand (RFC 5322, MIME, RFC 2047): plain text in UTF-8, a few
 * headers, nothing else. A library (nodemailer's composer, say) would bring attachments, HTML and
 * transports Murphy never uses; what is needed here fits in this file, and every value that goes
 * into a header is checked first: a line break anywhere is refused, so no header can be injected.
 */

/** A person of a mail: an address, and the name shown with it when there is one. */
export interface MailAddress {
  name?: string;
  address: string;
}

/** A mail to send, or to keep as a draft. */
export interface OutgoingMail {
  to: readonly MailAddress[];
  cc: readonly MailAddress[];
  subject: string;
  body: string;
  /** The `Message-ID` of the mail answered, for a reply. */
  inReplyTo?: string;
  /** The `References` of the mail answered, for a reply: the mail answered is added after them. */
  references?: readonly string[];
  /** The id of the action that writes the mail: `X-Murphy-Action`, the mark of its idempotence. */
  actionId: string;
}

/** A mail Murphy will not write: a value that could break the headers, or an address unread. */
export class MailMessageError extends Error {
  constructor() {
    // Fixed: never a value of the mail.
    super('Mail refused: a value cannot go into its headers.');
    this.name = 'MailMessageError';
  }
}

/** The longest line written, folding included (RFC 5322 recommends 78). */
const MAX_LINE = 78;

/**
 * An address `local@domain`: the characters of a dot-atom on the left, labels of letters, digits
 * and hyphens on the right, at least two of them. No quoted local part, no address literal, no
 * internationalized domain: anything else is refused rather than guessed.
 */
const ADDRESS_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** The longest address taken (RFC 5321). */
const MAX_ADDRESS_LENGTH = 254;

/**
 * A message id, `<…>`, as `In-Reply-To` and `References` hold them: 1 to 250 visible ASCII
 * characters between the brackets, no space, no control character. They come from a mail
 * received: nothing else may reach a header written.
 */
const MESSAGE_ID_PATTERN = /^<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>$/;

/** Whether `id` is a message id Murphy may write back in a reply. */
export function isMessageId(id: string): boolean {
  return MESSAGE_ID_PATTERN.test(id);
}

/** The id of an action: a uuid, or any id of letters, digits and hyphens. */
const ACTION_ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/;

/** Control characters, line breaks included: none may reach a header. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;

/**
 * The UTF-8 bytes of one encoded word: 42 make 56 in base64, 68 characters with the markers, a
 * line of 77 after `Subject: `.
 */
const ENCODED_WORD_BYTES = 42;

function checkedText(value: string): string {
  if (CONTROL.test(value)) throw new MailMessageError();
  return value;
}

/** Whether `address` is one Murphy may write in a header: `local@domain`, nothing around it. */
export function isMailAddress(address: string): boolean {
  return address.length <= MAX_ADDRESS_LENGTH && ADDRESS_PATTERN.test(address);
}

function checkedAddress(address: string): string {
  if (!isMailAddress(address)) throw new MailMessageError();
  return address;
}

function checkedMessageId(id: string): string {
  if (!isMessageId(id)) throw new MailMessageError();
  return id;
}

const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

/**
 * `text` as RFC 2047 encoded words (`=?UTF-8?B?…?=`), each of `ENCODED_WORD_BYTES` bytes at most,
 * a character never cut in two, separated by a folding space.
 */
function encodedWords(text: string): string {
  const words: string[] = [];
  let chunk = '';
  for (const character of text) {
    if (Buffer.byteLength(chunk + character) > ENCODED_WORD_BYTES) {
      words.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  if (chunk !== '') words.push(chunk);
  return words
    .map((word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`)
    .join('\r\n ');
}

/** A phrase of a header (a subject, a name): as it is in ASCII when short, encoded otherwise. */
function headerText(text: string, room: number): string {
  return isAscii(text) && text.length <= room ? text : encodedWords(text);
}

/** One person of `To` or `Cc`: `"Name" <address>`, or the address alone. */
function person({ name, address }: MailAddress): string {
  const checked = checkedAddress(checkedText(address));
  const shown = checkedText(name ?? '').trim();
  if (shown === '') return checked;
  const phrase =
    isAscii(shown) && shown.length <= 60
      ? `"${shown.replace(/[\\"]/g, (character) => `\\${character}`)}"`
      : encodedWords(shown);
  return `${phrase} <${checked}>`;
}

/** How long the last line of `text` is, folding included. */
function lastLineLength(text: string): number {
  const fold = text.lastIndexOf('\r\n');
  return fold === -1 ? text.length : text.length - fold - 2;
}

/**
 * A header holding a list of items (people with `,` after each, references with nothing), a space
 * between two, folded before an item that would make the line too long.
 */
function foldedList(name: string, items: readonly string[], separator: ',' | ''): string {
  let text = `${name}:`;
  items.forEach((item, index) => {
    const piece = index < items.length - 1 ? `${item}${separator}` : item;
    const firstLine = piece.split('\r\n')[0] ?? '';
    const fits = lastLineLength(text) + 1 + firstLine.length <= MAX_LINE;
    text += index > 0 && !fits ? '\r\n ' : ' ';
    text += piece;
  });
  return text;
}

/** The body, in base64 lines of 76 characters, its line breaks made CRLF. */
function encodedBody(body: string): string {
  const text = body.replace(/\r\n?|\n/g, '\r\n');
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  return encoded.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

/**
 * The mail as RFC 5322 text, lines ending in CRLF: `To`, `Cc`, `Subject`, the headers of a reply,
 * `X-Murphy-Action`, and a plain text body in UTF-8 (base64). Gmail adds `From`, `Date` and
 * `Message-ID`. Throws a `MailMessageError` on a value that holds a line break or a control
 * character, an address that is not `local@domain`, a message id that is not `<…>`, or no
 * recipient at all.
 */
export function buildMail(mail: OutgoingMail): string {
  if (mail.to.length === 0) throw new MailMessageError();
  if (!ACTION_ID_PATTERN.test(mail.actionId)) throw new MailMessageError();
  const subject = checkedText(mail.subject);
  const headers = [
    foldedList('To', mail.to.map(person), ','),
    ...(mail.cc.length === 0 ? [] : [foldedList('Cc', mail.cc.map(person), ',')]),
    `Subject: ${headerText(subject, MAX_LINE - 'Subject: '.length)}`,
  ];
  if (mail.inReplyTo !== undefined) {
    const answered = checkedMessageId(mail.inReplyTo);
    const references = [...(mail.references ?? []).map(checkedMessageId), answered];
    headers.push(`In-Reply-To: ${answered}`, foldedList('References', references, ''));
  }
  headers.push(
    `X-Murphy-Action: ${mail.actionId}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  );
  return `${headers.join('\r\n')}\r\n\r\n${encodedBody(mail.body)}\r\n`;
}

/** The mail encoded in base64url, as Gmail's `raw` wants it. */
export function mailRaw(mail: OutgoingMail): string {
  return Buffer.from(buildMail(mail), 'utf8').toString('base64url');
}

/**
 * The subject of a reply: `Re: ` before it, unless it already starts with a « Re: » of any case
 * and spacing. The standard prefix, the one Gmail recognizes to keep the reply in its thread.
 */
export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  if (/^re\s*:/i.test(trimmed)) return trimmed;
  return trimmed === '' ? 'Re:' : `Re: ${trimmed}`;
}

/** The bytes of a Q encoded word: `_` a space, `=XX` a byte. */
function qBytes(text: string): Buffer {
  const bytes: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const character = text[at] ?? '';
    if (character === '_') bytes.push(0x20);
    else if (character === '=' && /^[0-9A-Fa-f]{2}$/.test(text.slice(at + 1, at + 3))) {
      bytes.push(Number.parseInt(text.slice(at + 1, at + 3), 16));
      at += 2;
    } else bytes.push(character.charCodeAt(0) & 0xff);
  }
  return Buffer.from(bytes);
}

/**
 * A header value with its RFC 2047 encoded words decoded (B and Q, any charset `TextDecoder`
 * knows), the spaces between two encoded words dropped. An encoded word that cannot be decoded is
 * left as it is.
 */
export function decodeHeader(value: string): string {
  return value
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(
      /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g,
      (word, charset: string, encoding: string, text: string) => {
        try {
          const bytes = encoding.toUpperCase() === 'B' ? Buffer.from(text, 'base64') : qBytes(text);
          return new TextDecoder(charset.replace(/\*.*$/, ''), { fatal: false }).decode(bytes);
        } catch {
          return word;
        }
      },
    );
}

/** The pieces of an address list, split on the commas outside quotes and angle brackets. */
function splitList(header: string): string[] {
  const pieces: string[] = [];
  let piece = '';
  let quoted = false;
  let angled = false;
  for (let at = 0; at < header.length; at += 1) {
    const character = header[at] ?? '';
    if (quoted && character === '\\') {
      piece += character + (header[at + 1] ?? '');
      at += 1;
      continue;
    }
    if (character === '"') quoted = !quoted;
    else if (!quoted && character === '<') angled = true;
    else if (!quoted && character === '>') angled = false;
    else if (!quoted && !angled && character === ',') {
      pieces.push(piece);
      piece = '';
      continue;
    }
    piece += character;
  }
  pieces.push(piece);
  return pieces;
}

/** A quoted name without its quotes and escapes; another one as it is. */
function unquoted(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, '$1');
  }
  return trimmed;
}

/**
 * The people of an address header (`From`, `To`, `Cc`, `Reply-To`), read tolerantly: each
 * `Name <address>`, `"Name" <address>` or bare address, its name decoded; a piece whose address is
 * not `local@domain` is left aside.
 */
export function parseAddresses(header: string): MailAddress[] {
  return splitList(header).flatMap((piece) => {
    const trimmed = piece.trim();
    const angled = /^(.*)<([^<>]*)>$/s.exec(trimmed);
    const address = (angled?.[2] ?? trimmed).trim();
    if (!isMailAddress(address)) return [];
    const name = angled === null ? '' : decodeHeader(unquoted(angled[1] ?? '')).trim();
    return [name === '' ? { address } : { name, address }];
  });
}
