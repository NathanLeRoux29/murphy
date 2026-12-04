import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';
import { ftsQuery, MAX_SEARCH_WORDS } from './messageSearch';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

describe('the better-sqlite3 of the project', () => {
  it('is built with FTS5', () => {
    const raw = new Database(':memory:');
    const options = raw.pragma('compile_options', { simple: false }) as {
      compile_options: string;
    }[];
    expect(options.map((option) => option.compile_options)).toContain('ENABLE_FTS5');
    raw.close();
  });
});

describe('ftsQuery', () => {
  it('quotes every word, as a prefix from three letters on, all of them required', () => {
    expect(ftsQuery('recette far breton', 'all')).toBe('"recette"* "far"* "breton"*');
  });

  it('keeps short words whole when every word is required', () => {
    expect(ftsQuery('de la pâte', 'all')).toBe('"de" "la" "pâte"*');
  });

  it('makes any word of three letters or more enough in the « any » mode, the short ones left out', () => {
    expect(ftsQuery('de la pâte au far', 'any')).toBe('"pâte"* OR "far"*');
  });

  it('gives nothing in the « any » mode when only short words are left', () => {
    expect(ftsQuery('de la', 'any')).toBeUndefined();
  });

  it('cuts the words as FTS5 does in the « any » mode: an elided word is two short ones', () => {
    expect(ftsQuery("recette d'un gâteau", 'any')).toBe('"recette"* OR "gâteau"*');
    expect(ftsQuery('far grand-mère', 'any')).toBe('"far"* OR "grand"* OR "mère"*');
    expect(ftsQuery("d'un c'est j'ai qu'il", 'any')).toBeUndefined();
  });

  it('leaves out the common French words in the « any » mode, whatever their case and accents', () => {
    expect(ftsQuery('des pizzas pour les amis', 'any')).toBe('"pizzas"* OR "amis"*');
    expect(ftsQuery('Des LES Été très', 'any')).toBeUndefined();
  });

  it('keeps every word whole when every word is required', () => {
    expect(ftsQuery("recette d'un gâteau des", 'all')).toBe('"recette"* "d\'un"* "gâteau"* "des"*');
  });

  it('doubles the quotes inside a word', () => {
    expect(ftsQuery('dit "bonjour', 'all')).toBe('"dit"* """bonjour"*');
  });

  it('lets no operator nor syntax of the model through: each stays a quoted word', () => {
    expect(ftsQuery('a OR b NOT c NEAR(d e) content:x -y ^z w* (v)', 'all')).toBe(
      '"a" "OR" "b" "NOT"* "c" "NEAR(d"* "e)" "content:x"* "-y" "^z" "w*" "(v)"',
    );
  });

  it('leaves out the words without any letter or digit', () => {
    expect(ftsQuery('far ! ... — breton', 'all')).toBe('"far"* "breton"*');
  });

  it('gives nothing for an empty query, or one made of signs only', () => {
    expect(ftsQuery('', 'all')).toBeUndefined();
    expect(ftsQuery('   ', 'all')).toBeUndefined();
    expect(ftsQuery('?! "" ... *', 'any')).toBeUndefined();
  });

  it(`keeps the first ${String(MAX_SEARCH_WORDS)} words`, () => {
    const words = Array.from({ length: MAX_SEARCH_WORDS + 3 }, (_, i) => `w${String(i)}`);
    const query = ftsQuery(words.join(' '), 'all');
    expect(query?.split(' ')).toHaveLength(MAX_SEARCH_WORDS);
  });
});

// Each test works on a real SQLite database on disk, migrated before it, and fills its index:
// tens of milliseconds on a laptop, up to 15 s on a CI runner loaded with other tests. 20 s, for
// the tests and the migration before each, spares them the default 5 s and 10 s.
const DISK_DB_TIMEOUT_MS = 20_000;

