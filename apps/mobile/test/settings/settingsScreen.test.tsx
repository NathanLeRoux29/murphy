import Constants from 'expo-constants';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import * as apiClient from '../../src/api/client';
import { useSettingsStore } from '../../src/settings/store';
import { colors, MIN_TOUCH } from '../../src/theme';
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
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { name: 'Murphy', slug: 'murphy', version: '1.2.3' } },
}));

const { serverUrl: URL, accessToken: TOKEN } = TEST_SETTINGS;
const OTHER_TOKEN = 'autre-code-factice-9876543210';

const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
const originalFetch = globalThis.fetch;
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
  jest.spyOn(console, method),
);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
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

beforeAll(() => {
  globalThis.fetch = fetchMock;
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

beforeEach(() => {
  resetSecureStore();
  // Comme au lancement de l'appli : les réglages ne sont pas encore lus.
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  for (const spy of consoleSpies) spy.mockClear();
});

afterEach(() => {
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
    expect(screen.queryByText('Murphy')).toBeNull();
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
    expect(screen.getByText('Murphy')).toBeOnTheScreen();
  });

  it('enregistre puis revient à l’accueil', async () => {
    await renderRouter('./src/app');
    await typeAddress(`${URL}/`);
    await typeCode(TOKEN);

    await press('Enregistrer');

    expect(screen).toHavePathname('/');
    expect(screen.getByText('Murphy')).toBeOnTheScreen();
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
  it('propose l’adresse et le code d’accès masqué, vides au premier lancement', async () => {
    await openSettings();

    expect(screen.getByText('Adresse du serveur')).toBeOnTheScreen();
    expect(screen.getByText("Code d'accès")).toBeOnTheScreen();
    expect(screen.getByLabelText('Adresse du serveur')).toHaveDisplayValue('');
    const code = screen.getByLabelText("Code d'accès");
    expect(code).toHaveDisplayValue('');
    expect(code.props).toMatchObject({ secureTextEntry: true });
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
    await typeCode('trop-court');

    await press('Enregistrer');

    expect(
      screen.getByText("Le code d'accès doit faire au moins 16 caractères."),
    ).toBeOnTheScreen();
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

  it('teste avec le code enregistré quand il n’a pas été modifié', async () => {
    seedSettings();
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();

    await press('Tester la connexion');

    await screen.findByText('Murphy est en ligne · modèle glm-5');
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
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

  it('cache l’ancien résultat pendant un nouveau test, et garde seulement la réponse du dernier', async () => {
    let answerSecond: (response: Response) => void = () => undefined;
    fetchMock
      .mockResolvedValueOnce(
        json({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }, 401),
      )
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          answerSecond = resolve;
        }),
      )
      .mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
    await openSettings();
    await typeAddress(URL);
    await typeCode(TOKEN);
    await press('Tester la connexion');
    await screen.findByText("Code d'accès incorrect.");

    // Le deuxième test reste en attente : l'ancien résultat disparaît.
    await press('Tester la connexion');
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();

    // Le troisième répond, puis la réponse périmée du deuxième arrive.
    await press('Tester la connexion');
    await screen.findByText('Murphy est en ligne · modèle glm-5');
    await act(async () => {
      answerSecond(
        json({ error: { code: 'unauthorized', message: "Code d'accès incorrect." } }, 401),
      );
      await Promise.resolve();
    });

    expect(screen.getByText('Murphy est en ligne · modèle glm-5')).toBeOnTheScreen();
    expect(screen.queryByText("Code d'accès incorrect.")).toBeNull();
  });

  it('efface l’ancien résultat quand on choisit de modifier le code', async () => {
    seedSettings();
    fetchMock.mockResolvedValueOnce(json({ status: 'ok', model: 'glm-5' }));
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
