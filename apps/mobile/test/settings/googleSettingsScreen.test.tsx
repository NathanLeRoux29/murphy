import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import {
  AppState,
  StyleSheet,
  type AppStateStatus,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, fontFamily, MIN_TOUCH, spacing } from '../../src/theme';
import { MAIL_TASK } from '../../src/mail/alerts';
// La tâche de fond est définie au chargement de l'entrée de l'appli : sans elle, rien ne s'enregistre.
import '../../src/mail/task';
import { expoBackgroundTaskMemory, resetExpoBackgroundTask } from '../expoBackgroundTaskStandIn';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone en navigation par boutons, dessiné bord à bord : le bas du défilement en dépend.
const INSETS = { top: 24, bottom: 48, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const SWITCH = 'Notifications des mails importants';
const NOT_CONNECTED =
  "Gmail n'est pas connecté : refais la connexion Google depuis le PC avant d'allumer les notifications.";
const EXPLANATION =
  'Murphy relève ta boîte toutes les 5 minutes environ et te prévient de ce qui compte, d’après ce qu’il sait de toi. Dis-lui dans une discussion ce qui compte ou non.';
const ACCOUNT_NOTE =
  'Pour changer de compte ou te déconnecter : depuis le PC, avec le guide d’installation.';
const GMAIL_BOX =
  'Pour ouvrir Gmail à Murphy, refais la connexion Google depuis le PC, comme pour l’agenda : le guide d’installation explique comment. Google te demandera d’accepter les nouveaux accès. L’agenda marche toujours d’ici là.';
const EXPIRED_BOX =
  'Google a retiré l’accès de Murphy (mot de passe changé, accès retiré depuis ton compte Google, ou accès trop ancien). Refais la connexion Google depuis le PC, avec le guide d’installation : cet écran passera à « Connecté » tout seul.';
const DISCONNECTED_BOX =
  'La connexion depuis l’appli n’est pas encore préparée sur le serveur. Le guide d’installation explique comment, une seule fois sur le PC (environ 10 minutes). En attendant, la commande du PC marche toujours.';

const CONNECTED_AT = '2026-12-20T09:30:00.000Z';
const CONNECTED = {
  state: 'connected',
  connectedAt: CONNECTED_AT,
  calendar: true,
  gmail: true,
  mailAlerts: false,
} as const;
const CALENDAR_ONLY = { ...CONNECTED, gmail: false };
const EXPIRED = { ...CONNECTED, state: 'expired', calendar: false, gmail: false } as const;
const DISCONNECTED = {
  state: 'disconnected',
  calendar: false,
  gmail: false,
  mailAlerts: false,
} as const;
const CALENDAR_STATUS = {
  state: 'connected',
  connectedAt: CONNECTED_AT,
  timeZone: 'Europe/Paris',
  calendars: [{ name: 'Perso', primary: true, readOnly: false }],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Server {
  /** The bodies of the `PUT /gmail/settings` received, in order. */
  puts: { alerts: boolean }[];
  /** How many times `GET /google/status` was read. */
  reads: () => number;
  /** Replaces the state the next reads give. */
  setStatus: (status: object) => void;
}

/**
 * The server of the screen: `GET /google/status` gives the state, `PUT /gmail/settings` stores
 * the switch and gives it back, unless `onPut` answers something else; `GET /calendar/status` the
 * calendar's detail. The other routes (read as the app starts) are unreachable.
 */
function googleServer(
  initial: object,
  onPut?: (body: { alerts: boolean }) => Promise<Response>,
): Server {
  let status: Record<string, unknown> = { ...initial };
  let reads = 0;
  const puts: { alerts: boolean }[] = [];
  fetchMock.mockImplementation((input, init) => {
    const path = new URL(input as string).pathname;
    if (path === '/google/status') {
      reads += 1;
      return Promise.resolve(json(status));
    }
    if (path === '/calendar/status') return Promise.resolve(json(CALENDAR_STATUS));
    if (path === '/gmail/settings' && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as { alerts: boolean };
      puts.push(body);
      if (onPut) return onPut(body);
      status = { ...status, mailAlerts: body.alerts };
      return Promise.resolve(json(body));
    }
    return Promise.reject(new TypeError('Network request failed'));
  });
  return {
    puts,
    reads: () => reads,
    setStatus: (next) => {
      status = { ...next };
    },
  };
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/google-settings' });
  await screen.findByTestId('google-state');
}

/** Lets the promises of a save and of a read run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

function alertsSwitch() {
  return screen.getByRole('switch', { name: SWITCH });
}

// The events of AppState, driven by hand: the real one has no usable subscription under Jest.
const changes: ((state: AppStateStatus) => void)[] = [];
const appStateEvents = jest.spyOn(AppState, 'addEventListener').mockImplementation((type, h) => {
  if (type === 'change') changes.push(h);
  return { remove: jest.fn() };
});

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  changes.length = 0;
  resetExpoBackgroundTask();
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

describe('écran Réglages › Google (#442)', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    googleServer(CONNECTED);
    await openScreen();

    expect(scrollBottomPadding('google-settings-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('titre l’écran « Google »', async () => {
    googleServer(CONNECTED);
    await openScreen();

    // La pile native porte le titre dans la configuration de l'en-tête, pas dans un texte.
    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Google"');
  });

  it('connecté : l’état et sa date, ce que Murphy peut faire, l’interrupteur et son explication', async () => {
    googleServer(CONNECTED);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText('Connecté')).toBeOnTheScreen();
    expect(within(state).getByText('depuis le 20 déc.')).toHaveStyle({ color: colors.success });
    expect(within(state).getByTestId('google-state-dot')).toHaveStyle({
      backgroundColor: colors.success,
    });
    expect(screen.getByText('Ce que Murphy peut faire')).toBeOnTheScreen();
    for (const [name, detail] of [
      ['Gmail : lire et chercher', 'avec les pièces jointes PDF et Word'],
      ['Brouillons', 'enregistrés dans Gmail, après ta confirmation'],
      ['Envoi', 'mail par mail, après ta confirmation'],
      ['Rangement', 'lu, archiver, libellés, corbeille, après ta confirmation'],
    ] as const) {
      expect(screen.getByLabelText(`${name}, ${detail}`)).toBeOnTheScreen();
      expect(screen.getByText(detail)).toBeOnTheScreen();
    }
    const agenda = screen.getByRole('button', {
      name: 'Agenda, lire, et écrire après ta confirmation. Voir le détail',
    });
    expect(flatStyle(agenda).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);

    const toggle = alertsSwitch();
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    expect(flatStyle(toggle).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(screen.getByText(EXPLANATION)).toBeOnTheScreen();
    expect(screen.getByText(ACCOUNT_NOTE)).toBeOnTheScreen();
    expect(screen.queryByTestId('google-box')).toBeNull();
  });

  it('Gmail non connecté : lignes Gmail grisées, encadré jaune, interrupteur grisé et inactif', async () => {
    const { puts } = googleServer(CALENDAR_ONLY);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText('Connecté')).toBeOnTheScreen();
    expect(within(state).getByText('Gmail non connecté')).toHaveStyle({ color: colors.warning });
    for (const name of ['Gmail : lire et chercher', 'Brouillons', 'Envoi', 'Rangement']) {
      const line = screen.getByLabelText(`${name}, non disponible`);
      expect(within(line).getByText(name)).toHaveStyle({ color: colors.textSecondary });
    }
    expect(
      screen.getByRole('button', {
        name: 'Agenda, lire, et écrire après ta confirmation. Voir le détail',
      }),
    ).toBeOnTheScreen();
    const box = screen.getByTestId('google-box');
    expect(box).toHaveTextContent(GMAIL_BOX);
    expect(box).toHaveStyle({ backgroundColor: colors.warningBackground });

    const toggle = alertsSwitch();
    expect(toggle).toBeDisabled();
    expect(flatStyle(screen.getByTestId('google-alerts-card')).opacity).toBe(0.4);
    // L'explication du relevé n'a pas de sens tant que Gmail manque.
    expect(screen.queryByText(EXPLANATION)).toBeNull();
    await fireEvent.press(toggle);
    await settle();
    expect(puts).toEqual([]);
  });

  it('accès expiré : l’état en jaune, tout est grisé, l’encadré dit de reconnecter', async () => {
    googleServer(EXPIRED);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText('Accès expiré')).toHaveStyle({ color: colors.warning });
    expect(within(state).getByTestId('google-state-dot')).toHaveStyle({
      backgroundColor: colors.warning,
    });
    expect(screen.getByLabelText('Gmail : lire et chercher, non disponible')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Agenda, non disponible. Voir le détail' }),
    ).toBeOnTheScreen();
    expect(screen.getByTestId('google-box')).toHaveTextContent(EXPIRED_BOX);
    expect(screen.getByTestId('google-box')).toHaveStyle({
      backgroundColor: colors.warningBackground,
    });
    expect(alertsSwitch()).toBeDisabled();
  });

  it('non connecté, serveur pas préparé (ou Google non configuré) : l’encadré du guide, sans note de compte', async () => {
    googleServer(DISCONNECTED);
    await openScreen();

    const state = screen.getByTestId('google-state');
    expect(within(state).getByText('Non connecté')).toHaveStyle({ color: colors.textSecondary });
    expect(within(state).getByTestId('google-state-dot')).toHaveStyle({
      backgroundColor: colors.textSecondary,
    });
    expect(screen.getByTestId('google-box')).toHaveTextContent(DISCONNECTED_BOX);
    expect(screen.getByTestId('google-box')).toHaveStyle({ backgroundColor: colors.userBubble });
    expect(alertsSwitch()).toBeDisabled();
    expect(screen.queryByText(ACCOUNT_NOTE)).toBeNull();
    // Aucun bouton « Connecter » : serveur pas préparé, l'accès à Google reste sur le PC.
    expect(screen.queryByText(/\bConnecter\b/)).toBeNull();
  });

  it('allumer l’interrupteur l’enregistre tout de suite', async () => {
    const { puts } = googleServer(CONNECTED);
    await openScreen();

    await fireEvent.press(alertsSwitch());
    await settle();

    expect(puts).toEqual([{ alerts: true }]);
    expect(alertsSwitch()).toBeChecked();
    expect(screen.queryByTestId('google-alerts-error')).toBeNull();
    // Allumé, la tâche de fond de la relève est enregistrée (#443).
    expect(expoBackgroundTaskMemory.registered.get(MAIL_TASK)).toEqual({ minimumInterval: 15 });
  });

  it('couper l’interrupteur l’enregistre tout de suite', async () => {
    const { puts } = googleServer({ ...CONNECTED, mailAlerts: true });
    await openScreen();
    expect(alertsSwitch()).toBeChecked();

    await fireEvent.press(alertsSwitch());
    await settle();

    expect(puts).toEqual([{ alerts: false }]);
    expect(alertsSwitch()).not.toBeChecked();
    // Coupé, la tâche de fond est retirée (#443).
    expect(expoBackgroundTaskMemory.calls.at(-1)).toBe(`unregister:${MAIL_TASK}`);
    expect(expoBackgroundTaskMemory.registered.has(MAIL_TASK)).toBe(false);
  });

  it('allumé alors que Gmail manque, l’interrupteur reste touchable pour le couper', async () => {
    const { puts } = googleServer({ ...EXPIRED, mailAlerts: true });
    await openScreen();

    expect(alertsSwitch()).toBeChecked();
    expect(alertsSwitch()).toBeEnabled();
    // Touchable, il n'est pas grisé : le gris dit qu'il ne peut rien faire.
    expect(flatStyle(screen.getByTestId('google-alerts-card')).opacity).toBeUndefined();
    await fireEvent.press(alertsSwitch());
    await settle();

    expect(puts).toEqual([{ alerts: false }]);
    expect(alertsSwitch()).not.toBeChecked();
    expect(alertsSwitch()).toBeDisabled();
    expect(flatStyle(screen.getByTestId('google-alerts-card')).opacity).toBe(0.4);
  });

  it('une relecture partie avant l’enregistrement ne remet pas l’ancienne valeur', async () => {
    const server = googleServer(CONNECTED);
    await openScreen();
    // La relecture du retour au premier plan reste en attente, avec l'état d'avant le toucher.
    let releaseRead: () => void = () => undefined;
    let releasePut: () => void = () => undefined;
    const serve = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((input, init) => {
      const path = new URL(input as string).pathname;
      if (path === '/google/status' && server.reads() === 1) {
        return new Promise((resolve) => {
          releaseRead = () => {
            resolve(json(CONNECTED));
          };
        }).then((response) => {
          void serve?.(input, init);
          return response as Response;
        });
      }
      if (path === '/gmail/settings') {
        return new Promise((resolve) => {
          releasePut = () => {
            resolve(serve?.(input, init) ?? Promise.reject(new TypeError('x')));
          };
        });
      }
      return serve?.(input, init) ?? Promise.reject(new TypeError('Network request failed'));
    });
    await act(async () => {
      for (const change of changes) change('background');
      for (const change of changes) change('active');
      await Promise.resolve();
    });

    await fireEvent.press(alertsSwitch());
    expect(alertsSwitch()).toBeChecked();
    // La lecture périmée répond pendant l'enregistrement, puis l'enregistrement réussit.
    await act(async () => {
      releaseRead();
      await Promise.resolve();
    });
    await settle();
    expect(alertsSwitch()).toBeChecked();
    await act(async () => {
      releasePut();
      await Promise.resolve();
    });
    await settle();

    expect(server.puts).toEqual([{ alerts: true }]);
    expect(alertsSwitch()).toBeChecked();
  });

  it('refusé (409, Gmail plus connecté) : l’interrupteur revient, le message du serveur, l’état relu', async () => {
    const server = googleServer(CONNECTED, () => {
      server.setStatus(CALENDAR_ONLY);
      return Promise.resolve(json({ error: { code: 'conflict', message: NOT_CONNECTED } }, 409));
    });
    await openScreen();
    const readsBefore = server.reads();

    await fireEvent.press(alertsSwitch());
    await settle();

    expect(server.puts).toEqual([{ alerts: true }]);
    expect(alertsSwitch()).not.toBeChecked();
    const error = screen.getByTestId('google-alerts-error');
    expect(error).toHaveTextContent(`Réglage non enregistré. ${NOT_CONNECTED}`);
    expect(error.props).toMatchObject({ accessibilityLiveRegion: 'polite' });
    // L'écran se relit : il montre maintenant « Gmail non connecté ».
    expect(server.reads()).toBe(readsBefore + 1);
    expect(await screen.findByText('Gmail non connecté')).toBeOnTheScreen();
    expect(screen.getByTestId('google-alerts-error')).toBeOnTheScreen();

    // Gmail reconnecté sur le PC, puis retour au premier plan : le message, devenu faux, s'efface.
    server.setStatus(CONNECTED);
    await act(async () => {
      for (const change of changes) change('background');
      for (const change of changes) change('active');
      await Promise.resolve();
    });
    await settle();
    expect(screen.queryByText('Gmail non connecté')).toBeNull();
    expect(screen.queryByTestId('google-alerts-error')).toBeNull();
  });

  it('serveur injoignable pendant l’enregistrement : l’interrupteur revient et l’écran dit pourquoi', async () => {
    googleServer(CONNECTED, () => Promise.reject(new TypeError('Network request failed')));
    await openScreen();

    await fireEvent.press(alertsSwitch());
    await settle();

    expect(alertsSwitch()).not.toBeChecked();
    expect(screen.getByTestId('google-alerts-error')).toHaveTextContent(
      'Réglage non enregistré. Murphy fait dodo : impossible de joindre le serveur.',
    );
  });

  it('« Agenda › » ouvre le détail de l’agenda d’aujourd’hui', async () => {
    googleServer(CONNECTED);
    await openScreen();
    await settle();

    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Agenda, lire, et écrire après ta confirmation. Voir le détail',
      }),
    );

    // Le détail de l'agenda se lit au toucher : il demande Google, l'écran ne l'attend pas.
    const sheet = await screen.findByTestId('calendar-detail-sheet');
    expect(within(sheet).getByText('Agenda Google · Connecté')).toBeOnTheScreen();
    expect(within(sheet).getByText('Agendas lus')).toBeOnTheScreen();
    await fireEvent.press(within(sheet).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('calendar-detail-sheet')).toBeNull();
  });

  it('« Agenda › » dit pourquoi le détail n’a pas pu être lu', async () => {
    const server = googleServer(CONNECTED);
    await openScreen();
    fetchMock.mockImplementation((input) =>
      new URL(input as string).pathname === '/calendar/status'
        ? Promise.resolve(
            json({ error: { code: 'unavailable', message: 'Agenda injoignable.' } }, 503),
          )
        : Promise.reject(new TypeError('Network request failed')),
    );

    await fireEvent.press(screen.getByTestId('google-calendar-row'));

    expect(await screen.findByTestId('google-calendar-error')).toHaveTextContent(
      'Agenda injoignable.',
    );
    expect(screen.queryByTestId('calendar-detail-sheet')).toBeNull();
    expect(server.puts).toEqual([]);
  });

  it('se relit au retour au premier plan : passe à « Connecté » tout seul après la reconnexion', async () => {
    const server = googleServer(CALENDAR_ONLY);
    await openScreen();
    expect(screen.getByText('Gmail non connecté')).toBeOnTheScreen();

    server.setStatus(CONNECTED);
    await act(async () => {
      for (const change of changes) change('background');
      for (const change of changes) change('active');
      await Promise.resolve();
    });
    await settle();

    expect(screen.queryByText('Gmail non connecté')).toBeNull();
    expect(screen.getByText('depuis le 20 déc.')).toBeOnTheScreen();
    expect(alertsSwitch()).toBeEnabled();
  });

  it('dit pourquoi l’état n’a pas pu être lu, et réessaie', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await renderRouter('./src/app', { initialUrl: '/google-settings' });

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(screen.queryByRole('switch', { name: SWITCH })).toBeNull();

    googleServer(CONNECTED);
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByTestId('google-state')).toBeOnTheScreen();
  });
});

describe('détail de l’agenda, ouvert par « Agenda › »', () => {
  /** The calendar's detail the server gives, the rest served by `googleServer`. */
  function serveCalendar(calendar: unknown): void {
    const previous = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((input, init) =>
      new URL(input as string).pathname === '/calendar/status'
        ? Promise.resolve(json(calendar))
        : (previous?.(input, init) ?? Promise.reject(new TypeError('Network request failed'))),
    );
  }

  async function openDetail(google: object, calendar: unknown) {
    googleServer(google);
    serveCalendar(calendar);
    await openScreen();
    await fireEvent.press(screen.getByTestId('google-calendar-row'));
    return screen.findByTestId('calendar-detail-sheet');
  }

  it('connecté : date, agendas lus, fuseau horaire, rien à faire dans l’appli', async () => {
    const sheet = await openDetail(CONNECTED, {
      ...CALENDAR_STATUS,
      calendars: [
        { name: 'Perso', primary: true, readOnly: false },
        { name: 'Famille', primary: false, readOnly: false },
        { name: 'Anniversaires', primary: false, readOnly: true },
      ],
    });

    expect(within(sheet).getByText('Agenda Google · Connecté')).toBeOnTheScreen();
    expect(within(sheet).getByText(/Connecté depuis le .+2026\./)).toHaveStyle({
      color: colors.textSecondary,
    });
    expect(
      within(sheet).getByText(
        'Perso, l’agenda principal : les créations vont ici, sauf si tu en nommes un autre',
      ),
    ).toBeOnTheScreen();
    expect(within(sheet).getByText('Famille')).toBeOnTheScreen();
    expect(within(sheet).getByText('Anniversaires, en lecture seule')).toBeOnTheScreen();
    expect(
      within(sheet).getByText('Fuseau horaire : Europe/Paris, celui de ton agenda Google.'),
    ).toBeOnTheScreen();
    expect(
      within(sheet).getByText(
        'Pour changer de compte ou déconnecter : depuis le PC, avec le guide d’installation.',
      ),
    ).toBeOnTheScreen();
    expect(within(sheet).queryByText(/\bConnecter\b/)).toBeNull();
  });

  it('connecté sans agenda listé : pas de titre « Agendas lus »', async () => {
    const sheet = await openDetail(CONNECTED, { ...CALENDAR_STATUS, calendars: [] });

    expect(within(sheet).queryByText('Agendas lus')).toBeNull();
    expect(within(sheet).getByText(/Connecté depuis le .+2026\./)).toBeOnTheScreen();
  });

  it('connecté sans le détail de Google : la date et une phrase courte', async () => {
    const sheet = await openDetail(CONNECTED, { state: 'connected', connectedAt: CONNECTED_AT });

    expect(within(sheet).queryByText('Agendas lus')).toBeNull();
    expect(
      within(sheet).getByText(
        'Google Agenda ne répond pas : les agendas et le fuseau horaire n’ont pas pu être lus.',
      ),
    ).toBeOnTheScreen();
  });

  it('non connecté : la connexion se fait une fois, sur le PC', async () => {
    const sheet = await openDetail(DISCONNECTED, { state: 'disconnected' });

    expect(within(sheet).getByText('Agenda Google · Non connecté')).toBeOnTheScreen();
    expect(
      within(sheet).getByText('Murphy n’a pas encore accès à ton agenda Google.'),
    ).toBeOnTheScreen();
  });

  it('accès expiré : reconnecter depuis le PC, propositions gardées', async () => {
    const sheet = await openDetail(EXPIRED, { state: 'expired' });

    expect(within(sheet).getByText('Agenda Google · Accès expiré')).toBeOnTheScreen();
    expect(
      within(sheet).getByText(
        'Reconnecte l’agenda depuis le PC, avec le guide d’installation. Les propositions en attente sont gardées : tu pourras les réessayer ensuite.',
      ),
    ).toBeOnTheScreen();
  });
  describe('connexion possible depuis l’appli (#570) : les boutons de cet écran, plus le PC', () => {
    it('connecté : changer de compte ou déconnecter en bas de l’écran Google', async () => {
      const sheet = await openDetail({ ...CONNECTED, appConnect: true }, CALENDAR_STATUS);

      expect(
        within(sheet).getByText(
          'Pour changer de compte ou déconnecter : en bas de l’écran Google.',
        ),
      ).toBeOnTheScreen();
      expect(within(sheet).queryByText(/\bPC\b/)).toBeNull();
      expect(within(sheet).queryByText(/Réglages › Google/)).toBeNull();
    });

    it('non connecté : « Connecter Google », sur cet écran', async () => {
      const sheet = await openDetail(
        { ...DISCONNECTED, appConnect: true },
        { state: 'disconnected' },
      );

      expect(
        within(sheet).getByText(
          'La connexion se fait une seule fois, avec « Connecter Google » sur cet écran : il ouvre la page de Google, puis cette ligne passe à « Connecté ».',
        ),
      ).toBeOnTheScreen();
      expect(within(sheet).getByText('une seule fois, avec « Connecter Google »')).toHaveStyle({
        fontFamily: fontFamily.bold,
      });
      expect(within(sheet).queryByText(/\bPC\b/)).toBeNull();
      expect(within(sheet).queryByText(/Réglages › Google/)).toBeNull();
    });

    it('accès expiré : « Reconnecter Google », propositions gardées', async () => {
      const sheet = await openDetail({ ...EXPIRED, appConnect: true }, { state: 'expired' });

      expect(
        within(sheet).getByText(
          'Reconnecte l’agenda avec « Reconnecter Google » sur cet écran. Les propositions en attente sont gardées : tu pourras les réessayer ensuite.',
        ),
      ).toBeOnTheScreen();
      expect(within(sheet).queryByText(/\bPC\b/)).toBeNull();
      expect(within(sheet).queryByText(/Réglages › Google/)).toBeNull();
    });
  });
});
