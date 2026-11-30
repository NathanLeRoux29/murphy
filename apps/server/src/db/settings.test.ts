import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from './client';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

describe('SettingStore', () => {
  let db: Db;

  beforeEach(() => {
    db = createDb(':memory:', { migrationsFolder });
  });

  afterEach(() => {
    db.close();
  });

  it('get returns undefined when the setting does not exist', () => {
    expect(db.settings.get('personality')).toBeUndefined();
  });

  it('get returns the value once it has been put', () => {
    db.settings.put('personality', 'Tu es direct et efficace.');
    expect(db.settings.get('personality')).toBe('Tu es direct et efficace.');
  });

  it('get distinguishes settings by key', () => {
    db.settings.put('personality', 'a');
    db.settings.put('other', 'b');
    expect(db.settings.get('personality')).toBe('a');
    expect(db.settings.get('other')).toBe('b');
  });

  it('put replaces an existing value', () => {
    db.settings.put('personality', 'old');
    db.settings.put('personality', 'new');
    expect(db.settings.get('personality')).toBe('new');
  });

  it('put keeps the latest value after several writes', () => {
    db.settings.put('personality', 'one');
    db.settings.put('personality', 'two');
    db.settings.put('personality', 'three');
    expect(db.settings.get('personality')).toBe('three');
  });

  it('put accepts several keys independently', () => {
    db.settings.put('personality', 'a');
    db.settings.put('other', 'b');
    db.settings.put('other', 'c');
    expect(db.settings.get('personality')).toBe('a');
    expect(db.settings.get('other')).toBe('c');
  });

  it('put participates in transactions like the other stores', () => {
    expect(() =>
      db.transaction(() => {
        db.settings.put('personality', 'kept');
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(db.settings.get('personality')).toBeUndefined();
    db.transaction(() => {
      db.settings.put('personality', 'kept');
    });
    expect(db.settings.get('personality')).toBe('kept');
  });
});
