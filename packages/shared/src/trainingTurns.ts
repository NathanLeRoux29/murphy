import { z } from 'zod';
import { MAX_TRAINING_PROGRAM_WEEKS } from './training';

/**
 * Why the app launches a turn of Murphy without any message of the owner (#333): the review of
 * the week, the session just noted (`sessionId`), or the week a card just validated (`actionId`,
 * in the conversation of the card: its sessions go to the agenda, #337). The server writes the
 * instruction itself; the app never sends any text.
 */
export const trainingTurnRequestSchema = z.discriminatedUnion('reason', [
  z.strictObject({ reason: z.literal('week-review') }),
  z.strictObject({ reason: z.literal('session-done'), sessionId: z.uuid() }),
  z.strictObject({ reason: z.literal('week-validated'), actionId: z.uuid() }),
]);

/** The conversation « Entraînement · semaine N » of the turn, created or found again. */
export const trainingTurnConversationResponseSchema = z.object({
  conversationId: z.uuid(),
  weekNumber: z.int().min(1).max(MAX_TRAINING_PROGRAM_WEEKS),
});

export type TrainingTurnRequest = z.infer<typeof trainingTurnRequestSchema>;
export type TrainingTurnConversationResponse = z.infer<
  typeof trainingTurnConversationResponseSchema
>;
