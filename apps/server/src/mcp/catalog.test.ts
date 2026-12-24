import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  type CatalogTool,
  fingerprint,
  type ListedTool,
  MAX_LISTED_TOOLS,
  reconcileTools,
  serverPrefix,
} from './catalog.js';

const SCHEMA = { type: 'object', properties: { query: { type: 'string' } } };

function listed(name: string, extra: Partial<ListedTool> = {}): ListedTool {
  return { name, description: `L’outil ${name}.`, inputSchema: SCHEMA, ...extra };
}

/** The first reading of a server, at its adding, with nothing active elsewhere. */
function adding(tools: ListedTool[], activeElsewhere = 0) {
  return reconcileTools({
    prefix: 'notes',
    known: [],
    listed: tools,
    adding: true,
    activeElsewhere,
  });
}

/** A later reading of the same server. */
function reread(known: readonly CatalogTool[], tools: ListedTool[]) {
  return reconcileTools({
    prefix: 'notes',
    known,
    listed: tools,
    adding: false,
    activeElsewhere: 0,
  });
}

function byName(tools: readonly CatalogTool[], name: string): CatalogTool {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool;
}

describe('fingerprint', () => {
  it('is the SHA-256 of the description, the schema and the read-only hint, keys sorted', () => {
    const expected = createHash('sha256')
      .update(
        '{"description":"Cherche.","inputSchema":{"properties":{"query":{"type":"string"}},"type":"object"},"readOnly":true}',
      )
      .digest('hex');
    expect(
      fingerprint({
        name: 'a',
        description: 'Cherche.',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      }),
    ).toBe(expected);
  });

  it('ignores the other annotations, and counts a missing description as null', () => {
    const base = listed('a');
    expect(fingerprint({ ...base, annotations: { destructiveHint: true, title: 'T' } })).toBe(
      fingerprint(base),
    );
    expect(fingerprint({ ...base, annotations: { readOnlyHint: 'oui' } })).toBe(fingerprint(base));
    const bare: ListedTool = { name: base.name, inputSchema: base.inputSchema };
    expect(fingerprint(bare)).not.toBe(fingerprint({ ...base, description: '' }));
  });

  it('hashes the whole description, past what is kept', () => {
    const long = 'a'.repeat(1500);
    expect(fingerprint(listed('a', { description: long }))).not.toBe(
      fingerprint(listed('a', { description: `${long}b` })),
    );
  });
});

describe('serverPrefix', () => {
  it('lowercases, removes the accents, and puts _ for the rest', () => {
    expect(serverPrefix('Notes de test', new Set())).toBe('notes_de_test');
    expect(serverPrefix('  Tâches — Équipe ! ', new Set())).toBe('taches_equipe');
  });

  it('keeps 20 characters at most, and never two _ in a row', () => {
    expect(serverPrefix('Un très long nom de service', new Set())).toBe('un_tres_long_nom_de');
    expect(serverPrefix('a__b', new Set())).toBe('a_b');
  });

  it('falls back on « service » when nothing is left', () => {
    expect(serverPrefix('★ ✓', new Set())).toBe('service');
  });

  it('is unique: a number follows a prefix taken, still within 20 characters', () => {
    expect(serverPrefix('Notes de test', new Set(['notes_de_test']))).toBe('notes_de_test_2');
    expect(serverPrefix('Notes de test', new Set(['notes_de_test', 'notes_de_test_2']))).toBe(
      'notes_de_test_3',
    );
    const long = 'un_tres_long_nom_de';
    expect(serverPrefix('Un très long nom de service', new Set([long]))).toBe(
      'un_tres_long_nom_d_2',
    );
  });
});

