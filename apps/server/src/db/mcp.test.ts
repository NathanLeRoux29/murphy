import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CatalogTool } from '../mcp/catalog.js';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function tool(name: string, fields: Partial<CatalogTool> = {}): CatalogTool {
  return {
    name,
    exposedName: `notes__${name}`,
    description: `L’outil ${name}.`,
    inputSchema: '{"type":"object"}',
    readOnly: false,
    fingerprint: `empreinte-${name}`,
    enabled: true,
    confirm: true,
    confirmRestored: false,
    review: null,
    changes: [],
    previousDescription: null,
    refused: null,
    present: true,
    position: 0,
    ...fields,
  };
}

const REMOTE = {
  name: 'Notes de test',
  prefix: 'notes',
  url: 'https://notes.example.com/mcp',
  authHeader: null,
  secret: 'cle-secrete',
};

describe('McpStore', () => {
  let db: Db;
  let clock: number;
  let ids: number;

  beforeEach(() => {
    clock = 1_000;
    ids = 0;
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => clock,
      newId: () => {
        ids += 1;
        return `00000000-0000-4000-8000-${String(ids).padStart(12, '0')}`;
      },
    });
  });

  afterEach(() => {
    db.close();
  });

  it('adds an online server with its tools, connected since its adding', () => {
    const server = db.mcp.addRemote({
      ...REMOTE,
      tools: [tool('notes_search', { position: 0 }), tool('note_create', { position: 1 })],
    });
    expect(server).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Notes de test',
      prefix: 'notes',
      kind: 'remote',
      url: REMOTE.url,
      authHeader: null,
      secret: 'cle-secrete',
      state: 'connected',
      stateSince: 1_000,
      error: null,
      createdAt: 1_000,
    });
    expect(db.mcp.servers()).toEqual([server]);
    expect(db.mcp.server(server.id)).toEqual(server);
    expect(db.mcp.tools(server.id).map((saved) => saved.name)).toEqual([
      'notes_search',
      'note_create',
    ]);
    expect(db.mcp.tools(server.id)[0]).toEqual(tool('notes_search', { position: 0 }));
  });

  it('tells a name taken without its case, and gives the prefixes taken', () => {
    db.mcp.addRemote({ ...REMOTE, tools: [] });
    expect(db.mcp.nameTaken('NOTES DE TEST')).toBe(true);
    expect(db.mcp.nameTaken('Autres notes')).toBe(false);
    expect(db.mcp.prefixes()).toEqual(new Set(['notes']));
    expect(() =>
      db.mcp.addRemote({ ...REMOTE, name: 'notes de test', prefix: 'n2', tools: [] }),
    ).toThrow();
  });

  it('changes the state, its date only when it changes', () => {
    const { id } = db.mcp.addRemote({ ...REMOTE, tools: [] });
    clock = 2_000;
    db.mcp.setState(id, 'connected', null);
    expect(db.mcp.server(id)).toMatchObject({ state: 'connected', stateSince: 1_000 });
    db.mcp.setState(id, 'unreachable', null);
    expect(db.mcp.server(id)).toMatchObject({ state: 'unreachable', stateSince: 2_000 });
    clock = 3_000;
    db.mcp.setState(id, 'error', 'refused_key');
    expect(db.mcp.server(id)).toMatchObject({
      state: 'error',
      error: 'refused_key',
      stateSince: 3_000,
    });
    db.mcp.setState(id, 'connected', null);
    expect(db.mcp.server(id)).toMatchObject({ state: 'connected', error: null });
  });

  it('saves a reading of the tools, and updates the switches of one', () => {
    const { id } = db.mcp.addRemote({ ...REMOTE, tools: [tool('a', { position: 0 })] });
    clock = 2_000;
    db.mcp.saveTools(id, [
      tool('b', { position: 0, enabled: false, review: 'new' }),
      tool('a', { position: 1, review: 'changed', changes: ['description', 'schema'] }),
    ]);
    expect(db.mcp.tools(id).map((saved) => [saved.name, saved.review, saved.changes])).toEqual([
      ['b', 'new', []],
      ['a', 'changed', ['description', 'schema']],
    ]);
    db.mcp.updateTool(id, 'b', { enabled: true, review: null });
    expect(db.mcp.tools(id)[0]).toMatchObject({ enabled: true, review: null });
    expect(db.mcp.tool(id, 'a')).toMatchObject({ changes: ['description', 'schema'] });
    expect(db.mcp.tool(id, 'nope')).toBeUndefined();
  });

  it('counts the active tools of every server: on, present, not refused', () => {
    const first = db.mcp.addRemote({
      ...REMOTE,
      tools: [
        tool('a'),
        tool('b', { enabled: false }),
        tool('c', { present: false }),
        tool('d', { refused: 'too_big', inputSchema: null }),
        tool('e', { review: 'changed' }),
      ],
    });
    db.mcp.addRemote({
      ...REMOTE,
      name: 'Autres',
      prefix: 'autres',
      tools: [tool('a', { exposedName: 'autres__a' })],
    });
    expect(db.mcp.activeToolCount()).toBe(3);
    expect(db.mcp.activeToolCount(first.id)).toBe(1);
  });

  it('replaces the key, and removes a server with its tools', () => {
    const { id } = db.mcp.addRemote({ ...REMOTE, tools: [tool('a')] });
    db.mcp.setKey(id, { secret: 'autre', authHeader: 'X-API-Key' });
    expect(db.mcp.server(id)).toMatchObject({ secret: 'autre', authHeader: 'X-API-Key' });
    expect(db.mcp.remove(id)).toBe(true);
    expect(db.mcp.server(id)).toBeUndefined();
    expect(db.mcp.tools(id)).toEqual([]);
    expect(db.mcp.remove(id)).toBe(false);
  });

  it('reads a list of changes it cannot read as none', () => {
    const { id } = db.mcp.addRemote({ ...REMOTE, tools: [tool('a')] });
    db.mcp.saveTools(id, [{ ...tool('a'), changes: ['autre' as 'schema'] }]);
    expect(db.mcp.tool(id, 'a')?.changes).toEqual([]);
  });
});

describe('McpStore on a file', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-mcp-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function stored(file: string, marker: string): boolean {
    return [file, `${file}-wal`]
      .filter((candidate) => fs.existsSync(candidate))
      .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
  }

  it('leaves no trace of a replaced or removed key, in the file nor in the log', () => {
    const file = path.join(dir, 'murphy.sqlite');
    const db = createDb(file, { migrationsFolder });
    const first = 'cle-effacee-zqxjkv';
    const second = 'cle-effacee-wqpzlk';
    const { id } = db.mcp.addRemote({ ...REMOTE, secret: first, tools: [] });
    expect(stored(file, first)).toBe(true);
    db.mcp.setKey(id, { secret: second, authHeader: null });
    expect(stored(file, first)).toBe(false);
    db.mcp.remove(id);
    expect(stored(file, second)).toBe(false);
    db.close();
  });
});
