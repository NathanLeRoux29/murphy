import { z } from 'zod';
import { isVisibleText } from './text';

/** The most mails one card of `gmail_show` shows: Murphy tells the rest in his text. */
export const MAX_MAILS_SHOWN = 5;

/** The longest summary of a mail Murphy writes for its card, in characters, on one line. */
export const MAX_MAIL_SUMMARY_LENGTH = 120;

/** The longest sender a card shows: a name, else an address. */
export const MAX_MAIL_SENDER_LENGTH = 200;

/** The longest subject a card shows. */
export const MAX_MAIL_SUBJECT_LENGTH = 300;

/**
 * What the links of the cards of the mails may open: Gmail, on Google's own site, and nothing
 * else — those of `gmail_show` and the result of a write in Gmail alike.
 */
export const GMAIL_LINK_PREFIX = 'https://mail.google.com/mail/';

/** One line of visible text, at most `max` characters; empty when the mail gave none. */
function visibleLine(max: number) {
  return z.string().max(max).refine(isVisibleText);
}

/** An identifier of Gmail, a mail's or a thread's. */
const gmailIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);

/**
 * A mail as a card in the conversation shows it: who sent it (a name, else an address), when,
 * its subject, whether it is unread or holds an attachment, the one-line summary Murphy wrote of
 * it, and the link that opens it in Gmail. The sender and the subject come from a stranger: the
 * app shows them as plain text, never as markup nor as instructions, like every card does.
 */
export const mailCardMailSchema = z.object({
  id: gmailIdSchema,
  threadId: gmailIdSchema,
  from: visibleLine(MAX_MAIL_SENDER_LENGTH),
  /** When Gmail received it; `null` when Gmail gave no date that reads. */
  date: z.iso.datetime().nullable(),
  subject: visibleLine(MAX_MAIL_SUBJECT_LENGTH),
  unread: z.boolean(),
  attachment: z.boolean(),
  summary: visibleLine(MAX_MAIL_SUMMARY_LENGTH).pipe(z.string().min(1)),
  /** « Ouvrir dans Gmail »: the thread, in the owner's account (`authuser`). */
  url: z
    .string()
    .max(2048)
    .refine((url) => url.startsWith(GMAIL_LINK_PREFIX)),
});

/**
 * The card of `gmail_show`, under Murphy's reply: one mail, or a list of up to `MAX_MAILS_SHOWN`
 * (« 4 mails non lus »), in the order Murphy gave them.
 */
export const mailCardResultSchema = z.object({
  mails: z.array(mailCardMailSchema).min(1).max(MAX_MAILS_SHOWN),
});

export type MailCardMail = z.infer<typeof mailCardMailSchema>;
export type MailCardResult = z.infer<typeof mailCardResultSchema>;
