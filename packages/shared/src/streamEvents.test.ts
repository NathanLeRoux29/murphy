import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  conversationSourceSchema,
  decodeStreamEvent,
  encodeStreamEvent,
  isWebSource,
  MAX_SOURCE_SITE_LENGTH,
  MAX_SOURCE_URL_LENGTH,
  MAX_SOURCES,
  replySourceSchema,
  sourceListSchema,
  sourceSchema,
  splitSseBlocks,
  type ConversationSource,
  type StreamEvent,
} from './streamEvents';

/** Web page n of a reply, saved before sources had a kind. */
function page(number: number) {
  return {
    number,
    url: `https://exemple.test/${String(number)}`,
    title: `Page ${String(number)}`,
    site: 'exemple.test',
  };
}

/** A message of an earlier conversation, cited as source 1. */
const conversation = {
  kind: 'conversation',
  number: 1,
  conversationId: '00000000-0000-4000-8000-0000000000c1',
  messageId: '00000000-0000-4000-8000-0000000000a1',
  title: 'Recette du far breton',
  date: '2026-11-12T18:30:00.000Z',
} satisfies ConversationSource;

/** What a reader cannot see: refused in the title of any source and in the site of a page. */
const HIDDEN: [string, string][] = [
  ['a null character', '\u0000'],
  ['a control character', '\u0007'],
  ['a line separator', '\u2028'],
  ['a paragraph separator', '\u2029'],
  ['a bidi override', '\u202E'],
  ['a zero-width space', '\u200B'],
  ['a combining grapheme joiner', '\u034F'],
  ['a variation selector but VS16', '\uFE00'],
  ['a supplementary variation selector', '\u{E0100}'],
  ['a Hangul filler', '\u3164'],
  ['a blank Braille pattern', '\u2800'],
  ['a private-use character', '\uE000'],
  ['an unassigned code point', '\u0378'],
  ['a lone surrogate', '\uD800'],
];

describe('sourceSchema', () => {
  const source = page(1);

  it('accepts a numbered http or https page, its site in Unicode', () => {
    expect(sourceSchema.parse(source)).toEqual(source);
    const unicode = { ...source, url: 'http://xn--caf-dma.test/', site: 'café.test' };
    expect(sourceSchema.parse(unicode)).toEqual(unicode);
  });

  it('says it is a web page, or says nothing as the sources saved before did', () => {
    expect(sourceSchema.parse({ ...source, kind: 'web' })).toEqual({ ...source, kind: 'web' });
    expect(sourceSchema.parse(source)).not.toHaveProperty('kind');
    expect(() => sourceSchema.parse({ ...source, kind: 'conversation' })).toThrow(ZodError);
  });

  it('numbers from 1 to MAX_SOURCES, in whole numbers', () => {
    expect(MAX_SOURCES).toBe(30);
    expect(sourceSchema.parse({ ...source, number: 30 })).toMatchObject({ number: 30 });
    for (const number of [0, 31, 1.5, -1]) {
      expect(() => sourceSchema.parse({ ...source, number })).toThrow(ZodError);
    }
  });

  it('refuses any address but an absolute http or https one', () => {
    for (const url of [
      'javascript:alert(1)',
      'ftp://exemple.test/a',
      'file:///etc/passwd',
      'data:text/html,a',
      '/a',
      'pas une adresse',
    ]) {
      expect(() => sourceSchema.parse({ ...source, url })).toThrow(ZodError);
    }
  });

  it('refuses an address with credentials', () => {
    for (const url of [
      'https://u:p@exemple.test/',
      'https://u@exemple.test/',
      'http://:p@x.test/',
    ]) {
      expect(() => sourceSchema.parse({ ...source, url })).toThrow(ZodError);
    }
    const at = { ...source, url: 'https://exemple.test/a@b?c=d@e#f@g' };
    expect(sourceSchema.parse(at)).toEqual(at);
  });

  it.each(HIDDEN)('refuses %s in the title or the site', (_name, hidden) => {
    expect(() => sourceSchema.parse({ ...source, title: `Page${hidden}A` })).toThrow(ZodError);
    expect(() => sourceSchema.parse({ ...source, site: `exemple${hidden}.test` })).toThrow(
      ZodError,
    );
  });

  it('keeps the zero-width joiners that Persian, Indic scripts and emoji need, like the page reader', () => {
    const persian = '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645';
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const joined = { ...source, title: `${persian} ${family}`, site: `a\u200Cb\u200Dc.test` };
    expect(sourceSchema.parse(joined)).toEqual(joined);
  });

  it('keeps accents, common emoji and the emoji variation selector VS16 in a title', () => {
    const title = 'Crêpes \u2764\uFE0F \u{1F44D}\u{1F3FD} \u{1F95E} à Paimpol';
    expect(sourceSchema.parse({ ...source, title })).toMatchObject({ title });
  });

  it('bounds the address to MAX_SOURCE_URL_LENGTH characters', () => {
    expect(MAX_SOURCE_URL_LENGTH).toBe(2048);
    const base = 'https://exemple.test/';
    const longest = base + 'a'.repeat(MAX_SOURCE_URL_LENGTH - base.length);
    expect(sourceSchema.parse({ ...source, url: longest })).toMatchObject({ url: longest });
    expect(() => sourceSchema.parse({ ...source, url: `${longest}a` })).toThrow(ZodError);
  });

  it('bounds the title like the other display texts', () => {
    expect(sourceSchema.parse({ ...source, title: '  Titre  ' })).toMatchObject({ title: 'Titre' });
    expect(() => sourceSchema.parse({ ...source, title: ' ' })).toThrow(ZodError);
    expect(() => sourceSchema.parse({ ...source, title: 'a'.repeat(201) })).toThrow(ZodError);
  });

  it('bounds the site to the length of a host name', () => {
    expect(MAX_SOURCE_SITE_LENGTH).toBe(253);
    const longest = 'a'.repeat(MAX_SOURCE_SITE_LENGTH);
    expect(sourceSchema.parse({ ...source, site: longest })).toMatchObject({ site: longest });
    expect(() => sourceSchema.parse({ ...source, site: `${longest}a` })).toThrow(ZodError);
    expect(() => sourceSchema.parse({ ...source, site: '' })).toThrow(ZodError);
  });
});