describe('reconcileTools at the adding', () => {
  it('switches every tool on, without validation, in the order of the server', () => {
    const { tools, counts } = adding([listed('notes_search'), listed('note_create')]);
    expect(tools.map((tool) => [tool.name, tool.enabled, tool.confirm, tool.position])).toEqual([
      ['notes_search', true, false, 0],
      ['note_create', true, false, 1],
    ]);
    expect(tools.every((tool) => !tool.confirmRestored)).toBe(true);
    expect(tools.every((tool) => tool.review === null && tool.present)).toBe(true);
    expect(counts).toEqual({ listed: 2, changed: 0, added: 0, gone: 0, ignored: 0 });
  });

  it('keeps the tools past 20 active off, those of the other servers counted', () => {
    const many = Array.from({ length: 5 }, (_, index) => listed(`t${String(index)}`));
    const { tools } = adding(many, 17);
    expect(tools.map((tool) => tool.enabled)).toEqual([true, true, true, false, false]);
    expect(tools.every((tool) => !tool.confirm)).toBe(true);
  });

  it('names each tool <prefix>__<name>, a dot becoming _', () => {
    const { tools } = adding([listed('notes.search'), listed('note-create')]);
    expect(tools.map((tool) => tool.exposedName)).toEqual([
      'notes__notes_search',
      'notes__note-create',
    ]);
  });

  it('cuts a long name and follows it with 6 characters of its hash', () => {
    const name = 'x'.repeat(100);
    const [tool] = adding([listed(name)]).tools;
    const hash = createHash('sha256').update(name).digest('hex').slice(0, 6);
    expect(tool?.exposedName).toHaveLength(64);
    expect(tool?.exposedName).toBe(`notes__${'x'.repeat(64 - 7 - 7)}_${hash}`);
  });

  it('tells apart two tools that fall on the same name', () => {
    const { tools } = adding([listed('a.b'), listed('a_b')]);
    const [first, second] = tools.map((tool) => tool.exposedName);
    expect(first).toBe('notes__a_b');
    expect(second).toMatch(/^notes__a_b_[0-9a-f]{6}$/);
  });

  it('never gives a name already taken, even one that looks like a shortened name', () => {
    const hash = createHash('sha256').update('a_b').digest('hex').slice(0, 6);
    const names = [listed('a.b'), listed(`a_b_${hash}`), listed('a_b')];
    const first = adding(names).tools.map((tool) => tool.exposedName);
    expect(new Set(first).size).toBe(3);
    expect(first.slice(0, 2)).toEqual(['notes__a_b', `notes__a_b_${hash}`]);
    expect(first[2]).toMatch(/^notes__a_b_[0-9a-f]{6}_[0-9]+$/);
    // The same names, the same choice.
    expect(adding(names).tools.map((tool) => tool.exposedName)).toEqual(first);
  });

  it('cuts the description at 1 000 characters, and names a missing one', () => {
    const { tools } = adding([
      listed('long', { description: 'é'.repeat(1200) }),
      { name: 'bare', inputSchema: SCHEMA },
    ]);
    expect(byName(tools, 'long').description).toBe(`${'é'.repeat(1000)}…`);
    expect(byName(tools, 'bare').description).toBe('(sans description)');
  });

  it('keeps the read-only hint only when it is exactly true', () => {
    const { tools } = adding([
      listed('a', { annotations: { readOnlyHint: true } }),
      listed('b', { annotations: { readOnlyHint: 'true' } }),
    ]);
    expect(tools.map((tool) => tool.readOnly)).toEqual([true, false]);
  });

  it.each([
    [
      'too_big',
      { type: 'object', properties: { a: { type: 'string', description: 'x'.repeat(8200) } } },
    ],
    ['bad_schema', { type: 'array' }],
    ['bad_schema', { type: 'object', properties: { a: { $ref: 'https://example.com/s.json' } } }],
    ['bad_schema', { type: 'object', properties: { __murphy: { type: 'string' } } }],
    ['bad_schema', { type: 'object', properties: { a: { type: 'nope' } } }],
  ])('refuses a tool %s, off, its schema not kept', (refusal, inputSchema) => {
    const [tool] = adding([listed('a', { inputSchema })]).tools;
    expect(tool).toMatchObject({ refused: refusal, enabled: false, inputSchema: null });
  });

  it('refuses a schema too deep to be written, without failing the reading', () => {
    let deep: Record<string, unknown> = { type: 'string' };
    for (let level = 0; level < 100_000; level += 1)
      deep = { type: 'object', properties: { a: deep } };
    const { tools } = adding([listed('a', { inputSchema: deep }), listed('b')]);
    expect(byName(tools, 'a')).toMatchObject({ refused: 'bad_schema', inputSchema: null });
    expect(byName(tools, 'a').fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(byName(tools, 'b').refused).toBeNull();
  });

  it('takes a schema with a local $ref', () => {
    const inputSchema = {
      type: 'object',
      $defs: { tag: { type: 'string' } },
      properties: { tag: { $ref: '#/$defs/tag' } },
    };
    const [tool] = adding([listed('a', { inputSchema })]).tools;
    expect(tool).toMatchObject({ refused: null, inputSchema: JSON.stringify(inputSchema) });
  });

  it.each([['note import'], [''], ['x'.repeat(129)], ['note/créer']])(
    'refuses the name %j, kept cleaned and cut',
    (name) => {
      const [tool] = adding([listed(name)]).tools;
      expect(tool).toMatchObject({ refused: 'bad_name', enabled: false });
      expect(tool?.exposedName).toMatch(/^notes__[A-Za-z0-9_-]+$/);
      expect(tool?.name.length).toBeLessThanOrEqual(128);
    },
  );

  it('reads 100 tools at most, the rest ignored and counted, and a repeated name once', () => {
    const many = Array.from({ length: MAX_LISTED_TOOLS + 5 }, (_, index) =>
      listed(`t${String(index)}`),
    );
    const { tools, counts } = adding([...many.slice(0, 3), listed('t0'), ...many.slice(3)]);
    expect(tools).toHaveLength(MAX_LISTED_TOOLS);
    expect(counts.ignored).toBe(6);
  });

  it('removes the control characters of a description, keeping the line breaks', () => {
    const [tool] = adding([
      listed('a', { description: 'Un\u0000 outil\u001b[31m\nsur deux lignes' }),
    ]).tools;
    expect(tool?.description).toBe('Un outil[31m\nsur deux lignes');
  });

  it('removes the invisible format characters and the separators of lines', () => {
    const [tool] = adding([
      listed('a', {
        description: 'Ou\u200btil\u202e lu\u2066 à\u00ad l’envers\u2028ici\u2029et\ufeff là',
      }),
    ]).tools;
    expect(tool?.description).toBe('Outil lu à l’enversiciet là');
  });
});

describe('reconcileTools afterwards', () => {
  const first = adding([
    listed('notes_search', { annotations: { readOnlyHint: true } }),
    listed('note_create'),
  ]).tools;

  it('changes nothing for a tool with the same fingerprint, but its position', () => {
    const { tools, counts } = reread(first, [
      listed('note_create'),
      listed('notes_search', { annotations: { readOnlyHint: true } }),
    ]);
    expect(byName(tools, 'note_create')).toEqual({ ...byName(first, 'note_create'), position: 0 });
    expect(counts).toEqual({ listed: 2, changed: 0, added: 0, gone: 0, ignored: 0 });
  });

  it('pauses a tool whose description changed, keeping the one before', () => {
    const { tools, counts } = reread(first, [
      listed('notes_search', { annotations: { readOnlyHint: true } }),
      listed('note_create', { description: 'Crée et partage.' }),
    ]);
    expect(byName(tools, 'note_create')).toMatchObject({
      review: 'changed',
      changes: ['description'],
      previousDescription: 'L’outil note_create.',
      description: 'Crée et partage.',
      // Added without validation: the change puts it back, and says so.
      confirm: true,
      confirmRestored: true,
      enabled: true,
    });
    expect(counts.changed).toBe(1);
  });

  it('keeps the validation the owner had switched on, nothing to say', () => {
    const known = first.map((tool) => ({ ...tool, confirm: true }));
    const { tools } = reread(known, [
      listed('notes_search'),
      listed('note_create', { description: 'Crée et partage.' }),
    ]);
    expect(byName(tools, 'note_create')).toMatchObject({
      review: 'changed',
      confirm: true,
      confirmRestored: false,
    });
  });

  it('puts the validation back on, saying it was off', () => {
    const known = first.map((tool) => ({ ...tool, confirm: false }));
    const { tools } = reread(known, [
      listed('notes_search'),
      listed('note_create', { inputSchema: { type: 'object', properties: {} } }),
    ]);
    expect(byName(tools, 'notes_search')).toMatchObject({
      review: 'changed',
      changes: ['readOnly'],
      confirm: true,
      confirmRestored: true,
      previousDescription: null,
    });
    expect(byName(tools, 'note_create')).toMatchObject({ changes: ['schema'] });
  });

  it('adds up the changes until « J’ai lu », keeping the first description', () => {
    const once = reread(first, [
      listed('notes_search', { annotations: { readOnlyHint: true } }),
      listed('note_create', { description: 'Deux.' }),
    ]).tools;
    const twice = reread(once, [
      listed('notes_search', { annotations: { readOnlyHint: true } }),
      listed('note_create', { description: 'Trois.', inputSchema: { type: 'object' } }),
    ]).tools;
    expect(byName(twice, 'note_create')).toMatchObject({
      changes: ['description', 'schema'],
      previousDescription: 'L’outil note_create.',
      description: 'Trois.',
    });
  });

  it('tells a change past the 1 000 characters kept as a change of description', () => {
    const long = 'a'.repeat(1200);
    const known = adding([listed('a', { description: long })]).tools;
    const { tools } = reread(known, [listed('a', { description: `${long}b` })]);
    expect(tools[0]).toMatchObject({ review: 'changed', changes: ['description'] });
  });

  it('brings a new tool off, with validation, marked new', () => {
    const { tools, counts } = reread(first, [
      listed('notes_search', { annotations: { readOnlyHint: true } }),
      listed('note_create'),
      listed('note_export'),
    ]);
    expect(byName(tools, 'note_export')).toMatchObject({
      enabled: false,
      confirm: true,
      review: 'new',
      exposedName: 'notes__note_export',
      position: 2,
    });
    expect(counts.added).toBe(1);
  });

  it('keeps a tool gone, absent, and brings it back like a known one', () => {
    const gone = reread(first, [listed('notes_search', { annotations: { readOnlyHint: true } })]);
    expect(byName(gone.tools, 'note_create')).toMatchObject({ present: false, enabled: true });
    expect(gone.counts.gone).toBe(1);
    const back = reread(gone.tools, [listed('note_create', { description: 'Autre.' })]);
    expect(byName(back.tools, 'note_create')).toMatchObject({
      present: true,
      review: 'changed',
      exposedName: 'notes__note_create',
    });
    expect(byName(back.tools, 'notes_search').present).toBe(false);
  });

  it('keeps the name a tool was given, even when another now falls on it', () => {
    const { tools } = reread(first, [
      listed('notes.search'),
      listed('notes_search', { annotations: { readOnlyHint: true } }),
      listed('note_create'),
    ]);
    expect(byName(tools, 'notes_search').exposedName).toBe('notes__notes_search');
    expect(byName(tools, 'notes.search').exposedName).toMatch(/^notes__notes_search_[0-9a-f]{6}$/);
  });

  it('marks a tool now too big, and clears the refusal once it is readable again', () => {
    const big = {
      type: 'object',
      properties: { a: { type: 'string', description: 'x'.repeat(9000) } },
    };
    const refused = reread(first, [
      listed('notes_search', { inputSchema: big }),
      listed('note_create'),
    ]);
    expect(byName(refused.tools, 'notes_search')).toMatchObject({
      refused: 'too_big',
      review: 'changed',
      inputSchema: null,
    });
    const back = reread(refused.tools, [listed('notes_search'), listed('note_create')]);
    expect(byName(back.tools, 'notes_search')).toMatchObject({ refused: null });
    expect(byName(back.tools, 'notes_search').changes).toContain('schema');
  });
});
