import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { build } from 'tsdown';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_TOKEN } from '../../test/helpers.js';

const SERVER_DIR = fileURLToPath(new URL('../..', import.meta.url));
const BUNDLES = ['google-connect.js', 'google-disconnect.js'] as const;
const TEST_TIMEOUT_MS = 30_000;

/**
 * Builds the two commands into a temporary folder, then moves each bundle into `dist/` in one
 * atomic rename, as the server's own test does: `dist/` is where the image runs them from, next to
 * `drizzle/`.
 */
async function buildCommands(): Promise<void> {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-build-google-'));
  try {
    await build({
      cwd: SERVER_DIR,
      config: path.join(SERVER_DIR, 'tsdown.config.ts'),
      filter: /^google-/,
      outDir,
      logLevel: 'silent',
    });
    fs.mkdirSync(path.join(SERVER_DIR, 'dist'), { recursive: true });
    for (const bundle of BUNDLES) {
      const target = path.join(SERVER_DIR, 'dist', bundle);
      const staging = `${target}.${String(process.pid)}.tmp`;
      fs.copyFileSync(path.join(outDir, bundle), staging);
      fs.renameSync(staging, target);
    }
    // One file each: nothing else to copy into the image's `dist/`.
    expect(fs.readdirSync(outDir).sort()).toEqual([...BUNDLES]);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/** Runs a built command with exactly `env`: nothing from the shell nor from a `.env`. */
function run(
  bundle: (typeof BUNDLES)[number],
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SERVER_DIR, 'dist', bundle)], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.once('exit', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

describe('the built Google commands, run as processes', () => {
  let dir: string;
  let dbPath: string;

  beforeAll(buildCommands, 120_000);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-google-cli-'));
    dbPath = path.join(dir, 'data', 'murphy.sqlite');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    LLM_BASE_URL: 'http://127.0.0.1:9/v1',
    LLM_API_KEY: 'cle-de-test',
    LLM_MODEL: 'modele-de-test',
    ACCESS_TOKEN: TEST_TOKEN,
    DB_PATH: dbPath,
    ...overrides,
  });

  it(
    'disconnects from a base it migrates, mode 0600, with the migrations next to dist/',
    async () => {
      const { code, stdout, stderr } = await run('google-disconnect.js', env(), dir);
      expect({ code, stdout, stderr }).toEqual({
        code: 0,
        stdout: "L'agenda Google n'était pas connecté.\n",
        stderr: '',
      });
      expect(fs.statSync(dbPath).mode & 0o777).toBe(0o600);
      const raw = new Database(dbPath, { readonly: true });
      try {
        expect(raw.prepare('SELECT count(*) AS n FROM google_connection').get()).toEqual({ n: 0 });
      } finally {
        raw.close();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to connect without the Google client, in one line, with exit code 1',
    async () => {
      const { code, stdout, stderr } = await run('google-connect.js', env(), dir);
      expect(code).toBe(1);
      expect(stdout).toBe(
        'GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET manquent dans la configuration : voir le README du serveur, section « Agenda Google ».\n',
      );
      expect(stderr).toBe('');
    },
    TEST_TIMEOUT_MS,
  );
});
