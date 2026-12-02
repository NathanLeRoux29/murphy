import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { storedSourceUrls } from './storedSources';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function source(number: number, url: string) {
  return { number, url, title: `Page ${String(number)}`, site: 'exemple.test' };
}

describe('storedSourceUrls', () => {
  let db: Db;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
  });
  afterEach(() => {
    db.close();
  });

  function reply(conversationId: string, sources: ReturnType<typeof source>[]) {
    const { id } = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    db.messages.update(id, { content: 'Voir [1].', status: 'complete', sources });
  }

  it('gives the addresses of the sources saved in the conversation, and of no other', () => {
    const { id } = db.conversations.create();
    const other = db.conversations.create();
    reply(id, [source(1, 'https://exemple.test/a'), source(2, 'https://exemple.test/b')]);
    reply(id, [source(1, 'https://exemple.test/c')]);
    reply(other.id, [source(1, 'https://ailleurs.test/')]);

    expect(storedSourceUrls(db, id)).toEqual([
      'https://exemple.test/a',
      'https://exemple.test/b',
      'https://exemple.test/c',
    ]);
  });

  it('gives nothing for a conversation without sources, or unknown', () => {
    const { id } = db.conversations.create();
    expect(storedSourceUrls(db, id)).toEqual([]);
    expect(storedSourceUrls(db, '00000000-0000-4000-8000-0000000000ff')).toEqual([]);
  });
});
