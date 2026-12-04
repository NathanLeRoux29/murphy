import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type Db } from '../src/db/client.js';
import { migrationsFolder } from '../test/helpers.js';

/** A big history: a year and more of daily use. */
const CONVERSATIONS = 200;
const MESSAGES_PER_CONVERSATION = 100;
const UPDATES = 50;
/**
 * Deleting 100 messages with the index's secure delete takes about 35 ms on a laptop and 50 ms on
 * the CI; rebuilding the index for each of them would take about 30 ms each, seconds in all.
 */
const MAX_DELETE_MS = 150;
const MAX_UPDATE_MEDIAN_MS = 2;

const TEXT =
  'Une réponse de Murphy assez longue pour ressembler à une vraie, avec quelques phrases sur ' +
  'la cuisine, la météo de la semaine et les projets du week-end. ';

function ms(value: number): string {
  return `${value.toFixed(1)} ms`;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

function conversationId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function messageId(conversation: number, index: number): string {
  return `11111111-1111-4111-8111-${String(conversation * 1000 + index).padStart(12, '0')}`;
}

describe('index of the search in the earlier conversations', () => {
  let dir: string;
  let db: Db;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-search-perf-'));
    const file = path.join(dir, 'murphy.sqlite');
    createDb(file, { migrationsFolder }).close();
    // Written straight in SQL, the triggers indexing each message as the stores would.
    const raw = new Database(file);
    const conversation = raw.prepare(
      'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, NULL, 0, 0)',
    );
    const message = raw.prepare(
      "INSERT INTO messages (id, conversation_id, role, content, status, created_at, seq) VALUES (?, ?, 'assistant', ?, 'complete', 0, ?)",
    );
    raw.transaction(() => {
      for (let c = 0; c < CONVERSATIONS; c += 1) {
        conversation.run(conversationId(c));
        for (let m = 0; m < MESSAGES_PER_CONVERSATION; m += 1) {
          message.run(messageId(c, m), conversationId(c), `${TEXT}${String(m)}`, m + 1);
        }
      }
    })();
    raw.close();
    db = createDb(file, { migrationsFolder });
  });

  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it(
    `deletes a conversation of ${String(MESSAGES_PER_CONVERSATION)} messages and ends a reply without reading the whole index`,
    { retry: 1 },
    async ({ annotate }) => {
      const started = performance.now();
      db.conversations.remove(conversationId(0));
      const deleteMs = performance.now() - started;

      const updates: number[] = [];
      for (let i = 0; i < UPDATES; i += 1) {
        const before = performance.now();
        db.messages.update(messageId(1, i), {
          content: `${TEXT} fin ${String(i)}`,
          status: 'complete',
        });
        updates.push(performance.now() - before);
      }
      const updateMs = median(updates);

      const summary =
        `Index des discussions (${String(CONVERSATIONS * MESSAGES_PER_CONVERSATION)} messages) : ` +
        `suppression d'une discussion de ${String(MESSAGES_PER_CONVERSATION)} messages ${ms(deleteMs)}, ` +
        `fin de réponse (médiane de ${String(UPDATES)}) ${ms(updateMs)}.`;
      process.stdout.write(`${summary}\n`);
      await annotate(summary);

      expect(deleteMs).toBeLessThan(MAX_DELETE_MS);
      expect(updateMs).toBeLessThan(MAX_UPDATE_MEDIAN_MS);
    },
  );
});
