import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_TOOL_CALLS_PER_REPLY, messageSchema } from '@murphy/shared';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { shownAction } from './actions';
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

  it('list gives each reply the memory events it made, and nothing to the others', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    const append = (role: 'user' | 'assistant') =>
      db.messages.append({ conversationId: id, role, content: role, status: 'complete' });
    const question = append('user');
    const first = append('assistant');
    const quiet = append('assistant');
    const second = append('assistant');
    const { event: saved } = db.memory.remember({
      messageId: second.id,
      text: 'Habite à Annecy',
      origin: 'said',
    });
    const { event: earlier } = db.memory.remember({
      messageId: first.id,
      text: 'Aime le far',
      origin: 'inferred',
    });
    // Only replies carry a memory line: the memory refuses to write for a message of the owner.
    expect(() =>
      db.memory.remember({ messageId: question.id, text: 'Code en TypeScript', origin: 'said' }),
    ).toThrow('Message introuvable.');
    const listed = db.messages.list(id);
    expect(listed.map((message) => message.memory)).toEqual([
      undefined,
      [earlier],
      undefined,
      [saved],
    ]);
    expect(listed.map((message) => messageSchema.parse(message))).toEqual(listed);
    expect(listed[2]).toEqual(quiet);
    bystander.expectUntouched();
  });

  it('list gives each reply the action it proposed, and nothing to the others', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    const append = (role: 'user' | 'assistant') =>
      db.messages.append({ conversationId: id, role, content: role, status: 'complete' });
    append('user');
    const quiet = append('assistant');
    const proposing = append('assistant');
    const proposal = { title: 'Noter « lait »', detail: 'Ajouter « lait » à la liste.' };
    const stored = db.actions.propose({
      messageId: proposing.id,
      tool: 'shopping',
      args: { item: 'lait' },
      proposal,
    });
    expect([stored.messageId, stored.conversationId]).toEqual([proposing.id, id]);
    // As the app reads it: without the reply, nor the version of the row.
    const action = shownAction(stored);
    const listed = db.messages.list(id);
    expect(listed.map((message) => message.actions)).toEqual([undefined, undefined, [action]]);
    expect(listed.map((message) => messageSchema.parse(message))).toEqual(listed);
    expect(listed[1]).toEqual(quiet);
    bystander.expectUntouched();
  });

  it('list gives each message of the owner its photos, in order, and nothing to the others', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    const append = (role: 'user' | 'assistant', content: string = role) =>
      db.messages.append({ conversationId: id, role, content, status: 'complete' });
    const withPhotos = append('user', '');
    append('assistant');
    const plain = append('user');
    const first = db.photos.create({ width: 1600, height: 1200, bytes: 10 });
    const second = db.photos.create({ width: 900, height: 1600, bytes: 10 });
    db.photos.attach(second.id, withPhotos.id, 0);
    db.photos.attach(first.id, withPhotos.id, 1);
    const listed = db.messages.list(id);
    expect(listed.map((message) => message.photos)).toEqual([
      [
        { id: second.id, width: 900, height: 1600 },
        { id: first.id, width: 1600, height: 1200 },
      ],
      undefined,
      undefined,
    ]);
    expect(listed.map((message) => messageSchema.parse(message))).toEqual(listed);
    expect(listed[2]).toEqual(plain);
    expect(listed[2]).not.toHaveProperty('photos');
    bystander.expectUntouched();
  });

  it('list gives each message of the owner its documents, in order, beside its photos', () => {
    const bystander = seedBystander();
    const { id } = db.conversations.create();
    const append = (role: 'user' | 'assistant', content: string = role) =>
      db.messages.append({ conversationId: id, role, content, status: 'complete' });
    const withDocuments = append('user', '');
    append('assistant');
    const plain = append('user');
    const photo = db.photos.create({ width: 1600, height: 1200, bytes: 10 });
    const document = (name: string) =>
      db.documents.create({
        name,
        kind: 'pdf',
        mediaType: 'application/pdf',
        bytes: 2048,
        pages: 4,
        parts: [{ position: 1, text: 'Texte.' }],
      });
    const a = document('a.pdf');
    const b = document('b.pdf');
    db.photos.attach(photo.id, withDocuments.id, 0);
    db.documents.attach(b.id, withDocuments.id, 1);
    db.documents.attach(a.id, withDocuments.id, 2);
    const listed = db.messages.list(id);
    expect(listed.map((message) => message.documents)).toEqual([
      [
        { id: b.id, name: 'b.pdf', kind: 'pdf', bytes: 2048, pages: 4 },
        { id: a.id, name: 'a.pdf', kind: 'pdf', bytes: 2048, pages: 4 },
      ],
      undefined,
      undefined,
    ]);
    expect(listed[0]?.photos).toEqual([{ id: photo.id, width: 1600, height: 1200 }]);
    expect(listed.map((message) => messageSchema.parse(message))).toEqual(listed);
    expect(listed[2]).toEqual(plain);
    expect(listed[2]).not.toHaveProperty('documents');
    bystander.expectUntouched();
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

  it("userContents gives the texts of the owner's messages of one conversation, in order", () => {
    seedBystander();
    const a = db.conversations.create();
    for (const [role, content] of [
      ['user', 'premier'],
      ['assistant', 'réponse'],
      ['user', 'second'],
    ] as const) {
      db.messages.append({ conversationId: a.id, role, content, status: 'complete' });
    }
    expect(db.messages.userContents(a.id)).toEqual(['premier', 'second']);
    expect(db.messages.userContents(UNKNOWN_ID)).toEqual([]);
  });

  it('keeps the instruction a reply answers out of the message, for prompts alone', () => {
    const a = db.conversations.create();
    const other = db.conversations.create();
    const reply = db.messages.append({
      conversationId: a.id,
      role: 'assistant',
      content: 'Bilan.',
      status: 'complete',
      prompt: 'Fais le bilan.',
    });
    db.messages.append({
      conversationId: a.id,
      role: 'user',
      content: 'Merci',
      status: 'complete',
    });
    db.messages.append({
      conversationId: other.id,
      role: 'assistant',
      content: 'Bravo.',
      status: 'complete',
      prompt: 'La séance est notée.',
    });

    expect(db.messages.prompts(a.id)).toEqual(new Map([[reply.id, 'Fais le bilan.']]));
    expect(db.messages.list(a.id)[0]).not.toHaveProperty('prompt');
    expect(db.messages.prompts(UNKNOWN_ID)).toEqual(new Map());
  });

  describe('tool activity', () => {
    const RUNNING = [{ label: 'cherche « crêpes » sur internet', state: 'running' }] as const;
    const DONE = [
      { label: 'a cherché « crêpes » sur internet', state: 'done' },
      { label: "regarde la date et l'heure", state: 'cancelled' },
      { label: "n'a pas pu feuilleter le web pour « galettes »", state: 'failed' },
    ] as const;

    function reply() {
      const { id } = db.conversations.create();
      const message = db.messages.append({
        conversationId: id,
        role: 'assistant',
        content: '',
        status: 'interrupted',
      });
      return { conversationId: id, message };
    }

    it('is absent from a message without any tool call', () => {
      const { conversationId, message } = reply();
      expect(message).not.toHaveProperty('activity');
      expect(db.messages.list(conversationId)[0]).not.toHaveProperty('activity');
    });

    it('setActivity saves the activity, read back in order, without moving the conversation', () => {
      const bystander = seedBystander();
      const { conversationId, message } = reply();
      const before = db.conversations.get(conversationId);
      clock = 5_000;
      db.messages.setActivity(message.id, DONE);
      const [listed] = db.messages.list(conversationId);
      expect(messageSchema.parse(listed)).toEqual({ ...message, activity: DONE });
      expect(db.messages.last(conversationId)).toEqual(listed);
      expect(db.conversations.get(conversationId)).toEqual(before);
      bystander.expectUntouched();
    });

    it('setActivity with an empty list removes the activity', () => {
      const { conversationId, message } = reply();
      db.messages.setActivity(message.id, RUNNING);
      db.messages.setActivity(message.id, []);
      expect(db.messages.list(conversationId)[0]).toEqual(message);
    });

    it('setActivity changes nothing for an unknown or removed message', () => {
      const bystander = seedBystander();
      const { conversationId, message } = reply();
      db.messages.setActivity(UNKNOWN_ID, RUNNING);
      db.conversations.remove(conversationId);
      expect(() => {
        db.messages.setActivity(message.id, RUNNING);
      }).not.toThrow();
      bystander.expectUntouched();
    });

    it('update saves the activity given with the content, and keeps it when none is given', () => {
      const { conversationId, message } = reply();
      db.messages.setActivity(message.id, RUNNING);
      expect(db.messages.update(message.id, { content: 'Il ', status: 'interrupted' })).toEqual({
        ...message,
        content: 'Il ',
        activity: RUNNING,
      });
      const updated = db.messages.update(message.id, {
        content: 'Il fait doux.',
        status: 'complete',
        activity: DONE,
      });
      expect(updated).toEqual({
        ...message,
        content: 'Il fait doux.',
        status: 'complete',
        activity: DONE,
      });
      expect(db.messages.list(conversationId)[0]).toEqual(updated);
      const cleared = db.messages.update(message.id, {
        content: 'Il fait doux.',
        status: 'complete',
        activity: [],
      });
      expect(cleared).not.toHaveProperty('activity');
    });
  });

  describe('cited sources', () => {
    const FIRST = {
      number: 1,
      url: 'https://meteo.test/a',
      title: 'Prévisions',
      site: 'meteo.test',
    };
    const SECOND = { number: 2, url: 'https://café.test/b', title: 'Le temps', site: 'café.test' };
    const SOURCES = [FIRST, SECOND];

    function reply(conversationId = db.conversations.create().id) {
      const message = db.messages.append({
        conversationId,
        role: 'assistant',
        content: '',
        status: 'interrupted',
      });
      return { conversationId, message };
    }

    it('are absent from a message that cites none', () => {
      const { conversationId, message } = reply();
      expect(message).not.toHaveProperty('sources');
      expect(db.messages.list(conversationId)[0]).not.toHaveProperty('sources');
    });

    it('update saves the sources given with the content, keeps them when none are given, and an empty list removes them', () => {
      const { conversationId, message } = reply();
      const saved = db.messages.update(message.id, {
        content: 'Doux [1], venteux [2].',
        status: 'complete',
        sources: SOURCES,
      });
      expect(saved).toEqual({
        ...message,
        content: 'Doux [1], venteux [2].',
        status: 'complete',
        sources: SOURCES,
      });
      expect(messageSchema.parse(db.messages.list(conversationId)[0])).toEqual(saved);
      expect(db.messages.update(message.id, { content: 'Doux [1].', status: 'error' })).toEqual({
        ...saved,
        content: 'Doux [1].',
        status: 'error',
      });
      const cleared = db.messages.update(message.id, {
        content: 'Doux.',
        status: 'complete',
        sources: [],
      });
      expect(cleared).not.toHaveProperty('sources');
    });

    it('listSources gives the saved sources of a conversation, reply by reply, and only of it', () => {
      const bystander = seedBystander();
      const { conversationId, message: first } = reply();
      const { message: plain } = reply(conversationId);
      const { message: second } = reply(conversationId);
      const other = reply();
      db.messages.update(second.id, {
        content: 'b [1]',
        status: 'complete',
        sources: [SECOND],
      });
      db.messages.update(first.id, { content: 'a [1][2]', status: 'complete', sources: SOURCES });
      db.messages.update(plain.id, { content: 'rien', status: 'complete' });
      db.messages.update(other.message.id, { content: 'c', status: 'complete', sources: SOURCES });
      expect(db.messages.listSources(conversationId)).toEqual([FIRST, SECOND, SECOND]);
      expect(db.messages.listSources(UNKNOWN_ID)).toEqual([]);
      bystander.expectUntouched();
    });

    it('saves an earlier conversation among the sources, which listSources leaves out: it is no page', () => {
      const earlier = {
        kind: 'conversation' as const,
        number: 3,
        conversationId: UNKNOWN_ID,
        messageId: UNKNOWN_ID,
        title: 'Recette du far breton',
        date: '2026-11-12T18:30:00.000Z',
      };
      const { conversationId, message } = reply();
      const saved = db.messages.update(message.id, {
        content: 'Doux [1], venteux [2], far [3].',
        status: 'complete',
        sources: [...SOURCES, earlier],
      });
      expect(saved?.sources).toEqual([...SOURCES, earlier]);
      expect(db.messages.list(conversationId)[0]?.sources).toEqual([...SOURCES, earlier]);
      expect(db.messages.listSources(conversationId)).toEqual(SOURCES);
    });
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

// Each test migrates a real SQLite database on disk: tens of milliseconds on a laptop, seconds on
// a CI runner loaded with other tests. 20 s spares them the default 5 s.
describe('MessageStore (file database)', { timeout: 20_000 }, () => {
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

  it('stores no activity for a message without tool call, and the list as JSON otherwise', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const plain = db.messages.append({
      conversationId: id,
      role: 'user',
      content: 'x',
      status: 'complete',
    });
    const withTools = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    db.messages.setActivity(withTools.id, [{ label: 'regarde', state: 'running' }]);
    db.close();
    const raw = new Database(file);
    const rows = raw.prepare('SELECT id, activity FROM messages ORDER BY seq').all();
    raw.close();
    expect(rows).toEqual([
      { id: plain.id, activity: null },
      { id: withTools.id, activity: '[{"label":"regarde","state":"running"}]' },
    ]);
  });

  it.each([
    [
      'setActivity',
      (db: Db, id: string) => {
        db.messages.setActivity(id, []);
      },
    ],
    [
      'update',
      (db: Db, id: string) => {
        db.messages.update(id, { content: 'Midi.', status: 'complete', activity: [] });
      },
    ],
  ])('stores no activity, never an empty list, when %s is given none', (_name, clear) => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    db.messages.setActivity(message.id, [{ label: 'regarde', state: 'running' }]);
    clear(db, message.id);
    db.close();
    const raw = new Database(file);
    const row = raw.prepare('SELECT activity FROM messages WHERE id = ?').get(message.id);
    raw.close();
    expect(row).toEqual({ activity: null });
  });

  it('stores the sources as JSON, and no empty list', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    });
    const source = { number: 1, url: 'https://a.test/', title: 'A', site: 'a.test' };
    db.messages.update(message.id, { content: 'a [1]', status: 'complete', sources: [source] });
    const raw = new Database(file);
    const read = () => raw.prepare('SELECT sources FROM messages WHERE id = ?').get(message.id);
    expect(read()).toEqual({ sources: JSON.stringify([source]) });
    db.messages.update(message.id, { content: 'a', status: 'complete', sources: [] });
    expect(read()).toEqual({ sources: null });
    raw.close();
    db.close();
  });

  it.each([
    ['not JSON', '[{'],
    ['not a list', '{"number":1,"url":"https://a.test/","title":"A","site":"a.test"}'],
    [
      'an address the app must not open',
      '[{"number":1,"url":"javascript:x","title":"A","site":"a"}]',
    ],
    ['an empty list', '[]'],
  ])('reads malformed sources (%s) as none, without failing', (_name, value) => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux [1].',
      status: 'complete',
    });
    const raw = new Database(file);
    raw.prepare('UPDATE messages SET sources = ? WHERE id = ?').run(value, message.id);
    raw.close();
    expect(db.messages.list(id)).toEqual([message]);
    expect(db.messages.listSources(id)).toEqual([]);
    db.close();
  });

  it('leaves out a saved source of a kind this version does not know, the others kept', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux [1], vu en vidéo [2].',
      status: 'complete',
    });
    const page = { number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' };
    const raw = new Database(file);
    raw
      .prepare('UPDATE messages SET sources = ? WHERE id = ?')
      .run(JSON.stringify([page, { kind: 'video', number: 2 }]), message.id);
    raw.close();
    expect(db.messages.list(id)[0]?.sources).toEqual([page]);
    expect(db.messages.listSources(id)).toEqual([page]);
    db.close();
  });

  it('leaves out a saved source the stricter rule of titles refuses, the others kept', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux [1], dit un réseau social [2].',
      status: 'complete',
    });
    const page = { number: 1, url: 'https://meteo.test/', title: 'Prévisions', site: 'meteo.test' };
    const social = {
      number: 2,
      url: 'https://social.test/',
      title: '\u2800 Doux',
      site: 'social.test',
    };
    const raw = new Database(file);
    raw
      .prepare('UPDATE messages SET sources = ? WHERE id = ?')
      .run(JSON.stringify([page, social]), message.id);
    raw.close();
    expect(db.messages.list(id)[0]?.sources).toEqual([page]);
    expect(db.messages.listSources(id)).toEqual([page]);
    db.close();
  });

  it('reads a saved activity through its schema: labels come back trimmed', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux.',
      status: 'complete',
    });
    const raw = new Database(file);
    raw
      .prepare('UPDATE messages SET activity = ? WHERE id = ?')
      .run('[{"label":"  a  ","state":"done"}]', message.id);
    raw.close();
    expect(db.messages.list(id)).toEqual([
      { ...message, activity: [{ label: 'a', state: 'done' }] },
    ]);
    db.close();
  });

  it('reads an older activity longer than the cap as its first steps, the message kept whole', () => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux.',
      status: 'complete',
    });
    // Saved by a server older than the cap, which ran every call the model made.
    const steps = Array.from({ length: MAX_TOOL_CALLS_PER_REPLY + 10 }, (_, index) => ({
      label: `a regardé ${String(index + 1)}`,
      state: 'done',
    }));
    const raw = new Database(file);
    raw
      .prepare('UPDATE messages SET activity = ? WHERE id = ?')
      .run(JSON.stringify(steps), message.id);
    raw.close();
    const [listed] = db.messages.list(id);
    expect(listed).toEqual({ ...message, activity: steps.slice(0, MAX_TOOL_CALLS_PER_REPLY) });
    expect(messageSchema.parse(listed)).toEqual(listed);
    db.close();
  });

  it.each([
    ['not JSON', '[{'],
    ['not a list', '{"label":"regarde","state":"done"}'],
    ['an unknown state', '[{"label":"regarde","state":"exploded"}]'],
    ['an empty label', '[{"label":"  ","state":"done"}]'],
    ['an empty list', '[]'],
  ])('reads a malformed activity (%s) as no activity, without failing', (_name, value) => {
    const db = createDb(file, { migrationsFolder, newId: makeIds() });
    const { id } = db.conversations.create();
    const message = db.messages.append({
      conversationId: id,
      role: 'assistant',
      content: 'Il fait doux.',
      status: 'complete',
    });
    const raw = new Database(file);
    raw.prepare('UPDATE messages SET activity = ? WHERE id = ?').run(value, message.id);
    raw.close();
    expect(db.messages.list(id)).toEqual([message]);
    expect(db.messages.last(id)).toEqual(message);
    db.close();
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
