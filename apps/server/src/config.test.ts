import { readFileSync } from 'node:fs';
import { MAX_VOICES } from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { CONFIG_VARIABLES, ConfigError, loadConfig, loadVoiceConfig } from './config.js';

const validEnv = {
  LLM_BASE_URL: 'https://exemple.test/v1',
  LLM_API_KEY: 'cle-factice',
  LLM_MODEL: 'modele-factice',
  ACCESS_TOKEN: 'a'.repeat(16),
};

const required = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL', 'ACCESS_TOKEN'] as const;
const optional = [
  'PORT',
  'HOST',
  'DB_PATH',
  'LLM_IDLE_TIMEOUT_MS',
  'LOG_LEVEL',
  'SEARXNG_URL',
  'GITHUB_TOKEN',
  'GITHUB_REPO',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'VOICE_STT_URL',
  'VOICE_STT_MODEL',
  'VOICE_TTS_URL',
  'VOICE_TTS_MODEL',
  'VOICE_TTS_VOICES',
  'VOICE_TTS_VOICE',
  'MCP_RUNNER_URL',
  'MCP_RUNNER_TOKEN',
  'APP_UPDATES_DIR',
] as const;

function errorOf(env: NodeJS.ProcessEnv): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('loadConfig should have thrown');
}

function messageOf(env: NodeJS.ProcessEnv): string {
  return errorOf(env).message;
}

