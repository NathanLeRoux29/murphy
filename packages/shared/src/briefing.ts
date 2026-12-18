import { z } from 'zod';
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
