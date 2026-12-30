import Constants from 'expo-constants';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { Linking, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';

import * as apiClient from '../../src/api/client';
import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, MIN_TOUCH, spacing } from '../../src/theme';
import { appRoutesWith } from '../appRoutes';
import { memoryCard } from '../memoryFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import {
  TEST_SETTINGS,
  nativeSecureStoreMock,
  resetSecureStore,
  secureStoreData,
  seedSettings,
} from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { name: 'Murphy', slug: 'murphy', version: '1.2.3' } },
}));
// Un téléphone avec une barre d'état et une barre de gestes : les panneaux du bas en dépendent.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const { serverUrl: URL, accessToken: TOKEN } = TEST_SETTINGS;
const OTHER_TOKEN = 'autre-code-factice-9876543210';
/** L'adresse proposée au premier lancement, venue de `apps/mobile/.env` à la compilation. */
const DEFAULT_URL = 'http://100.64.0.1:3000';

const fetchMock = jest.mocked(appFetch);
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
  jest.spyOn(console, method),
);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/**
 * With saved settings, Réglages read the memory card as they open (« Mémoire  N / 100 »): the
 * server answers each route, whatever the order of the requests.
 */
function serveHealthAndMemory(): void {
  fetchMock.mockImplementation((input) =>
    Promise.resolve(
      (input as string).endsWith('/memory')
        ? json({ facts: [] })
        : json({ status: 'ok', model: 'glm-5' }),
    ),
  );
}

function renderedText(): string {
  return JSON.stringify(screen.toJSON());
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** Props du premier élément natif de ce type dans l'arbre rendu. */
function hostProps(type: string): Record<string, unknown> {
  const pending: unknown[] = [screen.toJSON()];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === type) return host.props;
      pending.push(...(host.children ?? []));
    }
  }
  throw new Error(`Aucun élément ${type} dans l’arbre rendu`);
}

/** Une route d'essai, qui n'est pas protégée par elle-même : seul le layout racine la garde. */
const essaiRendered = jest.fn();
function EssaiScreen() {
  essaiRendered();
  return <Text>Écran d’essai</Text>;
}

async function renderWithTestRoute(initialUrl: string): Promise<void> {
  await renderRouter(appRoutesWith({ essai: EssaiScreen }), { initialUrl });
}

async function openSettings(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/settings' });
}

async function typeAddress(value: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Adresse du serveur'), value);
}

async function typeCode(value: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText("Code d'accès"), value);
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

/**
 * Le layout lit la liste des conversations dès que des réglages sont enregistrés. Ces tests ne
 * regardent que l'écran Réglages : les réponses du faux `fetch` restent au test de connexion.
 */
let listRead: jest.SpyInstance;

beforeEach(() => {
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  resetSecureStore();
  // Aucune adresse proposée, sauf dans les tests qui en donnent une.
  delete process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL;
  // Comme au lancement de l'appli : les réglages ne sont pas encore lus.
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  essaiRendered.mockClear();
  for (const spy of consoleSpies) spy.mockClear();
});

afterEach(() => {
  listRead.mockRestore();
  // Le code d'accès n'est jamais journalisé.
  for (const spy of consoleSpies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(OTHER_TOKEN);
  }
});

