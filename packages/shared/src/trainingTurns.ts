import { z } from 'zod';
import { MAX_TRAINING_PAINS, MAX_TRAINING_PROGRAM_WEEKS } from './training';

/**
 * Why the app launches a turn of Murphy without any message of the owner (#333): the review of
 * the week, the session just noted (`sessionId`), the week a card just validated (`actionId`,
 * in the conversation of the card: its sessions go to the agenda, #337), or the notification of
 * the morning after a session for its pains (#528): touched, or answered « Moins bien »
 * (`answer`). The server writes the instruction itself; the app never sends any text.
 */
export const trainingTurnRequestSchema = z.discriminatedUnion('reason', [
  z.strictObject({ reason: z.literal('week-review') }),
  z.strictObject({ reason: z.literal('session-done'), sessionId: z.uuid() }),
  z.strictObject({ reason: z.literal('week-validated'), actionId: z.uuid() }),
  z.strictObject({
    reason: z.literal('pains-morning'),
    sessionId: z.uuid(),
    painIds: z.array(z.uuid()).min(1).max(MAX_TRAINING_PAINS),
    answer: z.literal('worse').optional(),
  }),
]);

/**
 * The message the app sends for the owner, from the program of the training page, so that Murphy
 * describes the phases of a program created before their sentences (« Faire décrire les phases
 * par Murphy », #472): Murphy answers with the card « Compléter le programme » (#471).
 */
export const TRAINING_DESCRIBE_PHASES_MESSAGE =
  'Décris les phases de mon programme d’entraînement.';

/**
 * The conversation of the turn, created or found again: « Entraînement · semaine N » for the
 * review, the session's own « Séance du jeudi 17 décembre » after it (#449) and for its pains the
 * morning after (#528); the week it is in.
 */
export const trainingTurnConversationResponseSchema = z.object({
  conversationId: z.uuid(),
  weekNumber: z.int().min(1).max(MAX_TRAINING_PROGRAM_WEEKS),
});

export type TrainingTurnRequest = z.infer<typeof trainingTurnRequestSchema>;
export type TrainingTurnConversationResponse = z.infer<
  typeof trainingTurnConversationResponseSchema
>;
