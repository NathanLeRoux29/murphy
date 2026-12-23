import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  MAX_MESSAGE_LENGTH,
  activityStateSchema,
  messageActivitySchema,
  MAX_TITLE_LENGTH,
  MAX_TOOL_CALLS_PER_REPLY,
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
import { MAX_DISPLAY_TEXT_LENGTH } from './display';
import { DOCUMENT_EXPIRED_MESSAGE, MAX_ATTACHMENTS_PER_MESSAGE } from './documents';
import { MAX_PHOTOS_PER_MESSAGE } from './photos';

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
    { label: "n'a pas pu regarder la météo à Villebidon", state: 'failed' },
    { tool: 'weather', label: 'a levé le nez vers le ciel de Villebidon', state: 'done' },
  ];

  it('accepts a message without activity, as before', () => {
    expect(messageSchema.parse(message)).not.toHaveProperty('activity');
  });

  it('accepts the tool activity of a message, in order', () => {
    expect(messageSchema.parse({ ...message, activity })).toEqual({ ...message, activity });
  });

  it('keeps the line under a bubble (the arguments of a tool of a service), read with tolerance', () => {
    const entry = {
      tool: 'notes_de_test__notes_search',
      label: 'a utilisé notes_search',
      state: 'done',
    };
    expect(messageActivitySchema.parse([{ ...entry, detail: 'query : vélo' }])).toEqual([
      { ...entry, detail: 'query : vélo' },
    ]);
    expect(messageActivitySchema.parse([{ ...entry, detail: 'a'.repeat(81) }])).toEqual([entry]);
    expect(messageActivitySchema.parse([{ ...entry, detail: 3 }])).toEqual([entry]);
  });

  it('pins the states of a tool bubble', () => {
    expect(activityStateSchema.options).toEqual(['running', 'done', 'cancelled', 'failed']);
  });

  it('rejects an unknown state', () => {
    expect(() => messageActivitySchema.parse([{ label: 'a', state: 'exploded' }])).toThrow(
      ZodError,
    );
  });

  it('bounds a label like the tool events: 1 to 200 characters once trimmed', () => {
    const entry = (label: string) => [{ label, state: 'done' }];
    expect(MAX_DISPLAY_TEXT_LENGTH).toBe(200);
    expect(messageActivitySchema.parse(entry('  a  '))).toEqual(entry('a'));
    expect(() => messageActivitySchema.parse(entry(' \n '))).toThrow(ZodError);
    expect(messageActivitySchema.parse(entry('😀'.repeat(200)))).toEqual(entry('😀'.repeat(200)));
    expect(() => messageActivitySchema.parse(entry('a'.repeat(201)))).toThrow(ZodError);
  });

  it('names the tool of a bubble, and reads an older bubble without it', () => {
    const entry = { tool: 'read_page', label: 'a épluché la page exemple.test', state: 'done' };
    expect(messageActivitySchema.parse([entry])).toEqual([entry]);
    expect(messageActivitySchema.parse([{ label: 'a', state: 'done' }])).toEqual([
      { label: 'a', state: 'done' },
    ]);
    for (const tool of ['', 'a b', 'x'.repeat(65), 'été', null]) {
      expect(() => messageActivitySchema.parse([{ ...entry, tool }])).toThrow(ZodError);
    }
  });

  it('keeps the card of an action on the lists with the bubble, and drops one it cannot read', () => {
    const card = {
      action: 'added',
      list: { id: ID, name: 'Courses' },
      items: [{ id: OTHER_ID, text: 'Du lait', checked: false }],
    };
    const entry = {
      tool: 'lists',
      label: 'a ajouté des éléments à « Courses »',
      state: 'done',
      list: card,
    };
    expect(messageActivitySchema.parse([entry])).toEqual([entry]);
    expect(messageActivitySchema.parse([{ label: 'a', state: 'done' }])).toEqual([
      { label: 'a', state: 'done' },
    ]);
    // An action a newer server would send, or one this step stopped showing: the bubble stays,
    // the card goes.
    const withoutCard = {
      tool: 'lists',
      label: 'a ajouté des éléments à « Courses »',
      state: 'done',
    };
    expect(
      messageActivitySchema.parse([{ ...entry, list: { action: 'shared', lists: [] } }]),
    ).toEqual([withoutCard]);
    expect(messageActivitySchema.parse([{ ...entry, list: { action: 'added' } }])).toEqual([
      withoutCard,
    ]);
  });

  it('keeps the cards of the reminders and the timers with the bubble, and drops one it cannot read', () => {
    const reminderCard = {
      action: 'created',
      reminder: {
        id: OTHER_ID,
        text: 'Sortir les poubelles',
        dueAt: '2026-12-14T08:00:00.000Z',
        timeZone: 'Europe/Paris',
        repeat: { kind: 'weekly', weekdays: [1] },
        seriesTime: '08:00',
      },
    };
    const timerCard = {
      action: 'launched',
      timer: {
        id: OTHER_ID,
        label: 'Pâtes',
        endsAt: '2026-12-14T08:12:00.000Z',
        durationMs: 720_000,
      },
    };
    const entry = {
      tool: 'reminders',
      label: 'a créé le rappel « Sortir les poubelles »',
      state: 'done',
      reminder: reminderCard,
    };
    expect(messageActivitySchema.parse([entry])).toEqual([entry]);
    expect(
      messageActivitySchema.parse([
        {
          tool: 'timers',
          label: 'a lancé un minuteur de 12 min',
          state: 'done',
          timer: timerCard,
        },
      ]),
    ).toEqual([
      { tool: 'timers', label: 'a lancé un minuteur de 12 min', state: 'done', timer: timerCard },
    ]);
    // An action a newer server would send, or one this step stopped showing: the bubble stays,
    // the card goes.
    const withoutCard = {
      tool: 'reminders',
      label: 'a créé le rappel « Sortir les poubelles »',
      state: 'done',
    };
    expect(messageActivitySchema.parse([{ ...entry, reminder: { action: 'renamed' } }])).toEqual([
      withoutCard,
    ]);
    // An unreadable card of one kind leaves the other kind's card in place.
    expect(messageActivitySchema.parse([{ ...entry, timer: { action: 'renamed' } }])).toEqual([
      { ...entry, timer: undefined },
    ]);
  });

  it('rejects a message whose activity is malformed', () => {
    expect(() => messageSchema.parse({ ...message, activity: [{ label: 'a' }] })).toThrow(ZodError);
    expect(() => messageSchema.parse({ ...message, activity: null })).toThrow(ZodError);
  });

  it('bounds the activity by the tool calls of a reply: 50 at most', () => {
    const steps = (count: number) =>
      Array.from({ length: count }, () => ({ label: 'a', state: 'done' }));
    expect(MAX_TOOL_CALLS_PER_REPLY).toBe(50);
    expect(messageActivitySchema.parse(steps(MAX_TOOL_CALLS_PER_REPLY))).toHaveLength(
      MAX_TOOL_CALLS_PER_REPLY,
    );
    expect(() => messageActivitySchema.parse(steps(MAX_TOOL_CALLS_PER_REPLY + 1))).toThrow(
      ZodError,
    );
  });
});