describe('navigation des réglages', () => {
  it('ouvre les Réglages au premier lancement, quand rien n’est enregistré', async () => {
    await renderRouter('./src/app');

    expect(screen).toHavePathname('/settings');
    expect(screen.getByLabelText('Adresse du serveur')).toBeOnTheScreen();
    expect(screen.queryByTestId('home-screen')).toBeNull();
  });

  it('ouvre l’écran Personnalité depuis une ligne des réglages', async () => {
    seedSettings();
    fetchMock.mockImplementation((input, init) => {
      if ((init?.method ?? 'GET') === 'PUT') {
        const body = JSON.parse(init?.body as string) as { text: string };
        return Promise.resolve(json({ text: body.text }));
      }
      return Promise.resolve(json({ text: 'Tu es direct et efficace.' }));
    });
    await openSettings();

    await press('Personnalité');

    await screen.findByLabelText('Texte de la personnalité');
  });

  it('ouvre l’écran Crédits depuis sa ligne, qui cite Everkinetic et sa licence', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(0) })));
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openSettings();

    await press('Crédits');

    expect(await screen.findByTestId('credits-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/credits');
    expect(renderedText()).toContain('Everkinetic');
    expect(renderedText()).toContain('CC BY-SA 4.0');
    await fireEvent.press(screen.getByRole('link', { name: 'La licence CC BY-SA 4.0' }));
    expect(openURL).toHaveBeenCalledWith('https://creativecommons.org/licenses/by-sa/4.0/deed.fr');
    await fireEvent.press(screen.getByRole('link', { name: 'Everkinetic sur GitHub' }));
    expect(openURL).toHaveBeenCalledWith('https://github.com/everkinetic/data');
    openURL.mockRestore();
  });

  it('cite aussi free-exercise-db, domaine public, pour les photos des étirements', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(0) })));
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openSettings();

    await press('Crédits');

    await screen.findByTestId('credits-screen');
    expect(renderedText()).toContain('free-exercise-db');
    expect(renderedText()).toContain('domaine public');
    await fireEvent.press(screen.getByRole('link', { name: 'free-exercise-db sur GitHub' }));
    expect(openURL).toHaveBeenCalledWith('https://github.com/yuhonas/free-exercise-db');
    openURL.mockRestore();
  });

  it('montre « Mémoire  N / 100 » sous Personnalité', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(23) })));
    await openSettings();

    const memory = await screen.findByRole('button', { name: 'Mémoire, 23 faits sur 100' });
    expect(within(memory).getByText('Mémoire')).toBeOnTheScreen();
    expect(within(memory).getByText('23 / 100')).toBeOnTheScreen();
    const names = screen
      .getAllByRole('button')
      .map((element) => element.props['accessibilityLabel'] as string);
    expect(names.indexOf('Mémoire, 23 faits sur 100')).toBe(names.indexOf('Personnalité') + 1);
    // La première lecture de l'écran ; celles du bilan de la semaine (#336), du briefing (#385), de
    // la voix (#413), de l'interrupteur des mails (#443) et des notifications de la Cuisine (#602)
    // partent aussi du démarrage.
    const screenReads = fetchMock.mock.calls
      .map(([input]) => input as string)
      .filter(
        (input) =>
          !input.startsWith(`${URL}/training/`) &&
          !input.startsWith(`${URL}/briefing/`) &&
          input !== `${URL}/voice` &&
          input !== `${URL}/google/status` &&
          input !== `${URL}/meals/settings`,
      );
    expect(screenReads[0]).toBe(`${URL}/memory`);
    expect(flatStyle(memory).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('montre « Mémoire » sans compteur tant que la fiche n’a pas pu être lue', async () => {
    seedSettings();
    let fail: (error: Error) => void = () => {
      // Remplacé par la promesse ci-dessous.
    };
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((_resolve, reject) => {
          fail = reject;
        }),
    );
    await openSettings();
    const reads = fetchMock.mock.calls.filter(([url]) => (url as string).endsWith('/memory'));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.[0]).toBe(`${URL}/memory`);

    await act(async () => {
      fail(new TypeError('Network request failed'));
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: 'Mémoire' })).toBeOnTheScreen();
    expect(screen.queryByText(/\/ 100/)).toBeNull();
  });

  it('retire le compteur quand une relecture échoue au retour sur les Réglages', async () => {
    seedSettings();
    let memoryReads = 0;
    fetchMock.mockImplementation((input) => {
      if (!(input as string).endsWith('/memory')) {
        return Promise.resolve(json({ text: 'Tu es direct et efficace.' }));
      }
      memoryReads += 1;
      return memoryReads === 1
        ? Promise.resolve(json({ facts: memoryCard(23) }))
        : Promise.reject(new TypeError('Network request failed'));
    });
    await openSettings();
    await screen.findByRole('button', { name: 'Mémoire, 23 faits sur 100' });
    await press('Personnalité');
    await screen.findByLabelText('Texte de la personnalité');

    await act(async () => {
      router.back();
      await Promise.resolve();
    });

    expect(memoryReads).toBe(2);
    expect(await screen.findByRole('button', { name: 'Mémoire' })).toBeOnTheScreen();
    expect(screen.queryByText('23 / 100')).toBeNull();
  });

  it('ne lit pas la fiche au premier lancement, sans réglages', async () => {
    await openSettings();

    expect(screen.getByRole('button', { name: 'Mémoire' })).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ouvre l’écran Mémoire depuis sa ligne', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(23) })));
    await openSettings();

    await press('Mémoire, 23 faits sur 100');

    expect(screen).toHavePathname('/memory');
    await screen.findByRole('progressbar');
  });

  it('ouvre les Réglages au premier lancement depuis un lien vers une autre route', async () => {
    await renderWithTestRoute('/essai');

    expect(screen).toHavePathname('/settings');
    expect(screen.queryByText('Écran d’essai')).toBeNull();
    // L'écran protégé n'est jamais rendu, même un instant : il n'appelle pas le serveur sans réglages.
    expect(essaiRendered).not.toHaveBeenCalled();
  });

  it('ouvre la route demandée quand les réglages sont complets', async () => {
    seedSettings();

    await renderWithTestRoute('/essai');

    expect(screen).toHavePathname('/essai');
    expect(screen.getByText('Écran d’essai')).toBeOnTheScreen();
  });

  it('enregistre depuis le premier lancement ouvert par un lien, puis revient à l’accueil', async () => {
    await renderWithTestRoute('/essai');
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(screen).toHavePathname('/');
    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
  });

  it('ouvre les Réglages quand les réglages enregistrés sont incomplets', async () => {
    secureStoreData.set('murphy.serverUrl', URL);

    await renderRouter('./src/app');

    expect(screen).toHavePathname('/settings');
  });

  it('reste à l’accueil quand les réglages sont complets', async () => {
    seedSettings();

    await renderRouter('./src/app');

    expect(screen).toHavePathname('/');
    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
  });

  it('enregistre puis revient à l’accueil', async () => {
    await renderRouter('./src/app');
    await typeAddress(`${URL}/`);
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(screen).toHavePathname('/');
    expect(screen.getByTestId('home-screen')).toBeOnTheScreen();
    expect(secureStoreData.get('murphy.serverUrl')).toBe(URL);
    expect(secureStoreData.get('murphy.accessToken')).toBe(TOKEN);
  });

  it('revient à l’accueil déjà ouvert quand les Réglages ont été ouverts depuis l’appli', async () => {
    seedSettings();
    await renderRouter('./src/app');
    await act(() => {
      router.push('/settings');
    });
    expect(screen).toHavePathname('/settings');

    await press('Enregistrer');

    expect(screen).toHavePathname('/');
    expect(router.canGoBack()).toBe(false);
  });

  it('titre l’écran « Réglages »', async () => {
    await renderRouter('./src/app');

    // La pile native porte le titre dans la configuration de l'en-tête, pas dans un texte.
    expect(hostProps('RNSScreenStackHeaderConfig')).toMatchObject({ title: 'Réglages' });
  });
});

