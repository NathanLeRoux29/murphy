import { timingSafeEqual } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigError, loadConfig } from '../config.js';
import { createDb, type Db } from '../db/client.js';
import { MIGRATIONS_FOLDER } from '../migrations.js';
import { NEVER, systemTimers, type Timers } from '../timers.js';
import { createGoogleHttp, GoogleError, type GoogleHttp } from './http.js';
import {
  consentAddress,
  createGoogleOAuth,
  createPkce,
  grantedRights,
  newState,
  revokeGoogleToken,
  type GoogleClient,
} from './oauth.js';

/** How long `google:connect` waits for the answer of the consent page. */
export const CONSENT_WAIT_MS = 5 * 60_000;

/** How long the reply to the browser may take: the connection may already be gone. */
const REPLY_WAIT_MS = 10_000;

/** The only address the local server listens on: never reachable from another machine. */
const LOOPBACK = '127.0.0.1';

/** The terminal of a command. */
export interface CommandIo {
  /** Prints one line for the owner. */
  print(line: string): void;
  /** Calls `listener` with each line typed in the terminal; the function returned stops it. */
  onLine(listener: (line: string) => void): () => void;
  /** Tries to open `address` in the browser; fails silently (no browser in a container). */
  openBrowser(address: string): void;
}

/** What the consent page sent back: through the local address, or pasted in the terminal. */
interface ConsentAnswer {
  query: URLSearchParams;
  /** Answers the browser, through the local address only. */
  reply?: (message: string) => Promise<void>;
}

const MESSAGES = {
  connected: 'Google connecté : agenda et Gmail.',
  connectedWithoutGmail:
    "Agenda Google connecté. Gmail n'a pas été autorisé : relance la commande et coche Gmail pour l'ouvrir à Murphy.",
  denied: "Accès refusé sur la page de Google : rien n'a changé.",
  refusedByGoogle: 'Google a refusé la connexion : relance la commande.',
  codeRefused: 'Google a refusé le code : relance la commande.',
  unavailable:
    'Google ne répond pas, réessaie (et vérifie GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET).',
  noCalendarRight:
    "L'accès à l'agenda n'a pas été accordé sur la page de Google : relance la commande et laisse la case de l'agenda cochée.",
  noRefreshToken: "Google n'a pas donné d'accès durable. Relance la commande.",
  notStored: "La connexion n'a pas pu être enregistrée dans la base : vérifie DB_PATH.",
  timeout: 'Pas de réponse de Google en 5 minutes : relance la commande.',
  notReturnAddress:
    "Ce n'est pas l'adresse de retour : colle l'adresse complète de la barre du navigateur (elle contient « code= » et « state= »).",
  otherConnection:
    'Cette adresse ne vient pas de cette connexion : colle celle de la dernière page ouverte.',
} as const;

/** What the browser shows once back: never a token nor a code. */
const PAGES = {
  connected: 'Google connecté : agenda et Gmail. Tu peux fermer cette page.',
  connectedWithoutGmail:
    'Agenda Google connecté, Gmail non autorisé : regarde le terminal. Tu peux fermer cette page.',
  denied: "Accès refusé : rien n'a changé. Tu peux fermer cette page.",
  failed: 'La connexion a échoué : regarde le terminal.',
} as const;

/** The two states are the same, compared in constant time. */
function sameState(given: string | null, expected: string): boolean {
  if (given === null) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
} as const;

/**
 * Sends the page of the answer to the browser. Resolves once the reply is on its way, at once when
 * the browser is already gone (`close` fired before, the tab was closed, the request abandoned),
 * and at the latest after `REPLY_WAIT_MS`: the command never waits for a connection nobody reads.
 */
function page(res: ServerResponse, status: number, text: string, timers: Timers): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) {
      resolve();
      return;
    }
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(timer);
      resolve();
    };
    const timer = timers.setTimeout(finish, REPLY_WAIT_MS);
    res.once('close', finish);
    res.writeHead(status, PAGE_HEADERS);
    res.end(
      `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Murphy</title></head><body><p>${text}</p></body></html>`,
      finish,
    );
  });
}

/** The query of an address pasted in the terminal, when it is a return address of the consent. */
function pastedQuery(line: string): URLSearchParams | undefined {
  let address: URL;
  try {
    address = new URL(line.trim());
  } catch {
    return undefined;
  }
  const query = address.searchParams;
  return query.has('code') || query.has('error') ? query : undefined;
}

