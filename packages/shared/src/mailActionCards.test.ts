import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { actionProposalSchema, actionSchema } from './actions';
import {
  MAX_MAIL_BODY_LENGTH,
  MAX_MAIL_CARD_MAILS,
  MAX_MAIL_CARD_RECIPIENTS,
  mailCardSchema,
  mailOrganizeActionSchema,
} from './mailActionCards';

const CLAIRE = { name: 'Claire', address: 'claire@exemple.test' };
const MENUISERIE = { name: 'Menuiserie Exemple', address: 'devis@menuiserie.exemple.test' };

/** A reply in a thread, ready to go. */
const send = {
  kind: 'send',
  to: [MENUISERIE],
  cc: [],
  subject: 'Re: Devis cuisine – réf. 2026-118',
  body: 'Bonjour,\nJ’accepte votre devis.\nBien cordialement',
  thread: { subject: 'Devis cuisine – réf. 2026-118', count: 2 },
};

/** Three newsletters to archive. */
const organize = {
  kind: 'organize',
  action: 'archive',
  mails: [
    { from: 'Rando Exemple', date: '2026-12-19T10:00:00.000Z', subject: 'Les sorties de janvier' },
    { from: 'lettre@exemple.test', subject: '' },
  ],
};

describe('mailCardSchema', () => {
  it('takes a mail to send, a reply in its thread, and a new mail without a thread', () => {
    expect(mailCardSchema.parse(send)).toEqual(send);
    const fresh = { ...send, thread: undefined, cc: [CLAIRE] };
    expect(mailCardSchema.parse(fresh)).toEqual(fresh);
  });

  it('takes a draft as it takes a mail to send', () => {
    expect(mailCardSchema.parse({ ...send, kind: 'draft' })).toEqual({ ...send, kind: 'draft' });
  });

  it('takes a person without a name: the address alone', () => {
    const card = { ...send, to: [{ address: 'contact@syndic.exemple.test' }] };
    expect(mailCardSchema.parse(card)).toEqual(card);
  });

  it('takes the whole text of a mail, and no more', () => {
    const body = 'a'.repeat(MAX_MAIL_BODY_LENGTH);
    expect(mailCardSchema.parse({ ...send, body })).toEqual({ ...send, body });
    expect(() => mailCardSchema.parse({ ...send, body: `${body}a` })).toThrow(ZodError);
  });

  it.each([
    ['no recipient', { to: [] }],
    [
      'too many recipients',
      { to: Array.from({ length: MAX_MAIL_CARD_RECIPIENTS + 1 }, () => CLAIRE) },
    ],
    [
      'too many people in copy',
      { cc: Array.from({ length: MAX_MAIL_CARD_RECIPIENTS + 1 }, () => CLAIRE) },
    ],
    ['an address without its at sign', { to: [{ address: 'claire' }] }],
    ['an empty text', { body: ' ' }],
    ['a thread of no mail', { thread: { subject: 'Devis', count: 0 } }],
    ['an unknown kind', { kind: 'forward' }],
    ['a name that hides characters', { to: [{ name: 'Clai\u200bre', address: 'c@exemple.test' }] }],
    ['a thread whose subject hides characters', { thread: { subject: 'Devis\u202e', count: 2 } }],
  ])('refuses a mail with %s', (_name, fields) => {
    expect(() => mailCardSchema.parse({ ...send, ...fields })).toThrow(ZodError);
  });

  it('pins what a card of the tidying may do', () => {
    expect(mailOrganizeActionSchema.options).toEqual(['read', 'archive', 'label', 'trash']);
  });

  it('takes the mails a tidying acts on, a mail without a date or a subject among them', () => {
    expect(mailCardSchema.parse(organize)).toEqual(organize);
  });

  it('takes a label with the tidying that adds it, created or not', () => {
    const label = { ...organize, action: 'label', label: { name: 'Maison', create: true } };
    expect(mailCardSchema.parse(label)).toEqual(label);
  });

  it.each([
    ['a label without its name', { action: 'label' }],
    ['a name of label on another tidying', { label: { name: 'Maison', create: false } }],
    ['no mail', { mails: [] }],
    [
      'too many mails',
      { mails: Array.from({ length: MAX_MAIL_CARD_MAILS + 1 }, () => organize.mails[1]) },
    ],
    ['an unknown tidying', { action: 'delete' }],
    ['a mail without a sender', { mails: [{ from: ' ', subject: 'Objet' }] }],
    ['a sender that hides characters', { mails: [{ from: 'Banque\u200b', subject: 'Objet' }] }],
    ['a subject that hides characters', { mails: [{ from: 'Banque', subject: 'Ob\u2028jet' }] }],
  ])('refuses a tidying with %s', (_name, fields) => {
    expect(() => mailCardSchema.parse({ ...organize, ...fields })).toThrow(ZodError);
  });
});

describe('the card of an action, with its mail', () => {
  const proposal = { title: 'Envoyer un mail', detail: 'À : Claire <claire@exemple.test>' };
  const pending = {
    id: '00000000-0000-4000-8000-000000000001',
    tool: 'gmail_send',
    state: 'pending',
    proposal: { ...proposal, mail: send },
    args: {},
  };

  it('takes the card of a mail beside the detail', () => {
    expect(actionProposalSchema.parse({ ...proposal, mail: send })).toEqual({
      ...proposal,
      mail: send,
    });
  });

  it('reads a damaged card of a mail as none, the detail standing alone', () => {
    const damaged = { ...pending, proposal: { ...proposal, mail: { kind: 'forward' } } };
    expect(actionSchema.parse(damaged)).toEqual({ ...pending, proposal });
  });

  it('takes a sending Gmail refused, with why, and no other reason', () => {
    const refused = { ...pending, state: 'failed', failure: 'refused', refusal: 'sending_limit' };
    expect(actionSchema.parse(refused)).toEqual(refused);
    // Why Gmail refused, unknown or damaged: none, the action readable all the same.
    expect(actionSchema.parse({ ...refused, refusal: 'spam' })).toEqual({
      ...pending,
      state: 'failed',
      failure: 'refused',
    });
  });
});
