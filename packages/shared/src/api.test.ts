import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  MAX_MESSAGE_LENGTH,
  MAX_TITLE_LENGTH,
  apiErrorSchema,
  conversationSchema,
  createMessageRequestSchema,
  messageRoleSchema,
  messageSchema,
  messageStatusSchema,
  renameConversationRequestSchema,
} from './api';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const DATE = '2026-11-28T10:00:00.000Z';

describe('conversationSchema', () => {
  const conversation = { id: ID, title: 'Idées', createdAt: DATE, updatedAt: DATE };

  it('accepts a valid conversation', () => {
    expect(conversationSchema.parse(conversation)).toEqual(conversation);
  });

  it('accepts a null title', () => {
    expect(conversationSchema.parse({ ...conversation, title: null }).title).toBeNull();
  });

  it('rejects an id that is not a uuid', () => {
    expect(() => conversationSchema.parse({ ...conversation, id: '42' })).toThrow(ZodError);
  });

  it('rejects a date that is not ISO', () => {
    expect(() => conversationSchema.parse({ ...conversation, createdAt: 'hier' })).toThrow(
      ZodError,
    );
  });
});

describe('messageSchema', () => {
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'user',
    content: 'Salut',
    status: 'complete',
    createdAt: DATE,
  };

  it('accepts a valid message', () => {
    expect(messageSchema.parse(message)).toEqual(message);
  });

  it('rejects an unknown role', () => {
    expect(() => messageRoleSchema.parse('system')).toThrow(ZodError);
    expect(() => messageSchema.parse({ ...message, role: 'system' })).toThrow(ZodError);
  });

  it('rejects an unknown status', () => {
    expect(() => messageStatusSchema.parse('pending')).toThrow(ZodError);
    expect(() => messageSchema.parse({ ...message, status: 'pending' })).toThrow(ZodError);
  });
});

describe.each([
  ['createMessageRequestSchema', createMessageRequestSchema, 'content', MAX_MESSAGE_LENGTH],
  ['renameConversationRequestSchema', renameConversationRequestSchema, 'title', MAX_TITLE_LENGTH],
] as const)('%s', (_name, schema, field, max) => {
  it('trims surrounding whitespace', () => {
    expect(schema.parse({ [field]: '  bonjour \n' })).toEqual({ [field]: 'bonjour' });
  });

  it('rejects an empty value', () => {
    expect(() => schema.parse({ [field]: '' })).toThrow(ZodError);
  });

  it('rejects a whitespace-only value', () => {
    expect(() => schema.parse({ [field]: ' \n\t ' })).toThrow(ZodError);
  });

  it('accepts the maximum length', () => {
    expect(schema.parse({ [field]: 'a'.repeat(max) })).toEqual({ [field]: 'a'.repeat(max) });
  });

  it('rejects one character above the maximum length', () => {
    expect(() => schema.parse({ [field]: 'a'.repeat(max + 1) })).toThrow(ZodError);
  });
});

describe('apiErrorSchema', () => {
  it('accepts a known code', () => {
    const body = { error: { code: 'not_found', message: 'Introuvable.' } };
    expect(apiErrorSchema.parse(body)).toEqual(body);
  });

  it('rejects an unknown code', () => {
    expect(() => apiErrorSchema.parse({ error: { code: 'boom', message: 'x' } })).toThrow(ZodError);
  });
});
