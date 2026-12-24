import { MAX_MAILS_SHOWN } from '@murphy/shared';
import { describe, expect, it } from 'vitest';

import type { ImportantMail } from '../db/mailAlerts.js';
import { mailTurnPrompt } from './mailTurn.js';

function important(messageId: string): ImportantMail {
  return {
    messageId,
    threadId: `t-${messageId}`,
    sender: 'Banque Exemple',
    subject: `Objet ${messageId}`,
    summary: `Résumé ${messageId}`,
    reason: 'tu veux toujours être prévenu pour la banque',
    receivedAt: 0,
  };
}

const batch = (count: number) =>
  Array.from({ length: count }, (_, index) => important(`m${String(index + 1)}`));

describe('mailTurnPrompt', () => {
  it('shows every mail of a batch of 5 at most with gmail_show, as before', () => {
    expect(mailTurnPrompt(batch(MAX_MAILS_SHOWN))).toContain(
      'Termine par gmail_show avec ces mails, chacun avec le résumé noté plus bas.',
    );
  });

  it('shows only the first 5 of a bigger batch, made before the cap, and has the rest told (#519)', () => {
    const prompt = mailTurnPrompt(batch(MAX_MAILS_SHOWN + 1));
    expect(prompt).toContain(
      'Termine par gmail_show avec les 5 premiers de ces mails (m1, m2, m3, m4, m5), chacun avec le résumé noté plus bas ; résume les autres dans ton texte.',
    );
    expect(prompt).toContain('dans cet ordre : m1, m2, m3, m4, m5, m6.');
  });
});
