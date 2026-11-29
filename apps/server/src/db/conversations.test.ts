import { fileURLToPath } from 'node:url';
import { conversationSchema } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

describe('ConversationStore', () => {
  let db: Db;
  let clock: number;
  let counter: number;

  beforeEach(() => {
    clock = 1_000;
    counter = 0;
    db = createDb(':memory:', {
      migrationsFolder,
      now: () => clock,
      newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    });
  });
  afterEach(() => {
    db.close();
  });

  /** A second conversation holding one message, to prove other operations leave it untouched. */
  function seedBystander() {
    const conversation = db.conversations.create();
    const message = db.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'bystander',
      status: 'complete',
    });
    return {
      conversation: db.conversations.get(conversation.id),
      message,
      expectUntouched() {
        expect(db.conversations.get(conversation.id)).toEqual(this.conversation);
        expect(db.messages.list(conversation.id)).toEqual([message]);
      },
    };
  }

  it('create returns an untitled conversation with two equal ISO dates', () => {
    const conversation = db.conversations.create();
    expect(conversationSchema.parse(conversation)).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      title: null,
      createdAt: new Date(1_000).toISOString(),
      updatedAt: new Date(1_000).toISOString(),
    });
  });

  it('list sorts by updatedAt descending (middle conversation touched)', () => {
    const a = db.conversations.create();
    clock = 2_000;
    const b = db.conversations.create();
    clock = 3_000;
    const c = db.conversations.create();
    clock = 4_000;
    db.conversations.rename(b.id, 'touched');
    const listed = db.conversations.list();
    expect(listed.map((x) => x.id)).toEqual([b.id, c.id, a.id]);
    listed.forEach((x) => conversationSchema.parse(x));
  });

  it('list breaks ties by createdAt then id, both descending', () => {
    const a = db.conversations.create();
    clock = 2_000;
    const b = db.conversations.create();
    clock = 3_000;
    db.conversations.rename(a.id, 'a');
    db.conversations.rename(b.id, 'b');
    // same updatedAt: b was created later so it comes first
    expect(db.conversations.list().map((x) => x.id)).toEqual([b.id, a.id]);
    clock = 1_000;
    const c = db.conversations.create();
    clock = 5_000;
    db.conversations.rename(c.id, 'c');
    db.conversations.rename(a.id, 'a');
    db.conversations.rename(b.id, 'b');
    // same updatedAt everywhere: b is newest; a and c share createdAt, so the higher id (c) first
    expect(db.conversations.list().map((x) => x.id)).toEqual([b.id, c.id, a.id]);
  });

  it('get returns undefined for an unknown id', () => {
    const bystander = seedBystander();
    expect(db.conversations.get(UNKNOWN_ID)).toBeUndefined();
    bystander.expectUntouched();
  });

  it('get returns the right conversation among several', () => {
    const bystander = seedBystander();
    const created = db.conversations.create();
    expect(db.conversations.get(created.id)).toEqual(created);
    bystander.expectUntouched();
  });

  it('rename changes the title and updatedAt only for the target', () => {
    const bystander = seedBystander();
    const created = db.conversations.create();
    clock = 5_000;
    const renamed = db.conversations.rename(created.id, 'Hello');
    expect(conversationSchema.parse(renamed)).toMatchObject({
      title: 'Hello',
      createdAt: new Date(1_000).toISOString(),
      updatedAt: new Date(5_000).toISOString(),
    });
    bystander.expectUntouched();
  });

  it('rename returns undefined for an unknown conversation', () => {
    const bystander = seedBystander();
    expect(db.conversations.rename(UNKNOWN_ID, 'x')).toBeUndefined();
    bystander.expectUntouched();
  });

  it('setTitleIfEmpty sets the title once and never replaces an existing one', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    expect(db.conversations.setTitleIfEmpty(id, 'First')).toBe(true);
    expect(db.conversations.setTitleIfEmpty(id, 'Second')).toBe(false);
    expect(db.conversations.get(id)?.title).toBe('First');
    bystander.expectUntouched();
  });

  it('setTitleIfEmpty does not bump updatedAt, so it never reorders the list', () => {
    const a = db.conversations.create();
    clock = 2_000;
    const b = db.conversations.create();
    clock = 9_000;
    expect(db.conversations.setTitleIfEmpty(a.id, 'Auto')).toBe(true);
    expect(db.conversations.get(a.id)?.updatedAt).toBe(a.updatedAt);
    expect(db.conversations.list().map((x) => x.id)).toEqual([b.id, a.id]);
  });

  it('setTitleIfEmpty does not replace a title set by rename', () => {
    const { id } = db.conversations.create();
    db.conversations.rename(id, 'Manual');
    expect(db.conversations.setTitleIfEmpty(id, 'Auto')).toBe(false);
    expect(db.conversations.get(id)?.title).toBe('Manual');
  });

  it('setTitleIfEmpty returns false for an unknown conversation', () => {
    const bystander = seedBystander();
    expect(db.conversations.setTitleIfEmpty(UNKNOWN_ID, 'x')).toBe(false);
    bystander.expectUntouched();
  });

  it('remove deletes the conversation and its messages only', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    db.messages.append({ conversationId: id, role: 'user', content: 'hi', status: 'complete' });
    expect(db.conversations.remove(id)).toBe(true);
    expect(db.conversations.get(id)).toBeUndefined();
    expect(db.messages.list(id)).toEqual([]);
    bystander.expectUntouched();
  });

  it('remove returns false for an unknown conversation', () => {
    const bystander = seedBystander();
    expect(db.conversations.remove(UNKNOWN_ID)).toBe(false);
    bystander.expectUntouched();
  });
});
