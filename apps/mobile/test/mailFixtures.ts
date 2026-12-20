import type { Action, MailCard, MailCardMail, MailCardResult } from '@murphy/shared';

import { ACTION_ID } from './fakeServer';

/*
 * The cards of Gmail, as the server builds them (#447, #448): made-up mails, people and links
 * (domains `example.com`), never the owner's. The dates are written in the phone's own time zone
 * (the tests run in a far one): a card reads them in that zone.
 */

/** « Now » for the cards of the mails: Sunday 20 December 2026, 10 h, on the phone. */
export const MAIL_NOW = new Date(2026, 11, 20, 10, 0);

/** A stamp of the phone's own time zone, as the server writes it (UTC, `Z`). */
export function localStamp(month: number, day: number, hour = 12, minute = 0, year = 2026): string {
  return new Date(year, month - 1, day, hour, minute).toISOString();
}

const LINK = 'https://mail.google.com/mail/?authuser=moi%40example.com#all/';

/** A mail as a card of `gmail_show` shows it: the devis of the maquette, unless `more` says. */
export function shownMail(more: Partial<MailCardMail> = {}): MailCardMail {
  const threadId = more.threadId ?? '18c0devis';
  return {
    id: '18c0devis01',
    threadId,
    from: 'Menuiserie Exemple',
    date: localStamp(12, 16, 14, 5),
    subject: 'Devis cuisine – réf. 2026-118',
    unread: false,
    attachment: true,
    summary: 'Le devis de la cuisine, pose comprise, valable un mois.',
    url: `${LINK}${threadId}`,
    ...more,
  };
}

/** The four unread mails of the maquette's list. */
export function unreadMails(): MailCardMail[] {
  return [
    shownMail({
      id: 'm1',
      threadId: 't1',
      from: 'Claire',
      date: localStamp(12, 20, 9, 42),
      subject: 'Dîner samedi ?',
      unread: true,
      attachment: false,
      summary: 'Samedi 20 h chez elle ; peux-tu apporter le dessert ?',
      url: `${LINK}t1`,
    }),
    shownMail({
      id: 'm2',
      threadId: 't2',
      from: 'Banque Exemple',
      date: localStamp(12, 20, 8, 5),
      subject: 'Votre relevé de décembre',
      unread: true,
      attachment: true,
      summary: 'Relevé disponible, rien d’inhabituel.',
      url: `${LINK}t2`,
    }),
    shownMail({
      id: 'm3',
      threadId: 't3',
      from: 'Mutuelle Exemple',
      date: localStamp(12, 19, 18, 0),
      subject: 'Remboursement effectué',
      unread: true,
      attachment: false,
      summary: '45,60 € pour la consultation du 9 déc.',
      url: `${LINK}t3`,
    }),
    shownMail({
      id: 'm4',
      threadId: 't4',
      from: 'Rando Exemple',
      date: localStamp(12, 19, 7, 30),
      subject: 'Les sorties de janvier',
      unread: true,
      attachment: false,
      summary: 'Newsletter : le programme de janvier.',
      url: `${LINK}t4`,
    }),
  ];
}

/** The card of `gmail_show`. */
export function mailShowCard(mails: MailCardMail[] = [shownMail()]): MailCardResult {
  return { mails };
}

/** The tool of each kind of card, as the server names them. */
const TOOLS: Record<MailCard['kind'], string> = {
  draft: 'gmail_draft',
  send: 'gmail_send',
  organize: 'gmail_organize',
};

/** The reply to Claire of the maquette, as a draft. */
export function draftCard(more: Partial<Extract<MailCard, { kind: 'draft' }>> = {}): MailCard {
  return {
    kind: 'draft',
    to: [{ name: 'Claire', address: 'claire@example.com' }],
    cc: [],
    subject: 'Re : Dîner samedi ?',
    body:
      'Coucou Claire,\n\nSamedi 20 h, c’est parfait ! J’apporte le dessert : une tarte aux ' +
      'pommes, ça te va ?\n\nÀ samedi,\nCamille',
    thread: { subject: 'Dîner samedi ?', count: 1 },
    ...more,
  };
}

/** The mail to the syndic of the maquette, Claire in copy. */
export function sendCard(more: Partial<Extract<MailCard, { kind: 'send' }>> = {}): MailCard {
  return {
    kind: 'send',
    to: [{ name: 'Syndic Exemple', address: 'contact@syndic.example.com' }],
    cc: [{ name: 'Claire', address: 'claire@example.com' }],
    subject: 'Assemblée générale du 12 janvier',
    body:
      'Bonjour,\n\nJe ne pourrai pas assister à l’assemblée générale du 12 janvier.\n\n' +
      'Je donne pouvoir à Claire, propriétaire du lot 14, pour me représenter.\n\n' +
      'Bien cordialement,\nCamille Exemple, lot 7',
    ...more,
  };
}

/** The three newsletters of the maquette, archived. */
export function organizeCard(
  more: Partial<Extract<MailCard, { kind: 'organize' }>> = {},
): MailCard {
  return {
    kind: 'organize',
    action: 'archive',
    mails: [
      { from: 'Rando Exemple', date: localStamp(12, 18), subject: 'Les sorties de janvier' },
      {
        from: 'Librairie Exemple',
        date: localStamp(12, 17),
        subject: 'Nos idées cadeaux de dernière minute',
      },
      { from: 'Cinéma Exemple', date: localStamp(12, 15), subject: 'Le programme de la semaine' },
    ],
    ...more,
  };
}

/** `count` mails to tidy, the first one's subject « Mail 1 ». */
export function listedMails(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    from: `Expéditeur ${String(i + 1)}`,
    date: localStamp(12, 10),
    subject: `Mail ${String(i + 1)}`,
  }));
}

/** The server's title of a card. */
function titleOf(card: MailCard): string {
  switch (card.kind) {
    case 'draft':
      return 'Nouveau brouillon dans Gmail';
    case 'send':
      return card.thread === undefined ? 'Envoyer un mail' : 'Répondre à un mail';
    case 'organize': {
      const n = card.mails.length;
      const mails = `${String(n)} ${n === 1 ? 'mail' : 'mails'}`;
      switch (card.action) {
        case 'archive':
          return `Archiver ${mails}`;
        case 'read':
          return `Marquer ${mails} comme ${n === 1 ? 'lu' : 'lus'}`;
        case 'trash':
          return `Mettre ${mails} à la corbeille`;
        case 'label':
          return card.label?.create === true
            ? `Créer le libellé « ${card.label.name} » et l’ajouter à ${mails}`
            : `Ajouter le libellé « ${card.label?.name ?? ''} » à ${mails}`;
      }
    }
  }
}

/** An action of Gmail waiting for the owner, its card `card`. */
export function mailAction(card: MailCard, more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: TOOLS[card.kind],
    state: 'pending',
    proposal: {
      title: titleOf(card),
      detail: 'Le détail complet, pour une appli plus ancienne.',
      mail: card,
    },
    args: {},
    ...more,
  };
}
