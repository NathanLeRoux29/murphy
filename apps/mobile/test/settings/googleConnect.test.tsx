import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { AppState } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { MAIL_TASK } from '../../src/mail/alerts';
// La tâche de fond est définie au chargement de l'entrée de l'appli : sans elle, rien ne s'enregistre.
import '../../src/mail/task';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors } from '../../src/theme';
import { expoBackgroundTaskMemory, resetExpoBackgroundTask } from '../expoBackgroundTaskStandIn';
import { expoWebBrowserMemory, resetExpoWebBrowser } from '../expoWebBrowserStandIn';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);

const CONNECT = 'Connecter Google';
const RECONNECT = 'Reconnecter Google';
const SWITCH_ACCOUNT = 'Changer de compte';
const DISCONNECT = 'Déconnecter Google';
const HELP =
  'La page de Google s’ouvre dans ton navigateur. Choisis ton compte, puis accepte en laissant cochés l’agenda et Gmail.';
const NOT_PREPARED =
  'La connexion depuis l’appli n’est pas encore préparée sur le serveur. Le guide d’installation explique comment, une seule fois sur le PC (environ 10 minutes). En attendant, la commande du PC marche toujours.';
const GMAIL_BOX =
  'Gmail n’a pas été autorisé. Pour l’ouvrir à Murphy, reconnecte-toi et laisse la case de Gmail cochée. L’agenda marche d’ici là.';
const EXPIRED_BOX =
  'Google a retiré l’accès de Murphy (mot de passe changé, accès retiré depuis ton compte Google, ou accès trop ancien). Reconnecte-toi pour le rendre.';
const ACCOUNT_NOTE =
  'Pour changer de compte ou te déconnecter : depuis le PC, avec le guide d’installation.';
const CONNECTED_LINE = 'Google connecté : agenda et Gmail.';
const DISCONNECTED_LINE = 'Google déconnecté.';
const NOT_WARNED =
  'Google n’a pas pu être prévenu : retire aussi Murphy depuis ton compte Google (Sécurité › Applications tierces).';
const EMAIL = 'ton.adresse@exemple.fr';
const ADDRESS = 'https://accounts.google.com/o/oauth2/v2/auth?state=etat-de-test';
const ATTEMPT = 'tentative-de-test';

const CONNECTED = {
  state: 'connected',
  connectedAt: '2026-12-20T09:30:00.000Z',
  email: EMAIL,
  calendar: true,
  gmail: true,
  mailAlerts: false,
  appConnect: true,
} as const;
const CALENDAR_ONLY = { ...CONNECTED, gmail: false };
const EXPIRED = { ...CONNECTED, state: 'expired', calendar: false, gmail: false } as const;
const DISCONNECTED = {
  state: 'disconnected',
  calendar: false,
  gmail: false,
  mailAlerts: false,
  appConnect: true,
} as const;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Server {
  /** The requests to `/google/…` received, `METHOD path`, in order (the reads of the state aside). */
  requests: string[];
  /** Replaces the state the next reads give. */
  setStatus: (status: object) => void;
  /** What `POST /google/connect` answers next; the attempt `ATTEMPT` by default. */
  onConnect: () => Promise<Response>;
  /** What the outcome of the attempt is, read once back from Google's page. */
  outcome: string;
  /** What `DELETE /google/connection` answers. */
  onDisconnect: () => Promise<Response>;
}

/**
 * The server of the screen: the state, the connection from the app and the disconnection. Each
 * write changes nothing by itself: the tests say what the next reads of the state give.
 */
function googleServer(initial: object): Server {
  let status: object = { ...initial };
  const server: Server = {
    requests: [],
    setStatus: (next) => {
      status = { ...next };
    },
    onConnect: () => Promise.resolve(json({ id: ATTEMPT, address: ADDRESS })),
    outcome: 'connected',
    onDisconnect: () => Promise.resolve(json({ result: 'revoked' })),
  };
  fetchMock.mockImplementation((input, init) => {
    const path = new URL(input as string).pathname;
    const method = init?.method ?? 'GET';
    if (path === '/google/status') return Promise.resolve(json(status));
    // The other reads of the app's start are not the screen's.
    if (path.startsWith('/google/')) server.requests.push(`${method} ${path}`);
    if (path === '/google/connect' && method === 'POST') return server.onConnect();
    if (path === `/google/connect/${ATTEMPT}`) {
      return Promise.resolve(json({ outcome: server.outcome }));
    }
    if (path === '/google/connection' && method === 'DELETE') return server.onDisconnect();
    return Promise.reject(new TypeError('Network request failed'));
  });
  return server;
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/google-settings' });
  await screen.findByTestId('google-state');
}