describe('sourceListSchema', () => {
  it('holds MAX_SOURCES sources at most', () => {
    const full = Array.from({ length: MAX_SOURCES }, (_, index) => page(index + 1));
    expect(sourceListSchema.parse(full)).toHaveLength(MAX_SOURCES);
    expect(() => sourceListSchema.parse([...full, page(1)])).toThrow(ZodError);
  });

  it('refuses two sources under one number', () => {
    expect(() => sourceListSchema.parse([page(1), page(1)])).toThrow(ZodError);
  });

  it('holds conversations beside web pages, older web pages without a kind still read', () => {
    const list = [
      page(1),
      { ...page(2), kind: 'web' },
      { ...conversation, number: 3 },
      { ...conversation, number: 4, title: null },
    ];
    expect(sourceListSchema.parse(list)).toEqual(list);
  });

  it('numbers conversations and web pages in one series', () => {
    expect(() => sourceListSchema.parse([page(1), { ...conversation, number: 1 }])).toThrow(
      ZodError,
    );
    const full = Array.from({ length: MAX_SOURCES }, (_, index) => ({
      ...conversation,
      number: index + 1,
    }));
    expect(sourceListSchema.parse(full)).toHaveLength(MAX_SOURCES);
    expect(() => sourceListSchema.parse([...full, page(30)])).toThrow(ZodError);
  });

  it('leaves out a source of a kind this version does not know, the others kept', () => {
    const video = { ...page(2), kind: 'video' };
    expect(sourceListSchema.parse([page(1), video, { ...conversation, number: 3 }])).toEqual([
      page(1),
      { ...conversation, number: 3 },
    ]);
    expect(sourceListSchema.parse([{ kind: 42 }])).toEqual([]);
  });

  it('leaves out a damaged source, saved before a rule grew stricter, the others kept', () => {
    const javascript = { ...page(2), url: 'javascript:alert(1)' };
    const blank = { ...page(3), title: 'Coeur\uFE0E \u2800' };
    expect(sourceListSchema.parse([page(1), javascript, blank, 42, null])).toEqual([page(1)]);
  });

  it('still refuses anything but a list, and two sources under one number', () => {
    expect(() => sourceListSchema.parse({ kind: 'video' })).toThrow(ZodError);
    expect(() => sourceListSchema.parse(null)).toThrow(ZodError);
    expect(() => sourceListSchema.parse([page(1), { ...conversation, number: 1 }])).toThrow(
      ZodError,
    );
  });
});

