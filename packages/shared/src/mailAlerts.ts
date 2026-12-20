import { z } from 'zod';
import { MAX_MAIL_SUMMARY_LENGTH } from './mailResults';
import { isVisibleText } from './text';

/**
 * The settings of Gmail (`GET`/`PUT /gmail/settings`): the switch « Notifications des mails
 * importants ». Off, the server reads no mail on its own; Murphy still reads them when asked.
 */
export const gmailSettingsSchema = z.object({ alerts: z.boolean() });
export type GmailSettings = z.infer<typeof gmailSettingsSchema>;

/** The settings when none are stored, or they cannot be read: the alerts off. */
export const DEFAULT_GMAIL_SETTINGS: GmailSettings = { alerts: false };

/** The longest sender an alert gives: the name, else the address, cut. */
export const MAX_ALERT_SENDER_LENGTH = 100;

/** The longest subject an alert gives, cut. */
export const MAX_ALERT_SUBJECT_LENGTH = 200;

/** One line of visible text, at most `max` characters: what a notification shows as is. */
function visibleLine(max: number) {
  return z.string().max(max).refine(isVisibleText);
}

/**
 * The request of the phone that takes the alerts not delivered yet (`POST /mail/alerts/claim`):
 * a uuid it drew and kept before the call. The same `claimId` gives back the same batch: a request
 * repeated after a cut loses nothing and doubles nothing.
 */
export const mailAlertsClaimRequestSchema = z.strictObject({ claimId: z.uuid() });
export type MailAlertsClaimRequest = z.infer<typeof mailAlertsClaimRequestSchema>;

/**
 * An important mail, as its notification shows it: who sent it, its subject, the one-line
 * summary Murphy wrote of it, and when Gmail received it. The sender and the subject come from a
 * stranger, the summary from the model: the app shows them as plain text, never as markup.
 */
export const mailAlertSchema = z.object({
  sender: visibleLine(MAX_ALERT_SENDER_LENGTH),
  subject: visibleLine(MAX_ALERT_SUBJECT_LENGTH),
  summary: visibleLine(MAX_MAIL_SUMMARY_LENGTH),
  receivedAt: z.iso.datetime(),
});
export type MailAlert = z.infer<typeof mailAlertSchema>;

/**
 * What a claim gives: the batch of every alert not delivered yet, in the order Murphy judged them
 * (one notification for the whole batch, its id the notification's), or `null` when there is
 * none; and `accessExpired`, `true` once per expiry of the Google access while the switch is on,
 * for the one notification « Murphy n'a plus accès à Gmail ».
 */
export const mailAlertsClaimResponseSchema = z.object({
  batch: z
    .object({
      id: z.uuid(),
      alerts: z.array(mailAlertSchema).min(1),
    })
    .nullable(),
  accessExpired: z.boolean(),
});
export type MailAlertsClaimResponse = z.infer<typeof mailAlertsClaimResponseSchema>;

/**
 * The conversation of a batch (`POST /mail/alerts/batches/:id/conversation`), created or found
 * again, and whether Murphy's turn is written: the app then opens it without launching a turn
 * (`POST /conversations/:id/mail-turn`).
 */
export const mailBatchConversationResponseSchema = z.object({
  conversationId: z.uuid(),
  written: z.boolean(),
});
export type MailBatchConversationResponse = z.infer<typeof mailBatchConversationResponseSchema>;
