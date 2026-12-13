import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from './client.js';

describe('the cards of the training written', () => {
  let db: Db;
  let conversationId: string;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
    conversationId = db.conversations.create().id;
  });
  afterEach(() => {
    db.close();
  });

  /** An action proposed in a reply of Murphy. */
  function proposed(): string {
    const reply = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'complete',
    });
    return db.actions.propose({
      messageId: reply.id,
      tool: 'training_log',
      args: {},
      proposal: { title: 'Enregistrer la séance', detail: 'Séance de jeudi' },
    }).id;
  }

  it('knows the actions whose write is done, one by one', () => {
    const first = proposed();
    const second = proposed();
    expect(db.training.cardWritten(first)).toBe(false);
    db.training.markCardWritten(first);
    expect(db.training.cardWritten(first)).toBe(true);
    expect(db.training.cardWritten(second)).toBe(false);
  });

  it('forgets the mark with its action, gone with its conversation', () => {
    const action = proposed();
    db.training.markCardWritten(action);
    db.conversations.remove(conversationId);
    expect(db.training.cardWritten(action)).toBe(false);
  });
});