describe('message sources', () => {
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'assistant',
    content: 'Il fera doux [1].',
    status: 'complete',
    createdAt: DATE,
  };
  const sources = [
    { number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' },
  ];

  it('accepts a message without sources, as before', () => {
    expect(messageSchema.parse(message)).not.toHaveProperty('sources');
  });

  it('accepts the cited sources of a reply', () => {
    expect(messageSchema.parse({ ...message, sources })).toEqual({ ...message, sources });
  });

  it('leaves out a malformed source, never reading its address, and rejects sources that are no list', () => {
    const javascript = [...sources, { ...sources[0], number: 2, url: 'javascript:alert(1)' }];
    expect(messageSchema.parse({ ...message, sources: javascript }).sources).toEqual(sources);
    expect(() => messageSchema.parse({ ...message, sources: null })).toThrow(ZodError);
  });

  it('leaves out a source of a kind this version does not know, never rejecting the conversation', () => {
    const list = {
      messages: [{ ...message, sources: [...sources, { kind: 'video', number: 2 }] }],
    };
    expect(messageListResponseSchema.parse(list).messages[0]?.sources).toEqual(sources);
  });

  it('accepts an earlier conversation among the sources', () => {
    const cited = [
      ...sources,
      {
        kind: 'conversation',
        number: 2,
        conversationId: OTHER_ID,
        messageId: ID,
        title: 'Recette du far breton',
        date: DATE,
      },
    ];
    expect(messageSchema.parse({ ...message, sources: cited })).toEqual({
      ...message,
      sources: cited,
    });
  });
});

