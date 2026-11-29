import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONFIG_VARIABLES, ConfigError, loadConfig } from './config.js';

const validEnv = {
  LLM_BASE_URL: 'https://exemple.test/v1',
  LLM_API_KEY: 'cle-factice',
  LLM_MODEL: 'modele-factice',
  ACCESS_TOKEN: 'a'.repeat(16),
};

const required = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'ACCESS_TOKEN'] as const;

function messageOf(env: NodeJS.ProcessEnv): string {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).message;
  }
  throw new Error('loadConfig should have thrown');
}

function parseEnvFile(path: URL): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) entries[match[1]] = match[2];
  }
  return entries;
}

const envExampleUrl = new URL('../.env.example', import.meta.url);

describe('loadConfig', () => {
  it('loads a complete configuration and applies the defaults', () => {
    expect(loadConfig(validEnv)).toEqual({
      llm: {
        baseUrl: 'https://exemple.test/v1',
        apiKey: 'cle-factice',
        model: 'modele-factice',
        idleTimeoutMs: 60000,
      },
      accessToken: 'a'.repeat(16),
      port: 3000,
      host: '0.0.0.0',
      dbPath: './data/murphy.sqlite',
      logLevel: 'info',
    });
  });

  it('loads explicit optional values', () => {
    const config = loadConfig({
      ...validEnv,
      PORT: '0',
      HOST: '127.0.0.1',
      DB_PATH: '/tmp/test.sqlite',
      LLM_IDLE_TIMEOUT_MS: '250',
      LOG_LEVEL: 'silent',
    });
    expect(config).toMatchObject({
      port: 0,
      host: '127.0.0.1',
      dbPath: '/tmp/test.sqlite',
      llm: { idleTimeoutMs: 250 },
      logLevel: 'silent',
    });
  });

  it.each(required)('names %s when it is missing', (name) => {
    const env = Object.fromEntries(Object.entries(validEnv).filter(([key]) => key !== name));
    const message = messageOf(env);
    expect(message).toContain(name);
    expect(message).toContain('manquante');
  });

  it.each(required)('names %s when it is empty', (name) => {
    expect(messageOf({ ...validEnv, [name]: '' })).toContain(name);
  });

  it('names every missing variable in a single error', () => {
    const message = messageOf({});
    for (const name of required) expect(message).toContain(name);
  });

  it('never includes a provided value in the error message', () => {
    const message = messageOf({
      LLM_BASE_URL: 'valeur-url-secret',
      LLM_API_KEY: '',
      LLM_MODEL: '',
      ACCESS_TOKEN: 'jeton-secret',
      PORT: 'valeur-port-secret',
      HOST: '',
      DB_PATH: '',
      LLM_IDLE_TIMEOUT_MS: 'valeur-delai-secret',
      LOG_LEVEL: 'valeur-niveau-secret',
    });
    expect(message).not.toMatch(/secret/);
    for (const name of CONFIG_VARIABLES) expect(message).toContain(name);
  });

  it('strips a /chat/completions suffix and trailing slashes from LLM_BASE_URL', () => {
    for (const url of [
      'https://exemple.test/v1/chat/completions',
      'https://exemple.test/v1/',
      'https://exemple.test/v1/chat/completions/',
    ]) {
      expect(loadConfig({ ...validEnv, LLM_BASE_URL: url }).llm.baseUrl).toBe(
        'https://exemple.test/v1',
      );
    }
  });

  it.each(['pas une url', 'ftp://exemple.test/v1', 'file:///etc/passwd'])(
    'rejects LLM_BASE_URL %s',
    (url) => {
      expect(messageOf({ ...validEnv, LLM_BASE_URL: url })).toContain('LLM_BASE_URL');
    },
  );

  it('rejects a 15-character ACCESS_TOKEN and accepts a 16-character one', () => {
    expect(messageOf({ ...validEnv, ACCESS_TOKEN: 'a'.repeat(15) })).toContain('ACCESS_TOKEN');
    expect(loadConfig({ ...validEnv, ACCESS_TOKEN: 'a'.repeat(16) }).accessToken).toHaveLength(16);
  });

  it.each(['abc', '-1', '70000', '1.5', ''])('rejects PORT %j', (port) => {
    expect(messageOf({ ...validEnv, PORT: port })).toContain('PORT');
  });

  it('accepts the boundary ports 0 and 65535', () => {
    expect(loadConfig({ ...validEnv, PORT: '0' }).port).toBe(0);
    expect(loadConfig({ ...validEnv, PORT: '65535' }).port).toBe(65535);
  });

  it.each(['0', '-5', 'abc', '1.5'])('rejects LLM_IDLE_TIMEOUT_MS %j', (value) => {
    expect(messageOf({ ...validEnv, LLM_IDLE_TIMEOUT_MS: value })).toContain('LLM_IDLE_TIMEOUT_MS');
  });

  it.each(['HOST', 'DB_PATH'])('rejects an empty %s', (name) => {
    expect(messageOf({ ...validEnv, [name]: '' })).toContain(name);
  });

  it('rejects an unknown LOG_LEVEL and accepts every known one', () => {
    expect(messageOf({ ...validEnv, LOG_LEVEL: 'verbose' })).toContain('LOG_LEVEL');
    for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']) {
      expect(loadConfig({ ...validEnv, LOG_LEVEL: level }).logLevel).toBe(level);
    }
  });

  it('returns a frozen object', () => {
    const config = loadConfig(validEnv);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.llm)).toBe(true);
  });

  it('keeps .env.example in sync with the variables loadConfig knows', () => {
    expect(Object.keys(parseEnvFile(envExampleUrl)).sort()).toEqual([...CONFIG_VARIABLES].sort());
  });

  it('rejects .env.example as is because of ACCESS_TOKEN', () => {
    const message = messageOf(parseEnvFile(envExampleUrl));
    expect(message).toContain('ACCESS_TOKEN');
    expect(message).not.toContain('LLM_BASE_URL');
  });
});
