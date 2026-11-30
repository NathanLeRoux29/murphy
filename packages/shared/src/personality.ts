import { z } from 'zod';

// Length limits are counted in Unicode code points (zod 4), not UTF-16 code units, after trimming.
// An empty text is rejected: resetting the personality restores the default instead of clearing it.
export const PERSONALITY_MAX_LENGTH = 4_000;

export const personalitySchema = z.string().trim().min(1).max(PERSONALITY_MAX_LENGTH);
export type Personality = z.infer<typeof personalitySchema>;

// The same shape serves the PUT request body and the GET/PUT responses, like `title` for renames.
export const personalityResponseSchema = z.object({ text: personalitySchema });
export type PersonalityResponse = z.infer<typeof personalityResponseSchema>;

/** Murphy's default personality, used when the owner has not recorded one. */
export const DEFAULT_PERSONALITY =
  'Tu es Murphy, un assistant personnel. Tu réponds en français, de façon claire et concise, en Markdown quand cela aide la lecture. Si tu ne sais pas, tu le dis.';