describe('replySourceSchema', () => {
  it('accepts a web page with or without its kind, and a conversation', () => {
    expect(replySourceSchema.parse(page(1))).toEqual(page(1));
    expect(replySourceSchema.parse({ ...page(1), kind: 'web' })).toEqual({
      ...page(1),
      kind: 'web',
    });
    expect(replySourceSchema.parse(conversation)).toEqual(conversation);
  });

  it('never reads a conversation as a web page, nor the reverse', () => {
    expect(() => replySourceSchema.parse({ ...page(1), kind: 'conversation' })).toThrow(ZodError);
    const withoutKind = Object.fromEntries(
      Object.entries(conversation).filter(([key]) => key !== 'kind'),
    );
    expect(() => replySourceSchema.parse(withoutKind)).toThrow(ZodError);
    expect(() => replySourceSchema.parse({ ...conversation, kind: 'web' })).toThrow(ZodError);
  });
});

describe('isWebSource', () => {
  it('tells a web page, with or without its kind, from a conversation', () => {
    expect(isWebSource(page(1))).toBe(true);
    expect(isWebSource({ ...page(1), kind: 'web' })).toBe(true);
    expect(isWebSource(conversation)).toBe(false);
  });
});

describe('conversationSourceSchema', () => {
  it('accepts a cited message of an earlier conversation, its title null when it has none', () => {
    expect(conversationSourceSchema.parse(conversation)).toEqual(conversation);
    const untitled = { ...conversation, title: null };
    expect(conversationSourceSchema.parse(untitled)).toEqual(untitled);
  });

  it('numbers from 1 to MAX_SOURCES, like a web page', () => {
    expect(conversationSourceSchema.parse({ ...conversation, number: 30 })).toMatchObject({
      number: 30,
    });
    for (const number of [0, 31, 1.5]) {
      expect(() => conversationSourceSchema.parse({ ...conversation, number })).toThrow(ZodError);
    }
  });

  it('refuses ids that are not uuids and a date that is not ISO', () => {
    for (const field of ['conversationId', 'messageId', 'date']) {
      expect(() => conversationSourceSchema.parse({ ...conversation, [field]: '42' })).toThrow(
        ZodError,
      );
    }
  });

  it('bounds the title like the title of a web page', () => {
    expect(conversationSourceSchema.parse({ ...conversation, title: ' Far ' })).toMatchObject({
      title: 'Far',
    });
    expect(() => conversationSourceSchema.parse({ ...conversation, title: ' ' })).toThrow(ZodError);
    expect(() =>
      conversationSourceSchema.parse({ ...conversation, title: 'a'.repeat(201) }),
    ).toThrow(ZodError);
  });

  it.each(HIDDEN)('refuses %s in the title', (_name, hidden) => {
    expect(() =>
      conversationSourceSchema.parse({ ...conversation, title: `Far${hidden}breton` }),
    ).toThrow(ZodError);
  });
});

const MESSAGE_ID = '0b7e4c1e-6f1a-4c55-9a43-2f0f2d7f8a10';
const USER_MESSAGE_ID = '00000000-0000-4000-8000-000000000001';
const TOOL_CALL_ID = '11111111-2222-4333-8444-555555555555';
/** The card of an action of Murphy on the lists, as a tool-result event carries it. */
const LIST_ID = '22222222-3333-4444-8555-666666666666';
const ITEM_ID = '33333333-4444-4555-8666-777777777777';
const ITEM = { id: ITEM_ID, text: 'Du lait', checked: false };
/** The reminder a card of the reminders tool shows, as the event carries it. */
const REMINDER_CARD = {
  id: '44444444-5555-4666-8777-888888888888',
  text: 'Sortir les poubelles',
  dueAt: '2026-12-14T08:00:00.000Z',
  timeZone: 'Europe/Paris',
  repeat: { kind: 'weekly' as const, weekdays: [1] },
  seriesTime: '08:00',
};
/** The timer a card of the timers tool shows. */
const TIMER_CARD = {
  id: REMINDER_CARD.id,
  label: 'Pâtes',
  endsAt: '2026-12-14T08:12:00.000Z',
  durationMs: 720_000,
};
const ACTION_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa';
/** An action Murphy proposed, waiting for the owner. */
const ACTION = {
  id: ACTION_ID,
  tool: 'agenda_add',
  state: 'pending',
  proposal: { title: 'Ajouter un rendez-vous', detail: 'Mardi 10 h 00.' },
  args: { day: 'mardi', time: '10:00' },
} as const;

