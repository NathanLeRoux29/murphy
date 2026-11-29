import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { messageSchema } from '@murphy/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

function makeIds(start = 0, step = 1) {
  let counter = start;
  return () => {
    counter += step;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  };
}

describe('MessageStore (in memory)', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock, newId: makeIds() });
  });
  afterEach(() => {
    db.close();
  });

  function seedBystander() {
    const conversation = db.conversations.create();
    const message = db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'bystander',
      status: 'complete',
    });
    const snapshot = db.conversations.get(conversation.id);
    return {
      expectUntouched() {
        expect(db.conversations.get(conversation.id)).toEqual(snapshot);
        expect(db.messages.list(conversation.id)).toEqual([message]);
        expect(db.messages.last(conversation.id)).toEqual(message);
      },
    };
  }

  it('append stores the message and bumps only its conversation updatedAt', () => {
    const bystander = seedBystander();
    const a = db.conversations.create();
    clock = 2_000;
    const m1 = db.messages.append({
      conversationId: a.id,
      role: 'user',
      content: 'one',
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
    bystander.expectUntouched();
  });

  it('append on an unknown conversation throws a foreign key error', () => {
    expect(() =>
      db.messages.append({
        conversationId: UNKNOWN_ID,
        role: 'user',
        content: 'x',
        status: 'complete',
      }),
    ).toThrow(/FOREIGN KEY/);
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

  it('list and last follow seq, not id or date', () => {
    // ids decrease and the clock goes backwards: ordering by id or createdAt would reverse the result.
    const reversed = createDb(':memory:', {
      migrationsFolder,
      now: () => clock,
      newId: makeIds(1_000, -1),
    });
    const { id } = reversed.conversations.create();
    for (const content of ['a', 'b', 'c']) {
      clock -= 100;
      reversed.messages.append({ conversationId: id, role: 'user', content, status: 'complete' });
    }
    expect(reversed.messages.list(id).map((m) => m.content)).toEqual(['a', 'b', 'c']);
    expect(reversed.messages.last(id)?.content).toBe('c');
    reversed.close();
  });

  it('update changes content and status and bumps only its conversation updatedAt', () => {
    const bystander = seedBystander();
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
    bystander.expectUntouched();
  });

  it('update returns undefined for an unknown or removed message', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'user',
      content: 'x',
      status: 'complete',
    });
    expect(db.messages.update(UNKNOWN_ID, { content: 'y', status: 'error' })).toBeUndefined();
    db.conversations.remove(id);
    expect(db.messages.update(message.id, { content: 'y', status: 'error' })).toBeUndefined();
    bystander.expectUntouched();
  });

  it('last returns the latest message, or undefined on an empty conversation', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    expect(db.messages.last(id)).toBeUndefined();
    db.messages.append({ conversationId: id, role: 'user', content: 'a', status: 'complete' });
    db.messages.append({ conversationId: id, role: 'assistant', content: 'b', status: 'complete' });
    expect(db.messages.last(id)?.content).toBe('b');
    bystander.expectUntouched();
  });
});

describe('MessageStore (file database)', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    file = path.join(dir, 'murphy.sqlite');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('numbers seq from 1 independently in each conversation', () => {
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

  it('append is atomic: a failing conversation update leaves no message row', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const raw = new Database(file);
    raw.exec(
      "CREATE TRIGGER boom BEFORE UPDATE ON conversations BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    expect(() =>
      db.messages.append({ conversationId: id, role: 'user', content: 'x', status: 'complete' }),
    ).toThrow(/boom/);
    expect(raw.prepare('SELECT count(*) AS n FROM messages').get()).toEqual({ n: 0 });
    raw.close();
    db.close();
  });

  it('update is atomic: a failing conversation update leaves the message unchanged', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'before',
      status: 'interrupted',
    });
    const raw = new Database(file);
    raw.exec(
      "CREATE TRIGGER boom BEFORE UPDATE ON conversations BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    expect(() => db.messages.update(message.id, { content: 'after', status: 'complete' })).toThrow(
      /boom/,
    );
    raw.close();
    expect(db.messages.list(id)).toEqual([message]);
    db.close();
  });
});
