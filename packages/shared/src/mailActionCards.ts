import { z } from 'zod';
import { isVisibleText } from './text';

/*
 * The cards of Murphy's writes in the owner's Gmail: the part of an action's card
 * (`actionProposalSchema`, under `mail`) that says what will be written — a draft, a mail sent,
 * mails tidied — in the form of the maquette. The server builds it from the arguments the action
 * runs with: what it shows is exactly what confirming does. The detail of the card stays complete
 * for an app that does not know it. Names, addresses, subjects and texts come from the owner's
 * mails or from the model: plain text, never markup nor instructions, and never a hidden
 * character (`isVisibleText`), like the cards of `gmail_show`: the server cleans what it reads.
 */

/** The longest text of a mail Murphy writes, in characters. */
export const MAX_MAIL_BODY_LENGTH = 8_000;

/**
 * The longest subject a card shows, in characters: the longest line of a mail (RFC 5322). The
 * model writes shorter ones; a reply takes the subject of the mail it answers, « Re: » before.
 */
export const MAX_OUTGOING_SUBJECT_LENGTH = 998;

/** The most people a card names in `to`, and in `cc`: a reply to all of a long thread included. */
export const MAX_MAIL_CARD_RECIPIENTS = 50;

/** The most mails one card of the tidying acts on. */
export const MAX_MAIL_CARD_MAILS = 50;

/** The longest name of a label, in characters. */
export const MAX_MAIL_LABEL_LENGTH = 100;

/** The longest name of a person, or sender of a mail listed, the card shows. */
const MAX_MAIL_NAME_LENGTH = 200;

/** The longest address taken (RFC 5321). */
const MAX_MAIL_ADDRESS_LENGTH = 254;

/** A person of a mail: an address, and the name shown with it when there is one. */
export const mailPersonSchema = z.object({
  name: z.string().trim().min(1).max(MAX_MAIL_NAME_LENGTH).refine(isVisibleText).optional(),
  address: z
    .string()
    .trim()
    .min(3)
    .max(MAX_MAIL_ADDRESS_LENGTH)
    .refine((address) => /^[^@\s]+@[^@\s]+$/.test(address), { error: 'Not an address.' }),
});

/** The thread a reply goes into: its subject, and how many mails it holds before the reply. */
const mailThreadSchema = z.object({
  subject: z.string().max(MAX_OUTGOING_SUBJECT_LENGTH).refine(isVisibleText),
  count: z.int().min(1),
});

/** A mail Murphy writes: who it goes to, its subject and its whole text, and its thread. */
const outgoingFields = {
  to: z.array(mailPersonSchema).min(1).max(MAX_MAIL_CARD_RECIPIENTS),
  cc: z.array(mailPersonSchema).max(MAX_MAIL_CARD_RECIPIENTS),
  subject: z.string().max(MAX_OUTGOING_SUBJECT_LENGTH),
  body: z.string().trim().min(1).max(MAX_MAIL_BODY_LENGTH),
  thread: mailThreadSchema.optional(),
};

/**
 * What a card of the tidying does to its mails: `read` marks them as read, `archive` takes them
 * out of the inbox, `label` adds a label, `trash` puts them in the trash — never deleted for good.
 */
export const mailOrganizeActionSchema = z.enum(['read', 'archive', 'label', 'trash']);

/** A mail a card of the tidying lists: who sent it, when Gmail received it (ISO), its subject. */
const listedMailSchema = z.object({
  from: z.string().trim().min(1).max(MAX_MAIL_NAME_LENGTH).refine(isVisibleText),
  date: z.iso.datetime().optional(),
  subject: z.string().max(MAX_OUTGOING_SUBJECT_LENGTH).refine(isVisibleText),
});

/**
 * The card of a write in Gmail, by `kind`:
 * - `draft`: a draft kept in Gmail, nothing sent;
 * - `send`: a mail sent at once, a reply in its thread when `thread` is there;
 * - `organize`: mails tidied by one `action`; `label`, for the action `label` alone, says whether
 *   the label is created first (`create`, unknown when the card was built). The app shows the
 *   first five mails, then « et N autres ».
 */
export const mailCardSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('draft'), ...outgoingFields }),
  z.object({ kind: z.literal('send'), ...outgoingFields }),
  z
    .object({
      kind: z.literal('organize'),
      action: mailOrganizeActionSchema,
      label: z
        .object({
          name: z.string().trim().min(1).max(MAX_MAIL_LABEL_LENGTH),
          create: z.boolean(),
        })
        .optional(),
      mails: z.array(listedMailSchema).min(1).max(MAX_MAIL_CARD_MAILS),
    })
    .refine(({ action, label }) => (action === 'label') === (label !== undefined), {
      error: 'A label goes with the action label, and with it alone.',
    }),
]);

export type MailPerson = z.infer<typeof mailPersonSchema>;
export type MailOrganizeAction = z.infer<typeof mailOrganizeActionSchema>;
export type MailCard = z.infer<typeof mailCardSchema>;
