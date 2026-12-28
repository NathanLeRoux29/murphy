import type { Action, MailCard, MailCardMail, MailPerson } from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';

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

/** A person as the heading of a card names them: the name, else the address. */
function personName({ name, address }: MailPerson): string {
  return name ?? address;
}

/** The card of Gmail an action writes with, `null` for any other action. */
export function mailActionCard(action: Action): MailCard | null {
  return action.proposal.mail ?? null;
}

/** How many mails a card of the tidying lists before « et N autres ». */
export const SHOWN_LISTED_MAILS = 5;

/** « et 4 autres », « et 1 autre »: the mails of a tidying past the first five. */
export function othersLine(count: number): string {
  return `et ${String(count)} ${count > 1 ? 'autres' : 'autre'}`;
}

type Organize = Extract<MailCard, { kind: 'organize' }>;
type Outgoing = Exclude<MailCard, Organize>;

/** The main button of a card of the tidying, by its action: « Archiver », « Marquer comme lus ». */
function organizeConfirm(card: Organize): string {
  switch (card.action) {
    case 'archive':
      return 'Archiver';
    case 'read':
      return card.mails.length > 1 ? 'Marquer comme lus' : 'Marquer comme lu';
    case 'label':
      return 'Ajouter le libellé';
    case 'trash':
      return 'Mettre à la corbeille';
  }
}

/** The reminder of a card of the tidying before deciding, as the maquette writes it. */
function organizeNotice(card: Organize): string | null {
  const many = card.mails.length > 1;
  switch (card.action) {
    case 'archive':
      return many
        ? 'Ils quittent la boîte de réception ; tu les retrouves dans « Tous les messages ».'
        : 'Il quitte la boîte de réception ; tu le retrouves dans « Tous les messages ».';
    case 'trash':
      return many
        ? 'Gmail les efface pour de bon au bout de 30 jours ; d’ici là, ils restent dans la corbeille.'
        : 'Gmail l’efface pour de bon au bout de 30 jours ; d’ici là, il reste dans la corbeille.';
    case 'read':
    case 'label':
      return null;
  }
}

/** What a failure says, for the eye and for screen readers, and whether a retry may mend it. */
interface MailFailure {
  text: string;
  announcement: string;
  /** A retry would meet the same failure: only « Annuler » stays. */
  final?: true;
}

/** Text read aloud once: the same words, without the final full stop. */
function said(text: string): string {
  return text.replace(/\.$/u, '');
}

function failureOf(text: string, final = false): MailFailure {
  return { text, announcement: said(text), ...(final && { final: true as const }) };
}

const OUTAGE = failureOf('Gmail ne répond pas. Ta proposition est gardée.');
// Réglages › Google says how, from the app or from the PC (#570).
const DISCONNECTED = failureOf(
  'Murphy n’a plus accès à Gmail : reconnecte Google dans Réglages › Google, puis réessaie.',
);
const CHANGED = failureOf('Le compte Google a changé depuis la proposition.');
const UNCONFIRMED = {
  text: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
  announcement: 'Le résultat n’est pas confirmé, réessaie.',
};

/** Why Gmail refused for good, by kind of card: nothing written, never retried (the server 409s). */
function refusedFailure(card: MailCard, refusal: Action['refusal']): MailFailure {
  if (card.kind === 'organize') return failureOf('Gmail a refusé le rangement.', true);
  if (card.kind === 'draft') {
    return failureOf('Gmail a refusé le brouillon. Rien n’est enregistré.', true);
  }
  switch (refusal) {
    case 'sending_limit':
      return failureOf(
        'Gmail a refusé l’envoi : la limite d’envoi du jour est atteinte. Rien n’est parti.',
        true,
      );
    case 'address':
      return failureOf('Gmail a refusé l’envoi : adresse refusée. Rien n’est parti.', true);
    case 'other':
    case undefined:
      return failureOf('Gmail a refusé l’envoi. Rien n’est parti.', true);
  }
}

/** A mail or a thread no longer in Gmail: a retry would not find it either. */
function goneFailure(card: MailCard): MailFailure {
  switch (card.kind) {
    case 'organize':
      return failureOf('Un de ces mails n’est plus dans Gmail.', true);
    case 'draft':
      return failureOf(
        'Le mail auquel tu réponds n’est plus dans Gmail. Rien n’est enregistré.',
        true,
      );
    case 'send':
      return failureOf('Le mail auquel tu réponds n’est plus dans Gmail. Rien n’est parti.', true);
  }
}

function mailFailure(action: Action, card: MailCard): MailFailure | typeof UNCONFIRMED {
  switch (action.failure) {
    case 'outage':
      return OUTAGE;
    case 'disconnected':
      return DISCONNECTED;
    case 'changed':
      return CHANGED;
    case 'gone':
      return goneFailure(card);
    case 'refused':
      return refusedFailure(card, action.refusal);
    case undefined:
      return UNCONFIRMED;
  }
}

/** The words of a card by its kind. */
interface MailWords {
  heading: string;
  confirmLabel: string;
  runningText: string;
  notice: string | null;
  cancelledText: string;
  doneLead: string;
}

