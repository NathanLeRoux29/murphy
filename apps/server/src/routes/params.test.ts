import { describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { parseActionId, parseId, requireConversation } from './params.js';
import { fileURLToPath } from 'node:url';

const ID = '00000000-0000-4000-8000-000000000001';

describe('parseId', () => {
  it('returns a valid id', () => {
    expect(parseId({ id: ID })).toBe(ID);
  });

  it.each([undefined, 3, '', 'nope', `{${ID}}`, ID.replaceAll('-', ''), `urn:uuid:${ID}`])(
    'refuses %s with the French 400',
    (id) => {
      expect(() => parseId({ id })).toThrow(
        expect.objectContaining({
          statusCode: 400,
          code: 'invalid_request',
          message: 'Identifiant de conversation invalide.',
        }) as Error,
      );
    },
  );
});

describe('parseActionId', () => {
  it('returns a valid action id, whatever the conversation id', () => {
    expect(parseActionId({ id: 'nope', actionId: ID })).toBe(ID);
  });

  it.each([undefined, 3, '', 'nope', `{${ID}}`, ID.replaceAll('-', '')])(
    'refuses %s with the French 400',
    (actionId) => {
      expect(() => parseActionId({ id: ID, actionId })).toThrow(
        expect.objectContaining({
          statusCode: 400,
          code: 'invalid_request',
          message: "Identifiant d'action invalide.",
        }) as Error,
      );
    },
  );
});

describe('requireConversation', () => {
  const db = createDb(':memory:', {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  });

  it('returns the conversation, or throws the French 404', () => {
    const conversation = db.conversations.create();
    expect(requireConversation(db, conversation.id)).toEqual(conversation);
    expect(() => requireConversation(db, ID)).toThrow(
      expect.objectContaining({
        statusCode: 404,
        code: 'not_found',
        message: 'Conversation introuvable.',
      }) as Error,
    );
    db.close();
  });
});
