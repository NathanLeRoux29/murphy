import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';

describe('GoogleConnectionStore', () => {
  let db: Db;
  let clock: number;

  beforeEach(() => {
    clock = 1_000;
    db = createDb(':memory:', { migrationsFolder, now: () => clock });
  });

  afterEach(() => {
    db.close();
  });

  it('has no connection at first', () => {
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('saves a connection, connected at the time of the save, its address unknown by default', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-1', scope: CALENDAR_SCOPE });
    expect(db.googleConnection.get()).toEqual({
      refreshToken: 'rafraichir-1',
      scope: CALENDAR_SCOPE,
      state: 'connected',
      connectedAt: 1_000,
      email: null,
    });
  });

  it('saves the address of the account with the connection, and forgets it with the next one', () => {
    db.googleConnection.save({
      refreshToken: 'rafraichir-1',
      scope: CALENDAR_SCOPE,
      email: 'ton.adresse@exemple.fr',
    });
    expect(db.googleConnection.get()?.email).toBe('ton.adresse@exemple.fr');
    db.googleConnection.markExpired('rafraichir-1');
    expect(db.googleConnection.get()?.email).toBe('ton.adresse@exemple.fr');
    db.googleConnection.save({ refreshToken: 'rafraichir-2', scope: CALENDAR_SCOPE, email: null });
    expect(db.googleConnection.get()?.email).toBeNull();
  });

  it('keeps one connection at most: a new one replaces the old, expired or not', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-1', scope: CALENDAR_SCOPE });
    db.googleConnection.markExpired('rafraichir-1');
    clock = 2_000;
    db.googleConnection.save({ refreshToken: 'rafraichir-2', scope: CALENDAR_SCOPE });
    expect(db.googleConnection.get()).toEqual({
      refreshToken: 'rafraichir-2',
      scope: CALENDAR_SCOPE,
      state: 'connected',
      connectedAt: 2_000,
      email: null,
    });
  });

  it('marks the connection expired when it still holds the token that failed', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-1', scope: CALENDAR_SCOPE });
    db.googleConnection.markExpired('rafraichir-1');
    expect(db.googleConnection.get()?.state).toBe('expired');
  });

  it('leaves a newer connection alone: the old token failed, not the new one', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-2', scope: CALENDAR_SCOPE });
    db.googleConnection.markExpired('rafraichir-1');
    expect(db.googleConnection.get()?.state).toBe('connected');
  });

  it('removes the connection, and removing none is fine', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-1', scope: CALENDAR_SCOPE });
    db.googleConnection.remove();
    expect(db.googleConnection.get()).toBeUndefined();
    db.googleConnection.remove();
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('removes the connection only while it holds the token given', () => {
    db.googleConnection.save({ refreshToken: 'rafraichir-2', scope: CALENDAR_SCOPE });
    db.googleConnection.removeIfToken('rafraichir-1');
    expect(db.googleConnection.get()?.refreshToken).toBe('rafraichir-2');
    db.googleConnection.removeIfToken('rafraichir-2');
    expect(db.googleConnection.get()).toBeUndefined();
    db.googleConnection.removeIfToken('rafraichir-2');
    expect(db.googleConnection.get()).toBeUndefined();
  });
});

describe('the google_connection table', { timeout: 20_000 }, () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-google-db-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Whether the database file or its write-ahead log holds `marker`, read with the base open. */
  function stored(file: string, marker: string): boolean {
    return [file, `${file}-wal`]
      .filter((candidate) => fs.existsSync(candidate))
      .some((candidate) => fs.readFileSync(candidate).includes(Buffer.from(marker)));
  }

  it('holds one row at most, connected or expired', () => {
    const file = path.join(dir, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    const raw = new Database(file);
    const insert = (id: number, state: string) =>
      raw
        .prepare(
          "INSERT INTO google_connection (id, refresh_token, scope, state, connected_at) VALUES (?, 'r', 's', ?, 0)",
        )
        .run(id, state);
    expect(() => insert(2, 'connected')).toThrow(/CHECK/);
    expect(() => insert(1, 'revoked')).toThrow(/CHECK/);
    expect(() => insert(1, 'expired')).not.toThrow();
    expect(() => insert(1, 'connected')).toThrow(/UNIQUE|PRIMARY/);
    raw.close();
  });

  it('keeps the connections made before the address, without it', () => {
    const file = path.join(dir, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    const raw = new Database(file);
    raw
      .prepare(
        "INSERT INTO google_connection (id, refresh_token, scope, state, connected_at) VALUES (1, 'r', 's', 'connected', 0)",
      )
      .run();
    raw.close();
    const db = createDb(file, { migrationsFolder });
    expect(db.googleConnection.get()).toMatchObject({ refreshToken: 'r', email: null });
    db.close();
  });

  it('leaves no trace of a replaced or removed token, in the file nor in the log', () => {
    const file = path.join(dir, 'murphy.sqlite');
    const db = createDb(file, { migrationsFolder });
    const first = 'jeton-efface-zqxjkv';
    const second = 'jeton-efface-wqpzlk';
    db.googleConnection.save({ refreshToken: first, scope: CALENDAR_SCOPE });
    expect(stored(file, first)).toBe(true);
    db.googleConnection.save({ refreshToken: second, scope: CALENDAR_SCOPE });
    expect(stored(file, first)).toBe(false);
    db.googleConnection.remove();
    expect(stored(file, second)).toBe(false);
    const third = 'jeton-efface-mvbnrt';
    db.googleConnection.save({ refreshToken: third, scope: CALENDAR_SCOPE });
    db.googleConnection.removeIfToken(third);
    expect(stored(file, third)).toBe(false);
    db.close();
  });
});