function outgoingWords(card: Outgoing): MailWords {
  return card.kind === 'draft'
    ? {
        heading: 'Nouveau brouillon dans Gmail',
        confirmLabel: 'Enregistrer',
        runningText: 'Enregistrement dans Gmail…',
        notice: 'Rien n’est envoyé : le brouillon attend dans Gmail.',
        cancelledText: 'Tu as annulé. Rien n’est enregistré dans Gmail.',
        doneLead: 'Brouillon enregistré dans Gmail',
      }
    : {
        heading: card.thread === undefined ? 'Envoyer un mail' : 'Répondre à un mail',
        confirmLabel: 'Envoyer',
        runningText: 'Envoi par Gmail…',
        notice: 'Le mail part tout de suite et ne pourra pas être rappelé.',
        cancelledText: 'Tu as annulé. Rien n’est parti.',
        doneLead: 'Envoyé',
      };
}

function organizeWords(card: Organize): MailWords {
  return {
    heading: 'Ranger dans Gmail',
    confirmLabel: organizeConfirm(card),
    runningText: 'Rangement dans Gmail…',
    notice: organizeNotice(card),
    cancelledText: 'Tu as annulé. Rien n’a bougé dans Gmail.',
    doneLead: 'Rangé',
  };
}

/** The subject a line shows: « (sans objet) » for none. */
function subjectOf(card: Outgoing): string {
  return card.subject.trim() === '' ? '(sans objet)' : card.subject;
}

/** « Archivés · 3 mails » split into the lead of a line and what follows it. */
function splitDone(label: string): { lead: string; rest: string | null } {
  const at = label.indexOf(' · ');
  return at < 0
    ? { lead: label, rest: null }
    : { lead: label.slice(0, at), rest: label.slice(at + 3) };
}

/** What a card rebuilt by « Revoir » says: the account changed, the card follows it. */
const REVIEWED = 'Refaite pour le compte Google connecté.';

/** What half a tidying done adds to its failed card. */
function halfDoneNote(final: boolean): string {
  return final
    ? 'Une partie est déjà faite dans Gmail.'
    : 'Une partie est déjà faite dans Gmail : réessaie pour finir.';
}

/**
 * The content of a card of Gmail (maquette de Gmail, sections 3 à 5 et 7), chosen by its kind and
 * its state: a draft saved stays whole, its heading the result's (« Brouillon enregistré dans
 * Gmail »); a mail sent folds into « Envoyé · objet »; a tidying done into « Archivés · 3 mails ».
 * A refusal of Gmail, or a mail gone, is never retried: only « Annuler » stays.
 */
export function mailContent(action: Action, card: MailCard): ActionContent {
  const words = card.kind === 'organize' ? organizeWords(card) : outgoingWords(card);
  const about =
    card.kind === 'organize'
      ? action.proposal.title
      : `à ${card.to.map(personName).join(', ')}, objet ${subjectOf(card)}`;
  const failure = mailFailure(action, card);
  const final = action.state === 'failed' && 'final' in failure;
  const doneLabel = action.result?.label ?? words.doneLead;
  const kept = card.kind === 'organize' ? action.proposal.title : subjectOf(card);
  const done = splitDone(doneLabel);
  // What the line says after its lead: « Archivés · 3 mails » keeps its own parts.
  const lineTitle = action.state === 'done' ? (done.rest ?? kept) : kept;
  const lineOf = (mark: FoldedLine['mark'], lead: string): FoldedLine => ({
    mark,
    lead,
    label: `${lead} : ${lineTitle}. Ouvrir le détail`,
  });
  // A draft saved stays whole (maquette, « Brouillon enregistré »): no line.
  const line =
    action.state === 'done'
      ? card.kind === 'draft'
        ? null
        : lineOf('done', done.lead)
      : action.state === 'cancelled'
        ? lineOf('cancelled', 'Annulé')
        : null;
  const heading = action.state === 'done' && card.kind === 'draft' ? doneLabel : words.heading;
  const notice =
    action.state === 'pending'
      ? words.notice
      : action.state === 'failed' && action.halfDone === true
        ? halfDoneNote(final)
        : null;
  return {
    heading,
    headerLabel: `${heading} : ${about}`,
    labels: [],
    notice,
    confirmLabel: words.confirmLabel,
    runningText: words.runningText,
    failedText: failure.text,
    failedAnnouncement: failure.announcement,
    linkLabel: 'Ouvrir dans Gmail',
    cancelledText: words.cancelledText,
    line,
    lineTitle,
    announcement:
      action.state === 'done'
        ? doneLabel
        : action.state === 'cancelled'
          ? 'Annulé'
          : action.state === 'failed'
            ? failure.announcement
            : null,
    editable: false,
    // « Revoir » rebuilt the card for the account connected now: said, the reminder kept.
    reviewNote: words.notice === null ? REVIEWED : `${REVIEWED} ${words.notice}`,
    doneText: doneLabel,
    ...(final && { final: true }),
    ...(card.kind === 'organize' && card.action === 'trash' && { danger: true }),
    ...(card.kind === 'draft' && { staysWhole: true }),
  };
}
