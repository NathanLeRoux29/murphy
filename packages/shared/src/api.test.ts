import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  MAX_MESSAGE_LENGTH,
  actionStateSchema,
  activityStateSchema,
  decideActionRequestSchema,
  messageActivitySchema,
  MAX_TITLE_LENGTH,
  apiErrorCodeSchema,
  apiErrorSchema,
  conversationListResponseSchema,
  conversationSchema,
  createMessageRequestSchema,
  healthResponseSchema,
  messageListResponseSchema,
  messageRoleSchema,
  messageSchema,
  messageStatusSchema,
  renameConversationRequestSchema,
} from './api';
import { MAX_DISPLAY_TEXT_LENGTH } from './streamEvents';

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

  it('accepts the output of Date.toISOString()', () => {
    const now = new Date().toISOString();
    expect(conversationSchema.parse({ ...conversation, createdAt: now }).createdAt).toBe(now);
  });

  it('rejects a datetime with a UTC offset', () => {
    expect(() =>
      conversationSchema.parse({ ...conversation, createdAt: '2026-01-01T10:00:00+01:00' }),
    ).toThrow(ZodError);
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

  it('rejects a conversationId that is not a uuid', () => {
    expect(() => messageSchema.parse({ ...message, conversationId: '42' })).toThrow(ZodError);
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

describe('message activity', () => {
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'assistant',
    content: 'Il fait doux.',
    status: 'complete',
    createdAt: DATE,
  };
  const activity = [
    { label: 'a regardé la météo à Villefictive', state: 'done' },
    { label: "regarde la date et l'heure", state: 'running' },
    { label: 'regarde la météo à Villebidon', state: 'cancelled' },
  ];

  it('accepts a message without activity, as before', () => {
    expect(messageSchema.parse(message)).not.toHaveProperty('activity');
  });

  it('accepts the tool activity of a message, in order', () => {
    expect(messageSchema.parse({ ...message, activity })).toEqual({ ...message, activity });
  });

  it('pins the states of a tool bubble', () => {
    expect(activityStateSchema.options).toEqual(['running', 'done', 'cancelled']);
  });

  it('rejects an unknown state', () => {
    expect(() => messageActivitySchema.parse([{ label: 'a', state: 'failed' }])).toThrow(ZodError);
  });

  it('bounds a label like the tool events: 1 to 200 characters once trimmed', () => {
    const entry = (label: string) => [{ label, state: 'done' }];
    expect(MAX_DISPLAY_TEXT_LENGTH).toBe(200);
    expect(messageActivitySchema.parse(entry('  a  '))).toEqual(entry('a'));
    expect(() => messageActivitySchema.parse(entry(' \n '))).toThrow(ZodError);
    expect(messageActivitySchema.parse(entry('😀'.repeat(200)))).toEqual(entry('😀'.repeat(200)));
    expect(() => messageActivitySchema.parse(entry('a'.repeat(201)))).toThrow(ZodError);
  });

  it('rejects a message whose activity is malformed', () => {
    expect(() => messageSchema.parse({ ...message, activity: [{ label: 'a' }] })).toThrow(ZodError);
    expect(() => messageSchema.parse({ ...message, activity: null })).toThrow(ZodError);
  });

  describe('a proposed action', () => {
    const action = {
      kind: 'action',
      actionId: ID,
      title: 'Noter un rendez-vous',
      detail: 'Mardi à 10 h, à Villefictive',
      state: 'pending',
    } as const;

    it('sits among the tool bubbles, in order', () => {
      const mixed = [activity[0], action, activity[1]];
      expect(messageSchema.parse({ ...message, activity: mixed })).toEqual({
        ...message,
        activity: mixed,
      });
    });

    it('parses a message list whose replies hold both kinds of entries', () => {
      const list = {
        messages: [
          { ...message, activity: [activity[0]] },
          { ...message, id: OTHER_ID, activity: [action, { label: 'a noté', state: 'done' }] },
        ],
      };
      expect(messageListResponseSchema.parse(list)).toEqual(list);
    });

    it('pins the states of an action card', () => {
      expect(actionStateSchema.options).toEqual(['pending', 'approved', 'refused', 'cancelled']);
      for (const state of actionStateSchema.options) {
        expect(messageActivitySchema.parse([{ ...action, state }])).toEqual([{ ...action, state }]);
      }
      expect(() => messageActivitySchema.parse([{ ...action, state: 'done' }])).toThrow(ZodError);
    });

    it('bounds the title and the detail like the action events, and needs a UUID', () => {
      expect(messageActivitySchema.parse([{ ...action, title: '  Noter  ' }])).toEqual([
        { ...action, title: 'Noter' },
      ]);
      for (const field of ['title', 'detail'] as const) {
        expect(() => messageActivitySchema.parse([{ ...action, [field]: ' ' }])).toThrow(ZodError);
        expect(() =>
          messageActivitySchema.parse([{ ...action, [field]: 'a'.repeat(201) }]),
        ).toThrow(ZodError);
      }
      expect(() => messageActivitySchema.parse([{ ...action, actionId: 'nope' }])).toThrow(
        ZodError,
      );
    });

    it('needs its kind: without it, it is no valid entry', () => {
      const withoutKind = { ...action, kind: undefined };
      expect(() => messageActivitySchema.parse([withoutKind])).toThrow(ZodError);
    });
  });
});

describe('decideActionRequestSchema', () => {
  it.each([true, false])('accepts approved: %s', (approved) => {
    expect(decideActionRequestSchema.parse({ approved })).toEqual({ approved });
  });

  it.each([{}, { approved: 'true' }, { approved: 1 }, { approved: null }, null, 'oui'])(
    'refuses %j',
    (body) => {
      expect(() => decideActionRequestSchema.parse(body)).toThrow(ZodError);
    },
  );
});

describe.each([
  ['createMessageRequestSchema', createMessageRequestSchema, 'content', MAX_MESSAGE_LENGTH],
  ['renameConversationRequestSchema', renameConversationRequestSchema, 'title', MAX_TITLE_LENGTH],
] as const)('%s', (_name, schema, field, max) => {
  it('trims surrounding whitespace', () => {
    expect(schema.parse({ [field]: '  bonjour \n' })).toEqual({ [field]: 'bonjour' });
  });

  it('trims before checking the maximum length', () => {
    expect(schema.parse({ [field]: '  ' + 'a'.repeat(max) + '\n' })).toEqual({
      [field]: 'a'.repeat(max),
    });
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

  it('counts Unicode code points, not UTF-16 code units', () => {
    expect(() => schema.parse({ [field]: '😀'.repeat(max) })).not.toThrow();
    expect(() => schema.parse({ [field]: '😀'.repeat(max + 1) })).toThrow(ZodError);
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

describe('response schemas', () => {
  const conversation = { id: ID, title: null, createdAt: DATE, updatedAt: DATE };
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'assistant',
    content: 'Salut',
    status: 'interrupted',
    createdAt: DATE,
  };

  it('accepts a health response', () => {
    expect(healthResponseSchema.parse({ status: 'ok', model: 'm' })).toEqual({
      status: 'ok',
      model: 'm',
    });
  });

  it('rejects a health response with another status or an empty model', () => {
    expect(() => healthResponseSchema.parse({ status: 'down', model: 'm' })).toThrow(ZodError);
    expect(() => healthResponseSchema.parse({ status: 'ok', model: '' })).toThrow(ZodError);
  });

  it('accepts a conversation list, empty or not', () => {
    expect(conversationListResponseSchema.parse({ conversations: [] })).toEqual({
      conversations: [],
    });
    expect(conversationListResponseSchema.parse({ conversations: [conversation] })).toEqual({
      conversations: [conversation],
    });
  });

  it('rejects a conversation list with an invalid item', () => {
    expect(() =>
      conversationListResponseSchema.parse({ conversations: [{ ...conversation, id: '42' }] }),
    ).toThrow(ZodError);
  });

  it('accepts a message list, empty or not', () => {
    expect(messageListResponseSchema.parse({ messages: [] })).toEqual({ messages: [] });
    expect(messageListResponseSchema.parse({ messages: [message] })).toEqual({
      messages: [message],
    });
  });

  it('rejects a message list with an invalid item', () => {
    expect(() =>
      messageListResponseSchema.parse({ messages: [{ ...message, role: 'system' }] }),
    ).toThrow(ZodError);
  });
});

describe('enums and limits', () => {
  it('pins the API error codes', () => {
    expect(apiErrorCodeSchema.options).toEqual([
      'invalid_request',
      'unauthorized',
      'not_found',
      'conflict',
      'rate_limited',
      'internal',
    ]);
  });

  it('pins the message statuses and roles', () => {
    expect(messageStatusSchema.options).toEqual(['complete', 'interrupted', 'error']);
    expect(messageRoleSchema.options).toEqual(['user', 'assistant']);
  });

  it('pins the length limits', () => {
    expect(MAX_MESSAGE_LENGTH).toBe(20000);
    expect(MAX_TITLE_LENGTH).toBe(120);
  });
});