describe('encodeStreamEvent', () => {
  it('encodes a delta event as an SSE block', () => {
    expect(encodeStreamEvent({ type: 'delta', text: 'Salut' })).toBe(
      'event: delta\ndata: {"type":"delta","text":"Salut"}\n\n',
    );
  });

  it('keeps the block terminator unique when text contains blank lines', () => {
    const block = encodeStreamEvent({ type: 'delta', text: 'a\n\nb\r\nc' });
    expect(block.indexOf('\n\n')).toBe(block.length - 2);
  });

  it('rejects an invalid event', () => {
    const invalid = { type: 'done', messageId: '42' } as StreamEvent;
    expect(() => encodeStreamEvent(invalid)).toThrow(ZodError);
  });

  it('refuses to write a source of a kind the contract does not know', () => {
    const event = {
      type: 'sources',
      sources: [{ ...page(1), kind: 'video' }],
    } as unknown as StreamEvent;
    expect(() => encodeStreamEvent(event)).toThrow(ZodError);
  });

  it('strips unknown keys', () => {
    const event = { type: 'delta', text: 'x', extra: 1 } as StreamEvent;
    expect(encodeStreamEvent(event)).toBe('event: delta\ndata: {"type":"delta","text":"x"}\n\n');
  });
});

describe('decodeStreamEvent', () => {
  const events: StreamEvent[] = [
    { type: 'start', userMessageId: USER_MESSAGE_ID, assistantMessageId: MESSAGE_ID },
    { type: 'delta', text: 'Bonjour' },
    { type: 'title', title: 'Idées de repas' },
    { type: 'done', messageId: MESSAGE_ID },
    { type: 'error', code: 'llm_timeout', message: 'Murphy ne répond pas.' },
    {
      type: 'tool-start',
      toolCallId: TOOL_CALL_ID,
      label: 'Murphy regarde la météo à Villebidon…',
    },
    { type: 'tool-result', toolCallId: TOOL_CALL_ID, label: 'a regardé la météo à Villebidon' },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a regardé la météo à Villebidon',
      state: 'done',
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: "n'a pas pu regarder la météo à Villebidon",
      state: 'failed',
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a ajouté des éléments à « Courses »',
      state: 'done',
      list: { action: 'added', list: { id: LIST_ID, name: 'Courses' }, items: [ITEM] },
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a créé le rappel « Sortir les poubelles »',
      state: 'done',
      reminder: { action: 'created', reminder: REMINDER_CARD },
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a lancé un minuteur de 12 min',
      state: 'done',
      timer: { action: 'launched', timer: TIMER_CARD },
    },
    {
      type: 'tool-start',
      toolCallId: TOOL_CALL_ID,
      tool: 'weather',
      label: 'lève le nez vers le ciel de Villebidon',
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      tool: 'web_search',
      label: 'a feuilleté le web pour « crêpes »',
      state: 'done',
    },
    {
      type: 'tool-start',
      toolCallId: TOOL_CALL_ID,
      tool: 'notes_de_test__notes_search',
      label: 'utilise notes_search (Notes de test)',
      detail: 'query : vélo',
    },
    {
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      tool: 'notes_de_test__notes_search',
      label: 'a utilisé notes_search · Notes de test',
      state: 'done',
      detail: 'query : vélo',
    },
    { type: 'action-proposed', action: ACTION },
    {
      type: 'action-decided',
      action: { ...ACTION, state: 'done', result: { label: 'Rendez-vous ajouté' } },
    },
    {
      type: 'sources',
      sources: [
        { number: 1, url: 'https://exemple.test/a', title: 'Page A', site: 'exemple.test' },
        { number: 2, url: 'http://café.test/b?q=1', title: 'Page B', site: 'café.test' },
        { ...conversation, number: 3 },
      ],
    },
    {
      type: 'memory',
      event: {
        id: ACTION_ID,
        kind: 'saved',
        factId: MESSAGE_ID,
        text: 'Habite à Annecy',
        undone: false,
      },
    },
    {
      type: 'memory',
      event: {
        id: ACTION_ID,
        kind: 'updated',
        factId: MESSAGE_ID,
        text: 'Habite à Lyon',
        previous: 'Habite à Annecy',
        undone: false,
      },
    },
    {
      type: 'memory',
      event: {
        id: ACTION_ID,
        kind: 'forgotten',
        factId: MESSAGE_ID,
        text: 'Aime le far',
        undone: false,
      },
    },
    {
      type: 'memory',
      event: {
        id: ACTION_ID,
        kind: 'forgotten',
        factId: MESSAGE_ID,
        text: 'Aime le far',
        undone: false,
        reason: 'make_room',
        replacedBy: USER_MESSAGE_ID,
      },
    },
  ];

  it.each(events)('round-trips %o', (event) => {
    expect(decodeStreamEvent(encodeStreamEvent(event))).toEqual(event);
  });

  it('accepts an empty delta text', () => {
    expect(decodeStreamEvent('data: {"type":"delta","text":""}\n\n')).toEqual({
      type: 'delta',
      text: '',
    });
  });

  it('decodes CRLF blocks', () => {
    expect(decodeStreamEvent('event: delta\r\ndata: {"type":"delta","text":"a"}\r\n\r\n')).toEqual({
      type: 'delta',
      text: 'a',
    });
  });

  it('decodes CR-only blocks', () => {
    expect(decodeStreamEvent('event: delta\rdata: {"type":"delta","text":"a"}\r\r')).toEqual({
      type: 'delta',
      text: 'a',
    });
  });

  it('decodes a data line without a space after the colon', () => {
    expect(decodeStreamEvent('data:{"type":"delta","text":"a"}\n\n')).toEqual({
      type: 'delta',
      text: 'a',
    });
  });

  it('ignores a comment line before the data', () => {
    expect(decodeStreamEvent(': hello\ndata: {"type":"delta","text":"a"}\n\n')).toEqual({
      type: 'delta',
      text: 'a',
    });
  });

  it('joins multiple data lines with a newline', () => {
    expect(decodeStreamEvent('data: {"type":"delta",\ndata: "text":"a"}\n\n')).toEqual({
      type: 'delta',
      text: 'a',
    });
  });

  it('returns null for a comment-only block', () => {
    expect(decodeStreamEvent(': ping\n\n')).toBeNull();
  });

  it('returns null for a block without a data line', () => {
    expect(decodeStreamEvent('event: delta\n\n')).toBeNull();
  });

  it('returns null for an unknown event type', () => {
    expect(decodeStreamEvent('data: {"type":"nope"}\n\n')).toBeNull();
  });

  it('throws on malformed JSON', () => {
    expect(() => decodeStreamEvent('data: {oops\n\n')).toThrow('SSE data line is not valid JSON');
  });

  it('throws on a payload that is not an object with a known type', () => {
    expect(() => decodeStreamEvent('data: 42\n\n')).toThrow(ZodError);
  });

  it('rejects an error event with an unknown code', () => {
    expect(() =>
      decodeStreamEvent('data: {"type":"error","code":"boom","message":"x"}\n\n'),
    ).toThrow(ZodError);
  });

  it('rejects an error event with an empty message', () => {
    expect(() =>
      decodeStreamEvent('data: {"type":"error","code":"internal","message":""}\n\n'),
    ).toThrow(ZodError);
  });

  it('rejects a done event whose messageId is not a uuid', () => {
    expect(() => decodeStreamEvent('data: {"type":"done","messageId":"42"}\n\n')).toThrow(ZodError);
  });

  it.each([
    ['tool-start', '{"type":"tool-start","toolCallId":"x","label":"a"}'],
    ['tool-result', '{"type":"tool-result","toolCallId":"x","label":"a"}'],
    ['action-proposed', '{"type":"action-proposed","actionId":"x","title":"a","detail":"b"}'],
    ['action-decided', '{"type":"action-decided","actionId":"x","approved":"oui"}'],
  ])('rejects a %s event with invalid fields', (_type, data) => {
    expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
  });

  it.each(['tool-start', 'tool-result'])(
    'rejects a %s event whose toolCallId is not a uuid',
    (type) => {
      expect(() =>
        decodeStreamEvent(`data: {"type":"${type}","toolCallId":"42","label":"a"}\n\n`),
      ).toThrow(ZodError);
    },
  );

  it.each(['action-proposed', 'action-decided'])(
    'rejects a %s event whose action is missing or damaged',
    (type) => {
      for (const action of [undefined, { ...ACTION, id: '42' }, { ...ACTION, proposal: {} }]) {
        const data = JSON.stringify({ type, action });
        expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
      }
    },
  );

  it.each(['action-proposed', 'action-decided'])(
    'returns null for a %s event whose action has a state this version does not know',
    (type) => {
      const data = JSON.stringify({ type, action: { ...ACTION, state: 'scheduled' } });
      expect(decodeStreamEvent(`data: ${data}\n\n`)).toBeNull();
    },
  );

  it.each([
    ['tool-start', `"toolCallId":"${TOOL_CALL_ID}","label":""`],
    ['tool-result', `"toolCallId":"${TOOL_CALL_ID}","label":""`],
  ])('rejects a %s event with a blank text field (%s)', (type, fields) => {
    expect(() => decodeStreamEvent(`data: {"type":"${type}",${fields}}\n\n`)).toThrow(ZodError);
  });

  it('reads a tool-result without a state as it was sent: a success, for an older server', () => {
    const event = decodeStreamEvent(
      `data: {"type":"tool-result","toolCallId":"${TOOL_CALL_ID}","label":"a fini"}\n\n`,
    );
    expect(event).toEqual({ type: 'tool-result', toolCallId: TOOL_CALL_ID, label: 'a fini' });
  });

  it.each(['tool-start', 'tool-result'])(
    'ignores a %s line it cannot read, the bubble staying',
    (type) => {
      const data = JSON.stringify({
        type,
        toolCallId: TOOL_CALL_ID,
        label: 'a fini',
        detail: 'a'.repeat(81),
      });
      expect(decodeStreamEvent(`data: ${data}\n\n`)).toEqual({
        type,
        toolCallId: TOOL_CALL_ID,
        label: 'a fini',
      });
    },
  );

  it('ignores the card of a tool-result it cannot read, the bubble staying', () => {
    const data = JSON.stringify({
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a fini',
      state: 'done',
      list: { action: 'added' },
    });
    expect(decodeStreamEvent(`data: ${data}\n\n`)).toEqual({
      type: 'tool-result',
      toolCallId: TOOL_CALL_ID,
      label: 'a fini',
      state: 'done',
    });
  });

  it.each(['reminder', 'timer'] as const)(
    'ignores an unreadable %s card of a tool-result, the bubble staying',
    (field) => {
      const data = JSON.stringify({
        type: 'tool-result',
        toolCallId: TOOL_CALL_ID,
        label: 'a fini',
        state: 'done',
        [field]: { action: 'renamed' },
      });
      expect(decodeStreamEvent(`data: ${data}\n\n`)).toEqual({
        type: 'tool-result',
        toolCallId: TOOL_CALL_ID,
        label: 'a fini',
        state: 'done',
      });
    },
  );

  it.each(['', 'a b', 'x'.repeat(65), 'été', 42])(
    'rejects a tool event whose tool name is malformed (%j)',
    (tool) => {
      for (const type of ['tool-start', 'tool-result']) {
        const data = JSON.stringify({ type, toolCallId: TOOL_CALL_ID, tool, label: 'a' });
        expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
      }
    },
  );

  it('rejects a tool-result whose state is neither done nor failed', () => {
    for (const state of ['running', 'cancelled', 'oups', null]) {
      const data = JSON.stringify({
        type: 'tool-result',
        toolCallId: TOOL_CALL_ID,
        label: 'a fini',
        state,
      });
      expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
    }
  });

  it('rejects a tool event whose label exceeds 200 characters', () => {
    const label = 'a'.repeat(201);
    expect(() =>
      decodeStreamEvent(
        `data: {"type":"tool-start","toolCallId":"${TOOL_CALL_ID}","label":"${label}"}\n\n`,
      ),
    ).toThrow(ZodError);
  });

  it('accepts a tool event whose label is exactly 200 characters', () => {
    const label = 'a'.repeat(200);
    const event = decodeStreamEvent(
      `data: {"type":"tool-start","toolCallId":"${TOOL_CALL_ID}","label":"${label}"}\n\n`,
    );
    expect(event).toEqual({ type: 'tool-start', toolCallId: TOOL_CALL_ID, label });
  });

  it('accepts a tool event label with surrounding spaces and trims it', () => {
    const event = decodeStreamEvent(
      `data: {"type":"tool-start","toolCallId":"${TOOL_CALL_ID}","label":"  a  "}\n\n`,
    );
    expect(event).toEqual({ type: 'tool-start', toolCallId: TOOL_CALL_ID, label: 'a' });
  });

  it('rejects a start event whose identifiers are not uuids', () => {
    expect(() =>
      decodeStreamEvent(
        `data: {"type":"start","userMessageId":"42","assistantMessageId":"${MESSAGE_ID}"}\n\n`,
      ),
    ).toThrow(ZodError);
    expect(() =>
      decodeStreamEvent(
        `data: {"type":"start","userMessageId":"${USER_MESSAGE_ID}","assistantMessageId":"nope"}\n\n`,
      ),
    ).toThrow(ZodError);
  });

  it('leaves out a source of a kind this version does not know, the stream going on', () => {
    const data = JSON.stringify({
      type: 'sources',
      sources: [page(1), { ...page(2), kind: 'video' }, { ...conversation, number: 3 }],
    });
    expect(decodeStreamEvent(`data: ${data}\n\n`)).toEqual({
      type: 'sources',
      sources: [page(1), { ...conversation, number: 3 }],
    });
  });

  it('still rejects sources that are no list', () => {
    const data = JSON.stringify({ type: 'sources', sources: { kind: 'video' } });
    expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
  });

  it('still rejects a damaged source of a kind it knows', () => {
    const data = JSON.stringify({
      type: 'sources',
      sources: [{ ...page(1), url: 'ftp://a.test' }],
    });
    expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
  });

  it('returns null for a memory event of a kind this version does not know', () => {
    const data = JSON.stringify({
      type: 'memory',
      event: { id: ACTION_ID, kind: 'merged', factId: MESSAGE_ID, text: 'a', undone: false },
    });
    expect(decodeStreamEvent(`data: ${data}\n\n`)).toBeNull();
  });

  it.each([
    ['without its event', {}],
    ['whose event is not an object', { event: 'saved' }],
    ['whose event is null', { event: null }],
    ['whose event is a list', { event: [{ kind: 'merged' }] }],
    ['whose event has no kind', { event: { id: ACTION_ID, factId: MESSAGE_ID, text: 'a' } }],
    [
      'whose fact breaks the rules of a fact',
      { event: { id: ACTION_ID, kind: 'saved', factId: MESSAGE_ID, text: 'a\nb', undone: false } },
    ],
    [
      'updating a fact without its former text',
      { event: { id: ACTION_ID, kind: 'updated', factId: MESSAGE_ID, text: 'a', undone: false } },
    ],
  ])('rejects a memory event %s', (_name, fields) => {
    const data = JSON.stringify({ type: 'memory', ...fields });
    expect(() => decodeStreamEvent(`data: ${data}\n\n`)).toThrow(ZodError);
  });

  it('rejects an empty title', () => {
    expect(() => decodeStreamEvent('data: {"type":"title","title":""}\n\n')).toThrow(ZodError);
  });

  it('rejects a whitespace-only title', () => {
    expect(() => decodeStreamEvent('data: {"type":"title","title":"   "}\n\n')).toThrow(ZodError);
  });
});