describe('écran Réglages', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(0) })));
    await openSettings();

    expect(scrollBottomPadding('settings-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('laisse la place à la barre de navigation sous le défilement des Crédits (#500)', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.resolve(json({ facts: memoryCard(0) })));
    await renderRouter('./src/app', { initialUrl: '/credits' });
    await screen.findByTestId('credits-screen');

    expect(scrollBottomPadding('credits-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('affiche « Code d’accès incorrect. » quand il est ouvert après un code refusé', async () => {
    seedSettings();

    await renderRouter('./src/app', { initialUrl: '/settings?error=unauthorized' });

    expect(screen.getByTestId('connection-result')).toHaveTextContent("Code d'accès incorrect.");
    expect(screen.getByTestId('connection-result').props).toMatchObject({
      accessibilityLiveRegion: 'polite',
    });
  });

  it('efface « Code d’accès incorrect. » dès que le code change', async () => {
    seedSettings();
    await renderRouter('./src/app', { initialUrl: '/settings?error=unauthorized' });

    await press("Modifier le code d'accès");

    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
  });

  it('n’affiche rien pour une autre raison inconnue passée à l’écran', async () => {
    seedSettings();

    await renderRouter('./src/app', { initialUrl: '/settings?error=autre' });

    expect(screen.queryByTestId('connection-result')).toBeNull();
  });

  it('propose l’adresse et le code d’accès masqué, vides au premier lancement', async () => {
    await openSettings();

    expect(screen.getByText('Adresse du serveur')).toBeOnTheScreen();
    expect(screen.getByText("Code d'accès")).toBeOnTheScreen();
    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue('');
    const code = screen.getByLabelText("Code d'accès");
    expect(code).toHaveDisplayValue('');
    expect(code.props).toMatchObject({ secureTextEntry: true });
  });

  it('pré-remplit l’adresse proposée au premier lancement, sans l’enregistrer ni remplir le code', async () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = `${DEFAULT_URL}/`;

    await openSettings();

    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue(DEFAULT_URL);
    expect(screen.getByLabelText("Code d'accès")).toHaveDisplayValue('');
    expect(secureStoreData.has('murphy.serverUrl')).toBe(false);
  });

  it('enregistre l’adresse proposée avec le code tapé', async () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = DEFAULT_URL;
    await openSettings();
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(secureStoreData.get('murphy.serverUrl')).toBe(DEFAULT_URL);
    expect(secureStoreData.get('murphy.accessToken')).toBe(TOKEN);
  });

  it('laisse modifier l’adresse proposée', async () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = DEFAULT_URL;
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(secureStoreData.get('murphy.serverUrl')).toBe(URL);
  });

  it('garde l’adresse enregistrée plutôt que l’adresse proposée', async () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = DEFAULT_URL;
    seedSettings();

    await openSettings();

    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue(URL);
  });

  it('ne propose pas une adresse que les Réglages refuseraient', async () => {
    process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL = '192.168.1.10:3000';

    await openSettings();

    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue('');
  });

  it('prépare le clavier pour une adresse : ni majuscule ni correction', async () => {
    await openSettings();

    expect(screen.getByLabelText('Adresse du serveur').props).toMatchObject({
      autoCapitalize: 'none',
      autoCorrect: false,
      keyboardType: 'url',
    });
    expect(screen.getByLabelText("Code d'accès").props).toMatchObject({
      autoCapitalize: 'none',
      autoCorrect: false,
    });
  });

  it('affiche le message de validation et n’enregistre rien si l’adresse est invalide', async () => {
    await openSettings();
    await typeAddress('192.168.1.10:3000');
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(screen.getByText("L'adresse doit commencer par http:// ou https://.")).toBeOnTheScreen();
    expect(screen).toHavePathname('/settings');
    expect(secureStoreData.size).toBe(0);
  });

  it('affiche le message de validation et n’enregistre rien si le code est invalide', async () => {
    await openSettings();
    await typeAddress(URL);
    await typeCode('court');

    await press('Enregistrer');

    expect(screen.getByText("Le code d'accès doit faire au moins 6 caractères.")).toBeOnTheScreen();
    expect(secureStoreData.size).toBe(0);
  });

  it('prévient si le téléphone refuse d’enregistrer, sans détail ni code', async () => {
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    nativeSecureStoreMock.default.setValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error(`Keystore indisponible ${TOKEN}`)),
    );

    await press('Enregistrer');

    expect(
      screen.getByText("Impossible d'enregistrer les réglages sur ce téléphone."),
    ).toBeOnTheScreen();
    expect(screen).toHavePathname('/settings');
    expect(screen.queryByText(/Keystore/)).toBeNull();
  });

  it('efface le message d’erreur dès que l’adresse change', async () => {
    await openSettings();
    await typeAddress('192.168.1.10:3000');
    await press('Enregistrer');
    expect(screen.getByText("L'adresse doit commencer par http:// ou https://.")).toBeOnTheScreen();

    await typeAddress('http://192.168.1.10:3000');

    expect(screen.queryByText("L'adresse doit commencer par http:// ou https://.")).toBeNull();
  });

  it('montre seulement « •••• enregistré » et « Modifier » quand un code est enregistré', async () => {
    seedSettings();

    await openSettings();

    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue(URL);
    expect(screen.getByText('•••• enregistré')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: "Modifier le code d'accès" })).toBeOnTheScreen();
    expect(screen.queryByLabelText("Code d'accès")).toBeNull();
    expect(renderedText()).not.toContain(TOKEN);
  });

  it('ne montre jamais le code dans l’écran après l’enregistrement', async () => {
    await renderRouter('./src/app');
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Enregistrer');
    expect(screen).toHavePathname('/');

    await act(() => {
      router.push('/settings');
    });

    expect(screen.getByText('•••• enregistré')).toBeOnTheScreen();
    expect(renderedText()).not.toContain(TOKEN);
  });

  it('« Modifier » rouvre un champ de code vide et masqué', async () => {
    seedSettings();
    await openSettings();

    await press("Modifier le code d'accès");

    const code = screen.getByLabelText("Code d'accès");
    expect(code).toHaveDisplayValue('');
    expect(code.props).toMatchObject({ secureTextEntry: true });
    expect(screen.queryByText('•••• enregistré')).toBeNull();
    expect(renderedText()).not.toContain(TOKEN);
  });

  it('« Annuler » revient au code enregistré sans garder ce qui a été tapé', async () => {
    seedSettings();
    await openSettings();
    await press("Modifier le code d'accès");
    await typeCode(OTHER_TOKEN);

    await press("Annuler la modification du code d'accès");

    expect(screen.getByText('•••• enregistré')).toBeOnTheScreen();
    expect(screen.queryByLabelText("Code d'accès")).toBeNull();
    expect(renderedText()).not.toContain(OTHER_TOKEN);
    await typeAddress('http://192.168.1.20:3000');
    await press('Enregistrer');
    expect(secureStoreData.get('murphy.serverUrl')).toBe('http://192.168.1.20:3000');
    expect(secureStoreData.get('murphy.accessToken')).toBe(TOKEN);
  });

  it('« Modifier » repart d’un champ vide même après un « Annuler »', async () => {
    seedSettings();
    await openSettings();
    await press("Modifier le code d'accès");
    await typeCode(OTHER_TOKEN);
    await press("Annuler la modification du code d'accès");

    await press("Modifier le code d'accès");

    expect(screen.getByLabelText("Code d'accès")).toHaveDisplayValue('');
  });

  it('ne propose pas « Annuler » quand aucun code n’est enregistré', async () => {
    await openSettings();

    expect(
      screen.queryByRole('button', { name: "Annuler la modification du code d'accès" }),
    ).toBeNull();
  });

  it('efface l’ancien résultat du test quand on annule la modification du code', async () => {
    seedSettings();
    serveHealthAndMemory();
    await openSettings();
    await press("Modifier le code d'accès");
    await typeCode(OTHER_TOKEN);
    await press('Tester la connexion');
    await screen.findByText('Murphy est en ligne · modèle glm-5');

    await press("Annuler la modification du code d'accès");

    expect(screen.queryByText('Murphy est en ligne · modèle glm-5')).toBeNull();
  });

  it('annonce l’erreur d’enregistrement aux lecteurs d’écran', async () => {
    await openSettings();
    await typeAddress('');
    await press('Enregistrer');

    expect(screen.getByTestId('save-error').props).toMatchObject({
      accessibilityLiveRegion: 'polite',
    });
    expect(screen.getByTestId('save-error')).toHaveTextContent("Indique l'adresse du serveur.");
  });

  it('désactive « Enregistrer » pendant l’enregistrement : un seul enregistrement, une seule navigation', async () => {
    let finishWrite: () => void = () => undefined;
    nativeSecureStoreMock.default.setValueWithKeyAsync.mockImplementationOnce(
      (value: string, key: string) =>
        new Promise<void>((resolve) => {
          finishWrite = () => {
            secureStoreData.set(key, value);
            resolve();
          };
        }),
    );
    await renderRouter('./src/app');
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Enregistrer');
    const button = screen.getByRole('button', { name: 'Enregistrer' });
    expect(button).toBeDisabled();
    expect(button).toBeBusy();
    await fireEvent.press(button);
    expect(nativeSecureStoreMock.default.setValueWithKeyAsync).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishWrite();
      await Promise.resolve();
    });

    expect(screen).toHavePathname('/');
    expect(router.canGoBack()).toBe(false);
    // Une seule paire d'écritures : adresse puis code.
    expect(nativeSecureStoreMock.default.setValueWithKeyAsync).toHaveBeenCalledTimes(2);
  });

  it('réactive « Enregistrer » après un échec, pour réessayer', async () => {
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    nativeSecureStoreMock.default.setValueWithKeyAsync.mockImplementationOnce(() =>
      Promise.reject(new Error('Keystore indisponible')),
    );

    await press('Enregistrer');

    expect(
      screen.getByText("Impossible d'enregistrer les réglages sur ce téléphone."),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeEnabled();
  });

  it('garde le code enregistré quand seule l’adresse change', async () => {
    seedSettings();
    await openSettings();
    await typeAddress('http://192.168.1.20:3000');

    await press('Enregistrer');

    expect(secureStoreData.get('murphy.serverUrl')).toBe('http://192.168.1.20:3000');
    expect(secureStoreData.get('murphy.accessToken')).toBe(TOKEN);
  });

  it('remplace le code enregistré par le nouveau après « Modifier »', async () => {
    seedSettings();
    await openSettings();
    await press("Modifier le code d'accès");
    await typeCode(OTHER_TOKEN);

    await press('Enregistrer');

    expect(secureStoreData.get('murphy.accessToken')).toBe(OTHER_TOKEN);
  });

  it('affiche la version de l’appli lue dans la configuration Expo', async () => {
    await openSettings();

    expect(screen.getByText('Version 1.2.3')).toBeOnTheScreen();
  });

  it('indique une version inconnue si la configuration Expo est absente', async () => {
    const constants = Constants as { expoConfig: unknown };
    const original = constants.expoConfig;
    constants.expoConfig = null;
    try {
      await openSettings();

      expect(screen.getByText('Version inconnue')).toBeOnTheScreen();
    } finally {
      constants.expoConfig = original;
    }
  });

  it('offre des zones tactiles d’au moins 44 px', async () => {
    seedSettings();
    await openSettings();

    for (const name of ['Tester la connexion', 'Enregistrer', "Modifier le code d'accès"]) {
      expect(flatStyle(screen.getByRole('button', { name })).minHeight).toBeGreaterThanOrEqual(
        MIN_TOUCH,
      );
    }
    await press("Modifier le code d'accès");
    expect(
      flatStyle(screen.getByRole('button', { name: "Annuler la modification du code d'accès" }))
        .minHeight,
    ).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(flatStyle(screen.getByLabelText('Adresse du serveur')).minHeight).toBeGreaterThanOrEqual(
      MIN_TOUCH,
    );
  });

  it('peint l’écran sur le fond du thème', async () => {
    await openSettings();

    expect(screen.getByTestId('settings-screen')).toHaveStyle({
      backgroundColor: colors.background,
    });
  });
});

