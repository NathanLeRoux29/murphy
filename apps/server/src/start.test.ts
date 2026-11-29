import fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_TOKEN } from '../test/helpers.js';
import { ConfigError } from './config.js';
import { shutdownOnSignal, startServer, startupFailureMessage } from './start.js';

/** A promise settled from outside. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('startServer', () => {
  let dir: string;
  let dbPath: string;
  let lines: string[];
  const stops: (() => Promise<void>)[] = [];

  function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
    return {
      LLM_BASE_URL: 'http://127.0.0.1:9/v1',
      LLM_API_KEY: 'test-api-key',
      LLM_MODEL: 'test-model',
      ACCESS_TOKEN: TEST_TOKEN,
      HOST: '127.0.0.1',
      PORT: '0',
      DB_PATH: dbPath,
      LOG_LEVEL: 'info',
      ...overrides,
    };
  }

  async function start(overrides: Record<string, string | undefined> = {}) {
    const server = await startServer(env(overrides), {
      loggerStream: { write: (line: string) => void lines.push(line) },
    });
    stops.push(() => server.stop());
    return server;
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-start-'));
    dbPath = path.join(dir, 'data', 'murphy.sqlite');
    lines = [];
  });

  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop();
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('listens on the port the system chose, with the migrations applied, and logs it', async () => {
    const server = await start();
    expect(server.port).toBeGreaterThan(0);
    const origin = `http://127.0.0.1:${String(server.port)}`;
    const headers = { authorization: `Bearer ${TEST_TOKEN}` };

    const health = await fetch(`${origin}/health`, { headers });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', model: 'test-model' });
    const list = await fetch(`${origin}/conversations`, { headers });
    expect(await list.json()).toEqual({ conversations: [] });
    expect(fs.existsSync(dbPath)).toBe(true);

    const ready = lines
      .map((line) => JSON.parse(line) as { msg?: string; port?: number })
      .find((entry) => entry.msg === 'server ready');
    expect(ready?.port).toBe(server.port);
  });

  it('closes the app, then the database, on stop', async () => {
    const close = vi.spyOn(Database.prototype, 'close');
    const server = await start();
    stops.pop();
    await server.stop();

    expect(close).toHaveBeenCalledOnce();
    await expect(fetch(`http://127.0.0.1:${String(server.port)}/health`)).rejects.toThrow();
  });

  it('fails with a ConfigError before touching the database when the config is invalid', async () => {
    await expect(start({ ACCESS_TOKEN: undefined })).rejects.toThrow(ConfigError);
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('closes the database when the port is already taken', async () => {
    const taken: Server = createServer();
    await new Promise<void>((resolve) => {
      taken.listen(0, '127.0.0.1', resolve);
    });
    const { port } = taken.address() as AddressInfo;
    const close = vi.spyOn(Database.prototype, 'close');
    try {
      await expect(start({ PORT: String(port) })).rejects.toThrow(/EADDRINUSE/);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });
});

describe('startupFailureMessage', () => {
  it('gives the message of a ConfigError as it is: it names the variables, never a value', () => {
    expect(startupFailureMessage(new ConfigError('Configuration invalide : ACCESS_TOKEN'))).toBe(
      'Configuration invalide : ACCESS_TOKEN',
    );
  });

  it('prefixes any other error', () => {
    expect(startupFailureMessage(new Error('listen EADDRINUSE'))).toBe(
      'Démarrage impossible : listen EADDRINUSE',
    );
    expect(startupFailureMessage('weird')).toBe('Démarrage impossible : erreur inconnue');
  });
});

describe('shutdownOnSignal', () => {
  it('stops the server, then exits with 0', async () => {
    const stopped = deferred();
    const stop = vi.fn(() => stopped.promise);
    const exit = vi.fn();
    const onSignal = shutdownOnSignal({ stop }, exit);

    onSignal();
    expect(stop).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
    stopped.resolve();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledWith(0);
    });
  });

  it('exits at once with 1 on a second signal', () => {
    const stop = vi.fn(() => new Promise<void>(() => undefined));
    const exit = vi.fn();
    const onSignal = shutdownOnSignal({ stop }, exit);

    onSignal();
    onSignal();
    expect(stop).toHaveBeenCalledOnce();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('exits with 1 when stopping fails', async () => {
    const exit = vi.fn();
    shutdownOnSignal({ stop: () => Promise.reject(new Error('boom')) }, exit)();
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    });
  });
});