describe('splitSseBlocks', () => {
  const events: StreamEvent[] = [
    { type: 'delta', text: 'Bon' },
    { type: 'delta', text: 'jour\n\nmonde' },
    { type: 'done', messageId: MESSAGE_ID },
  ];
  const [first, second, third] = events as [StreamEvent, StreamEvent, StreamEvent];

  function consume(stream: string, chunkSize: number): StreamEvent[] {
    const decoded: StreamEvent[] = [];
    let rest = '';
    const drain = (): void => {
      const result = splitSseBlocks(rest);
      rest = result.rest;
      for (const block of result.blocks) {
        const event = decodeStreamEvent(block);
        if (event !== null) decoded.push(event);
      }
    };
    for (let i = 0; i < stream.length; i += chunkSize) {
      rest += stream.slice(i, i + chunkSize);
      drain();
    }
    return decoded;
  }

  const lfStream =
    encodeStreamEvent(first) + ': ping\n\n' + encodeStreamEvent(second) + encodeStreamEvent(third);
  const crlfStream = lfStream.replace(/\n/g, '\r\n');

  it.each([
    ['CRLF', crlfStream],
    ['LF', lfStream],
  ])('recovers all events from a %s stream for every chunk size', (_name, stream) => {
    for (let size = 1; size <= stream.length; size++) {
      expect(consume(stream, size), `chunk size ${String(size)}`).toEqual(events);
    }
  });

  it('returns the buffer as rest when no block is complete', () => {
    const buffer = 'event: delta\ndata: {"type"';
    expect(splitSseBlocks(buffer)).toEqual({ blocks: [], rest: buffer });
  });
});