/** Lets the promises of a request and of a read run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

// AppState has no usable subscription under Jest: a silent one stands in for it.
const appStateEvents = jest
  .spyOn(AppState, 'addEventListener')
  .mockImplementation(() => ({ remove: jest.fn() }));

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  resetExpoBackgroundTask();
  resetExpoWebBrowser();
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  listRead.mockRestore();
});

afterAll(() => {
  appStateEvents.mockRestore();
});

describe('Réglages › Google : les boutons selon l’état (#503)', () => {
  it('non connecté, serveur préparé : « Connecter Google » et sa phrase d’aide, à la place de l’encadré', async () => {
    googleServer(DISCONNECTED);
    await openScreen();

    expect(button(CONNECT)).toBeEnabled();
    expect(screen.getByText(HELP)).toBeOnTheScreen();
    expect(screen.queryByTestId('google-box')).toBeNull();
    expect(screen.getByText('Ce que Murphy pourra faire')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: DISCONNECT })).toBeNull();
    expect(screen.queryByRole('button', { name: SWITCH_ACCOUNT })).toBeNull();
  });

  it('non connecté, serveur pas préparé : l’encadré gris, sans bouton', async () => {
    googleServer({ ...DISCONNECTED, appConnect: false });
    await openScreen();

    expect(screen.getByTestId('google-box')).toHaveTextContent(NOT_PREPARED);
    expect(screen.queryByRole('button', { name: CONNECT })).toBeNull();
  });

  it('connecté : l’adresse du compte sur la ligne d’état, « Changer de compte » et « Déconnecter Google » en bas', async () => {
    googleServer(CONNECTED);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText(EMAIL)).toBeOnTheScreen();
    expect(within(state).queryByText(/depuis le/)).toBeNull();
    expect(screen.getByText('Ce que Murphy peut faire')).toBeOnTheScreen();
    expect(button(SWITCH_ACCOUNT)).toBeEnabled();
    expect(within(button(DISCONNECT)).getByText(DISCONNECT)).toHaveStyle({ color: colors.danger });
    expect(screen.queryByText(ACCOUNT_NOTE)).toBeNull();
    expect(screen.queryByRole('button', { name: CONNECT })).toBeNull();
  });

  it('connecté sans adresse connue : la date, comme avant', async () => {
    googleServer({ ...CONNECTED, email: null });
    await openScreen();

    expect(
      within(screen.getByTestId('google-state')).getByText('depuis le 20 déc.'),
    ).toBeOnTheScreen();
  });

  it('Gmail manquant : « Gmail non connecté » reste sur la ligne d’état, l’encadré jaune et « Reconnecter Google »', async () => {
    googleServer(CALENDAR_ONLY);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText('Gmail non connecté')).toBeOnTheScreen();
    expect(within(state).queryByText(EMAIL)).toBeNull();
    expect(screen.getByTestId('google-box')).toHaveTextContent(GMAIL_BOX);
    expect(button(RECONNECT)).toBeEnabled();
  });

  it('accès expiré : l’encadré jaune, « Reconnecter Google » et « Déconnecter Google »', async () => {
    googleServer(EXPIRED);
    await openScreen();

    expect(screen.getByTestId('google-box')).toHaveTextContent(EXPIRED_BOX);
    expect(button(RECONNECT)).toBeEnabled();
    expect(button(DISCONNECT)).toBeEnabled();
    expect(screen.queryByRole('button', { name: SWITCH_ACCOUNT })).toBeNull();
  });

  it('serveur pas préparé, déjà connecté : la note du PC, sans bouton', async () => {
    googleServer({ ...CONNECTED, appConnect: false });
    await openScreen();

    expect(screen.getByText(ACCOUNT_NOTE)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: SWITCH_ACCOUNT })).toBeNull();
    expect(screen.queryByRole('button', { name: DISCONNECT })).toBeNull();
  });
});

describe('Réglages › Google : connecter (#503)', () => {
  it('ouvre la page de Google, puis lit le résultat et l’état : la ligne verte', async () => {
    const server = googleServer(DISCONNECTED);
    expoWebBrowserMemory.answer = () => {
      server.setStatus(CONNECTED);
      return Promise.resolve({ type: 'success', url: `murphy://google?attempt=${ATTEMPT}` });
    };
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();

    expect(expoWebBrowserMemory.opened).toEqual([{ url: ADDRESS, redirectUrl: 'murphy://google' }]);
    expect(server.requests).toEqual(['POST /google/connect', `GET /google/connect/${ATTEMPT}`]);
    expect(await screen.findByText(CONNECTED_LINE)).toBeOnTheScreen();
    expect(within(screen.getByTestId('google-state')).getByText(EMAIL)).toBeOnTheScreen();
    expect(screen.getByTestId('google-result')).toHaveStyle({
      backgroundColor: colors.successBackground,
    });
    // Une connexion n'allume pas les notifications.
    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(false);
  });

  it('onglet fermé sans finir : lit quand même le résultat, « Connexion non terminée »', async () => {
    const server = googleServer(DISCONNECTED);
    server.outcome = 'pending';
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();

    expect(server.requests).toEqual(['POST /google/connect', `GET /google/connect/${ATTEMPT}`]);
    const error = screen.getByTestId('google-connect-error');
    expect(error).toHaveTextContent('Connexion non terminée : rien n’a changé.');
    expect(error).toHaveStyle({ color: colors.danger });
    expect(error.props).toMatchObject({ accessibilityLiveRegion: 'polite' });
    expect(screen.queryByText(CONNECTED_LINE)).toBeNull();
  });

  it.each([
    ['denied', 'Accès refusé sur la page de Google : rien n’a changé.'],
    ['expired', 'La page de Google a expiré : recommence.'],
    ['unavailable', 'Google ne répond pas : réessaie dans un instant.'],
    [
      'noCalendarRight',
      'L’accès à l’agenda n’a pas été accordé : reconnecte-toi en laissant la case de l’agenda cochée.',
    ],
    ['noRefreshToken', 'La connexion a échoué : recommence.'],
    ['codeRefused', 'La connexion a échoué : recommence.'],
    ['refusedByGoogle', 'La connexion a échoué : recommence.'],
    ['notStored', 'La connexion a échoué : recommence.'],
  ])('résultat %s : le message sous le bouton', async (outcome, message) => {
    const server = googleServer(DISCONNECTED);
    server.outcome = outcome;
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();

    expect(screen.getByTestId('google-connect-error')).toHaveTextContent(message);
  });

  it('Gmail décoché : pas de ligne verte, l’encadré jaune suffit', async () => {
    const server = googleServer(DISCONNECTED);
    server.outcome = 'connectedWithoutGmail';
    expoWebBrowserMemory.answer = () => {
      server.setStatus(CALENDAR_ONLY);
      return Promise.resolve({ type: 'success', url: `murphy://google?attempt=${ATTEMPT}` });
    };
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();

    expect(await screen.findByText(GMAIL_BOX)).toBeOnTheScreen();
    expect(screen.queryByTestId('google-result')).toBeNull();
    expect(screen.queryByTestId('google-connect-error')).toBeNull();
  });

  it('serveur injoignable : le message habituel, et la page de Google ne s’ouvre pas', async () => {
    const server = googleServer(DISCONNECTED);
    server.onConnect = () => Promise.reject(new TypeError('Network request failed'));
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();

    expect(screen.getByTestId('google-connect-error')).toHaveTextContent(
      'Murphy fait dodo : impossible de joindre le serveur.',
    );
    expect(expoWebBrowserMemory.opened).toEqual([]);
  });

  it('un second appui pendant la connexion ne fait rien : le bouton est occupé', async () => {
    const server = googleServer(DISCONNECTED);
    let back: () => void = () => undefined;
    expoWebBrowserMemory.answer = () =>
      new Promise((resolve) => {
        back = () => {
          resolve({ type: 'dismiss' });
        };
      });
    await openScreen();

    await fireEvent.press(button(CONNECT));
    await settle();
    expect(button(CONNECT)).toHaveProp('accessibilityState', { busy: true, disabled: true });
    await fireEvent.press(button(CONNECT));
    await settle();
    expect(server.requests).toEqual(['POST /google/connect']);
    expect(expoWebBrowserMemory.opened).toHaveLength(1);

    await act(async () => {
      back();
      await Promise.resolve();
    });
    await settle();
    expect(server.requests).toEqual(['POST /google/connect', `GET /google/connect/${ATTEMPT}`]);
    expect(button(CONNECT)).toBeEnabled();
  });

  it('« Changer de compte » rouvre la page de Google de la même façon', async () => {
    const server = googleServer(CONNECTED);
    await openScreen();

    await fireEvent.press(button(SWITCH_ACCOUNT));
    await settle();

    expect(expoWebBrowserMemory.opened).toHaveLength(1);
    expect(server.requests).toEqual(['POST /google/connect', `GET /google/connect/${ATTEMPT}`]);
    expect(await screen.findByText(CONNECTED_LINE)).toBeOnTheScreen();
  });

  it('« Reconnecter Google » après une expiration', async () => {
    const server = googleServer(EXPIRED);
    server.outcome = 'denied';
    await openScreen();

    await fireEvent.press(button(RECONNECT));
    await settle();

    expect(screen.getByTestId('google-connect-error')).toHaveTextContent(
      'Accès refusé sur la page de Google : rien n’a changé.',
    );
  });

  it('les lignes de résultat s’effacent en quittant l’écran', async () => {
    googleServer(DISCONNECTED);
    await openScreen();
    await fireEvent.press(button(CONNECT));
    await settle();
    expect(screen.getByTestId('google-result')).toBeOnTheScreen();

    await act(async () => {
      router.navigate('/settings');
      await Promise.resolve();
    });
    await settle();
    await act(async () => {
      router.navigate('/google-settings');
      await Promise.resolve();
    });
    await settle();

    expect(await screen.findByTestId('google-state')).toBeOnTheScreen();
    expect(screen.queryByTestId('google-result')).toBeNull();
    expect(screen.queryByTestId('google-connect-error')).toBeNull();
  });
});

describe('Réglages › Google : déconnecter (#503)', () => {
  async function openSheet() {
    await fireEvent.press(button(DISCONNECT));
    return screen.findByTestId('google-disconnect-sheet');
  }

  it('demande confirmation ; « Annuler » ne change rien', async () => {
    const server = googleServer(CONNECTED);
    await openScreen();

    const sheet = await openSheet();
    expect(within(sheet).getByText('Déconnecter Google ?')).toBeOnTheScreen();
    expect(
      within(sheet).getByText('Murphy n’aura plus accès à ton agenda ni à tes mails.'),
    ).toBeOnTheScreen();
    for (const line of [
      'l’accès est retiré chez Google et effacé du serveur ;',
      'les notifications des mails s’arrêtent ;',
      'les cartes d’agenda ou de mail encore en attente ne pourront plus être faites.',
    ]) {
      expect(within(sheet).getByText(line)).toBeOnTheScreen();
    }
    expect(within(sheet).getByText('Tu pourras te reconnecter quand tu veux.')).toBeOnTheScreen();

    await fireEvent.press(within(sheet).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByTestId('google-disconnect-sheet')).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it.each(['revoked', 'alreadyGone', 'none'])(
    'résultat %s : la ligne verte, l’état relu, la tâche de fond retirée',
    async (result) => {
      const server = googleServer({ ...CONNECTED, mailAlerts: true });
      server.onDisconnect = () => {
        server.setStatus(DISCONNECTED);
        return Promise.resolve(json({ result }));
      };
      await openScreen();

      const sheet = await openSheet();
      await fireEvent.press(within(sheet).getByRole('button', { name: 'Déconnecter' }));
      await settle();

      expect(server.requests).toEqual(['DELETE /google/connection']);
      expect(screen.queryByTestId('google-disconnect-sheet')).toBeNull();
      expect(screen.getByTestId('google-result')).toHaveTextContent(DISCONNECTED_LINE);
      expect(await screen.findByRole('button', { name: CONNECT })).toBeOnTheScreen();
      expect(expoBackgroundTaskMemory.calls.at(-1)).toBe(`unregister:${MAIL_TASK}`);
    },
  );

  it('Google n’a pas répondu : la ligne jaune dit de retirer Murphy du compte Google', async () => {
    const server = googleServer(EXPIRED);
    server.onDisconnect = () => {
      server.setStatus(DISCONNECTED);
      return Promise.resolve(json({ result: 'failed' }));
    };
    await openScreen();

    const sheet = await openSheet();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Déconnecter' }));
    await settle();

    const line = screen.getByTestId('google-result');
    expect(line).toHaveTextContent(NOT_WARNED);
    expect(line).toHaveStyle({ backgroundColor: colors.warningBackground });
  });

  it('serveur injoignable : la feuille reste, avec le message habituel', async () => {
    const server = googleServer(CONNECTED);
    server.onDisconnect = () => Promise.reject(new TypeError('Network request failed'));
    await openScreen();

    const sheet = await openSheet();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Déconnecter' }));
    await settle();

    expect(
      within(screen.getByTestId('google-disconnect-sheet')).getByText(
        'Murphy fait dodo : impossible de joindre le serveur.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('google-result')).toBeNull();
  });

  it('un second appui sur « Déconnecter » pendant l’envoi ne fait rien', async () => {
    const server = googleServer(CONNECTED);
    let answer: () => void = () => undefined;
    server.onDisconnect = () =>
      new Promise((resolve) => {
        answer = () => {
          resolve(json({ result: 'revoked' }));
        };
      });
    await openScreen();

    const sheet = await openSheet();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Déconnecter' }));
    await settle();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Déconnecter' }));
    await settle();
    expect(server.requests).toEqual(['DELETE /google/connection']);

    await act(async () => {
      answer();
      await Promise.resolve();
    });
    await settle();
    expect(screen.getByTestId('google-result')).toHaveTextContent(DISCONNECTED_LINE);
  });
});
