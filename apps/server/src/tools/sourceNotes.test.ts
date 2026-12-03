import { MAX_SOURCES } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import { ANSWER_WITH_WHAT_WAS_FOUND, sourcesFull } from './sourceNotes.js';

describe('the notes of the tools that number sources', () => {
  it('tells the model to answer with what it has', () => {
    expect(ANSWER_WITH_WHAT_WAS_FOUND).toBe('Answer with what was already found.');
  });

  it('says the reply has all its sources, and how many of what were left out', () => {
    expect(sourcesFull(3, 'Results')).toBe(
      `This reply has all its ${String(MAX_SOURCES)} sources. Results left out: 3.`,
    );
    expect(sourcesFull(1, 'Excerpts')).toBe(
      `This reply has all its ${String(MAX_SOURCES)} sources. Excerpts left out: 1.`,
    );
  });
});