describe('« Tester la connexion »', () => {
  it('annonce Murphy en ligne avec le nom du modèle, en vert', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(`${URL}/`);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    const result = await screen.findByText('Murphy est en ligne · modèle glm-5');
    expect(result).toHaveStyle({ color: colors.success });
    expect(screen.getByTestId('connection-result')).toHaveStyle({
      backgroundColor: colors.successBackground,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${URL}/health`);
    expect(init?.headers).toMatchObject({ authorization: `Bearer ${TOKEN}` });
  });

  it('donne aussi la version du serveur, à côté du nom du modèle', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5', version: '0.1.193' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    expect(
      await screen.findByText('Murphy est en ligne · modèle glm-5 · serveur 0.1.193'),
    ).toBeOnTheScreen();
  });

  it('teste avec le code enregistré quand il n’a pas été modifié', async () => {
    seedSettings();
    serveHealthAndMemory();
    await openSettings();

    await press('Tester la connexion');

    await screen.findByText('Murphy est en ligne · modèle glm-5');
    const health = fetchMock.mock.calls.find(([url]) => (url as string).endsWith('/health'));
    expect(health?.[1]?.headers).toMatchObject({
      authorization: `Bearer ${TOKEN}`,
    });
  });

  it('n’enregistre rien', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    await screen.findByText('Murphy est en ligne · modèle glm-5');
    expect(secureStoreData.size).toBe(0);
    expect(screen).toHavePathname('/settings');
  });

  it('signale un code d’accès incorrect (401), en rouge', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }, 401),
    );
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    expect(await screen.findByText("Code d'accès incorrect.")).toHaveStyle({
      color: colors.danger,
    });
    expect(screen.getByTestId('connection-result')).not.toHaveStyle({
      backgroundColor: colors.successBackground,
    });
  });

  it('signale un serveur injoignable', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError(`Network request failed ${URL} ${TOKEN}`));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(renderedText()).not.toContain('Network request failed');
  });

  it('présente un échec inattendu comme un serveur injoignable, sans détail', async () => {
    const spy = jest.spyOn(apiClient, 'createApiClient').mockReturnValueOnce({
      health: () => Promise.reject(new Error(`panne interne ${TOKEN}`)),
    } as unknown as apiClient.ApiClient);
    try {
      await openSettings();
      await typeAddress(URL);
      await typeCode(TOKEN);

      await press('Tester la connexion');

      expect(
        await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
      ).toBeOnTheScreen();
      expect(renderedText()).not.toContain('panne interne');
    } finally {
      spy.mockRestore();
    }
  });

  it('signale une réponse illisible', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    expect(await screen.findByText('Réponse illisible du serveur.')).toBeOnTheScreen();
  });

  it('affiche le message de validation sans appeler le serveur si l’adresse est invalide', async () => {
    await openSettings();
    await typeAddress('ftp://192.168.1.10');
    await typeCode(TOKEN);

    await press('Tester la connexion');

    expect(screen.getByText("L'adresse doit commencer par http:// ou https://.")).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('affiche le message de validation sans appeler le serveur si le code est invalide', async () => {
    await openSettings();
    await typeAddress(URL);
    await typeCode('');

    await press('Tester la connexion');

    expect(screen.getByText("Indique le code d'accès.")).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('efface le résultat quand l’adresse change, et ignore une réponse devenue périmée', async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
    );
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Tester la connexion');

    await typeAddress('http://192.168.1.20:3000');
    await act(async () => {
      answer(json({ status: 'ok', model: 'glm-5' }));
      await Promise.resolve();
    });

    expect(screen.queryByText('Murphy est en ligne · modèle glm-5')).toBeNull();
  });

  it('efface l’ancien résultat quand le code change', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Tester la connexion');
    await screen.findByText('Murphy est en ligne · modèle glm-5');

    await typeCode(OTHER_TOKEN);

    expect(screen.queryByText('Murphy est en ligne · modèle glm-5')).toBeNull();
  });

  it('affiche « Test en cours… » et désactive le bouton pendant le test, en cachant l’ancien résultat', async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock
      .mockResolvedValueOnce(
        json({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }, 401),
      )
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
      );
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Tester la connexion');
    await screen.findByText("Code d'accès incorrect.");

    await press('Tester la connexion');

    const button = screen.getByRole('button', { name: 'Tester la connexion' });
    expect(screen.getByText('Test en cours…')).toBeOnTheScreen();
    expect(button).toBeDisabled();
    expect(button).toBeBusy();
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
    await fireEvent.press(button);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      answer(json({ status: 'ok', model: 'glm-5' }));
      await Promise.resolve();
    });

    expect(await screen.findByText('Murphy est en ligne · modèle glm-5')).toBeOnTheScreen();
    expect(screen.queryByText('Test en cours…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Tester la connexion' })).toBeEnabled();
  });

  it('réactive le bouton dès qu’un champ change, et ignore la réponse du test périmé', async () => {
    let answerFirst: (response: Response) => void = () => undefined;
    fetchMock
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          answerFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Tester la connexion');

    await typeAddress('http://192.168.1.20:3000');
    expect(screen.getByRole('button', { name: 'Tester la connexion' })).toBeEnabled();
    await press('Tester la connexion');
    await screen.findByText('Murphy est en ligne · modèle glm-5');
    await act(async () => {
      answerFirst(
        json({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }, 401),
      );
      await Promise.resolve();
    });

    expect(screen.getByText('Murphy est en ligne · modèle glm-5')).toBeOnTheScreen();
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
    expect(screen.getByRole('button', { name: 'Tester la connexion' })).toBeEnabled();
  });

  it('passe par le fetch de l’appli, jamais par le fetch global', async () => {
    const globalFetch = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = globalFetch;
    try {
      fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
      await openSettings();
      await typeAddress(URL);
      await typeCode(TOKEN);

      await press('Tester la connexion');

      await screen.findByText('Murphy est en ligne · modèle glm-5');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('efface l’ancien résultat quand on choisit de modifier le code', async () => {
    seedSettings();
    serveHealthAndMemory();
    await openSettings();
    await press('Tester la connexion');
    await screen.findByText('Murphy est en ligne · modèle glm-5');

    await press("Modifier le code d'accès");

    expect(screen.queryByText('Murphy est en ligne · modèle glm-5')).toBeNull();
  });

  it('annonce le résultat aux lecteurs d’écran', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);

    await press('Tester la connexion');

    await screen.findByText('Murphy est en ligne · modèle glm-5');
    expect(screen.getByTestId('connection-result').props).toMatchObject({
      accessibilityLiveRegion: 'polite',
    });
  });
});

describe('ligne Google (#442)', () => {
  const CONNECTED_AT = '2026-12-20T09:30:00.000Z';
  const CONNECTED = {
    state: 'connected',
    connectedAt: CONNECTED_AT,
    calendar: true,
    gmail: true,
    mailAlerts: false,
  };

  /**
   * Le serveur répond à chaque route : l'état de Google demandé, la fiche mémoire vide, la
   * personnalité et le test de connexion comme d'habitude.
   */
  function serveGoogle(status: unknown): void {
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/google/status')) return Promise.resolve(json(status));
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      if (url.endsWith('/personality')) {
        return Promise.resolve(json({ text: 'Tu es direct et efficace.' }));
      }
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
  }

  function googleCalls(): { url: string; init: RequestInit }[] {
    const calls: { url: string; init: RequestInit }[] = [];
    for (const [input, init] of fetchMock.mock.calls) {
      if ((input as string).endsWith('/google/status')) {
        calls.push({ url: input as string, init: init ?? {} });
      }
    }
    return calls;
  }

  it('affiche « Connecté » en vert et annonce l’état aux lecteurs d’écran', async () => {
    serveGoogle(CONNECTED);
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Google, connecté' });
    expect(within(row).getByText('Google')).toHaveStyle({ color: colors.accent });
    expect(screen.getByTestId('google-state-text')).toHaveTextContent('Connecté');
    expect(screen.getByTestId('google-state-text')).toHaveStyle({ color: colors.success });
    // L'étiquette de la ligne dit tout : le point (sans étiquette) et l'état ne se disent pas à part.
    expect(within(row).getByTestId('google-state-dot')).toBeOnTheScreen();
    expect(flatStyle(row).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    // La ligne « Agenda Google » n'existe plus : la connexion sert à l'agenda et à Gmail.
    expect(screen.queryByText('Agenda Google')).toBeNull();

    const [call] = googleCalls();
    expect(call?.url).toBe(`${URL}/google/status`);
    expect(new Headers(call?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('annonce « Gmail non connecté » en jaune pour une connexion qui n’a que l’agenda', async () => {
    serveGoogle({ ...CONNECTED, gmail: false });
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Google, Gmail non connecté' });
    expect(screen.getByTestId('google-state-text')).toHaveTextContent('Gmail non connecté');
    expect(screen.getByTestId('google-state-text')).toHaveStyle({ color: colors.warning });
    expect(within(row).queryByTestId('google-state-dot')).toBeNull();
  });

  it('annonce « Accès expiré » en jaune', async () => {
    serveGoogle({ ...CONNECTED, state: 'expired', calendar: false, gmail: false });
    seedSettings();
    await openSettings();

    await screen.findByRole('button', { name: 'Google, accès expiré' });
    expect(screen.getByTestId('google-state-text')).toHaveTextContent('Accès expiré');
    expect(screen.getByTestId('google-state-text')).toHaveStyle({ color: colors.warning });
  });

  it('annonce « Non connecté · voir le guide » en gris', async () => {
    serveGoogle({ state: 'disconnected', calendar: false, gmail: false, mailAlerts: false });
    seedSettings();
    await openSettings();

    await screen.findByRole('button', { name: 'Google, non connecté, voir le guide' });
    expect(screen.getByTestId('google-state-text')).toHaveTextContent(
      'Non connecté · voir le guide',
    );
    expect(screen.getByTestId('google-state-text')).toHaveStyle({ color: colors.textSecondary });
  });

  it('annonce « Non connecté » seul quand le serveur est préparé : la connexion se fait dans l’appli', async () => {
    serveGoogle({
      state: 'disconnected',
      calendar: false,
      gmail: false,
      mailAlerts: false,
      appConnect: true,
    });
    seedSettings();
    await openSettings();

    await screen.findByRole('button', { name: 'Google, non connecté' });
    expect(screen.getByTestId('google-state-text')).toHaveTextContent('Non connecté');
    expect(screen.getByTestId('google-state-text')).toHaveStyle({ color: colors.textSecondary });
  });

  it('montre « Google » seul pour un état que l’appli ne connaît pas', async () => {
    serveGoogle({ ...CONNECTED, state: 'archive' });
    seedSettings();
    await openSettings();

    expect(await screen.findByText('Google')).toBeOnTheScreen();
    // Sans état, la ligne n'est pas touchable : elle perd la couleur d'un lien.
    expect(screen.getByText('Google')).toHaveStyle({ color: colors.textSecondary });
    expect(screen.queryByRole('button', { name: /^Google/ })).toBeNull();
  });

  it('montre « Google » seul quand le serveur est injoignable', async () => {
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/google/status')) {
        return Promise.reject(new TypeError('Network request failed'));
      }
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
    seedSettings();
    await openSettings();

    expect(await screen.findByText('Google')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Google/ })).toBeNull();
  });

  it('ne lit pas l’état au premier lancement, sans réglages', async () => {
    await openSettings();

    expect(screen.getByText('Google')).toBeOnTheScreen();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ouvre l’écran Google, et relit l’état au retour', async () => {
    serveGoogle({ ...CONNECTED, gmail: false });
    seedSettings();
    await openSettings();

    await fireEvent.press(
      await screen.findByRole('button', { name: 'Google, Gmail non connecté' }),
    );
    expect(await screen.findByTestId('google-settings-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/google-settings');

    serveGoogle(CONNECTED);
    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    expect(await screen.findByRole('button', { name: 'Google, connecté' })).toBeOnTheScreen();
  });

  it('garde l’état de la relecture quand une première lecture arrive en retard', async () => {
    let release: (status: unknown) => void = () => undefined;
    let statusReads = 0;
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/google/status')) {
        statusReads += 1;
        return statusReads === 1
          ? new Promise((resolve) => {
              // La première lecture reste en attente : elle répond après la seconde.
              release = (status) => {
                resolve(json(status));
              };
            })
          : Promise.resolve(
              json({ ...CONNECTED, state: 'expired', calendar: false, gmail: false }),
            );
      }
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      if (url.endsWith('/personality')) {
        return Promise.resolve(json({ text: 'Tu es direct et efficace.' }));
      }
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
    seedSettings();
    await openSettings();
    await screen.findByText('Google');

    await press('Personnalité');
    await screen.findByLabelText('Texte de la personnalité');
    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    await screen.findByRole('button', { name: 'Google, accès expiré' });

    await act(async () => {
      release(CONNECTED);
      await Promise.resolve();
    });

    // La première lecture est périmée : l'état expiré, lu après, reste affiché.
    expect(screen.getByRole('button', { name: 'Google, accès expiré' })).toBeOnTheScreen();
  });
});

describe('ligne Briefing du matin (#385)', () => {
  /** Le serveur : les réglages du briefing donnés, Google non connecté, la fiche mémoire vide. */
  function serveBriefing(settings: unknown): void {
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/briefing/settings')) return Promise.resolve(json(settings));
      if (url.endsWith('/google/status')) {
        return Promise.resolve(
          json({ state: 'disconnected', calendar: false, gmail: false, mailAlerts: false }),
        );
      }
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
  }

  it('montre l’heure du briefing à droite, sous « Google »', async () => {
    serveBriefing({ enabled: true, time: '07:30' });
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Briefing du matin, 7 h 30' });
    expect(within(row).getByText('Briefing du matin')).toHaveStyle({ color: colors.accent });
    expect(within(row).getByText('7 h 30')).toHaveStyle({ color: colors.textSecondary });
    expect(flatStyle(row).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    const names = screen
      .getAllByRole('button')
      .map((element) => element.props['accessibilityLabel'] as string);
    const calendar = names.findIndex((name) => name.startsWith('Google'));
    expect(names.indexOf('Briefing du matin, 7 h 30')).toBe(calendar + 1);
    // Puis la ligne « Voix » (#414), la section Application (#509), et les crédits.
    expect(names.indexOf('Voix')).toBe(calendar + 2);
    expect(names.indexOf('Vérifier maintenant')).toBe(calendar + 3);
    expect(names.indexOf('Crédits')).toBe(calendar + 4);
  });

  it('montre « Désactivé » quand le briefing est coupé', async () => {
    serveBriefing({ enabled: false, time: '07:30' });
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Briefing du matin, désactivé' });
    expect(within(row).getByText('Désactivé')).toBeOnTheScreen();
  });

  it('montre « Briefing du matin » seul tant que les réglages n’ont pas pu être lus', async () => {
    seedSettings();
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await openSettings();

    expect(await screen.findByRole('button', { name: 'Briefing du matin' })).toBeOnTheScreen();
  });

  it('ouvre l’écran Briefing du matin, et relit l’heure au retour', async () => {
    let stored = { enabled: true, time: '07:30' };
    serveBriefing(stored);
    seedSettings();
    await openSettings();

    await fireEvent.press(await screen.findByRole('button', { name: 'Briefing du matin, 7 h 30' }));
    expect(await screen.findByRole('switch', { name: 'Briefing chaque matin' })).toBeOnTheScreen();
    expect(screen).toHavePathname('/briefing-settings');

    stored = { enabled: false, time: '07:30' };
    serveBriefing(stored);
    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    expect(
      await screen.findByRole('button', { name: 'Briefing du matin, désactivé' }),
    ).toBeOnTheScreen();
  });
});

describe('ligne Services (#479)', () => {
  const SERVER = {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Notes de test',
    kind: 'remote',
    state: 'connected',
    stateSince: '2026-12-23T09:12:00.000Z',
    address: 'notes.exemple.test/mcp',
    hasKey: true,
    env: [],
    toolsActive: 2,
    toolsTotal: 3,
    toReview: 0,
  };

  function servers(...list: object[]) {
    return {
      servers: list.map((server) => ({ ...SERVER, ...server })),
      localAvailable: false,
      activeTools: 2,
      maxActiveTools: 20,
    };
  }

  /** Le serveur : la liste des serveurs MCP donnée, Google connecté, la fiche mémoire vide. */
  function serveServices(list: unknown): void {
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/mcp/servers')) return Promise.resolve(json(list));
      if (url.endsWith('/google/status')) {
        return Promise.resolve(
          json({
            state: 'connected',
            connectedAt: '2026-12-20T09:30:00.000Z',
            calendar: true,
            gmail: true,
            mailAlerts: false,
          }),
        );
      }
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
  }

  it('montre « 3 serveurs » en gris, sous « Google »', async () => {
    serveServices(servers({}, {}, {}));
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Services, 3 serveurs' });
    expect(within(row).getByText('Services')).toHaveStyle({ color: colors.accent });
    expect(within(row).getByText('3 serveurs')).toHaveStyle({ color: colors.textSecondary });
    expect(flatStyle(row).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    const names = screen
      .getAllByRole('button')
      .map((element) => element.props['accessibilityLabel'] as string);
    expect(names.indexOf('Services, 3 serveurs')).toBe(names.indexOf('Google, connecté') + 1);
  });

  it('montre « Aucun » en gris sans serveur', async () => {
    serveServices(servers());
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Services, aucun' });
    expect(within(row).getByText('Aucun')).toHaveStyle({ color: colors.textSecondary });
  });

  it('montre « 1 injoignable » en jaune', async () => {
    serveServices(servers({}, { state: 'unreachable' }));
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Services, 1 injoignable' });
    expect(within(row).getByText('1 injoignable')).toHaveStyle({ color: colors.warning });
  });

  it('montre « 1 à revoir » en jaune, qui l’emporte sur « injoignable »', async () => {
    serveServices(servers({ state: 'unreachable' }, { toReview: 1 }));
    seedSettings();
    await openSettings();

    const row = await screen.findByRole('button', { name: 'Services, 1 à revoir' });
    expect(within(row).getByText('1 à revoir')).toHaveStyle({ color: colors.warning });
  });

  it('montre « Services » seul, non touchable, quand la liste n’a pas pu être lue', async () => {
    fetchMock.mockImplementation((input) => {
      const url = input as string;
      if (url.endsWith('/mcp/servers')) {
        return Promise.reject(new TypeError('Network request failed'));
      }
      if (url.endsWith('/memory')) return Promise.resolve(json({ facts: [] }));
      return Promise.resolve(json({ status: 'ok', model: 'glm-5' }));
    });
    seedSettings();
    await openSettings();

    expect(await screen.findByText('Services')).toBeOnTheScreen();
    expect(screen.getByText('Services')).toHaveStyle({ color: colors.textSecondary });
    expect(screen.queryByRole('button', { name: /^Services/ })).toBeNull();
  });

  it('ouvre l’écran Services, et relit la liste au retour', async () => {
    serveServices(servers());
    seedSettings();
    await openSettings();

    await fireEvent.press(await screen.findByRole('button', { name: 'Services, aucun' }));
    expect(await screen.findByTestId('services-screen')).toBeOnTheScreen();
    expect(screen).toHavePathname('/services');

    serveServices(servers({}));
    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    expect(await screen.findByRole('button', { name: 'Services, 1 serveur' })).toBeOnTheScreen();
  });
});