/**
 * Connects the owner's Google account, its calendar and Gmail: prints the address of Google's consent page and tries to
 * open it, then waits, 5 minutes at most, for its answer on a local address (`127.0.0.1`, a port
 * the system picks, the `redirect_uri`) or pasted in the terminal (the browser of the PC cannot
 * reach a container). The answer must bring the `state` back. The code is exchanged, with its PKCE
 * verifier, for a refresh token, stored only with the calendar right (Gmail may be missing:
 * the command then says how to grant it). Resolves with the exit code;
 * nothing printed holds a token, a code or the secret.
 */
export async function connectGoogle({
  db,
  google,
  io,
  oauthUrl,
  consentUrl,
  timers = systemTimers,
}: {
  db: Pick<Db, 'googleConnection'>;
  google: GoogleClient;
  io: CommandIo;
  oauthUrl?: string;
  consentUrl?: string;
  timers?: Timers;
}): Promise<number> {
  const { verifier, challenge } = createPkce();
  const state = newState();
  let settle: (answer: ConsentAnswer | undefined) => void = () => undefined;
  const answered = new Promise<ConsentAnswer | undefined>((resolve) => {
    settle = resolve;
  });
  let waiting = true;
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    if (
      !waiting ||
      req.method !== 'GET' ||
      url.pathname !== '/' ||
      !sameState(url.searchParams.get('state'), state)
    ) {
      void page(res, 404, 'Introuvable.', timers);
      return;
    }
    waiting = false;
    settle({ query: url.searchParams, reply: (text) => page(res, 200, text, timers) });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, resolve);
  });
  const redirectUri = `http://${LOOPBACK}:${String((server.address() as AddressInfo).port)}`;
  const stopListening = io.onLine((line) => {
    if (!waiting) return;
    const query = pastedQuery(line);
    if (query === undefined) io.print(MESSAGES.notReturnAddress);
    else if (!sameState(query.get('state'), state)) io.print(MESSAGES.otherConnection);
    else {
      waiting = false;
      settle({ query });
    }
  });
  const timer = timers.setTimeout(() => {
    waiting = false;
    settle(undefined);
  }, CONSENT_WAIT_MS);

  const address = consentAddress({
    ...(consentUrl === undefined ? {} : { consentUrl }),
    clientId: google.clientId,
    redirectUri,
    challenge,
    state,
  });
  io.print("Ouvre cette adresse dans ton navigateur et accepte l'accès à l'agenda et à Gmail :");
  io.print(address);
  io.print(
    "Si la page de retour ne s'affiche pas (serveur dans Docker), copie l'adresse de la barre du navigateur et colle-la ici, puis Entrée.",
  );
  io.openBrowser(address);

  try {
    const answer = await answered;
    stopListening();
    timers.clearTimeout(timer);
    if (answer === undefined) {
      io.print(MESSAGES.timeout);
      return 1;
    }
    const outcome = await exchangeConsent(answer.query, {
      db,
      google,
      http: createGoogleHttp({ timers }),
      oauthUrl,
      verifier,
      redirectUri,
    });
    await answer.reply?.(PAGES[outcome.page]);
    io.print(MESSAGES[outcome.message]);
    return outcome.message === 'connected' || outcome.message === 'connectedWithoutGmail' ? 0 : 1;
  } finally {
    stopListening();
    timers.clearTimeout(timer);
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });
  }
}

/**
 * Exchanges the code of the answer of the consent page, and stores the connection when it is
 * complete. A refusal of Google (`disconnected`) is not a failure of Google: the code is no longer
 * valid, the connection is simply not stored, and the command says to start over.
 */
