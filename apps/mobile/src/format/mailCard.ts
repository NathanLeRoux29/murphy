import type { MailCardMail, MailPerson } from '@murphy/shared';

/*
 * What the cards of Gmail read in the conversation (maquette de Gmail, sections 2 à 5 et 7), in
 * French written by hand: the date of a mail in the phone's own zone, where the owner reads it —
 * no `Intl`, Hermes does not carry it. Names, addresses and subjects come from strangers: plain
 * text, never a link nor Markdown.
 */

const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

const MONTHS_LONG = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
] as const;

/** The moment a stamp holds, `null` for none or one that does not read. */
function dateOf(stamp: string | null | undefined): Date | null {
  if (stamp === null || stamp === undefined) return null;
  const time = Date.parse(stamp);
  return Number.isNaN(time) ? null : new Date(time);
}

/** Whether two moments fall on the same day of the phone. */
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** The day before a moment's, on the phone. */
function dayBefore(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
}

/** The hour of a moment, as the maquette writes it: « 9 h 42 », « 8 h ». */
function clock(date: Date): string {
  const minutes = date.getMinutes();
  return `${String(date.getHours())} h${minutes === 0 ? '' : ` ${String(minutes).padStart(2, '0')}`}`;
}

/** When a mail came, for the eye: « 9 h 42 » today, « hier », « 16 déc. », « 31 déc. 2025 ». */
export function mailWhenShort(stamp: string | null | undefined, now: Date): string {
  const date = dateOf(stamp);
  if (date === null) return '';
  if (sameDay(date, now)) return clock(date);
  if (sameDay(date, dayBefore(now))) return 'hier';
  const day = `${String(date.getDate())} ${MONTHS_SHORT[date.getMonth()] ?? ''}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${String(date.getFullYear())}`;
}

/** When a mail came, for screen readers: « aujourd’hui à 9 h 42 », « hier », « 16 décembre ». */
export function mailWhenLong(stamp: string | null | undefined, now: Date): string {
  const date = dateOf(stamp);
  if (date === null) return '';
  if (sameDay(date, now)) return `aujourd’hui à ${clock(date)}`;
  if (sameDay(date, dayBefore(now))) return 'hier';
  const day = `${String(date.getDate())} ${MONTHS_LONG[date.getMonth()] ?? ''}`;
  return date.getFullYear() === now.getFullYear() ? day : `${day} ${String(date.getFullYear())}`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count > 1 ? 's' : ''}`;
}

/** The heading of a list of mails: « 4 mails non lus », « 2 mails, dont 1 non lu », « 2 mails ». */
export function mailListHeading(mails: readonly Pick<MailCardMail, 'unread'>[]): string {
  const unread = mails.filter((mail) => mail.unread).length;
  const all = plural(mails.length, 'mail');
  if (unread === 0) return all;
  if (unread === mails.length) return `${all} ${unread > 1 ? 'non lus' : 'non lu'}`;
  return `${all}, dont ${String(unread)} ${unread > 1 ? 'non lus' : 'non lu'}`;
}

/**
 * What screen readers say of a mail shown: its sender, its date, its subject, its attachment and
 * Murphy's summary — « Mail de Menuiserie Exemple, 16 décembre : Devis cuisine, avec une pièce
 * jointe. Le devis… ». `lead` replaces « Mail de ».
 */
export function mailLabel(mail: MailCardMail, now: Date, lead = 'Mail de '): string {
  const when = mailWhenLong(mail.date, now);
  const subject = mail.subject === '' ? '(sans objet)' : mail.subject;
  return (
    `${lead}${mail.from}${when === '' ? '' : `, ${when}`} : ${subject}` +
    `${mail.attachment ? ', avec une pièce jointe' : ''}. ${mail.summary}`
  );
}

/** People of a mail, for screen readers: « Claire, claire@example.com ; contact@… ». */
export function peopleLine(people: readonly MailPerson[]): string {
  return people
    .map(({ name, address }) => (name === undefined ? address : `${name}, ${address}`))
    .join(' ; ');
}
