import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { messageSchema } from '@murphy/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

describe('MessageStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock, newId: makeIds() });
  });
  afterEach(() => {
    db.close();
  });

  it('append numbers seq from 1 per conversation and bumps updatedAt', () => {
    const a = db.conversations.create();
    const b = db.conversations.create();
    clock = 2_000;
    const m1 = db.messages.append({
      conversationId: a.id,
      role: 'user',
      content: 'one',
      status: 'complete',
    });
    db.messages.append({
      conversationId: a.id,
      role: 'assistant',
      content: 'two',
      status: 'complete',
    });
    db.messages.append({
      conversationId: b.id,
      role: 'user',
      content: 'other',
      status: 'complete',
    });
    expect(messageSchema.parse(m1)).toMatchObject({
      conversationId: a.id,
      role: 'user',
      content: 'one',
      status: 'complete',
      createdAt: new Date(2_000).toISOString(),
    });
    expect(db.conversations.get(a.id)?.updatedAt).toBe(new Date(2_000).toISOString());
    expect(db.messages.list(a.id).map((m) => m.content)).toEqual(['one', 'two']);
    expect(db.messages.list(b.id).map((m) => m.content)).toEqual(['other']);
  });

  it('append on an unknown conversation throws', () => {
    expect(() =>
      db.messages.append({
        conversationId: '00000000-0000-4000-8000-0000000000ff',
        role: 'user',
        content: 'x',
        status: 'complete',
      }),
    ).toThrow();
  });

  it('list keeps insertion order even with a frozen clock', () => {
    const { id } = db.conversations.create();
    for (const content of ['a', 'b', 'c', 'd']) {
      db.messages.append({ conversationId: id, role: 'user', content, status: 'complete' });
    }
    const listed = db.messages.list(id);
    expect(listed.map((m) => m.content)).toEqual(['a', 'b', 'c', 'd']);
    listed.forEach((m) => messageSchema.parse(m));
  });

  it('update changes content and status and bumps conversation updatedAt', () => {
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    clock = 9_000;
    const updated = db.messages.update(message.id, { content: 'done', status: 'complete' });
    expect(messageSchema.parse(updated)).toMatchObject({
      id: message.id,
      content: 'done',
      status: 'complete',
      createdAt: message.createdAt,
    });
    expect(db.conversations.get(id)?.updatedAt).toBe(new Date(9_000).toISOString());
  });

  it('update returns undefined for an unknown or removed message', () => {
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'user',
      content: 'x',
      status: 'complete',
    });
    expect(
      db.messages.update('00000000-0000-4000-8000-0000000000ff', { content: 'y', status: 'error' }),
    ).toBeUndefined();
    db.conversations.remove(id);
    expect(db.messages.update(message.id, { content: 'y', status: 'error' })).toBeUndefined();
  });

  it('last returns the latest message, or undefined on an empty conversation', () => {
    const { id } = db.conversations.create();
    expect(db.messages.last(id)).toBeUndefined();
    db.messages.append({ conversationId: id, role: 'user', content: 'a', status: 'complete' });
    db.messages.append({ conversationId: id, role: 'assistant', content: 'b', status: 'complete' });
    expect(db.messages.last(id)?.content).toBe('b');
  });
});

describe('database constraints and lifecycle', () => {
  it('rejects an invalid role or status at the database level', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    const file = path.join(dir, 'raw.sqlite');
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    db.close();
    const raw = new Database(file);
    const insert = (role: string, status: string, seq: number) =>
      raw
        .prepare(
          "INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) VALUES (?, ?, ?, '', ?, 0, ?)",
        )
        .run(`m${String(seq)}`, id, role, status, seq);
    expect(() => insert('system', 'complete', 1)).toThrow(/CHECK/);
    expect(() => insert('user', 'weird', 2)).toThrow(/CHECK/);
    expect(() => insert('user', 'complete', 3)).not.toThrow();
    expect(() => insert('user', 'complete', 3)).toThrow(/UNIQUE|PRIMARY/);
    raw.close();
  });

  it('numbers seq from 1 independently in each conversation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    const file = path.join(dir, 'seq.sqlite');
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const a = db.conversations.create();
    const b = db.conversations.create();
    for (const conversationId of [a.id, a.id, b.id]) {
      db.messages.append({ conversationId, role: 'user', content: 'x', status: 'complete' });
    }
    db.close();
    const raw = new Database(file);
    const rows = raw
      .prepare('SELECT conversation_id AS c, seq FROM messages ORDER BY conversation_id, seq')
      .all();
    raw.close();
    expect(rows).toEqual([
      { c: a.id, seq: 1 },
      { c: a.id, seq: 2 },
      { c: b.id, seq: 1 },
    ]);
  });

  it('keeps data after close and reopen, and creates the parent folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    const file = path.join(dir, 'nested', 'murphy.sqlite');
    const first = createDb(file, { migrationsFolder, newId: makeIds() });
    const conversation = first.conversations.create();
    first.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'persisted',
      status: 'complete',
    });
    first.close();
    const second = createDb(file, { migrationsFolder });
    expect(second.conversations.get(conversation.id)).toEqual(conversation);
    expect(second.messages.list(conversation.id).map((m) => m.content)).toEqual(['persisted']);
    second.close();
  });

  it('applies migrations twice in a row without error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    const file = path.join(dir, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    expect(() => {
      createDb(file, { migrationsFolder }).close();
    }).not.toThrow();
  });
});