describe('message memory', () => {
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'assistant',
    content: 'Noté.',
    status: 'complete',
    createdAt: DATE,
  };
  const saved = { id: ID, kind: 'saved', factId: OTHER_ID, text: 'Habite à Annecy', undone: false };

  it('accepts a message without memory, as before', () => {
    expect(messageSchema.parse(message)).not.toHaveProperty('memory');
  });

  it('accepts what Murphy retained during a reply', () => {
    expect(messageSchema.parse({ ...message, memory: [saved] })).toEqual({
      ...message,
      memory: [saved],
    });
  });

  it('leaves out an event it cannot read, and never rejects the conversation for it', () => {
    const list = {
      messages: [
        { ...message, memory: [{ ...saved, kind: 'merged' }, saved] },
        { ...message, memory: 'abîmé' },
      ],
    };
    const { messages } = messageListResponseSchema.parse(list);
    expect(messages[0]?.memory).toEqual([saved]);
    expect(messages[1]?.memory).toBeUndefined();
  });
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

describe('message actions', () => {
  const message = {
    id: ID,
    conversationId: OTHER_ID,
    role: 'assistant',
    content: 'Je te propose cette issue.',
    status: 'complete',
    createdAt: DATE,
  };
  const action = {
    id: OTHER_ID,
    tool: 'report_issue',
    state: 'pending',
    proposal: { title: 'fix(mobile): le clavier masque le champ', detail: 'Ce qui se passe…' },
    args: { kind: 'bug' },
  };

  it('accepts a message without action, as before', () => {
    expect(messageSchema.parse(message)).not.toHaveProperty('actions');
  });

  it('accepts the action a reply proposed', () => {
    expect(messageSchema.parse({ ...message, actions: [action] })).toEqual({
      ...message,
      actions: [action],
    });
  });

  it('leaves out an action it cannot read, and never rejects the conversation for it', () => {
    const list = {
      messages: [
        { ...message, actions: [{ ...action, state: 'scheduled' }, action] },
        { ...message, actions: { broken: true } },
      ],
    };
    const { messages } = messageListResponseSchema.parse(list);
    expect(messages[0]?.actions).toEqual([action]);
    expect(messages[1]?.actions).toBeUndefined();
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

  it('keeps the version of the server, absent from older servers but never empty', () => {
    expect(healthResponseSchema.parse({ status: 'ok', model: 'm', version: '0.1.42' })).toEqual({
      status: 'ok',
      model: 'm',
      version: '0.1.42',
    });
    expect(() => healthResponseSchema.parse({ status: 'ok', model: 'm', version: '' })).toThrow(
      ZodError,
    );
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
      'unavailable',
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

describe('photos of a message', () => {
  const photoId = (n: number) => `00000000-0000-4000-8000-0000000000a${String(n)}`;
  const photo = (n: number) => ({ id: photoId(n), width: 1600, height: 1200 });

  describe('createMessageRequestSchema', () => {
    it('takes `spoken`, a message said aloud: the reply is short, to be heard', () => {
      expect(createMessageRequestSchema.parse({ content: 'Salut', spoken: true })).toEqual({
        content: 'Salut',
        spoken: true,
      });
      expect(createMessageRequestSchema.parse({ content: 'Salut', spoken: false })).toEqual({
        content: 'Salut',
        spoken: false,
      });
      for (const spoken of ['oui', 1, null]) {
        expect(createMessageRequestSchema.safeParse({ content: 'Salut', spoken }).success).toBe(
          false,
        );
      }
    });

    it('pins the most photos of a message', () => {
      expect(MAX_PHOTOS_PER_MESSAGE).toBe(3);
    });

    it('accepts no photo, an empty list, one photo and three, in the order given', () => {
      expect(createMessageRequestSchema.parse({ content: 'Salut' })).toEqual({ content: 'Salut' });
      expect(createMessageRequestSchema.parse({ content: 'Salut', photos: [] })).toEqual({
        content: 'Salut',
        photos: [],
      });
      expect(createMessageRequestSchema.parse({ content: 'Vois', photos: [photoId(1)] })).toEqual({
        content: 'Vois',
        photos: [photoId(1)],
      });
      const three = [photoId(3), photoId(1), photoId(2)];
      expect(createMessageRequestSchema.parse({ content: 'Regarde', photos: three })).toEqual({
        content: 'Regarde',
        photos: three,
      });
    });

    it('refuses a fourth photo', () => {
      const four = [1, 2, 3, 4].map(photoId);
      expect(() => createMessageRequestSchema.parse({ content: 'Salut', photos: four })).toThrow(
        ZodError,
      );
    });

    it('refuses the same photo twice', () => {
      const twice = [photoId(1), photoId(1)];
      expect(() => createMessageRequestSchema.parse({ content: 'Salut', photos: twice })).toThrow(
        ZodError,
      );
    });

    it('refuses a photo id that is not a uuid', () => {
      expect(() => createMessageRequestSchema.parse({ content: 'Salut', photos: ['42'] })).toThrow(
        ZodError,
      );
    });

    it('takes a photo without text: absent, empty or blank, the text reads as empty', () => {
      const photos = [photoId(1)];
      expect(createMessageRequestSchema.parse({ photos })).toEqual({ content: '', photos });
      expect(createMessageRequestSchema.parse({ content: '', photos })).toEqual({
        content: '',
        photos,
      });
      expect(createMessageRequestSchema.parse({ content: ' \n ', photos })).toEqual({
        content: '',
        photos,
      });
    });

    it('still refuses a message with neither text nor photo', () => {
      expect(() => createMessageRequestSchema.parse({})).toThrow(ZodError);
      expect(() => createMessageRequestSchema.parse({ content: '', photos: [] })).toThrow(ZodError);
    });

    it('still refuses a text too long, with photos', () => {
      const content = 'a'.repeat(MAX_MESSAGE_LENGTH + 1);
      expect(() => createMessageRequestSchema.parse({ content, photos: [photoId(1)] })).toThrow(
        ZodError,
      );
    });
  });

  describe('messageSchema', () => {
    const message = {
      id: ID,
      conversationId: OTHER_ID,
      role: 'user',
      content: '',
      status: 'complete',
      createdAt: DATE,
    };

    it('reads the photos of a message, in order', () => {
      const photos = [photo(2), photo(1)];
      expect(messageSchema.parse({ ...message, photos }).photos).toEqual(photos);
    });

    it('reads a message without photos as before', () => {
      expect(messageSchema.parse(message).photos).toBeUndefined();
    });

    it('refuses more than three photos, or an invalid one', () => {
      expect(() => messageSchema.parse({ ...message, photos: [1, 2, 3, 4].map(photo) })).toThrow(
        ZodError,
      );
      expect(() =>
        messageSchema.parse({ ...message, photos: [{ ...photo(1), width: 0 }] }),
      ).toThrow(ZodError);
    });
  });
});

describe('documents of a message', () => {
  const documentId = (n: number) => `00000000-0000-4000-8000-0000000000d${String(n)}`;
  const photoId = (n: number) => `00000000-0000-4000-8000-0000000000a${String(n)}`;
  const document = (n: number) => ({
    id: documentId(n),
    name: `contrat-${String(n)}.pdf`,
    kind: 'pdf',
    bytes: 1200,
    pages: 12,
  });

  describe('createMessageRequestSchema', () => {
    it('pins the most attachments of a message, photos and documents together', () => {
      expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(3);
    });

    it('accepts documents, in the order given, beside photos', () => {
      expect(
        createMessageRequestSchema.parse({
          content: 'Lis',
          documents: [documentId(2), documentId(1)],
        }),
      ).toEqual({ content: 'Lis', documents: [documentId(2), documentId(1)] });
      expect(
        createMessageRequestSchema.parse({
          content: 'Vois',
          photos: [photoId(1)],
          documents: [documentId(1), documentId(2)],
        }),
      ).toEqual({
        content: 'Vois',
        photos: [photoId(1)],
        documents: [documentId(1), documentId(2)],
      });
    });

    it('takes a document without text: the text reads as empty', () => {
      const documents = [documentId(1)];
      expect(createMessageRequestSchema.parse({ documents })).toEqual({ content: '', documents });
      expect(createMessageRequestSchema.parse({ content: '  ', documents })).toEqual({
        content: '',
        documents,
      });
    });

    it('refuses more than three attachments in all', () => {
      expect(() =>
        createMessageRequestSchema.parse({ documents: [1, 2, 3, 4].map(documentId) }),
      ).toThrow(ZodError);
      expect(() =>
        createMessageRequestSchema.parse({
          photos: [photoId(1), photoId(2)],
          documents: [documentId(1), documentId(2)],
        }),
      ).toThrow(ZodError);
    });

    it('refuses the same document twice, or an id that is not a uuid', () => {
      expect(() =>
        createMessageRequestSchema.parse({ documents: [documentId(1), documentId(1)] }),
      ).toThrow(ZodError);
      expect(() => createMessageRequestSchema.parse({ documents: ['42'] })).toThrow(ZodError);
    });

    it('still refuses a message with neither text nor attachment', () => {
      expect(() =>
        createMessageRequestSchema.parse({ content: '', photos: [], documents: [] }),
      ).toThrow(ZodError);
    });
  });

  describe('messageSchema', () => {
    const message = {
      id: ID,
      conversationId: OTHER_ID,
      role: 'user',
      content: '',
      status: 'complete',
      createdAt: DATE,
    };

    it('reads the documents of a message, in order', () => {
      const documents = [
        document(2),
        { ...document(1), kind: 'sheet', pages: undefined, sheets: 3 },
      ];
      expect(messageSchema.parse({ ...message, documents }).documents).toEqual(documents);
    });

    it('reads a message without documents as before', () => {
      expect(messageSchema.parse(message).documents).toBeUndefined();
    });

    it('refuses more than three documents, or an invalid one', () => {
      expect(() =>
        messageSchema.parse({ ...message, documents: [1, 2, 3, 4].map(document) }),
      ).toThrow(ZodError);
      expect(() =>
        messageSchema.parse({ ...message, documents: [{ ...document(1), kind: 'doc' }] }),
      ).toThrow(ZodError);
    });
  });

  it('pins the message of a document that cannot be attached', () => {
    expect(DOCUMENT_EXPIRED_MESSAGE).toBe(
      'Un document a expiré ou a déjà été envoyé : renvoie-le.',
    );
  });
});
