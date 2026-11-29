import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { build } from 'tsdown';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sseEvents, TEST_TOKEN } from '../test/helpers.js';
import { startFakeLlm, type FakeLlm } from '../test/fakeLlm.js';

const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url));
const DIST_FILE = path.join(SERVER_DIR, 'dist', 'server.js');
const API_KEY = 'process-test-api-key';
const AUTH = { authorization: `Bearer ${TEST_TOKEN}` };
/** Generous: a child process starts in well under a second, but CI machines can be slow. */
const STARTUP_MS = 15_000;
const TEST_TIMEOUT_MS = 30_000;

/**
 * Builds into a temporary folder, then moves the bundle into `dist/` in one
 * atomic rename: a test file run in parallel never starts a half-written bundle.
 */
async function buildServer(): Promise<void> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-build-'));
  try {
    await build({
      cwd: SERVER_DIR,
      config: path.join(SERVER_DIR, 'tsdown.config.ts'),
      outDir,
      logLevel: 'silent',
    });
    fs.mkdirSync(path.dirname(DIST_FILE), { recursive: true });
    const staging = `${DIST_FILE}.${String(process.pid)}.tmp`;
    fs.copyFileSync(path.join(outDir, 'server.js'), staging);
    fs.renameSync(staging, DIST_FILE);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

interface LogEntry {
  level: number;
  msg?: string;
  [field: string]: unknown;
}

interface Launched {
  child: ChildProcess;
  /** The JSON log lines written so far on the standard output. */
  entries(): LogEntry[];
  stderr(): string;
  /** Resolves with the exit code once the process has exited. */
  exited: Promise<number | null>;
}

describe('the built server, run as a process', () => {
  const children = new Set<ChildProcess>();
  let dir: string;
  let dbPath: string;
  let fake: FakeLlm;

  beforeAll(buildServer, 120_000);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-process-'));
    dbPath = path.join(dir, 'data', 'murphy.sqlite');
    fake = await startFakeLlm();
  });

  afterEach(async () => {
    // Never left running, whatever the test did.
    for (const child of children) child.kill('SIGKILL');
    children.clear();
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** The whole environment, given explicitly: nothing comes from the shell nor from a `.env`. */
  function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    const values: Record<string, string | undefined> = {
      LLM_BASE_URL: fake.baseUrl,
      LLM_API_KEY: API_KEY,
      LLM_MODEL: 'test-model',
      ACCESS_TOKEN: TEST_TOKEN,
      HOST: '127.0.0.1',
      PORT: '0',
      DB_PATH: dbPath,
      LOG_LEVEL: 'info',
      ...overrides,
    };
    return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
  }

  function launch(variables: NodeJS.ProcessEnv): Launched {
    const child = spawn(process.execPath, [DIST_FILE], {
      cwd: dir,
      env: variables,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const exited = new Promise<number | null>((resolve) => {
      child.once('exit', (code) => {
        resolve(code);
      });
    });
    return {
      child,
      entries: () =>
        stdout
          .split('\n')
          .filter((line) => line.startsWith('{'))
          .map((line) => JSON.parse(line) as LogEntry),
      stderr: () => stderr,
      exited,
    };
  }

  /** Starts the server and reads its port from the `server ready` log line. */
  async function start(): Promise<Launched & { origin: string }> {
    const launched = launch(env());
    const port = await vi.waitFor(
      () => {
        const ready = launched.entries().find((entry) => entry.msg === 'server ready');
        expect(ready?.['port']).toBeTypeOf('number');
        return ready?.['port'] as number;
      },
      { timeout: STARTUP_MS, interval: 20 },
    );
    return { ...launched, origin: `http://127.0.0.1:${String(port)}` };
  }

  it.each(['SIGTERM', 'SIGINT'] as const)(
    'answers /health with the migrations applied, and exits with 0 on %s',
    async (signal) => {
      const server = await start();
      const health = await fetch(`${server.origin}/health`, { headers: AUTH });
      expect(health.status).toBe(200);
      const created = await fetch(`${server.origin}/conversations`, {
        method: 'POST',
        headers: AUTH,
      });
      expect(created.status).toBe(201);

      server.child.kill(signal);
      expect(await server.exited).toBe(0);
      const raw = new Database(dbPath, { readonly: true });
      try {
        expect(raw.prepare('SELECT count(*) AS n FROM conversations').get()).toEqual({ n: 1 });
      } finally {
        raw.close();
      }
      expect(server.entries().filter((entry) => entry.level >= 50)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exits promptly with 0 on SIGTERM during a pending reply, with the partial text saved',
    async () => {
      const server = await start();
      fake.enqueueStream({ kind: 'stall', chunks: ['Il est '] });
      const created = await fetch(`${server.origin}/conversations`, {
        method: 'POST',
        headers: AUTH,
      });
      const { id } = (await created.json()) as { id: string };
      const response = await fetch(`${server.origin}/conversations/${id}/messages`, {
        method: 'POST',
        headers: { ...AUTH, 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Quelle heure est-il ?' }),
      });
      const events = sseEvents(response);
      for (;;) {
        const next = await events.next();
        if (next.done === true) throw new Error('The stream ended before any text.');
        if (next.value.type === 'delta') break;
      }

      const startedAt = performance.now();
      server.child.kill('SIGTERM');
      expect(await server.exited).toBe(0);
      expect(performance.now() - startedAt).toBeLessThan(3_000);
      await events.return(undefined).catch(() => undefined);

      const raw = new Database(dbPath, { readonly: true });
      try {
        expect(
          raw.prepare("SELECT content, status FROM messages WHERE role = 'assistant'").get(),
        ).toEqual({ content: 'Il est ', status: 'interrupted' });
      } finally {
        raw.close();
      }
      expect(server.entries().find((entry) => entry.msg === 'reply stream ended')).toMatchObject({
        outcome: 'interrupted',
        chars: 7,
      });
      expect(server.entries().filter((entry) => entry.level >= 40)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exits with 1 without ACCESS_TOKEN, naming the variable and no value',
    async () => {
      const launched = launch(env({ ACCESS_TOKEN: undefined }));
      expect(await launched.exited).toBe(1);
      const stderr = launched.stderr();
      // A single readable line, never a stack trace.
      expect(stderr).toMatch(/^Configuration invalide : [^\n]*ACCESS_TOKEN[^\n]*\n$/);
      expect(stderr).not.toContain(API_KEY);
      expect(stderr).not.toContain(fake.baseUrl);
      expect(stderr).not.toContain(dbPath);
      expect(launched.entries()).toEqual([]);
      expect(fs.existsSync(dbPath)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );
});