async function exchangeConsent(
  query: URLSearchParams,
  {
    db,
    google,
    http,
    oauthUrl,
    verifier,
    redirectUri,
  }: {
    db: Pick<Db, 'googleConnection'>;
    google: GoogleClient;
    http: GoogleHttp;
    oauthUrl?: string | undefined;
    verifier: string;
    redirectUri: string;
  },
): Promise<{ message: keyof typeof MESSAGES; page: keyof typeof PAGES }> {
  const error = query.get('error');
  const code = query.get('code');
  if (error === 'access_denied') return { message: 'denied', page: 'denied' };
  if (error !== null || code === null) return { message: 'refusedByGoogle', page: 'failed' };
  const oauth = createGoogleOAuth({
    google,
    http,
    ...(oauthUrl === undefined ? {} : { oauthUrl }),
  });
  let exchange: { refreshToken: string | null; scopes: string[] };
  try {
    exchange = await oauth.exchangeCode({ code, verifier, redirectUri }, NEVER);
  } catch (caught) {
    const refused = caught instanceof GoogleError && caught.reason === 'disconnected';
    return { message: refused ? 'codeRefused' : 'unavailable', page: 'failed' };
  }
  const rights = grantedRights(exchange.scopes.join(' '));
  if (!rights.calendar) return { message: 'noCalendarRight', page: 'failed' };
  if (exchange.refreshToken === null) return { message: 'noRefreshToken', page: 'failed' };
  try {
    db.googleConnection.save({
      refreshToken: exchange.refreshToken,
      scope: exchange.scopes.join(' '),
    });
  } catch {
    // The base refused the write: nothing is stored, and no token is named.
    return { message: 'notStored', page: 'failed' };
  }
  // Without Gmail, the calendar works all the same: the connection is kept, and the owner told how
  // to open Gmail to Murphy.
  return rights.gmail
    ? { message: 'connected', page: 'connected' }
    : { message: 'connectedWithoutGmail', page: 'connectedWithoutGmail' };
}

/**
 * Disconnects Google, its calendar and Gmail: revokes the refresh token at Google, then forgets the connection, even
 * when Google does not answer (the command then says what to do). Resolves with the exit code.
 */
export async function disconnectGoogle({
  db,
  io,
  oauthUrl,
  timers,
}: {
  db: Pick<Db, 'googleConnection'>;
  io: CommandIo;
  oauthUrl?: string;
  timers?: Timers;
}): Promise<number> {
  const connection = db.googleConnection.get();
  if (connection === undefined) {
    io.print("Google n'était pas connecté.");
    return 0;
  }
  const http = createGoogleHttp(timers === undefined ? {} : { timers });
  // Google answers 400 to the revocation of a token it no longer knows: the access is already
  // gone (removed from the Google account), not an outage. Any other status is one.
  const outcome = await revokeGoogleToken({ http, oauthUrl }, connection.refreshToken, NEVER).then(
    () => 'revoked' as const,
    (caught: unknown) =>
      caught instanceof GoogleError && caught.status === 400
        ? ('alreadyGone' as const)
        : ('failed' as const),
  );
  db.googleConnection.remove();
  if (outcome === 'failed') {
    io.print(
      'Google ne répond pas : accès effacé sur le PC ; retire aussi Murphy des accès de ton compte Google.',
    );
    return 1;
  }
  io.print(
    outcome === 'revoked'
      ? 'Google déconnecté : accès retiré chez Google et effacé sur le PC.'
      : 'Google déconnecté : accès déjà retiré chez Google, effacé sur le PC.',
  );
  return 0;
}

/**
 * Runs `google:connect` or `google:disconnect` with the configuration of `env`, on the base of
 * `DB_PATH`, opened beside the server, which may be running: its work is left alone. Resolves with
 * the exit code. Never prints a value of the configuration, nor a path.
 */
export async function runGoogleCommand(
  command: 'connect' | 'disconnect',
  env: NodeJS.ProcessEnv,
  io: CommandIo,
  seams: { oauthUrl?: string; consentUrl?: string } = {},
): Promise<number> {
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    io.print(error.message);
    return 1;
  }
  const { google } = config;
  let run: (db: Db) => Promise<number>;
  if (command === 'disconnect') run = (db) => disconnectGoogle({ db, io, ...seams });
  else if (google !== null) run = (db) => connectGoogle({ db, google, io, ...seams });
  else {
    io.print(
      'GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET manquent dans la configuration : voir le README du serveur, section « Google ».',
    );
    return 1;
  }
  let db: Db;
  try {
    db = createDb(config.dbPath, {
      migrationsFolder: MIGRATIONS_FOLDER,
      recoverInterrupted: false,
    });
  } catch {
    io.print('La base ne peut pas être ouverte : vérifie DB_PATH.');
    return 1;
  }
  try {
    return await run(db);
  } finally {
    db.close();
  }
}
