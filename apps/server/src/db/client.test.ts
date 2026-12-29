import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addDays,
  conversationSchema,
  listNameKey,
  listSchema,
  MAX_LISTS,
  messageSchema,
  programLastDay,
  programWeekOf,
  trainingWeekResponseSchema,
} from '@murphy/shared';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, MigrationsError } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

function makeIds() {
  let counter = 0;
  return () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
}

// Each test migrates a real SQLite database on disk: tens of milliseconds on a laptop, over 10 s
// on a CI runner loaded with other tests. 20 s spares them the default 5 s.
describe('createDb', { timeout: 20_000 }, () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('enforces role, status, uniqueness of (conversation_id, seq) and foreign keys', () => {
    const file = path.join(dir, 'raw.sqlite');
    const db = createDb(file, { migrationsFolder, now: () => 1_000, newId: makeIds() });
    const { id } = db.conversations.create();
    db.close();
    const raw = new Database(file);
    const insert = (mid: string, role: string, status: string, seq: number) =>
      raw
        .prepare(
          "INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) VALUES (?, ?, ?, '', ?, 0, ?)",
        )
        .run(mid, id, role, status, seq);
    expect(() => insert('m1', 'system', 'complete', 1)).toThrow(/CHECK/);
    expect(() => insert('m2', 'user', 'weird', 2)).toThrow(/CHECK/);
    expect(() => insert('m3', 'user', 'complete', 3)).not.toThrow();
    expect(() => insert('m4', 'user', 'complete', 3)).toThrow(/conversation_id.*seq/);
    raw.close();
  });

  it('enforces the origins, kinds and reasons of the memory, and its links', () => {
    const file = path.join(dir, 'memory.sqlite');
    const db = createDb(file, { migrationsFolder, now: () => 1_000, newId: makeIds() });
    const { id: conversationId } = db.conversations.create();
    const { id: messageId } = db.messages.append({
      conversationId,
      role: 'assistant',
      content: 'Noté.',
      status: 'complete',
    });
    db.close();
    const raw = new Database(file);
    raw.pragma('foreign_keys = ON');
    const fact = (id: string, origin: string, conversation: string | null = null) =>
      raw
        .prepare(
          "INSERT INTO memory_facts (id, text, origin, conversation_id, revision, created_at, updated_at) VALUES (?, 'Un fait', ?, ?, 1, 0, 0)",
        )
        .run(id, origin, conversation);
    const event = (id: string, kind: string, reason: string | null, message = messageId) =>
      raw
        .prepare(
          "INSERT INTO memory_events (id, message_id, seq, kind, fact_id, text, origin, reason, fact_revision, created_at) VALUES (?, ?, ?, ?, 'f', 'Un fait', 'said', ?, 1, 0)",
        )
        .run(id, message, Number(id.slice(1)), kind, reason);
    expect(() => fact('f1', 'guessed')).toThrow(/CHECK/);
    expect(() => fact('f2', 'said', 'no-such-conversation')).toThrow(/FOREIGN KEY/);
    expect(() => fact('f3', 'inferred', conversationId)).not.toThrow();
    expect(() => event('e1', 'moved', null)).toThrow(/CHECK/);
    expect(() => event('e2', 'forgotten', 'tired')).toThrow(/CHECK/);
    expect(() => event('e3', 'saved', null, 'no-such-message')).toThrow(/FOREIGN KEY/);
    expect(() => event('e4', 'forgotten', 'make_room')).not.toThrow();
    raw.prepare('DELETE FROM conversations WHERE id = ?').run(conversationId);
    expect(raw.prepare('SELECT conversation_id FROM memory_facts').all()).toEqual([
      { conversation_id: null },
    ]);
    expect(raw.prepare('SELECT id FROM memory_events').all()).toEqual([]);
    raw.close();
  });

  describe('erased content, while the server runs', () => {
    /** Whether the database file or its write-ahead log holds `marker`, read with the base open. */
    function stored(file: string, marker: string): boolean {
      return [file, `${file}-wal`]
        .filter((candidate) => fs.existsSync(candidate))
        .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
    }

    it('leaves no trace of a removed fact, in the file nor in the log', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const marker = 'Fait effacé zqxjkv';
      const fact = db.memory.add(marker);
      expect(stored(file, marker)).toBe(true);
      db.memory.remove(fact.id);
      expect(stored(file, marker)).toBe(false);
      db.close();
    });

    it('leaves no trace of a cleared card, nor of the lines under the replies', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const { id: conversationId } = db.conversations.create();
      const { id: messageId } = db.messages.append({
        conversationId,
        role: 'assistant',
        content: 'Noté.',
        status: 'complete',
      });
      const marker = 'Retenu wqpzlk';
      db.memory.remember({ messageId, text: marker, origin: 'said' });
      expect(stored(file, marker)).toBe(true);
      db.memory.clear();
      expect(stored(file, marker)).toBe(false);
      db.close();
    });

    it('leaves no trace of the profile a new program replaced', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const marker = 'Objectif effacé kwzqvx';
      const availability = {
        sessionsPerWeek: 3,
        maxWeekdayMinutes: 60,
        maxWeekendMinutes: 120,
        excludedWeekdays: [],
      };
      const program = {
        title: 'Remise en forme',
        goal: 'Courir',
        startDay: '2026-12-14',
        weeks: 4,
        phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
        sessions: [],
      };
      db.training.putProfile({ goal: marker, level: 'beginner', availability });
      expect(stored(file, marker)).toBe(true);
      db.training.startProgram({
        profile: { goal: 'Courir', level: 'beginner', availability },
        painZones: [],
        program,
      });
      expect(stored(file, marker)).toBe(false);
      db.close();
    });

    it('leaves no trace of a text rewritten inside a transaction, once it is committed', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const marker = 'Douleur effacée qzwvkx';
      const pain = db.training.createPain({ zone: 'Genou droit', description: marker });
      expect(stored(file, marker)).toBe(true);
      db.transaction(() => {
        db.training.updatePain(pain.id, { description: 'Sous la rotule' });
        db.training.checkPain(pain.id, { value: 3 });
      });
      expect(stored(file, marker)).toBe(false);
      db.close();
    });

    it('leaves no trace of a deleted conversation', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const { id: conversationId } = db.conversations.create();
      const marker = 'Message effacé vkqzjw';
      db.messages.append({ conversationId, role: 'user', content: marker, status: 'complete' });
      expect(stored(file, marker)).toBe(true);
      db.conversations.remove(conversationId);
      expect(stored(file, marker)).toBe(false);
      db.close();
    });

    it('leaves no word of a deleted conversation in the search index', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const { id: conversationId } = db.conversations.create();
      const word = 'zorglubiquement';
      db.messages.append({
        conversationId,
        role: 'user',
        content: `Un mot rare : ${word}`,
        status: 'complete',
      });
      db.conversations.remove(conversationId);
      db.close();
      expect(fs.readFileSync(file).includes(Buffer.from(word))).toBe(false);
    });

    it('removes inside a transaction without emptying the log, which the next erase does', () => {
      const file = path.join(dir, 'secure.sqlite');
      const db = createDb(file, { migrationsFolder });
      const marker = 'Fait effacé jqvzkx';
      const fact = db.memory.add(marker);
      expect(db.transaction(() => db.memory.remove(fact.id))).toBe(true);
      expect(db.memory.count()).toBe(0);
      // The log is emptied at the next erase outside a transaction.
      db.memory.clear();
      expect(stored(file, marker)).toBe(false);
      db.close();
    });
  });

  it('uses WAL journaling on a file database', () => {
    const file = path.join(dir, 'wal.sqlite');
    createDb(file, { migrationsFolder }).close();
    const raw = new Database(file);
    expect(raw.pragma('journal_mode', { simple: true })).toBe('wal');
    raw.close();
  });

  it('keeps data after close and reopen, and creates the parent folder', () => {
    const file = path.join(dir, 'nested', 'murphy.sqlite');
    const first = createDb(file, { migrationsFolder, now: () => 1_000, newId: makeIds() });
    const conversation = first.conversations.create();
    first.messages.append({
      conversationId: conversation.id,
      role: 'user',
      content: 'persisted',
      status: 'complete',
    });
    first.settings.put('personality', 'persisted');
    first.close();
    const second = createDb(file, { migrationsFolder, now: () => 1_000, newId: makeIds() });
    expect(second.conversations.get(conversation.id)).toEqual(conversation);
    expect(second.messages.list(conversation.id).map((m) => m.content)).toEqual(['persisted']);
    expect(second.settings.get('personality')).toBe('persisted');
    second.close();
  });

  it('upgrades a database of the previous version: its messages stay, without activity', () => {
    // The migrations as they were before the activity column: the first two only.
    const previous = path.join(dir, 'previous-drizzle');
    fs.mkdirSync(path.join(previous, 'meta'), { recursive: true });
    const journal = JSON.parse(
      fs.readFileSync(path.join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    journal.entries = journal.entries.slice(0, 2);
    fs.writeFileSync(path.join(previous, 'meta', '_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) {
      fs.copyFileSync(path.join(migrationsFolder, `${tag}.sql`), path.join(previous, `${tag}.sql`));
    }
    const file = path.join(dir, 'murphy.sqlite');
    // Migrated and written as the previous version did: today's stores know a column it lacks.
    const raw = new Database(file);
    migrate(drizzle(raw), { migrationsFolder: previous });
    const conversationId = '00000000-0000-4000-8000-000000000001';
    const messageId = '00000000-0000-4000-8000-000000000002';
    raw
      .prepare(
        'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, NULL, 0, 0)',
      )
      .run(conversationId);
    raw
      .prepare(
        "INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) VALUES (?, ?, 'assistant', 'Midi.', 'complete', 0, 1)",
      )
      .run(messageId, conversationId);
    raw.close();

    const after = createDb(file, { migrationsFolder });
    expect(after.messages.list(conversationId)).toEqual([
      {
        id: messageId,
        conversationId,
        role: 'assistant',
        content: 'Midi.',
        status: 'complete',
        createdAt: new Date(0).toISOString(),
      },
    ]);
    after.messages.setActivity(messageId, [{ label: 'a regardé', state: 'done' }]);
    expect(after.messages.list(conversationId)[0]?.activity).toEqual([
      { label: 'a regardé', state: 'done' },
    ]);
    after.close();
  });

  it('cancels at startup the tool bubbles a crash left running, and touches nothing else', () => {
    const file = path.join(dir, 'murphy.sqlite');
    let clock = 1_000;
    const first = createDb(file, { migrationsFolder, now: () => clock, newId: makeIds() });
    const conversation = first.conversations.create();
    const append = (content: string) =>
      first.messages.append({
        conversationId: conversation.id,
        role: 'assistant',
        content,
        status: 'interrupted',
      });
    const crashed = append('Je regarde. ');
    const finished = append('Il fait doux.');
    const plain = append('Midi.');
    // A label may hold the very text searched for: it is escaped in the JSON, never a state.
    const tricky = 'regarde "state":"running"';
    first.messages.setActivity(crashed.id, [
      { label: 'a cherché « crêpes » sur internet', state: 'done' },
      { label: "n'a pas pu consulter sa montre", state: 'failed' },
      { label: tricky, state: 'running' },
      { label: "regarde la date et l'heure", state: 'running' },
    ]);
    first.messages.setActivity(finished.id, [{ label: tricky, state: 'done' }]);
    const before = first.conversations.get(conversation.id);
    // The server is killed during the tools: the reply never got to finalize its row.
    first.close();

    clock = 9_000;
    const second = createDb(file, { migrationsFolder, now: () => clock, newId: makeIds() });
    expect(second.messages.list(conversation.id)).toEqual([
      {
        ...crashed,
        activity: [
          { label: 'a cherché « crêpes » sur internet', state: 'done' },
          { label: "n'a pas pu consulter sa montre", state: 'failed' },
          { label: tricky, state: 'cancelled' },
          { label: "regarde la date et l'heure", state: 'cancelled' },
        ],
      },
      { ...finished, activity: [{ label: tricky, state: 'done' }] },
      plain,
    ]);
    // A repair, not a change: the conversation does not move in the list.
    expect(second.conversations.get(conversation.id)).toEqual(before);
    second.close();
  });

  it('leaves the running work alone when opened beside the server (`recoverInterrupted: false`)', () => {
    const file = path.join(dir, 'murphy.sqlite');
    const server = createDb(file, { migrationsFolder, newId: makeIds() });
    const conversation = server.conversations.create();
    const reply = server.messages.append({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'Je regarde. ',
      status: 'interrupted',
    });
    server.messages.setActivity(reply.id, [{ label: 'regarde', state: 'running' }]);

    // A command, the server still running: its reply's bubble must stay as it is.
    const command = createDb(file, { migrationsFolder, recoverInterrupted: false });
    expect(command.messages.list(conversation.id)[0]?.activity).toEqual([
      { label: 'regarde', state: 'running' },
    ]);
    command.close();
    server.close();
  });

  it('applies migrations twice in a row without error', () => {
    const file = path.join(dir, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    expect(() => {
      createDb(file, { migrationsFolder }).close();
    }).not.toThrow();
  });

  it('uses random UUIDs and the real clock by default, and close is idempotent', () => {
    const before = Date.now();
    const db = createDb(':memory:', { migrationsFolder });
    const conversation = conversationSchema.parse(db.conversations.create());
    const message = messageSchema.parse(
      db.messages.append({
        conversationId: conversation.id,
        role: 'user',
        content: 'x',
        status: 'complete',
      }),
    );
    expect(conversation.id).not.toBe(message.id);
    const created = Date.parse(conversation.createdAt);
    expect(created).toBeGreaterThanOrEqual(before);
    expect(created).toBeLessThan(before + 5_000);
    db.close();
    expect(() => {
      db.close();
    }).not.toThrow();
  });

  it('makes every store call throw once closed, reads and writes alike', () => {
    const db = createDb(':memory:', { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    db.close();
    const closed = 'The database connection is not open';
    expect(() => db.conversations.list()).toThrow(closed);
    expect(() => db.conversations.create()).toThrow(closed);
    expect(() => db.messages.list(id)).toThrow(closed);
    expect(() =>
      db.messages.append({ conversationId: id, role: 'user', content: 'x', status: 'complete' }),
    ).toThrow(closed);
    expect(() => db.transaction(() => 1)).toThrow(closed);
  });

  it('fails with a French error naming the folder when migrations are wrong, and closes the handle', () => {
    const file = path.join(dir, 'murphy.sqlite');
    const wrong = path.join(dir, 'no-such-migrations');
    expect(() => createDb(file, { migrationsFolder: wrong })).toThrow(
      `Migrations introuvables ou invalides dans ${wrong}`,
    );
    expect(() => createDb(file, { migrationsFolder: wrong })).toThrow(MigrationsError);
    // the handle is closed: an exclusive-locking connection can be opened and the file is usable
    const raw = new Database(file);
    expect(() => raw.pragma('locking_mode = exclusive')).not.toThrow();
    raw.close();
  });

  it.skipIf(process.platform === 'win32')('restricts permissions of the folder and file', () => {
    const folder = path.join(dir, 'private');
    const file = path.join(folder, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    expect(fs.statSync(folder).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  /** The mode of the base and of its write-ahead log files, as SQLite left them on disk. */
  function modes(file: string) {
    return ['', '-wal', '-shm'].map((suffix) => fs.statSync(file + suffix).mode & 0o777);
  }

  /**
   * Leaves at `file` a base with its -wal and -shm files, as a hard stop does, in the 0644 an
   * older version gave them. Returns the id of the conversation written only to the -wal file.
   */
  function leaveHardStopFiles(file: string): string {
    const running = path.join(dir, 'running.sqlite');
    const db = createDb(running, { migrationsFolder });
    const { id } = db.conversations.create();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.copyFileSync(running + suffix, file + suffix);
      fs.chmodSync(file + suffix, 0o644);
    }
    db.close();
    return id;
  }

  it.skipIf(process.platform === 'win32')(
    'restricts the write-ahead log files to the owner while the server writes',
    () => {
      // Under this umask, a file SQLite created with the default mode would be readable by others.
      const previous = process.umask(0o022);
      try {
        const file = path.join(dir, 'murphy.sqlite');
        const db = createDb(file, { migrationsFolder });
        db.conversations.create();
        expect(modes(file)).toEqual([0o600, 0o600, 0o600]);
        db.close();
      } finally {
        process.umask(previous);
      }
    },
  );

  it.skipIf(process.platform === 'win32')(
    'restricts the write-ahead log files a hard stop left readable by others',
    () => {
      const file = path.join(dir, 'murphy.sqlite');
      const id = leaveHardStopFiles(file);

      const restarted = createDb(file, { migrationsFolder });
      expect(modes(file)).toEqual([0o600, 0o600, 0o600]);
      // The log left behind was read back: these files hold the data.
      expect(restarted.conversations.list().map((conversation) => conversation.id)).toEqual([id]);
      restarted.close();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'restricts the write-ahead log files next to the real base when DB_PATH is a symbolic link',
    () => {
      // SQLite puts the -wal and -shm files next to the file the link points to.
      fs.mkdirSync(path.join(dir, 'real'));
      const real = path.join(dir, 'real', 'murphy.sqlite');
      const id = leaveHardStopFiles(real);
      const link = path.join(dir, 'murphy.sqlite');
      fs.symlinkSync(real, link);

      const restarted = createDb(link, { migrationsFolder });
      expect(modes(real)).toEqual([0o600, 0o600, 0o600]);
      expect(restarted.conversations.list().map((conversation) => conversation.id)).toEqual([id]);
      restarted.close();
    },
  );

  describe('when a write-ahead log file changes while the base opens', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** Makes `chmod` of the -wal file fail with `code`, as if that happened to it meanwhile. */
    function failChmodOfWal(code: string) {
      const chmod = fs.chmodSync.bind(fs);
      vi.spyOn(fs, 'chmodSync').mockImplementation((file, mode) => {
        if (String(file).endsWith('-wal')) {
          throw Object.assign(new Error(`${code}: chmod`), { code, syscall: 'chmod' });
        }
        chmod(file, mode);
      });
    }

    it.skipIf(process.platform === 'win32')(
      'opens the base when another connection removed the file just before its chmod',
      () => {
        const file = path.join(dir, 'murphy.sqlite');
        const id = leaveHardStopFiles(file);
        failChmodOfWal('ENOENT');

        const restarted = createDb(file, { migrationsFolder });
        expect(restarted.conversations.list().map((conversation) => conversation.id)).toEqual([id]);
        restarted.close();
      },
    );

    it.skipIf(process.platform === 'win32')(
      'fails with the error when the chmod is refused, so that startup names the cause',
      () => {
        const file = path.join(dir, 'murphy.sqlite');
        leaveHardStopFiles(file);
        failChmodOfWal('EPERM');

        expect(() => createDb(file, { migrationsFolder })).toThrow(
          expect.objectContaining({ code: 'EPERM', syscall: 'chmod' }),
        );
      },
    );
  });
});

describe('the upgrade to the failure column', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the actions of a database from before it, with no reason, and checks the column', () => {
    const file = path.join(dir, 'upgrade.sqlite');
    // A database of the previous version: every migration but the last, and an action of then.
    const before = new Database(file);
    for (const name of fs
      .readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql') && name < '0010')
      .sort()) {
      before.exec(fs.readFileSync(path.join(migrationsFolder, name), 'utf8'));
    }
    before.exec(
      "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', NULL, 0, 0)",
    );
    before.exec(
      'INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) ' +
        "VALUES ('m1', 'c1', 'assistant', 'Je te le propose.', 'complete', 0, 1)",
    );
    before.exec(
      'INSERT INTO actions (id, message_id, tool, state, args, proposal, created_at, updated_at) ' +
        "VALUES ('a1', 'm1', 'report_issue', 'failed', '{}', " +
        '\'{"title":"T","detail":"D"}\', 0, 0)',
    );
    before.close();

    const upgraded = new Database(file);
    upgraded.exec(fs.readFileSync(path.join(migrationsFolder, '0010_actions_failure.sql'), 'utf8'));
    const kept = upgraded.prepare("SELECT * FROM actions WHERE id = 'a1'").get() as {
      state: string;
      failure: string | null;
    };
    // What it held is untouched, and no reason of failure came with it.
    expect(kept).toMatchObject({ id: 'a1', tool: 'report_issue', state: 'failed' });
    expect(kept.failure).toBeNull();
    // The column is checked from then on.
    expect(() =>
      upgraded.prepare("UPDATE actions SET failure = 'weird' WHERE id = 'a1'").run(),
    ).toThrow(/CHECK/);
    expect(() =>
      upgraded.prepare("UPDATE actions SET failure = 'changed' WHERE id = 'a1'").run(),
    ).not.toThrow();
    upgraded.close();
  });
});

describe('the upgrade to the actions Gmail refuses', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the actions and what they wrote, and checks the reason and the refusal', () => {
    const file = path.join(dir, 'upgrade.sqlite');
    // A database of the version before: every migration up to 0024, an action half done and the
    // record of a card of the training it wrote.
    const before = new Database(file);
    for (const name of fs
      .readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql') && name < '0025')
      .sort()) {
      before.exec(fs.readFileSync(path.join(migrationsFolder, name), 'utf8'));
    }
    before.exec(
      "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', NULL, 0, 0)",
    );
    before.exec(
      'INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) ' +
        "VALUES ('m1', 'c1', 'assistant', 'Je te le propose.', 'complete', 0, 1)",
    );
    before.exec(
      'INSERT INTO actions (id, message_id, tool, state, args, proposal, failure, half_done, ' +
        "created_at, updated_at) VALUES ('a1', 'm1', 'training_week', 'failed', '{}', " +
        '\'{"title":"T","detail":"D"}\', \'outage\', 1, 0, 5)',
    );
    before.exec("INSERT INTO training_card_writes (action_id, created_at) VALUES ('a1', 3)");
    before.close();

    // As the migrator runs it: in one transaction, the foreign keys on.
    const upgraded = new Database(file);
    upgraded.pragma('foreign_keys = ON');
    upgraded.exec('BEGIN');
    upgraded.exec(fs.readFileSync(path.join(migrationsFolder, '0025_actions_refused.sql'), 'utf8'));
    upgraded.exec('COMMIT');
    expect(upgraded.prepare("SELECT * FROM actions WHERE id = 'a1'").get()).toMatchObject({
      id: 'a1',
      state: 'failed',
      failure: 'outage',
      refusal: null,
      half_done: 1,
      updated_at: 5,
    });
    // What the action wrote is still known: confirmed again, it would not write twice.
    expect(upgraded.prepare('SELECT action_id FROM training_card_writes').all()).toEqual([
      { action_id: 'a1' },
    ]);
    expect(upgraded.pragma('foreign_key_check')).toEqual([]);
    // Both columns are checked from then on.
    expect(() =>
      upgraded
        .prepare(
          "UPDATE actions SET failure = 'refused', refusal = 'sending_limit' WHERE id = 'a1'",
        )
        .run(),
    ).not.toThrow();
    expect(() =>
      upgraded.prepare("UPDATE actions SET refusal = 'weird' WHERE id = 'a1'").run(),
    ).toThrow(/CHECK/);
    expect(() =>
      upgraded.prepare("UPDATE actions SET failure = 'weird' WHERE id = 'a1'").run(),
    ).toThrow(/CHECK/);
    // Its action gone, what it wrote goes with it, as before.
    upgraded.exec("DELETE FROM actions WHERE id = 'a1'");
    expect(upgraded.prepare('SELECT action_id FROM training_card_writes').all()).toEqual([]);
    upgraded.close();
  });
});

describe('the upgrade to the meals and the aisles (#598)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the items of the lists, without an aisle, and checks the aisle from then on', () => {
    const file = path.join(dir, 'upgrade.sqlite');
    const before = new Database(file);
    for (const name of fs
      .readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql') && name < '0038')
      .sort()) {
      before.exec(fs.readFileSync(path.join(migrationsFolder, name), 'utf8'));
    }
    before.exec(
      "INSERT INTO lists (id, name, name_key, fixed, created_at, updated_at) VALUES ('l1', 'Courses', 'courses', 0, 0, 0)",
    );
    before.exec(
      'INSERT INTO list_items (id, list_id, text, checked, position, checked_at) VALUES ' +
        "('i1', 'l1', 'Du lait', 0, 1, NULL), ('i2', 'l1', 'Pain', 1, 2, 7)",
    );
    before.close();

    // As the migrator runs it: in one transaction, the foreign keys on.
    const upgraded = new Database(file);
    upgraded.pragma('foreign_keys = ON');
    upgraded.exec('BEGIN');
    upgraded.exec(fs.readFileSync(path.join(migrationsFolder, '0038_meals.sql'), 'utf8'));
    upgraded.exec('COMMIT');
    expect(upgraded.prepare('SELECT * FROM list_items ORDER BY position').all()).toEqual([
      {
        id: 'i1',
        list_id: 'l1',
        text: 'Du lait',
        checked: 0,
        position: 1,
        checked_at: null,
        aisle: null,
      },
      {
        id: 'i2',
        list_id: 'l1',
        text: 'Pain',
        checked: 1,
        position: 2,
        checked_at: 7,
        aisle: null,
      },
    ]);
    expect(upgraded.pragma('foreign_key_check')).toEqual([]);
    expect(() =>
      upgraded.prepare("UPDATE list_items SET aisle = 'dairy' WHERE id = 'i1'").run(),
    ).not.toThrow();
    expect(() =>
      upgraded.prepare("UPDATE list_items SET aisle = 'rayon' WHERE id = 'i1'").run(),
    ).toThrow(/CHECK/);
    // Its list gone, its items go with it, as before.
    upgraded.exec("DELETE FROM lists WHERE id = 'l1'");
    expect(upgraded.prepare('SELECT id FROM list_items').all()).toEqual([]);
    upgraded.close();
  });
});