describe('MessageStore.search', { timeout: DISK_DB_TIMEOUT_MS }, () => {
  let dir: string;
  let file: string;
  let db: Db;
  let clock: number;
  const raws: Database.Database[] = [];

  beforeEach(() => {
    clock = Date.UTC(2026, 10, 12, 9, 30);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-search-'));
    file = path.join(dir, 'murphy.sqlite');
    db = createDb(file, { migrationsFolder, now: () => clock, newId: makeIds() });
  }, DISK_DB_TIMEOUT_MS);
  afterEach(() => {
    for (const raw of raws.splice(0)) raw.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A second handle on the database file, to look at the index as SQLite holds it. */
  function rawHandle(): Database.Database {
    const raw = new Database(file);
    raws.push(raw);
    return raw;
  }

  function conversationWith(
    title: string | null,
    ...contents: [role: 'user' | 'assistant', string][]
  ) {
    const conversation = db.conversations.create();
    if (title !== null) db.conversations.rename(conversation.id, title);
    const messages = contents.map(([role, content]) =>
      db.messages.append({ conversationId: conversation.id, role, content, status: 'complete' }),
    );
    return { conversation, messages };
  }

  const current = () => db.conversations.create().id;

  it('finds the messages of the owner and of Murphy, accents and case aside, with their conversation', () => {
    const { conversation, messages } = conversationWith(
      'Recette du far breton',
      ['user', 'Tu as une recette de far breton ?'],
      ['assistant', 'Le FAR se fait avec des pruneaux, et la pâte repose une nuit.'],
    );

    const found = db.messages.search('far', { excludeConversationId: current(), limit: 5 });

    expect(found.map((match) => match.messageId).sort()).toEqual(
      messages.map((message) => message.id).sort(),
    );
    const reply = found.find((match) => match.role === 'assistant');
    expect(reply).toEqual({
      messageId: messages[1]?.id,
      conversationId: conversation.id,
      conversationTitle: 'Recette du far breton',
      role: 'assistant',
      createdAt: new Date(clock).toISOString(),
      excerpt: 'Le FAR se fait avec des pruneaux, et la pâte repose une nuit.',
    });
    expect(db.messages.search('PATE', { excludeConversationId: current(), limit: 5 })).toHaveLength(
      1,
    );
  });

  it('matches the start of a word: a plural, a longer form', () => {
    conversationWith(null, ['user', 'Des crêpes bretonnes pour ce soir']);
    const found = db.messages.search('crêpe breton', {
      excludeConversationId: current(),
      limit: 5,
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.conversationTitle).toBeNull();
  });

  it('leaves out the conversation in progress', () => {
    const { conversation } = conversationWith(null, ['user', 'Parlons du far breton']);
    expect(db.messages.search('far', { excludeConversationId: conversation.id, limit: 5 })).toEqual(
      [],
    );
  });

  it('gives the most relevant first, at most `limit`', () => {
    const { messages } = conversationWith(
      null,
      ['user', 'Le far breton, le far breton, toujours le far breton.'],
      ['user', 'Un far, une fois.'],
    );
    for (let i = 0; i < 6; i += 1)
      conversationWith(null, [
        'user',
        `Le far numéro ${String(i)} de la longue liste des desserts`,
      ]);

    const found = db.messages.search('far', { excludeConversationId: current(), limit: 5 });

    expect(found).toHaveLength(5);
    expect(found[0]?.messageId).toBe(messages[0]?.id);
  });

  it('requires every word when some message has them all, any word otherwise', () => {
    const { messages } = conversationWith(
      null,
      ['user', 'Une recette de far breton'],
      ['user', 'Une recette de crêpes'],
    );
    const all = db.messages.search('recette far', { excludeConversationId: current(), limit: 5 });
    expect(all.map((match) => match.messageId)).toEqual([messages[0]?.id]);

    const any = db.messages.search('far kouign', { excludeConversationId: current(), limit: 5 });
    expect(any.map((match) => match.messageId)).toEqual([messages[0]?.id]);
  });

  it('never lets a short word alone bring back an unrelated message', () => {
    const { messages } = conversationWith('Le far', [
      'assistant',
      'Le far breton se fait avec des pruneaux.',
    ]);
    const unrelated = [
      'Il fait beau de ce côté de la ville.',
      'La réunion de demain est annulée.',
      'Le train part à huit heures.',
      'Je cherche un livre de science-fiction.',
      'La météo annonce de la pluie.',
      'Le chat dort sur le canapé.',
      'Un rendez-vous chez le dentiste mardi.',
      'La voiture est au garage de mamie.',
      'Le marché du dimanche est ouvert.',
      "J'ai mis de la musique pour le trajet, des chansons.",
      "Le prix d'un billet de train.",
      "C'est l'heure du goûter.",
    ];
    for (const content of unrelated) conversationWith(null, ['user', content]);
    const ids = (query: string) =>
      db.messages
        .search(query, { excludeConversationId: current(), limit: 5 })
        .map((match) => match.messageId);

    for (const query of ['recette de far', 'le far', 'far breton de la grand-mère']) {
      expect(ids(query)).toEqual([messages[0]?.id]);
    }
    expect(ids('gâteau au chocolat de la')).toEqual([]);
    // Elided and common words are not keywords either.
    for (const query of ["recette d'un far", "far d'un", 'far des']) {
      expect(ids(query)).toEqual([messages[0]?.id]);
    }
    for (const query of ["gâteau d'un", "gâteau c'est", "j'ai pizza", 'des pizzas']) {
      expect(ids(query)).toEqual([]);
    }
    // Short words only: a message must hold them all, there is no fallback.
    expect(ids('du un le')).toEqual([]);
    expect(ids('de la le')).toHaveLength(1);
  });

  it('gives a few sentences around the passage of a long message, not the whole message', () => {
    const filler = 'Une phrase sans rapport avec le sujet du jour. '.repeat(40);
    conversationWith(null, [
      'assistant',
      `${filler}Le kouign-amann vient de Douarnenez. ${filler}`,
    ]);

    const [match] = db.messages.search('kouign', { excludeConversationId: current(), limit: 5 });

    expect(match?.excerpt).toContain('kouign-amann vient de Douarnenez');
    expect(match?.excerpt.length).toBeLessThan(600);
    expect(match?.excerpt).toMatch(/^….*…$/s);
  });

  it('finds nothing, without an error, for an empty query or one made of signs', () => {
    conversationWith(null, ['user', 'Du far breton']);
    for (const query of ['', '  ', '?!', '"', '*', '()', 'NEAR', 'OR', 'AND NOT']) {
      expect(db.messages.search(query, { excludeConversationId: current(), limit: 5 })).toEqual([]);
    }
  });

  it('never throws on the syntax of FTS5 written by the model', () => {
    conversationWith(null, ['user', 'Du far breton, avec des pruneaux']);
    const queries = [
      'far" OR "x',
      'far NEAR(breton pruneaux, 2)',
      'content:far',
      'message_id:far',
      '{content}:far',
      '^far',
      'far*',
      '-far',
      'far + breton',
      "far'); DROP TABLE messages; --",
      'far AND',
      '(far',
    ];
    for (const query of queries) {
      expect(() =>
        db.messages.search(query, { excludeConversationId: current(), limit: 5 }),
      ).not.toThrow();
    }
    expect(
      db.messages.search('far" OR "x', { excludeConversationId: current(), limit: 5 }),
    ).toHaveLength(1);
  });

  it('follows a change of the text: the old words no longer find the message, the new ones do', () => {
    const { messages } = conversationWith(null, ['assistant', 'Du far breton']);
    const id = messages[0]?.id ?? '';
    db.messages.update(id, { content: 'Des crêpes au sarrasin', status: 'complete' });

    expect(db.messages.search('far', { excludeConversationId: current(), limit: 5 })).toEqual([]);
    expect(
      db.messages.search('sarrasin', { excludeConversationId: current(), limit: 5 }),
    ).toHaveLength(1);
  });

  it('indexes a reply once it has a text: an empty row is not indexed', () => {
    const { conversation } = conversationWith(null);
    const reply = db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: '',
      status: 'complete',
    });
    const raw = rawHandle();
    expect(raw.prepare('SELECT count(*) AS n FROM messages_fts').get()).toEqual({ n: 0 });

    db.messages.update(reply.id, { content: 'Un far breton', status: 'complete' });
    expect(db.messages.search('far', { excludeConversationId: current(), limit: 5 })).toHaveLength(
      1,
    );
  });

  it('does not index again on a change of the bubbles alone (the row is rewritten while it streams)', () => {
    const { messages } = conversationWith(null, ['assistant', 'Du far breton']);
    const id = messages[0]?.id ?? '';
    const raw = rawHandle();
    const rowid = () => raw.prepare('SELECT rowid FROM messages_fts WHERE message_id = ?').get(id);
    const before = rowid();

    db.messages.setActivity(id, [{ label: 'a regardé', state: 'done' }]);

    expect(rowid()).toEqual(before);
  });

  it('keeps the map of the index in step: one row per indexed message, under its rowid', () => {
    const { conversation, messages } = conversationWith(
      null,
      ['user', 'Du far breton'],
      ['assistant', 'Avec des pruneaux'],
    );
    const { messages: others } = conversationWith(null, ['user', 'Un far aux pommes']);
    const empty = db.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: '',
      status: 'complete',
    });
    const raw = rawHandle();
    const pairs = () =>
      raw
        .prepare(
          `SELECT f.message_id AS fts, m.message_id AS map, m.conversation_id AS conversation
           FROM messages_fts f FULL JOIN messages_fts_map m ON m.fts_rowid = f.rowid
           ORDER BY coalesce(f.message_id, m.message_id)`,
        )
        .all() as { fts: string | null; map: string | null; conversation: string | null }[];
    const inStep = () => {
      for (const { fts, map } of pairs()) expect(fts).toBe(map);
      return pairs().map((pair) => pair.fts);
    };

    expect(inStep()).toEqual([messages[0]?.id, messages[1]?.id, others[0]?.id].sort());
    db.messages.update(messages[0]?.id ?? '', { content: 'Des crêpes', status: 'complete' });
    db.messages.update(empty.id, { content: 'Enfin un texte', status: 'complete' });
    db.messages.update(messages[1]?.id ?? '', { content: '', status: 'complete' });
    expect(inStep()).toEqual([messages[0]?.id, empty.id, others[0]?.id].sort());
    expect(pairs().find((pair) => pair.fts === empty.id)?.conversation).toBe(conversation.id);

    db.conversations.remove(conversation.id);
    expect(inStep()).toEqual([others[0]?.id]);
    raw.prepare('DELETE FROM messages WHERE id = ?').run(others[0]?.id);
    expect(inStep()).toEqual([]);
  });

  it('forgets the messages of a deleted conversation, and a deleted message', () => {
    const { conversation } = conversationWith(
      null,
      ['user', 'Du far breton'],
      ['user', 'Encore du far'],
    );
    const { messages: others } = conversationWith(null, ['user', 'Un far aux pommes']);
    const raw = rawHandle();

    db.conversations.remove(conversation.id);
    expect(
      db.messages
        .search('far', { excludeConversationId: current(), limit: 5 })
        .map((m) => m.messageId),
    ).toEqual([others[0]?.id]);

    raw.prepare('DELETE FROM messages WHERE id = ?').run(others[0]?.id);
    expect(db.messages.search('far', { excludeConversationId: current(), limit: 5 })).toEqual([]);
    expect(raw.prepare('SELECT count(*) AS n FROM messages_fts').get()).toEqual({ n: 0 });
  });
});

