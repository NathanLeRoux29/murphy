import { describe, expect, it } from 'vitest';
import {
  GREETING_INSTRUCTIONS,
  GREETING_MARKER,
  GREETING_REVIEW_INSTRUCTIONS,
} from './instructions.js';

describe('greeting instructions', () => {
  it('asks for the first name of the owner, taken from the card, and forbids inventing one', () => {
    expect(GREETING_INSTRUCTIONS).toContain(
      'deux des trois phrases de chaque moment s’adressent à lui par ce prénom',
    );
    expect(GREETING_INSTRUCTIONS).toContain('aucune phrase n’en invente un');
  });

  it('asks for a warm tone, with examples, and forbids the ironic or cold turns', () => {
    expect(GREETING_INSTRUCTIONS).toContain('ami attentionné');
    expect(GREETING_INSTRUCTIONS).toContain('Exemples du ton voulu :');
    expect(GREETING_INSTRUCTIONS).toContain('Jamais d’ironie');
    expect(GREETING_INSTRUCTIONS).toContain('Encore toi');
  });

  it('stays in French, and carries the marker that tells the greeting requests apart', () => {
    expect(GREETING_INSTRUCTIONS).toContain('Réponds en français');
    expect(GREETING_INSTRUCTIONS).toContain(GREETING_MARKER);
  });

  it('lets the review correct the spelling and the tone of the phrases alone', () => {
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('Réponds en français');
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('orthographe');
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('ironique ou froide');
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('Garde le sens');
    // La relecture ne voit que les phrases : ni la carte, ni ce qu'elle demande d'en tirer.
    expect(GREETING_REVIEW_INSTRUCTIONS).not.toContain('faits du propriétaire');
    expect(GREETING_REVIEW_INSTRUCTIONS).not.toContain('fiche');
    expect(GREETING_REVIEW_INSTRUCTIONS).not.toContain('untrustedText');
  });

  it('keeps the review in the same format, and carries the marker too', () => {
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('{"greetings":[{"period":"morning"');
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain('ni phrase en plus, ni phrase en moins');
    expect(GREETING_REVIEW_INSTRUCTIONS).toContain(GREETING_MARKER);
  });
});