describe('Db.transaction', () => {
  function seed() {
    const db = createDb(':memory:', { migrationsFolder, now: () => 1_000, newId: makeIds() });
    const { id } = db.conversations.create();
    const append = (content: string) =>
      db.messages.append({ conversationId: id, role: 'user', content, status: 'complete' });
    return { db, id, append };
  }

  it('commits every write and returns the value of the function', () => {
    const { db, id, append } = seed();
    const result = db.transaction(() => [append('a').content, append('b').content]);
    expect(result).toEqual(['a', 'b']);
    expect(db.messages.list(id).map((message) => message.content)).toEqual(['a', 'b']);
    db.close();
  });

  it('rolls back every write and rethrows when the function throws', () => {
    const { db, id, append } = seed();
    append('before');
    const failure = new Error('second write failed');
    expect(() =>
      db.transaction(() => {
        append('a');
        throw failure;
      }),
    ).toThrow(failure);
    expect(db.messages.list(id).map((message) => message.content)).toEqual(['before']);
    // Still usable afterwards.
    append('after');
    expect(db.messages.list(id)).toHaveLength(2);
    db.close();
  });
});

describe('the upgrade to the fixed list « À faire » (#457)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  interface ListRow {
    id: string;
    name: string;
    name_key: string;
    fixed: number;
    created_at: number;
    updated_at: number;
  }

  /**
   * Upgrades a base of the version before, which held `lists` (`[id, name, name key]`) and an
   * item in the first one, as the migrator runs it: in one transaction, the foreign keys on. The
   * lists come back, by name.
   */
  function upgrade(lists: [string, string, string][]): Map<string, ListRow> {
    const file = path.join(dir, 'upgrade.sqlite');
    const before = new Database(file);
    for (const name of fs
      .readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql') && name < '0028')
      .sort()) {
      before.exec(fs.readFileSync(path.join(migrationsFolder, name), 'utf8'));
    }
    for (const [id, name, key] of lists) {
      before
        .prepare(
          'INSERT INTO lists (id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, 5, 7)',
        )
        .run(id, name, key);
    }
    const [first] = lists;
    if (first !== undefined) {
      before
        .prepare(
          "INSERT INTO list_items (id, list_id, text, checked, position) VALUES ('i1', ?, 'Plombier', 0, 1)",
        )
        .run(first[0]);
    }
    before.close();

    const upgraded = new Database(file);
    upgraded.pragma('foreign_keys = ON');
    upgraded.exec('BEGIN');
    upgraded.exec(
      fs.readFileSync(
        path.join(
          migrationsFolder,
          fs.readdirSync(migrationsFolder).find((name) => name.startsWith('0028_')) ?? '',
        ),
        'utf8',
      ),
    );
    upgraded.exec('COMMIT');
    const rows = upgraded.prepare('SELECT * FROM lists').all() as ListRow[];
    expect(upgraded.prepare('SELECT list_id FROM list_items').all()).toEqual(
      first === undefined ? [] : [{ list_id: first[0] }],
    );
    upgraded.close();
    return new Map(rows.map((row) => [row.name, row]));
  }

  it('creates « À faire », empty and fixed, when no list is one of things to do', () => {
    const before = Date.now();
    const lists = upgrade([['c1', 'Courses', 'courses']]);
    expect([...lists.keys()].sort()).toEqual(['Courses', 'À faire']);
    expect(lists.get('Courses')).toMatchObject({ fixed: 0, updated_at: 7 });
    const todo = lists.get('À faire');
    expect(todo).toMatchObject({ name_key: 'a faire', fixed: 1 });
    // Its identifier is a UUID as the routes answer it, its dates those of the upgrade.
    expect(listSchema.shape.id.safeParse(todo?.id).success).toBe(true);
    expect(todo?.created_at).toBe(todo?.updated_at);
    expect(todo?.created_at).toBeGreaterThanOrEqual(before - 1_000);
    expect(todo?.created_at).toBeLessThan(Date.now() + 1_000);
  });

  it('creates it in a base without any list', () => {
    const lists = upgrade([]);
    expect([...lists.values()]).toEqual([expect.objectContaining({ name: 'À faire', fixed: 1 })]);
  });

  it('turns a list of things to do into it, its items and dates kept, its name made « À faire »', () => {
    const lists = upgrade([
      ['t1', 'TÂCHES', 'taches'],
      ['c1', 'Courses', 'courses'],
    ]);
    expect([...lists.keys()].sort()).toEqual(['Courses', 'À faire']);
    expect(lists.get('À faire')).toEqual({
      id: 't1',
      name: 'À faire',
      name_key: 'a faire',
      fixed: 1,
      created_at: 5,
      updated_at: 7,
    });
  });

  it.each([
    'A faire',
    'à faire',
    'Tâches',
    'Tâche',
    'To do',
    'Todo',
    'To-do',
    'To do list',
    'Todo list',
    'To-do list',
    'Choses à faire',
    'Liste de tâches',
    'Liste des tâches',
    'Mes tâches',
  ])('knows « %s » for a list of things to do, by the key the lists give it', (name) => {
    const lists = upgrade([['t1', name, listNameKey(name)]]);
    expect([...lists.values()]).toEqual([
      expect.objectContaining({ id: 't1', name: 'À faire', fixed: 1 }),
    ]);
  });

  it('chooses among several by the order of the names: « À faire », then « Tâches », then « To do »…', () => {
    const lists = upgrade([
      ['d1', 'Todo', 'todo'],
      ['t1', 'Tâches', 'taches'],
      ['a1', 'A FAIRE', 'a faire'],
    ]);
    expect(lists.get('À faire')).toMatchObject({ id: 'a1', fixed: 1 });
    // The others stay as they were: lists like the others, out of the briefing.
    expect(lists.get('Tâches')).toMatchObject({ id: 't1', fixed: 0 });
    expect(lists.get('Todo')).toMatchObject({ id: 'd1', fixed: 0 });

    const second = upgradeAgain([
      ['d1', 'Todo', 'todo'],
      ['t1', 'Tâches', 'taches'],
    ]);
    expect(second.get('À faire')).toMatchObject({ id: 't1', fixed: 1 });
    expect(second.get('Todo')).toMatchObject({ id: 'd1', fixed: 0 });
  });

  /** `upgrade` on a new base. */
  function upgradeAgain(lists: [string, string, string][]): Map<string, ListRow> {
    fs.rmSync(dir, { recursive: true, force: true });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
    return upgrade(lists);
  }

  it('creates it on a full shelf of lists too: one past the ceiling, until the owner removes some', () => {
    const lists = upgrade(
      Array.from({ length: MAX_LISTS }, (_, index): [string, string, string] => [
        `l${String(index)}`,
        `Liste ${String(index)}`,
        `liste ${String(index)}`,
      ]),
    );
    expect(lists.size).toBe(MAX_LISTS + 1);
    expect(lists.get('À faire')).toMatchObject({ fixed: 1 });
  });

  it('leaves alone a list that only looks like one: « Faire les courses »', () => {
    const lists = upgrade([['c1', 'Faire les courses', 'faire les courses']]);
    expect(lists.get('Faire les courses')).toMatchObject({ id: 'c1', fixed: 0 });
    expect(lists.get('À faire')).toMatchObject({ fixed: 1 });
  });
});