// Migrates a real SQLite database on disk twice: about 2 s on a CI runner, more when it is loaded.
describe('the migration of the index', { timeout: DISK_DB_TIMEOUT_MS }, () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-search-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('indexes every message the database already holds', () => {
    // The migrations as they were before the index.
    const previous = path.join(dir, 'previous-drizzle');
    fs.mkdirSync(path.join(previous, 'meta'), { recursive: true });
    const journal = JSON.parse(
      fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex(({ tag }) => tag.endsWith('_messages_search'));
    expect(index).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, index);
    fs.writeFileSync(path.join(previous, 'meta', '_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) {
      fs.copyFileSync(path.join(migrationsFolder, `${tag}.sql`), path.join(previous, `${tag}.sql`));
    }
    const file = path.join(dir, 'murphy.sqlite');
    const raw = new Database(file);
    migrate(drizzle(raw), { migrationsFolder: previous });
    const old = '00000000-0000-4000-8000-000000000001';
    raw
      .prepare(
        "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'Vieux far', 0, 0)",
      )
      .run(old);
    const insert = raw.prepare(
      'INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) VALUES (?, ?, ?, ?, ?, 0, ?)',
    );
    insert.run(
      '00000000-0000-4000-8000-000000000002',
      old,
      'user',
      'Un far breton ?',
      'complete',
      1,
    );
    insert.run(
      '00000000-0000-4000-8000-000000000003',
      old,
      'assistant',
      'Avec des pruneaux.',
      'interrupted',
      2,
    );
    insert.run('00000000-0000-4000-8000-000000000004', old, 'assistant', '', 'error', 3);
    raw.close();

    const after = createDb(file, { migrationsFolder });
    const other = after.conversations.create().id;
    expect(after.messages.search('far', { excludeConversationId: other, limit: 5 })).toEqual([
      {
        messageId: '00000000-0000-4000-8000-000000000002',
        conversationId: old,
        conversationTitle: 'Vieux far',
        role: 'user',
        createdAt: new Date(0).toISOString(),
        excerpt: 'Un far breton ?',
      },
    ]);
    expect(
      after.messages.search('pruneaux', { excludeConversationId: other, limit: 5 }),
    ).toHaveLength(1);
    after.close();
    const reopened = new Database(file);
    expect(reopened.prepare('SELECT count(*) AS n FROM messages_fts').get()).toEqual({ n: 2 });
    expect(
      reopened
        .prepare(
          'SELECT count(*) AS n FROM messages_fts f JOIN messages_fts_map m ON m.fts_rowid = f.rowid AND m.message_id = f.message_id',
        )
        .get(),
    ).toEqual({ n: 2 });
    reopened.close();
  });
});
