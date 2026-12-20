import { z } from 'zod';
import { calendarDaySchema } from './days';
import { timeOfDaySchema } from './reminders';

/**
 * The settings of the morning briefing: whether the phone programs its daily notification, and
 * at what hour of the day (`HH:mm`, the phone's own time). The same shape serves the PUT request
 * body and the GET/PUT responses of `/briefing/settings`.
 */
export const briefingSettingsSchema = z.object({
  enabled: z.boolean(),
  time: timeOfDaySchema,
});
export type BriefingSettings = z.infer<typeof briefingSettingsSchema>;

/** The settings by default, when none are stored or they cannot be read: on, at 07:30. */
export const DEFAULT_BRIEFING_SETTINGS: BriefingSettings = { enabled: true, time: '07:30' };

/**
 * The day of the briefing the app opens (`POST /briefing/conversation`): the local day of the
 * phone, `YYYY-MM-DD`, as for the greetings. The server writes the instruction of the turn
 * itself, from this day alone: the app never sends any text.
 */
export const briefingTurnRequestSchema = z.strictObject({ date: calendarDaySchema });
export type BriefingTurnRequest = z.infer<typeof briefingTurnRequestSchema>;

/**
 * The conversation « Briefing du vendredi 18 décembre » of the day, created or found again, and
 * whether its briefing is already written: the app then opens it without launching a turn.
 */
export const briefingConversationResponseSchema = z.object({
  conversationId: z.uuid(),
  written: z.boolean(),
});
export type BriefingConversationResponse = z.infer<typeof briefingConversationResponseSchema>;