describe('the upgrade to the weeks from Monday to Sunday (#469)', { timeout: 20_000 }, () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  interface SessionRow {
    id: string;
    program_id: string;
    week_number: number;
    day: string;
    time: string | null;
    status: string;
    original_day: string | null;
    calendar_event_id: string | null;
    created_at: number;
    updated_at: number;
  }

  /** The migrations folder of the version before: every migration but the weeks from Monday. */
  function folderBefore(): string {
    const folder = path.join(dir, 'drizzle-before');
    fs.cpSync(migrationsFolder, folder, { recursive: true });
    const journalFile = path.join(folder, 'meta', '_journal.json');
    const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8')) as {
      entries: { tag: string }[];
    };
    const upgrade = journal.entries.findIndex((entry) => entry.tag.startsWith('0029_'));
    expect(upgrade).toBeGreaterThan(0);
    journal.entries = journal.entries.slice(0, upgrade);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    return folder;
  }

  /** `[id, program, old week, day]`: a session of then, planned at 18:30, written at 7. */
  type Session = [string, string, number, string];

  /**
   * A base of the version before, migrated by the migrator, holding the programs (`[id, start
   * day, weeks, status]`) and their sessions numbered by the rule of then (weeks of seven days
   * from the start); then upgraded as the server opens it. The sessions come back by id.
   */
  function upgrade(
    programs: [string, string, number, string][],
    sessions: Session[],
  ): { rows: Map<string, SessionRow>; file: string; before: number } {
    const file = path.join(dir, 'murphy.sqlite');
    const sqlite = new Database(file);
    migrate(drizzle(sqlite), { migrationsFolder: folderBefore() });
    for (const [id, startDay, weeks, status] of programs) {
      sqlite
        .prepare(
          'INSERT INTO training_programs (id, title, goal, start_day, weeks, phases, status, created_at, updated_at) ' +
            "VALUES (?, 'Remise en forme', 'Un trail', ?, ?, ?, ?, 3, 4)",
        )
        .run(
          id,
          startDay,
          weeks,
          JSON.stringify([{ name: 'Reprise', startWeek: 1, endWeek: weeks }]),
          status,
        );
    }
    for (const [id, programId, week, day] of sessions) {
      sqlite
        .prepare(
          'INSERT INTO training_sessions (id, program_id, week_number, day, time, type, title, planned_minutes, why, status, original_day, calendar_event_id, run_blocks, created_at, updated_at) ' +
            "VALUES (?, ?, ?, ?, '18:30', 'gym', 'Salle', 60, NULL, 'planned', ?, ?, '[]', 5, 7)",
        )
        .run(id, programId, week, day, addDays(day, -1), `evt-${id}`);
    }
    sqlite.close();
    const before = Date.now();
    createDb(file, { migrationsFolder }).close();
    const read = new Database(file);
    const rows = read.prepare('SELECT * FROM training_sessions').all() as SessionRow[];
    read.close();
    return { rows: new Map(rows.map((row) => [row.id, row])), file, before };
  }

  /** The week and the version of each session, by id. */
  const weeks = (rows: Map<string, SessionRow>) =>
    Object.fromEntries([...rows.values()].map((row) => [row.id, row.week_number]));

  it('renumbers the real program of Saturday 19 December: the 26th joins week 1, alone changed', () => {
    const { rows, before } = upgrade(
      [['p1', '2026-12-19', 6, 'active']],
      [
        ['s19', 'p1', 1, '2026-12-19'],
        ['s20', 'p1', 1, '2026-12-20'],
        ['s23', 'p1', 1, '2026-12-23'],
        ['s26', 'p1', 2, '2026-12-26'],
        ['s29', 'p1', 2, '2026-12-29'],
      ],
    );
    expect(weeks(rows)).toEqual({ s19: 1, s20: 1, s23: 1, s26: 1, s29: 2 });
    for (const id of ['s19', 's20', 's23', 's29']) expect(rows.get(id)?.updated_at).toBe(7);
    // The session that changes week gets the time of the upgrade: a card that froze it fails.
    expect(rows.get('s26')?.updated_at).toBeGreaterThanOrEqual(before - 1_000);
    expect(rows.get('s26')?.updated_at).toBeLessThan(Date.now() + 1_000);
    // Nothing else of it moves: its day, its hour, its status, its first day, its event.
    expect(rows.get('s26')).toMatchObject({
      program_id: 'p1',
      day: '2026-12-26',
      time: '18:30',
      status: 'planned',
      original_day: '2026-12-25',
      calendar_event_id: 'evt-s26',
      created_at: 5,
    });
  });

  it('renumbers every program, archived too, from a Monday, a Tuesday or a Thursday', () => {
    const { rows, before } = upgrade(
      [
        ['mon', '2026-12-14', 4, 'archived'],
        ['tue', '2026-12-15', 4, 'archived'],
        ['thu', '2026-12-17', 6, 'active'],
      ],
      [
        // From a Monday, the weeks were already from Monday to Sunday: nothing changes.
        ['m14', 'mon', 1, '2026-12-14'],
        ['m20', 'mon', 1, '2026-12-20'],
        ['m21', 'mon', 2, '2026-12-21'],
        ['m10', 'mon', 4, '2027-01-10'],
        // From a Tuesday, week 1 now ends on Sunday 20: Monday 21 goes to week 2.
        ['t20', 'tue', 1, '2026-12-20'],
        ['t21', 'tue', 1, '2026-12-21'],
        ['t22', 'tue', 2, '2026-12-22'],
        // From a Thursday, week 1 ends on Sunday 20, the program on Sunday 24 January: a session
        // on Tuesday 26 January, past the new end, stays in the last week.
        ['h20', 'thu', 1, '2026-12-20'],
        ['h21', 'thu', 1, '2026-12-21'],
        ['h23', 'thu', 1, '2026-12-23'],
        ['h24', 'thu', 2, '2026-12-24'],
        ['h26', 'thu', 6, '2027-01-26'],
      ],
    );
    expect(weeks(rows)).toEqual({
      m14: 1,
      m20: 1,
      m21: 2,
      m10: 4,
      t20: 1,
      t21: 2,
      t22: 2,
      h20: 1,
      h21: 2,
      h23: 2,
      h24: 2,
      h26: 6,
    });
    const changed = [...rows.values()]
      .filter((row) => row.updated_at !== 7)
      .map((row) => row.id)
      .sort();
    expect(changed).toEqual(['h21', 'h23', 't21']);
    for (const id of changed)
      expect(rows.get(id)?.updated_at).toBeGreaterThanOrEqual(before - 1_000);
  });

  it('leaves the programs, the conversations of the weeks and the cards written as they were', () => {
    const file = path.join(dir, 'murphy.sqlite');
    const sqlite = new Database(file);
    migrate(drizzle(sqlite), { migrationsFolder: folderBefore() });
    sqlite.exec(
      "INSERT INTO training_programs VALUES ('p1', 'Remise en forme', 'Un trail', '2026-12-19', 6, " +
        `'${JSON.stringify([
          { name: 'Reprise', startWeek: 1, endWeek: 2 },
          { name: 'Développement', startWeek: 3, endWeek: 6 },
        ])}', 'active', 3, 4)`,
    );
    sqlite.exec(
      "INSERT INTO training_sessions (id, program_id, week_number, day, type, title, planned_minutes, status, run_blocks, created_at, updated_at) VALUES ('s26', 'p1', 2, '2026-12-26', 'gym', 'Salle', 60, 'planned', '[]', 5, 7)",
    );
    sqlite.exec(
      "INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'Entraînement · semaine 1', 0, 0), ('c2', 'Entraînement · semaine 2', 0, 0)",
    );
    sqlite.exec("INSERT INTO training_week_conversations VALUES ('p1', 1, 'c1'), ('p1', 2, 'c2')");
    sqlite.exec(
      'INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) ' +
        "VALUES ('m1', 'c2', 'assistant', 'Voici la semaine.', 'complete', 0, 1)",
    );
    sqlite.exec(
      'INSERT INTO actions (id, message_id, tool, state, args, proposal, created_at, updated_at) ' +
        "VALUES ('a1', 'm1', 'training_week_propose', 'done', '{\"weekNumber\":2}', '{\"title\":\"Semaine 2\",\"detail\":\"D\"}', 0, 0)",
    );
    sqlite.exec("INSERT INTO training_card_writes VALUES ('a1', 9)");
    const tables = [
      'training_programs',
      'training_week_conversations',
      'training_card_writes',
      'actions',
    ];
    const dump = (base: Database.Database) =>
      tables.map((table) => base.prepare(`SELECT * FROM ${table}`).all());
    const kept = dump(sqlite);
    sqlite.close();

    createDb(file, { migrationsFolder }).close();
    const read = new Database(file);
    expect(
      read.prepare("SELECT week_number FROM training_sessions WHERE id = 's26'").get(),
    ).toEqual({ week_number: 1 });
    // The programs gain, by a later upgrade (#471), when the review offered their sentences: never;
    // the actions, by others, the error a service answered (#477) and what the model reads of its
    // result (#499): none.
    const [programs = [], weekConversations = [], cardWrites = [], actions = []] = kept;
    expect(dump(read)).toEqual([
      programs.map((row) => ({ ...(row as object), phases_offered_at: null })),
      weekConversations,
      cardWrites,
      actions.map((row) => ({ ...(row as object), service_error: null, model_result: null })),
    ]);
    read.close();
  });

  it('numbers every day as programWeekOf, from each day of the week and across a year; run again, changes nothing', () => {
    // The migrations before, then the SQL of the upgrade run by hand, twice, in memory.
    const sqlite = new Database(':memory:');
    for (const name of fs
      .readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql') && name < '0029')
      .sort()) {
      sqlite.exec(fs.readFileSync(path.join(migrationsFolder, name), 'utf8'));
    }
    const upgradeSql = fs.readFileSync(
      path.join(
        migrationsFolder,
        fs.readdirSync(migrationsFolder).find((name) => name.startsWith('0029_')) ?? '',
      ),
      'utf8',
    );
    // From Friday 25 December 2026 to Thursday 31: each day of the week, the weeks across the
    // year; of 1, 3 and 6 weeks. A session each day, from 3 days before the start to 10 after
    // the end, numbered by the rule of then: seven days from the start, the last week at most.
    const programs: { id: string; startDay: string; weeks: number }[] = [];
    for (let offset = 0; offset < 7; offset++) {
      for (const weeks of [1, 3, 6]) {
        programs.push({
          id: `p${String(offset)}-${String(weeks)}`,
          startDay: addDays('2026-12-25', offset),
          weeks,
        });
      }
    }
    const insertProgram = sqlite.prepare(
      'INSERT INTO training_programs (id, title, goal, start_day, weeks, phases, status, created_at, updated_at) ' +
        "VALUES (?, 'Remise en forme', 'Un trail', ?, ?, '[]', 'archived', 3, 4)",
    );
    const insertSession = sqlite.prepare(
      'INSERT INTO training_sessions (id, program_id, week_number, day, type, title, planned_minutes, status, run_blocks, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, 'gym', 'Salle', 60, 'planned', '[]', 5, 7)",
    );
    const expected = new Map<string, number>();
    for (const { id, startDay, weeks } of programs) {
      insertProgram.run(id, startDay, weeks);
      const last = addDays(programLastDay(startDay, weeks), 10);
      for (let day = addDays(startDay, -3); day <= last; day = addDays(day, 1)) {
        const elapsed = Math.max(
          0,
          Math.round((Date.parse(day) - Date.parse(startDay)) / 86_400_000),
        );
        const before = Math.min(weeks, Math.floor(elapsed / 7) + 1);
        insertSession.run(`${id}-${day}`, id, before, day);
        expected.set(`${id}-${day}`, programWeekOf(startDay, weeks, day));
      }
    }
    const read = () =>
      sqlite
        .prepare('SELECT id, week_number, updated_at FROM training_sessions ORDER BY id')
        .all() as { id: string; week_number: number; updated_at: number }[];

    sqlite.exec(upgradeSql);
    const once = read();
    expect(once).toHaveLength(expected.size);
    expect(Object.fromEntries(once.map((row) => [row.id, row.week_number]))).toEqual(
      Object.fromEntries(expected),
    );
    // Some changed (Friday to Sunday starts, Tuesday to Thursday ones), not all.
    expect(once.some((row) => row.updated_at !== 7)).toBe(true);
    expect(once.some((row) => row.updated_at === 7)).toBe(true);

    sqlite.exec(upgradeSql);
    expect(read()).toEqual(once);
    sqlite.close();
  });

  it('keeps readable a long first week holding more than 14 sessions once renumbered', () => {
    // Saturday 19 December: 14 sessions from the 19th to the 25th (week 1 then), 4 on the 26th
    // and the 27th (week 2 then); 18 in the new week 1, two a day at most.
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const sessions: Session[] = [];
    for (let n = 0; n < 18; n++) {
      const day = addDays('2026-12-19', Math.floor(n / 2));
      sessions.push([id(100 + n), id(1), day <= '2026-12-25' ? 1 : 2, day]);
    }
    const { rows, file } = upgrade([[id(1), '2026-12-19', 6, 'active']], sessions);
    expect([...rows.values()].every((row) => row.week_number === 1)).toBe(true);
    const db = createDb(file, { migrationsFolder });
    const program = db.training.activeProgram();
    const week = db.training.week(id(1), 1);
    db.close();
    expect(week).toHaveLength(18);
    expect(
      trainingWeekResponseSchema.safeParse({ program, weekNumber: 1, sessions: week }).success,
    ).toBe(true);
  });

  it('runs once: opened again, the base changes no more', () => {
    const { rows, file } = upgrade(
      [['p1', '2026-12-19', 6, 'active']],
      [['s26', 'p1', 2, '2026-12-26']],
    );
    createDb(file, { migrationsFolder }).close();
    const read = new Database(file);
    expect(read.prepare("SELECT * FROM training_sessions WHERE id = 's26'").get()).toEqual(
      rows.get('s26'),
    );
    read.close();
  });
});