function parseEnvFile(path: URL): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error(`Unexpected line in .env.example: ${line}`);
    }
    if (match[1] in entries) throw new Error(`Duplicate key in .env.example: ${match[1]}`);
    entries[match[1]] = match[2];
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
      searxngUrl: null,
      github: null,
      google: null,
      voice: { transcription: null, speech: null },
      mcpRunner: null,
      appUpdatesDir: null,
    });
  });

  it('no longer reads the variables of the removed weather tool', () => {
    // Murphy finds the weather on the web: an old .env keeping them still starts.
    const env = { ...validEnv, WEATHER_GEOCODING_URL: 'pas une url', WEATHER_FORECAST_URL: '' };
    expect(loadConfig(env)).toEqual(loadConfig(validEnv));
    expect(CONFIG_VARIABLES).not.toContain('WEATHER_GEOCODING_URL');
    expect(CONFIG_VARIABLES).not.toContain('WEATHER_FORECAST_URL');
  });

  it('loads explicit optional values', () => {
    const config = loadConfig({
      ...validEnv,
      PORT: '0',
      HOST: '127.0.0.1',
      DB_PATH: './tmp/test.sqlite',
      LLM_IDLE_TIMEOUT_MS: '250',
      LOG_LEVEL: 'silent',
      SEARXNG_URL: 'http://127.0.0.1:8899',
    });
    expect(config).toMatchObject({
      port: 0,
      host: '127.0.0.1',
      dbPath: './tmp/test.sqlite',
      llm: { idleTimeoutMs: 250 },
      logLevel: 'silent',
      searxngUrl: 'http://127.0.0.1:8899',
    });
  });

  it('throws an error named ConfigError', () => {
    expect(errorOf({}).name).toBe('ConfigError');
  });

  it.each(required)('names %s when it is missing', (name) => {
    const env = Object.fromEntries(Object.entries(validEnv).filter(([key]) => key !== name));
    const message = messageOf(env);
    expect(message).toContain(name);
    expect(message).toContain('manquante');
  });

  it.each(required)('names %s when it is empty, with the reason', (name) => {
    expect(messageOf({ ...validEnv, [name]: '' })).toBe(
      `Configuration invalide : ${name} (ne doit pas être vide)`,
    );
  });

  it('names every missing variable in a single error', () => {
    const message = messageOf({});
    for (const name of required) expect(message).toContain(name);
  });

  it('never includes a provided value in the error message', () => {
    const message = messageOf({
      LLM_BASE_URL: 'valeur-url-secret',
      LLM_API_KEY: 'valeur cle secret',
      LLM_MODEL: '',
      ACCESS_TOKEN: 'jeton', // too short, and no longer long enough to carry the marker
      PORT: 'valeur-port-secret',
      HOST: 'ok',
      DB_PATH: 'ok',
      LLM_IDLE_TIMEOUT_MS: 'valeur-delai-secret',
      LOG_LEVEL: 'valeur-niveau-secret',
      SEARXNG_URL: 'valeur-recherche-secret',
      GITHUB_TOKEN: 'valeur jeton secret',
      GITHUB_REPO: 'valeur-depot-secret',
      GOOGLE_CLIENT_ID: 'valeur identifiant secret',
      GOOGLE_CLIENT_SECRET: 'valeur secret secret',
      GOOGLE_REDIRECT_URL: 'valeur-retour-secret',
      VOICE_STT_URL: 'valeur-stt-secret',
      VOICE_STT_MODEL: 'valeur modele secret',
      VOICE_TTS_URL: 'valeur-tts-secret',
      VOICE_TTS_MODEL: 'valeur modele secret',
      VOICE_TTS_VOICES: 'valeur,voix secret',
      VOICE_TTS_VOICE: 'valeur voix secret',
      MCP_RUNNER_URL: 'valeur-runner-secret',
      MCP_RUNNER_TOKEN: 'valeur jeton runner secret',
      APP_UPDATES_DIR: 'valeur-dossier-secret',
    });
    expect(message).not.toMatch(/secret/);
    for (const name of CONFIG_VARIABLES.filter((n) => n !== 'HOST' && n !== 'DB_PATH')) {
      expect(message).toContain(name);
    }
  });

  describe('LLM_BASE_URL', () => {
    it.each([
      ['https://exemple.test/v1/chat/completions', 'https://exemple.test/v1'],
      ['https://exemple.test/v1/', 'https://exemple.test/v1'],
      ['https://exemple.test/v1/chat/completions/', 'https://exemple.test/v1'],
      ['https://exemple.test', 'https://exemple.test'],
      ['  https://exemple.test/v1  ', 'https://exemple.test/v1'],
      ['HTTPS://Exemple.TEST/v1', 'https://exemple.test/v1'],
      ['http://localhost:1234/v1', 'http://localhost:1234/v1'],
      ['http://[::1]:1234/v1', 'http://[::1]:1234/v1'],
      ['https://chat/completions', 'https://chat/completions'],
    ])('normalises %j to %j', (input, expected) => {
      expect(loadConfig({ ...validEnv, LLM_BASE_URL: input }).llm.baseUrl).toBe(expected);
    });

    it.each([
      ['pas une url', 'doit être une URL http ou https'],
      ['ftp://exemple.test/v1', 'doit être une URL http ou https'],
      ['file:///fichier', 'doit être une URL http ou https'],
      ['https:///chat/completions', "doit avoir un nom d'hôte"],
      ['https://user@exemple.test/v1', "ne doit pas contenir d'identifiants"],
      ['https://:motdepasse@exemple.test/v1', "ne doit pas contenir d'identifiants"],
      ['https://exemple.test/v1?cle=1', 'ne doit pas contenir de paramètres'],
      ['https://exemple.test/v1#ancre', 'ne doit pas contenir de paramètres'],
    ])('rejects %j', (input, reason) => {
      expect(messageOf({ ...validEnv, LLM_BASE_URL: input })).toBe(
        `Configuration invalide : LLM_BASE_URL (${reason})`,
      );
    });

    it('does not leak the password of a URL with credentials', () => {
      // Built at runtime so that secret scanners do not flag the test data.
      const user = 'utilisateur';
      const password = 'motdepasse-secret';
      const message = messageOf({
        ...validEnv,
        LLM_BASE_URL: `https://${user}:${password}@exemple.test/v1`,
      });
      expect(message).toContain('LLM_BASE_URL');
      expect(message).not.toMatch(/motdepasse|secret|utilisateur/);
    });
  });

  describe('SEARXNG_URL', () => {
    it('is null when unset: web search is off', () => {
      expect(loadConfig(validEnv).searxngUrl).toBeNull();
    });

    it.each([
      ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
      ['http://searxng:8080/', 'http://searxng:8080'],
      ['  HTTP://SearXNG:8080/recherche/  ', 'http://searxng:8080/recherche'],
      ['http://[::1]:8080', 'http://[::1]:8080'],
      // Only the LLM URL loses this suffix: the SearXNG URL is kept as written.
      ['https://exemple.test/chat/completions', 'https://exemple.test/chat/completions'],
    ])('normalises %j to %j', (input, expected) => {
      expect(loadConfig({ ...validEnv, SEARXNG_URL: input }).searxngUrl).toBe(expected);
    });

    it.each([
      ['pas une url', 'doit être une URL http ou https'],
      ['ftp://exemple.test', 'doit être une URL http ou https'],
      ['http:///recherche', "doit avoir un nom d'hôte"],
      ['http://user@127.0.0.1:8080', "ne doit pas contenir d'identifiants"],
      ['http://127.0.0.1:8080/search?format=json', 'ne doit pas contenir de paramètres'],
      ['http://127.0.0.1:8080#ancre', 'ne doit pas contenir de paramètres'],
    ])('rejects %j', (input, reason) => {
      expect(messageOf({ ...validEnv, SEARXNG_URL: input })).toBe(
        `Configuration invalide : SEARXNG_URL (${reason})`,
      );
    });
  });

  describe('GITHUB_TOKEN and GITHUB_REPO', () => {
    const github = { GITHUB_TOKEN: 'jeton-factice', GITHUB_REPO: 'proprietaire/depot' };

    it('are null when unset: report_issue is not offered', () => {
      expect(loadConfig(validEnv).github).toBeNull();
    });

    it('go together', () => {
      expect(loadConfig({ ...validEnv, ...github }).github).toEqual({
        token: 'jeton-factice',
        repo: 'proprietaire/depot',
      });
      expect(Object.isFrozen(loadConfig({ ...validEnv, ...github }).github)).toBe(true);
    });

    it.each([
      ['GITHUB_TOKEN', 'GITHUB_REPO'],
      ['GITHUB_REPO', 'GITHUB_TOKEN'],
    ])('refuse %s without %s', (given, missing) => {
      const env = { ...validEnv, [given]: github[given as keyof typeof github] };
      expect(messageOf(env)).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
      expect(messageOf({ ...env, [missing]: '  ' })).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
    });

    it.each([
      'proprietaire.depot',
      'proprietaire/',
      '/depot',
      'a/b/c',
      'proprietaire/..',
      'proprietaire/.',
      'pro prietaire/depot',
    ])('refuse the repository %j', (repo) => {
      expect(messageOf({ ...validEnv, ...github, GITHUB_REPO: repo })).toBe(
        'Configuration invalide : GITHUB_REPO (doit être de la forme proprietaire/depot)',
      );
    });

    it('accepts a repository with dots, dashes and underscores', () => {
      const repo = 'Proprio-1/mon_depot.v2';
      expect(loadConfig({ ...validEnv, ...github, GITHUB_REPO: repo }).github?.repo).toBe(repo);
    });

    it('refuses a token with a space, without showing it', () => {
      const message = messageOf({ ...validEnv, ...github, GITHUB_TOKEN: 'jeton secret' });
      expect(message).toBe("Configuration invalide : GITHUB_TOKEN (ne doit pas contenir d'espace)");
    });
  });

  describe('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET', () => {
    const google = {
      GOOGLE_CLIENT_ID: 'identifiant-factice.apps.example',
      GOOGLE_CLIENT_SECRET: 'secret-factice',
    };

    it('are null when unset: no tool of the calendar is offered', () => {
      expect(loadConfig(validEnv).google).toBeNull();
    });

    it('go together', () => {
      const config = loadConfig({ ...validEnv, ...google });
      expect(config.google).toEqual({
        clientId: 'identifiant-factice.apps.example',
        clientSecret: 'secret-factice',
        redirectUrl: null,
      });
      expect(Object.isFrozen(config.google)).toBe(true);
    });

    it.each([
      ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
      ['GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'],
    ])('refuse %s without %s', (given, missing) => {
      const env = { ...validEnv, [given]: google[given as keyof typeof google] };
      expect(messageOf(env)).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
      expect(messageOf({ ...env, [missing]: '  ' })).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
    });

    it.each(['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'])(
      'refuses a %s with a space, without showing it',
      (name) => {
        const message = messageOf({ ...validEnv, ...google, [name]: 'valeur secret' });
        expect(message).toBe(`Configuration invalide : ${name} (ne doit pas contenir d'espace)`);
      },
    );
  });

  describe('GOOGLE_REDIRECT_URL', () => {
    const google = {
      GOOGLE_CLIENT_ID: 'identifiant-factice.apps.example',
      GOOGLE_CLIENT_SECRET: 'secret-factice',
    };
    const RETURN = 'https://ton-pc.exemple.ts.net/google/callback';

    it('is null when unset: the connection from the app is not available', () => {
      expect(loadConfig({ ...validEnv, ...google }).google?.redirectUrl).toBeNull();
      expect(
        loadConfig({ ...validEnv, ...google, GOOGLE_REDIRECT_URL: '  ' }).google?.redirectUrl,
      ).toBeNull();
    });

    it.each([
      [RETURN, RETURN],
      [`  ${RETURN}  `, RETURN],
      ['HTTPS://Ton-PC.Exemple.TS.NET/google/callback', RETURN],
      [
        'https://ton-pc.exemple.ts.net:8443/google/callback',
        'https://ton-pc.exemple.ts.net:8443/google/callback',
      ],
    ])('accepts %j, written back as %j', (raw, expected) => {
      const config = loadConfig({ ...validEnv, ...google, GOOGLE_REDIRECT_URL: raw });
      expect(config.google?.redirectUrl).toBe(expected);
    });

    it.each([
      ['http://ton-pc.exemple.ts.net/google/callback', 'doit être une URL https'],
      ['ftp://ton-pc.exemple.ts.net/google/callback', 'doit être une URL https'],
      ['pas une adresse', 'doit être une URL https'],
      ['https:///google/callback', "doit avoir un nom d'hôte"],
      [
        'https://moi:mdp@ton-pc.exemple.ts.net/google/callback',
        "ne doit pas contenir d'identifiants",
      ],
      ['https://ton-pc.exemple.ts.net/google/callback?x=1', 'ne doit pas contenir de paramètres'],
      ['https://ton-pc.exemple.ts.net/google/callback#x', 'ne doit pas contenir de paramètres'],
      ['https://ton-pc.exemple.ts.net', 'doit finir par /google/callback'],
      ['https://ton-pc.exemple.ts.net/google/callback/', 'doit finir par /google/callback'],
      ['https://ton-pc.exemple.ts.net/murphy/google/callback', 'doit finir par /google/callback'],
    ])('refuses %j, without showing it', (raw, problem) => {
      expect(messageOf({ ...validEnv, ...google, GOOGLE_REDIRECT_URL: raw })).toBe(
        `Configuration invalide : GOOGLE_REDIRECT_URL (${problem})`,
      );
    });

    it('is refused without the Google client, naming the variable missing', () => {
      expect(messageOf({ ...validEnv, GOOGLE_REDIRECT_URL: RETURN })).toBe(
        'Configuration invalide : GOOGLE_CLIENT_ID (manquante : va avec GOOGLE_REDIRECT_URL), GOOGLE_CLIENT_SECRET (manquante : va avec GOOGLE_REDIRECT_URL)',
      );
    });
  });

  describe('MCP_RUNNER_URL and MCP_RUNNER_TOKEN', () => {
    const runner = {
      MCP_RUNNER_URL: 'http://mcp-runner:8090/',
      MCP_RUNNER_TOKEN: 'j'.repeat(32),
    };

    it('are null when unset: the local servers are not available', () => {
      expect(loadConfig(validEnv).mcpRunner).toBeNull();
    });

    it('go together, the address without its slash', () => {
      const config = loadConfig({ ...validEnv, ...runner });
      expect(config.mcpRunner).toEqual({ url: 'http://mcp-runner:8090', token: 'j'.repeat(32) });
      expect(Object.isFrozen(config.mcpRunner)).toBe(true);
    });

    it.each([
      ['MCP_RUNNER_URL', 'MCP_RUNNER_TOKEN'],
      ['MCP_RUNNER_TOKEN', 'MCP_RUNNER_URL'],
    ])('refuse %s without %s', (given, missing) => {
      const env = { ...validEnv, [given]: runner[given as keyof typeof runner] };
      expect(messageOf(env)).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
    });

    it.each([
      ['j'.repeat(31), 'doit faire au moins 32 caractères'],
      [`${'j'.repeat(32)} x`, "ne doit pas contenir d'espace"],
      [`${'j'.repeat(32)}é`, 'doit être en ASCII'],
    ])('refuses the token %j, without showing it', (token, rule) => {
      const message = messageOf({ ...validEnv, ...runner, MCP_RUNNER_TOKEN: token });
      expect(message).toBe(`Configuration invalide : MCP_RUNNER_TOKEN (${rule})`);
    });

    it.each(['mcp-runner:8090', 'ftp://mcp-runner', 'http://mcp-runner:8090/?x=1'])(
      'refuses the address %j',
      (url) => {
        expect(messageOf({ ...validEnv, ...runner, MCP_RUNNER_URL: url })).toMatch(
          /^Configuration invalide : MCP_RUNNER_URL \(/,
        );
      },
    );
  });

  describe('APP_UPDATES_DIR', () => {
    it('is null when unset: no version of the app is offered', () => {
      expect(loadConfig(validEnv).appUpdatesDir).toBeNull();
    });

    it('is the folder of the APKs, an absolute path', () => {
      expect(loadConfig({ ...validEnv, APP_UPDATES_DIR: '/apk' }).appUpdatesDir).toBe('/apk');
    });

    it.each(['apk', './apk', '~/murphy/apk'])('refuses the relative path %j', (dir) => {
      expect(messageOf({ ...validEnv, APP_UPDATES_DIR: dir })).toBe(
        'Configuration invalide : APP_UPDATES_DIR (doit être un chemin absolu)',
      );
    });
  });

  describe('voice services (VOICE_STT_* and VOICE_TTS_*)', () => {
    it('are off when unset: the voice is not configured', () => {
      expect(loadConfig(validEnv).voice).toEqual({ transcription: null, speech: null });
    });

    it('give each service its address, with the default model, voices and voice', () => {
      const config = loadConfig({
        ...validEnv,
        VOICE_STT_URL: 'http://stt:8000/v1/',
        VOICE_TTS_URL: ' http://tts:8091/v1 ',
      });
      expect(config.voice).toEqual({
        transcription: {
          url: 'http://stt:8000/v1',
          model: 'deepdml/faster-whisper-large-v3-turbo-ct2',
        },
        speech: {
          url: 'http://tts:8091/v1',
          model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
          voices: ['Serena', 'Aiden'],
          voice: 'Serena',
        },
      });
      expect(Object.isFrozen(config.voice)).toBe(true);
      expect(Object.isFrozen(config.voice.transcription)).toBe(true);
      expect(Object.isFrozen(config.voice.speech)).toBe(true);
      expect(Object.isFrozen(config.voice.speech?.voices)).toBe(true);
    });

    it('takes the models, the voices and the voice by default from the environment', () => {
      const config = loadConfig({
        ...validEnv,
        VOICE_STT_URL: 'http://127.0.0.1:8010/v1',
        VOICE_STT_MODEL: ' Systran/faster-whisper-small ',
        VOICE_TTS_URL: 'http://127.0.0.1:8011/v1',
        VOICE_TTS_MODEL: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',
        VOICE_TTS_VOICES: ' Aiden , Serena,Vivian ',
        VOICE_TTS_VOICE: 'Aiden',
      });
      expect(config.voice).toEqual({
        transcription: { url: 'http://127.0.0.1:8010/v1', model: 'Systran/faster-whisper-small' },
        speech: {
          url: 'http://127.0.0.1:8011/v1',
          model: 'Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice',
          voices: ['Aiden', 'Serena', 'Vivian'],
          voice: 'Aiden',
        },
      });
    });

    it('keeps one service without the other', () => {
      const config = loadConfig({ ...validEnv, VOICE_STT_URL: 'http://stt:8000/v1' });
      expect(config.voice.speech).toBeNull();
      expect(config.voice.transcription?.url).toBe('http://stt:8000/v1');
    });

    it.each([
      ['VOICE_STT_MODEL', 'Systran/faster-whisper-small', 'VOICE_STT_URL'],
      ['VOICE_TTS_MODEL', 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', 'VOICE_TTS_URL'],
      ['VOICE_TTS_VOICES', 'Serena', 'VOICE_TTS_URL'],
      ['VOICE_TTS_VOICE', 'Serena', 'VOICE_TTS_URL'],
    ])('refuses %s without its address', (given, value, missing) => {
      expect(messageOf({ ...validEnv, [given]: value })).toBe(
        `Configuration invalide : ${missing} (manquante : va avec ${given})`,
      );
    });

    it('refuses a voice by default that is not among the voices', () => {
      expect(
        messageOf({
          ...validEnv,
          VOICE_TTS_URL: 'http://tts:8091/v1',
          VOICE_TTS_VOICES: 'Serena,Aiden',
          VOICE_TTS_VOICE: 'Vivian',
        }),
      ).toBe('Configuration invalide : VOICE_TTS_VOICE (doit faire partie de VOICE_TTS_VOICES)');
      expect(
        messageOf({ ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1', VOICE_TTS_VOICES: 'Aiden' }),
      ).toBe('Configuration invalide : VOICE_TTS_VOICE (doit faire partie de VOICE_TTS_VOICES)');
    });

    it.each(['Serena,,Aiden', 'Serena,Ai den', 'Serena,Serena', 'Séréna', 'a'.repeat(41)])(
      'refuses the voices %j',
      (voices) => {
        expect(
          messageOf({ ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1', VOICE_TTS_VOICES: voices }),
        ).toBe(
          'Configuration invalide : VOICE_TTS_VOICES (doit être une liste de voix séparées par des virgules, sans doublon)',
        );
      },
    );

    it('caps the voices at MAX_VOICES, the most GET /voice may give', () => {
      const names = (count: number): string =>
        Array.from({ length: count }, (_, index) => `Voix${String(index)}`).join(',');
      const env = { ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1', VOICE_TTS_VOICE: 'Voix0' };
      expect(
        loadConfig({ ...env, VOICE_TTS_VOICES: names(MAX_VOICES) }).voice.speech?.voices,
      ).toHaveLength(MAX_VOICES);
      expect(messageOf({ ...env, VOICE_TTS_VOICES: names(MAX_VOICES + 1) })).toBe(
        `Configuration invalide : VOICE_TTS_VOICES (doit compter au plus ${String(MAX_VOICES)} voix)`,
      );
    });

    it.each(['Séréna', 'Serena,Aiden', 'a'.repeat(41)])(
      'refuses the voice by default %j',
      (voice) => {
        expect(
          messageOf({ ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1', VOICE_TTS_VOICE: voice }),
        ).toBe(
          'Configuration invalide : VOICE_TTS_VOICE (doit être un seul nom de voix : lettres, chiffres, _ ou -, 40 caractères au plus)',
        );
      },
    );

    it.each(['VOICE_STT_MODEL', 'VOICE_TTS_MODEL'])('refuses a %s with a space', (name) => {
      const url = name === 'VOICE_STT_MODEL' ? 'VOICE_STT_URL' : 'VOICE_TTS_URL';
      expect(messageOf({ ...validEnv, [url]: 'http://service:8000/v1', [name]: 'un modele' })).toBe(
        `Configuration invalide : ${name} (ne doit pas contenir d'espace)`,
      );
    });

    it('are read alone by loadVoiceConfig, without the model nor the access code', () => {
      const env = {
        VOICE_STT_URL: 'http://127.0.0.1:8010/v1',
        VOICE_TTS_VOICES: 'Aiden',
        PORT: 'x',
      };
      expect(() => loadVoiceConfig(env)).toThrow(
        new ConfigError(
          'Configuration invalide : VOICE_TTS_URL (manquante : va avec VOICE_TTS_VOICES)',
        ),
      );
      const voice = loadVoiceConfig({
        VOICE_STT_URL: 'http://127.0.0.1:8010/v1',
        VOICE_TTS_URL: '',
      });
      expect(voice).toEqual({
        transcription: {
          url: 'http://127.0.0.1:8010/v1',
          model: 'deepdml/faster-whisper-large-v3-turbo-ct2',
        },
        speech: null,
      });
      expect(loadVoiceConfig({ ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1' })).toEqual(
        loadConfig({ ...validEnv, VOICE_TTS_URL: 'http://tts:8091/v1' }).voice,
      );
    });

    it.each(['VOICE_STT_URL', 'VOICE_TTS_URL'])('rejects a %s that is not a URL', (name) => {
      expect(messageOf({ ...validEnv, [name]: 'stt:8000' })).toBe(
        `Configuration invalide : ${name} (doit être une URL http ou https)`,
      );
    });
  });

  describe('secrets', () => {
    it.each(['cle avec espace', 'cle\navec-retour', 'cle\tavec-tab', 'cle\u0000nul'])(
      'rejects an API key containing whitespace or control characters (%j)',
      (key) => {
        expect(messageOf({ ...validEnv, LLM_API_KEY: key })).toBe(
          "Configuration invalide : LLM_API_KEY (ne doit pas contenir d'espace)",
        );
      },
    );

    it.each([
      `${'a'.repeat(16)} b`,
      `${'a'.repeat(16)}\tb`,
      `${'a'.repeat(16)}\nb`,
      `${'a'.repeat(15)}\u00e9`,
      `${'a'.repeat(15)}\u0000`,
    ])('rejects an ACCESS_TOKEN that is not printable ASCII without space (%j)', (token) => {
      expect(messageOf({ ...validEnv, ACCESS_TOKEN: token })).toBe(
        'Configuration invalide : ACCESS_TOKEN (ne doit contenir que des caractères ASCII sans espace)',
      );
    });

    it('rejects a 5-character ACCESS_TOKEN and accepts a 6-character one', () => {
      expect(messageOf({ ...validEnv, ACCESS_TOKEN: 'a'.repeat(5) })).toBe(
        'Configuration invalide : ACCESS_TOKEN (doit faire au moins 6 caractères)',
      );
      expect(loadConfig({ ...validEnv, ACCESS_TOKEN: 'a'.repeat(6) }).accessToken).toHaveLength(6);
    });

    it('rejects a long ACCESS_TOKEN that starts with the example placeholder', () => {
      expect(messageOf({ ...validEnv, ACCESS_TOKEN: 'remplace-moi-et-plus-long' })).toBe(
        'Configuration invalide : ACCESS_TOKEN (doit être remplacé par un vrai code)',
      );
    });

    it('trims LLM_MODEL and rejects a blank one', () => {
      expect(loadConfig({ ...validEnv, LLM_MODEL: '  glm-5  ' }).llm.model).toBe('glm-5');
      expect(messageOf({ ...validEnv, LLM_MODEL: '   ' })).toBe(
        'Configuration invalide : LLM_MODEL (ne doit pas être vide)',
      );
    });
  });

  describe('optional variables', () => {
    it.each(['', '   '])('treats %j as unset and applies the defaults', (blank) => {
      const env = { ...validEnv, ...Object.fromEntries(optional.map((name) => [name, blank])) };
      expect(loadConfig(env)).toEqual(loadConfig(validEnv));
    });

    it.each(['abc', '-1', '65536', '70000', '1.5', '+80'])('rejects PORT %j', (port) => {
      expect(messageOf({ ...validEnv, PORT: port })).toBe(
        'Configuration invalide : PORT (doit être un entier entre 0 et 65535)',
      );
    });

    it('accepts the boundary ports 0 and 65535', () => {
      expect(loadConfig({ ...validEnv, PORT: '0' }).port).toBe(0);
      expect(loadConfig({ ...validEnv, PORT: '65535' }).port).toBe(65535);
    });

    it.each(['0', '2147483648', '-5', 'abc', '1.5'])('rejects LLM_IDLE_TIMEOUT_MS %j', (value) => {
      expect(messageOf({ ...validEnv, LLM_IDLE_TIMEOUT_MS: value })).toBe(
        'Configuration invalide : LLM_IDLE_TIMEOUT_MS (doit être un entier entre 1 et 2147483647)',
      );
    });

    it('accepts the boundary timeouts 1 and 2147483647', () => {
      expect(loadConfig({ ...validEnv, LLM_IDLE_TIMEOUT_MS: '1' }).llm.idleTimeoutMs).toBe(1);
      expect(loadConfig({ ...validEnv, LLM_IDLE_TIMEOUT_MS: '2147483647' }).llm.idleTimeoutMs).toBe(
        2147483647,
      );
    });

    it('rejects an unknown LOG_LEVEL and accepts every known one', () => {
      expect(messageOf({ ...validEnv, LOG_LEVEL: 'verbose' })).toBe(
        "Configuration invalide : LOG_LEVEL (doit valoir l'une de ces valeurs : fatal, error, warn, info, debug, trace, silent)",
      );
      for (const level of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']) {
        expect(loadConfig({ ...validEnv, LOG_LEVEL: level }).logLevel).toBe(level);
      }
    });
  });

  it('returns a frozen object', () => {
    const config = loadConfig(validEnv);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.llm)).toBe(true);
  });

  it('keeps .env.example in sync with the variables loadConfig knows', () => {
    expect(Object.keys(parseEnvFile(envExampleUrl)).sort()).toEqual([...CONFIG_VARIABLES].sort());
  });

  it('rejects .env.example as is because of ACCESS_TOKEN only', () => {
    expect(messageOf(parseEnvFile(envExampleUrl))).toBe(
      'Configuration invalide : ACCESS_TOKEN (doit être remplacé par un vrai code)',
    );
  });
});
