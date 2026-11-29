import { fileURLToPath } from 'node:url';
import { conversationSchema } from '@murphy/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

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

  it('create returns an untitled conversation with two equal ISO dates', () => {
    const conversation = db.conversations.create();
    expect(conversationSchema.parse(conversation)).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      title: null,
      createdAt: new Date(1_000).toISOString(),
      updatedAt: new Date(1_000).toISOString(),
    });
  });

  it('list sorts by updatedAt descending', () => {
    const a = db.conversations.create();
    clock = 2_000;
    const b = db.conversations.create();
    clock = 3_000;
    db.conversations.rename(a.id, 'renamed');
    const listed = db.conversations.list();
    expect(listed.map((c) => c.id)).toEqual([a.id, b.id]);
    listed.forEach((c) => conversationSchema.parse(c));
  });

  it('get returns undefined for an unknown id', () => {
    expect(db.conversations.get('00000000-0000-4000-8000-0000000000ff')).toBeUndefined();
  });

  it('get returns the stored conversation', () => {
    const created = db.conversations.create();
    expect(db.conversations.get(created.id)).toEqual(created);
  });

  it('rename changes the title and updatedAt', () => {
    const created = db.conversations.create();
    clock = 5_000;
    const renamed = db.conversations.rename(created.id, 'Hello');
    expect(conversationSchema.parse(renamed)).toMatchObject({
      title: 'Hello',
      createdAt: new Date(1_000).toISOString(),
      updatedAt: new Date(5_000).toISOString(),
    });
  });

  it('rename returns undefined for an unknown conversation', () => {
    expect(db.conversations.rename('00000000-0000-4000-8000-0000000000ff', 'x')).toBeUndefined();
  });

  it('setTitleIfEmpty sets the title once and never replaces an existing one', () => {
    const { id } = db.conversations.create();
    expect(db.conversations.setTitleIfEmpty(id, 'First')).toBe(true);
    expect(db.conversations.setTitleIfEmpty(id, 'Second')).toBe(false);
    expect(db.conversations.get(id)?.title).toBe('First');
  });

  it('setTitleIfEmpty does not replace a title set by rename', () => {
    const { id } = db.conversations.create();
    db.conversations.rename(id, 'Manual');
    expect(db.conversations.setTitleIfEmpty(id, 'Auto')).toBe(false);
    expect(db.conversations.get(id)?.title).toBe('Manual');
  });

  it('setTitleIfEmpty returns false for an unknown conversation', () => {
    expect(db.conversations.setTitleIfEmpty('00000000-0000-4000-8000-0000000000ff', 'x')).toBe(
      false,
    );
  });

  it('remove deletes the conversation and its messages', () => {
    const { id } = db.conversations.create();
    db.messages.append({ conversationId: id, role: 'user', content: 'hi', status: 'complete' });
    expect(db.conversations.remove(id)).toBe(true);
    expect(db.conversations.get(id)).toBeUndefined();
    expect(db.messages.list(id)).toEqual([]);
  });

  it('remove returns false for an unknown conversation', () => {
    expect(db.conversations.remove('00000000-0000-4000-8000-0000000000ff')).toBe(false);
  });
});
