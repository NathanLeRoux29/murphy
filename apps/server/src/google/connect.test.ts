import fs from 'node:fs';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAKE_GOOGLE_CALENDAR_SCOPE,
  FAKE_GOOGLE_CLIENT_ID,
  FAKE_GOOGLE_CLIENT_SECRET,
  FAKE_GOOGLE_EMAIL,
  FAKE_GOOGLE_EMAIL_SCOPE,
  FAKE_GOOGLE_GMAIL_SCOPE,
  startFakeGoogle,
  type FakeGoogle,
} from '../../test/fakeGoogle.js';
import { migrationsFolder } from '../../test/helpers.js';
import { manualTimers } from '../../test/timers.js';
import { createDb, type Db } from '../db/client.js';
import {
  CONNECT_PORT,
  CONSENT_WAIT_MS,
  connectGoogle,
  disconnectGoogle,
  runGoogleCommand,
  type CommandIo,
} from './connect.js';

const google = { clientId: FAKE_GOOGLE_CLIENT_ID, clientSecret: FAKE_GOOGLE_CLIENT_SECRET };

/** A terminal driven by the test: what the command prints, opens, and reads. */
function terminal() {
  const printed: string[] = [];
  const opened: string[] = [];
  let listener: ((line: string) => void) | undefined;
  const io: CommandIo = {
    print: (line) => void printed.push(line),
    openBrowser: (address) => void opened.push(address),
    onLine(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  return {
    io,
    printed,
    opened,
    /** Types a line in the terminal, then Enter. */
    type(line: string) {
      listener?.(line);
    },
    listening: () => listener !== undefined,
  };
}

/** The address the command opens, once it is listening. */
async function consentOf(term: ReturnType<typeof terminal>): Promise<URL> {
  await expect.poll(() => term.opened.length).toBe(1);
  return new URL(term.opened[0] ?? '');
}

/** Where the fake consent page sends the browser back, without following it. */
async function returnAddress(consent: URL): Promise<string> {
  const response = await fetch(consent, { redirect: 'manual' });
  return response.headers.get('location') ?? '';
}

describe('google:connect', () => {
  let fake: FakeGoogle;
  let db: Db;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder, now: () => 5_000 });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    db.close();
    await fake.close();
  });

  // A port the system picks, unless a test asks for the fixed one: never two tests on 8765.
  function connect(term: ReturnType<typeof terminal>, timers = manualTimers(), port = 0) {
    return connectGoogle({
      db,
      google,
      io: term.io,
      oauthUrl: fake.oauthUrl,
      consentUrl: fake.consentUrl,
      timers,
      port,
    });
  }

  it('connects through the local address: the code exchanged, the refresh token stored', async () => {
    const term = terminal();
    const running = connect(term, undefined);
    const consent = await consentOf(term);
    expect(`${consent.origin}${consent.pathname}`).toBe(fake.consentUrl);
    expect(consent.searchParams.get('code_challenge_method')).toBe('S256');
    expect(consent.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    // The browser: Google's page, then back to the local address.
    const page = await fetch(consent);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await page.text()).toContain(
      'Google connecté : agenda et Gmail. Tu peux fermer cette page.',
    );

    expect(await running).toBe(0);
    expect(db.googleConnection.get()).toEqual({
      refreshToken: fake.refreshTokens[0],
      scope: `${FAKE_GOOGLE_CALENDAR_SCOPE} ${FAKE_GOOGLE_GMAIL_SCOPE} openid ${FAKE_GOOGLE_EMAIL_SCOPE}`,
      state: 'connected',
      connectedAt: 5_000,
      email: FAKE_GOOGLE_EMAIL,
    });
    expect(term.printed.at(-1)).toBe('Google connecté : agenda et Gmail.');
    expect(term.listening()).toBe(false);
  });

  it('listens on 127.0.0.1 only, on the fixed port 8765 a Web client declares', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    const term = terminal();
    const running = connectGoogle({
      db,
      google,
      io: term.io,
      oauthUrl: fake.oauthUrl,
      consentUrl: fake.consentUrl,
      timers: manualTimers(),
    });
    const consent = await consentOf(term);
    expect(CONNECT_PORT).toBe(8765);
    expect(listen).toHaveBeenCalledWith(8765, '127.0.0.1', expect.any(Function));
    expect(consent.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8765');
    await fetch(consent);
    expect(await running).toBe(0);
  });

  it('stops at once, and says what to do, when the port is already taken', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address() as AddressInfo;
    try {
      const term = terminal();
      expect(await connect(term, manualTimers(), port)).toBe(1);
      expect(term.printed).toEqual([
        `Le port ${String(port)} est déjà pris : ferme l’autre commande google:connect, puis relance.`,
      ]);
      expect(term.opened).toEqual([]);
      expect(term.listening()).toBe(false);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it('asks for the calendar and Gmail rights together, and the address of the account', async () => {
    const term = terminal();
    const running = connect(term);
    const consent = await consentOf(term);
    expect(consent.searchParams.get('scope')?.split(' ')).toEqual([
      FAKE_GOOGLE_CALENDAR_SCOPE,
      FAKE_GOOGLE_GMAIL_SCOPE,
      'openid',
      'email',
    ]);
    await fetch(consent);
    expect(await running).toBe(0);
  });

  it('stores the calendar alone when Gmail was unticked, and says how to open Gmail', async () => {
    fake.consent = 'without-gmail';
    const term = terminal();
    const running = connect(term);
    const page = await fetch(await consentOf(term));
    expect(await page.text()).toContain(
      'Agenda Google connecté, Gmail non autorisé : regarde le terminal. Tu peux fermer cette page.',
    );
    expect(await running).toBe(0);
    expect(db.googleConnection.get()).toMatchObject({
      scope: `${FAKE_GOOGLE_CALENDAR_SCOPE} openid ${FAKE_GOOGLE_EMAIL_SCOPE}`,
      state: 'connected',
    });
    expect(term.printed.at(-1)).toBe(
      "Agenda Google connecté. Gmail n'a pas été autorisé : relance la commande et coche Gmail pour l'ouvrir à Murphy.",
    );
  });

  it('prints the consent address, and how to paste the return address', async () => {
    const term = terminal();
    const running = connect(term);
    const consent = await consentOf(term);
    expect(term.printed).toContain(consent.toString());
    expect(term.printed).toContain(
      "Ouvre cette adresse dans ton navigateur et accepte l'accès à l'agenda et à Gmail :",
    );
    expect(term.printed.join('\n')).toContain('colle-la ici');
    await fetch(consent);
    await running;
  });

  it('answers 404 to a wrong state, another path or method, and keeps waiting', async () => {
    const term = terminal();
    const running = connect(term);
    const consent = await consentOf(term);
    const local = consent.searchParams.get('redirect_uri') ?? '';
    const back = new URL(await returnAddress(consent));
    const wrong = new URL(back);
    wrong.searchParams.set('state', 'un-autre-etat');
    expect((await fetch(wrong)).status).toBe(404);
    expect((await fetch(`${local}/favicon.ico`)).status).toBe(404);
    expect((await fetch(`${local}/${back.search}`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`${local}/?code=x`)).status).toBe(404);
    expect(db.googleConnection.get()).toBeUndefined();

    expect((await fetch(back)).status).toBe(200);
    expect(await running).toBe(0);
  });

  it('answers once only, then stops listening', async () => {
    const term = terminal();
    const running = connect(term);
    const consent = await consentOf(term);
    const back = await returnAddress(consent);
    expect((await fetch(back)).status).toBe(200);
    expect(await running).toBe(0);
    await expect(fetch(back)).rejects.toThrow();
  });

  it('accepts the return address pasted in the terminal, as in Docker', async () => {
    const term = terminal();
    const running = connect(term);
    const back = await returnAddress(await consentOf(term));
    term.type('  pas une adresse  ');
    expect(term.printed.at(-1)).toContain("colle l'adresse complète");
    const wrong = new URL(back);
    wrong.searchParams.set('state', 'un-autre-etat');
    term.type(wrong.toString());
    expect(term.printed.at(-1)).toContain('ne vient pas de cette connexion');
    expect(db.googleConnection.get()).toBeUndefined();

    term.type(`  ${back}  `);
    expect(await running).toBe(0);
    expect(db.googleConnection.get()?.refreshToken).toBe(fake.refreshTokens[0]);
  });

  it('stores nothing when the owner refuses on the consent page', async () => {
    fake.consent = 'deny';
    const term = terminal();
    const running = connect(term);
    const page = await fetch(await consentOf(term));
    expect(await page.text()).toContain('Accès refusé');
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toBe("Accès refusé sur la page de Google : rien n'a changé.");
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('stores nothing without the calendar right, and says so', async () => {
    fake.consent = 'without-calendar';
    const term = terminal();
    const running = connect(term);
    await fetch(await consentOf(term));
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toContain("L'accès à l'agenda n'a pas été accordé");
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('stores nothing without a refresh token', async () => {
    fake.consent = 'without-refresh-token';
    const term = terminal();
    const running = connect(term);
    await fetch(await consentOf(term));
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toContain('Relance la commande');
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('leaves the base untouched when Google refuses the code (invalid_grant)', async () => {
    db.googleConnection.save({ refreshToken: 'ancien', scope: FAKE_GOOGLE_CALENDAR_SCOPE });
    const before = db.googleConnection.get();
    fake.failures.push('invalid_grant');
    const term = terminal();
    const running = connect(term);
    const page = await fetch(await consentOf(term));
    expect(await page.text()).toContain('regarde le terminal');
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toBe('Google a refusé le code : relance la commande.');
    expect(db.googleConnection.get()).toEqual(before);
  });

  it('says to try again when Google does not answer the exchange', async () => {
    fake.failures.push('error');
    const term = terminal();
    const running = connect(term);
    await fetch(await consentOf(term));
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toContain('Google ne répond pas, réessaie');
  });

  it('finishes when the browser gives up during the exchange, as when the tab is closed', async () => {
    fake.failures.push('delay');
    const term = terminal();
    const running = connect(term);
    const consent = await consentOf(term);
    const back = await returnAddress(consent);
    // The browser asks for the page of return, then leaves before the answer.
    const controller = new AbortController();
    const abandoned = fetch(back, { signal: controller.signal }).catch(() => undefined);
    // The request recorded first is the consent page: wait for the exchange of the code itself.
    await expect
      .poll(() => fake.requests.filter((request) => request.path === '/token').length)
      .toBe(1);
    controller.abort();
    // The connection of the browser closes while the exchange still runs with Google.
    await new Promise((resolve) => setTimeout(resolve, 100));
    fake.release();
    expect(await running).toBe(0);
    expect(term.printed.at(-1)).toBe('Google connecté : agenda et Gmail.');
    expect(db.googleConnection.get()?.refreshToken).toBe(fake.refreshTokens[0]);
    expect(term.listening()).toBe(false);
    await abandoned;
  });

  it('distinguishes a failure to store the connection from a failure of Google', async () => {
    vi.spyOn(db.googleConnection, 'save').mockImplementation(() => {
      throw new Error('disque plein');
    });
    const term = terminal();
    const running = connect(term);
    await fetch(await consentOf(term));
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toBe(
      "La connexion n'a pas pu être enregistrée dans la base : vérifie DB_PATH.",
    );
    expect(term.printed.join('')).not.toContain('faux-');
    expect(db.googleConnection.get()).toBeUndefined();
  });

  it('replaces a former connection, expired or not', async () => {
    db.googleConnection.save({ refreshToken: 'ancien', scope: FAKE_GOOGLE_CALENDAR_SCOPE });
    db.googleConnection.markExpired('ancien');
    const term = terminal();
    const running = connect(term);
    await fetch(await consentOf(term));
    expect(await running).toBe(0);
    expect(db.googleConnection.get()).toMatchObject({
      refreshToken: fake.refreshTokens[0],
      state: 'connected',
    });
  });

  it('gives up after 5 minutes without an answer, and stops listening', async () => {
    const timers = manualTimers();
    const term = terminal();
    const running = connect(term, timers);
    const consent = await consentOf(term);
    timers.advance(CONSENT_WAIT_MS - 1);
    expect(term.listening()).toBe(true);
    timers.advance(1);
    expect(await running).toBe(1);
    expect(term.printed.at(-1)).toBe(
      'Pas de réponse de Google en 5 minutes : relance la commande.',
    );
    expect(CONSENT_WAIT_MS).toBe(5 * 60_000);
    expect(term.listening()).toBe(false);
    await expect(fetch(await returnAddress(consent))).rejects.toThrow();
    expect(timers.pending()).toBe(0);
  });

  it('never prints a token, a code nor the secret', async () => {
    const term = terminal();
    const running = connect(term);
    const back = await returnAddress(await consentOf(term));
    term.type(back);
    await running;
    const output = term.printed.join('\n');
    expect(fake.issued.length).toBeGreaterThan(1);
    for (const value of [...fake.issued, FAKE_GOOGLE_CLIENT_SECRET]) {
      expect(output).not.toContain(value);
    }
  });
});

describe('google:disconnect', () => {
  let fake: FakeGoogle;
  let db: Db;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    db = createDb(':memory:', { migrationsFolder });
  });
  afterEach(async () => {
    db.close();
    await fake.close();
  });

  const disconnect = (term: ReturnType<typeof terminal>) =>
    disconnectGoogle({ db, io: term.io, oauthUrl: fake.oauthUrl });

  it('revokes the token at Google, then forgets the connection', async () => {
    fake.refreshTokens.push('faux-rafraichir');
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
    const term = terminal();
    expect(await disconnect(term)).toBe(0);
    expect(fake.revoked).toEqual(['faux-rafraichir']);
    expect(db.googleConnection.get()).toBeUndefined();
    expect(term.printed).toEqual([
      'Google déconnecté : accès retiré chez Google et effacé sur le PC.',
    ]);
  });

  it('forgets the connection all the same when Google does not answer, and says what to do', async () => {
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
    fake.failures.push('error');
    const term = terminal();
    expect(await disconnect(term)).toBe(1);
    expect(db.googleConnection.get()).toBeUndefined();
    expect(term.printed).toEqual([
      'Google ne répond pas : accès effacé sur le PC ; retire aussi Murphy des accès de ton compte Google.',
    ]);
    expect(term.printed.join('')).not.toContain('faux-rafraichir');
  });

  it('ends well when Google no longer knows the token, revoked before', async () => {
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
    const term = terminal();
    expect(await disconnect(term)).toBe(0);
    expect(fake.requests.some((request) => request.path === '/revoke')).toBe(true);
    expect(fake.revoked).toEqual([]);
    expect(db.googleConnection.get()).toBeUndefined();
    expect(term.printed).toEqual([
      'Google déconnecté : accès déjà retiré chez Google, effacé sur le PC.',
    ]);
  });

  it('treats another 4xx than 400 as an outage, with its message and exit code', async () => {
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
    fake.failures.push('too-many');
    const term = terminal();
    expect(await disconnect(term)).toBe(1);
    expect(db.googleConnection.get()).toBeUndefined();
    expect(term.printed).toEqual([
      'Google ne répond pas : accès effacé sur le PC ; retire aussi Murphy des accès de ton compte Google.',
    ]);
  });

  it('says so when the calendar was not connected', async () => {
    const term = terminal();
    expect(await disconnect(term)).toBe(0);
    expect(fake.requests).toEqual([]);
    expect(term.printed).toEqual(["Google n'était pas connecté."]);
  });
});

describe('runGoogleCommand', { timeout: 20_000 }, () => {
  let fake: FakeGoogle;
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-google-'));
    dbPath = path.join(dir, 'data', 'murphy.sqlite');
  });
  afterEach(async () => {
    await fake.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function env(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      LLM_BASE_URL: 'http://127.0.0.1:9/v1',
      LLM_API_KEY: 'cle-de-test',
      LLM_MODEL: 'modele-de-test',
      ACCESS_TOKEN: 'a-very-long-access-token',
      DB_PATH: dbPath,
      GOOGLE_CLIENT_ID: FAKE_GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: FAKE_GOOGLE_CLIENT_SECRET,
      ...overrides,
    };
  }

  const seams = () => ({ oauthUrl: fake.oauthUrl, consentUrl: fake.consentUrl, port: 0 });

  it('connects into the base of DB_PATH, readable by its owner only', async () => {
    const term = terminal();
    const running = runGoogleCommand('connect', env(), term.io, seams());
    await fetch(await consentOf(term));
    expect(await running).toBe(0);
    expect(fs.statSync(dbPath).mode & 0o777).toBe(0o600);
    const db = createDb(dbPath, { migrationsFolder });
    expect(db.googleConnection.get()?.refreshToken).toBe(fake.refreshTokens[0]);
    db.close();
  });

  it('disconnects from the base of DB_PATH, even without the Google client', async () => {
    const db = createDb(dbPath, { migrationsFolder });
    fake.refreshTokens.push('faux-rafraichir');
    db.googleConnection.save({
      refreshToken: 'faux-rafraichir',
      scope: FAKE_GOOGLE_CALENDAR_SCOPE,
    });
    db.close();
    const term = terminal();
    const code = await runGoogleCommand(
      'disconnect',
      env({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }),
      term.io,
      seams(),
    );
    expect(code).toBe(0);
    expect(fake.revoked).toEqual(['faux-rafraichir']);
  });

  it('refuses to connect without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET', async () => {
    const term = terminal();
    const code = await runGoogleCommand(
      'connect',
      env({ GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }),
      term.io,
      seams(),
    );
    expect(code).toBe(1);
    expect(term.printed).toEqual([
      'GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET manquent dans la configuration : voir le README du serveur, section « Google ».',
    ]);
    expect(fs.existsSync(dbPath)).toBe(false);
  });

  it('prints the configuration error, naming the variable and no value', async () => {
    const term = terminal();
    const code = await runGoogleCommand(
      'connect',
      env({ GOOGLE_CLIENT_SECRET: 'secret avec espace' }),
      term.io,
      seams(),
    );
    expect(code).toBe(1);
    expect(term.printed).toEqual([
      "Configuration invalide : GOOGLE_CLIENT_SECRET (ne doit pas contenir d'espace)",
    ]);
  });

  it('says the base cannot be opened, without its path', async () => {
    fs.mkdirSync(dbPath, { recursive: true });
    const term = terminal();
    const code = await runGoogleCommand('disconnect', env(), term.io, seams());
    expect(code).toBe(1);
    expect(term.printed).toEqual(['La base ne peut pas être ouverte : vérifie DB_PATH.']);
  });
});
