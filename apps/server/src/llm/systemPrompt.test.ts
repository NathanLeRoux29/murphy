import { expect, it } from 'vitest';
import { SYSTEM_PROMPT } from './systemPrompt.js';

it("fixes Murphy's identity and language", () => {
  expect(SYSTEM_PROMPT).toBe(
    'Tu es Murphy, un assistant personnel. Tu réponds en français, de façon claire et concise, en Markdown quand cela aide la lecture. Si tu ne sais pas, tu le dis.',
  );
});
