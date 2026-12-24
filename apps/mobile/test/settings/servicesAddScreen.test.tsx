import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, fontFamily, spacing } from '../../src/theme';
import {
  DICO,
  NOTES,
  SEARCH,
  json,
  refusal,
  serveMcp,
  serversList,
  type McpCall,
} from '../mcpFixtures';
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
const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
  jest.spyOn(console, method),
);

const KEY = 'cle-secrete-de-test-0042';
const VALUE = 'valeur-secrete-de-test-77';
const NOT_INSTALLED =
  'Les serveurs locaux ne sont pas installés sur le serveur de Murphy : voir le guide d’installation, sur le PC.';
const REFUSED_KEY =
  'Notes de test a refusé la clé (erreur 401). Rien n’est enregistré : vérifie la clé et réessaie.';

/** Lets the promises of a request run. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) await Promise.resolve();
  });
}

/**
 * The fake server of the form: `GET /mcp/servers` says whether local servers are installed,
 * `POST /mcp/servers` answers through `onAdd`, `GET /mcp/servers/:id` gives a server.
 */
function serveForm(
  options: {
    localAvailable?: boolean;
    onAdd?: (call: McpCall) => Response | Promise<Response>;
    extra?: (call: McpCall) => Response | undefined;
  } = {},
): McpCall[] {
  return serveMcp(fetchMock, (call) => {
    const extra = options.extra?.(call);
    if (extra !== undefined) return extra;
    if (call.method === 'GET' && call.path === '/mcp/servers') {
      return json(serversList([], options.localAvailable ?? true));
    }
    if (call.method === 'POST' && call.path === '/mcp/servers') {
      return options.onAdd?.(call) ?? json({ server: NOTES, tools: [SEARCH] }, 201);
    }
    if (call.method === 'GET' && call.path === `/mcp/servers/${NOTES.id}`) {
      return json({ server: NOTES, tools: [SEARCH] });
    }
    if (call.method === 'GET' && call.path === `/mcp/servers/${DICO.id}`) {
      return json({ server: DICO, tools: [] });
    }
    return undefined;
  });
}

async function openForm(url = '/services/add'): Promise<void> {
  await renderRouter('./src/app', { initialUrl: url });
  await screen.findByTestId('services-add-screen');
  await settle();
}

async function type(label: string, value: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText(label), value);
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

function posts(calls: McpCall[]): McpCall[] {
  return calls.filter((call) => call.method === 'POST' && call.path === '/mcp/servers');
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  for (const spy of consoleSpies) spy.mockClear();
});

afterEach(() => {
  listRead.mockRestore();
  // Ni la clé ni la valeur d'une variable ne sont journalisées.
  for (const spy of consoleSpies) {
    expect(JSON.stringify(spy.mock.calls)).not.toContain(KEY);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(VALUE);
  }
});

describe('formulaire « Ajouter un serveur » (#479)', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    serveForm();
    await openForm();

    expect(scrollBottomPadding('services-add-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('titre l’écran, « En ligne » choisi : nom, adresse, clé masquée, « Autre en-tête »', async () => {
    serveForm();
    await openForm();

    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Ajouter un serveur"');
    expect(screen.getByRole('button', { name: 'En ligne' })).toBeSelected();
    expect(screen.getByRole('button', { name: 'Local' })).not.toBeSelected();
    expect(screen.getByLabelText('Nom')).toBeOnTheScreen();
    expect(screen.getByLabelText('Adresse')).toBeOnTheScreen();
    expect(screen.getByLabelText('Clé (facultative)').props['secureTextEntry']).toBe(true);
    expect(screen.queryByLabelText('Nom de l’en-tête')).toBeNull();

    await press('Autre en-tête');
    expect(screen.getByLabelText('Nom de l’en-tête')).toBeOnTheScreen();
    expect(screen.getByText('La clé est alors envoyée seule, sans « Bearer ».')).toBeOnTheScreen();
    await press('Bearer par défaut');
    expect(screen.queryByLabelText('Nom de l’en-tête')).toBeNull();
  });

  it('ajoute un serveur en ligne, puis ouvre son écran', async () => {
    const calls = serveForm();
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await type('Clé (facultative)', KEY);
    await press('Autre en-tête');
    await type('Nom de l’en-tête', 'X-API-Key');
    await press('Ajouter');
    await settle();

    expect(posts(calls)[0]?.body).toEqual({
      kind: 'remote',
      name: 'Notes de test',
      url: 'https://notes.exemple.test/mcp',
      key: KEY,
      header: 'X-API-Key',
    });
    expect(screen).toHavePathname(`/services/${NOTES.id}`);
  });

  it('sans clé, n’envoie ni clé ni en-tête', async () => {
    const calls = serveForm();
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await press('Autre en-tête');
    await type('Nom de l’en-tête', 'X-API-Key');
    await press('Ajouter');
    await settle();

    expect(posts(calls)[0]?.body).toEqual({
      kind: 'remote',
      name: 'Notes de test',
      url: 'https://notes.exemple.test/mcp',
    });
  });

  it('refuse tout de suite une adresse en http:// et un nom vide, sans rien envoyer', async () => {
    const calls = serveForm();
    await openForm();

    await type('Adresse', 'http://notes.exemple.test/mcp');
    await press('Ajouter');
    await settle();

    expect(screen.getByText('L’adresse doit commencer par https://.')).toHaveStyle({
      color: colors.danger,
    });
    expect(screen.getByText('Donne un nom au serveur.')).toBeOnTheScreen();
    expect(posts(calls)).toEqual([]);
  });

  it('pendant l’essai : « Connexion à Notes de test… », le bouton attend', async () => {
    let answer: (response: Response) => void = () => undefined;
    const calls = serveForm({
      onAdd: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await press('Ajouter');
    await settle();
    expect(screen.getByText('Connexion à Notes de test…')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toBeDisabled();
    await press('Ajouter');
    expect(posts(calls)).toHaveLength(1);
    // Rien ne change pendant l'essai : ni les champs ni la sorte de serveur.
    expect(screen.getByLabelText('Adresse').props['editable']).toBe(false);
    expect(screen.getByRole('button', { name: 'Local' })).toBeDisabled();

    await act(async () => {
      answer(json({ server: NOTES, tools: [] }, 201));
      await Promise.resolve();
    });
    await settle();
    expect(screen).toHavePathname(`/services/${NOTES.id}`);
  });

  it('quitté pendant l’essai, l’écran ne navigue plus à la réponse', async () => {
    let answer: (response: Response) => void = () => undefined;
    serveForm({
      localAvailable: true,
      onAdd: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    await renderRouter('./src/app', { initialUrl: '/services' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Ajouter un serveur' }));
    await screen.findByTestId('services-add-screen');
    await settle();
    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await press('Ajouter');
    await settle();

    await act(async () => {
      router.back();
      await Promise.resolve();
    });
    expect(screen).toHavePathname('/services');
    await act(async () => {
      answer(json({ server: NOTES, tools: [] }, 201));
      await Promise.resolve();
    });
    await settle();
    expect(screen).toHavePathname('/services');
  });

  it('clé refusée : l’encadré rouge, rien n’est perdu de ce qui est tapé', async () => {
    serveForm({
      onAdd: () => refusal(502, 'unavailable', REFUSED_KEY, 'refused_key'),
    });
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await type('Clé (facultative)', KEY);
    await press('Ajouter');
    await settle();

    const box = screen.getByTestId('add-error');
    expect(box).toHaveTextContent(REFUSED_KEY);
    expect(screen.getByLabelText('Nom').props['value']).toBe('Notes de test');
    expect(screen.getByLabelText('Adresse').props['value']).toBe('https://notes.exemple.test/mcp');
    const key = screen.getByLabelText('Clé (facultative)');
    expect(key.props['value']).toBe(KEY);
    expect(key.props['secureTextEntry']).toBe(true);
  });

  it.each([
    [
      'OAuth',
      502,
      'Ce serveur demande une connexion par compte (OAuth), que Murphy ne sait pas encore faire.',
      'oauth_required',
    ],
    ['injoignable', 502, 'Notes de test ne répond pas.', 'unreachable'],
    ['pas MCP', 502, 'Ce n’est pas un serveur MCP.', 'not_mcp'],
  ])('%s : le message du serveur dans l’encadré', async (_case, status, message, reason) => {
    serveForm({ onAdd: () => refusal(status, 'unavailable', message, reason) });
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://notes.exemple.test/mcp');
    await press('Ajouter');
    await settle();
    expect(screen.getByTestId('add-error')).toHaveTextContent(message);
  });

  it('adresse du réseau local : le refus sous l’adresse', async () => {
    const message =
      'Cette adresse mène au réseau local : ajoute ce serveur en local, par une commande.';
    serveForm({ onAdd: () => refusal(400, 'invalid_request', message, 'private_address') });
    await openForm();

    await type('Nom', 'Notes de test');
    await type('Adresse', 'https://192.168.1.10/mcp');
    await press('Ajouter');
    await settle();
    expect(screen.getByText(message)).toHaveStyle({ color: colors.danger });
    expect(screen.queryByTestId('add-error')).toBeNull();
  });

  it('local non installé : l’encadré gris, sans champ ni « Ajouter »', async () => {
    serveForm({ localAvailable: false });
    await openForm();

    await press('Local');
    expect(screen.getByRole('button', { name: 'Local' })).toBeSelected();
    expect(screen.getByTestId('local-unavailable')).toHaveTextContent(NOT_INSTALLED);
    expect(screen.queryByLabelText('Commande')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toBeDisabled();
  });

  it('local : commande, variables masquées, contrôles de forme, puis l’ajout', async () => {
    const calls = serveForm({ onAdd: () => json({ server: DICO, tools: [] }, 201) });
    await openForm();

    await press('Local');
    expect(
      screen.getByText(
        'Seulement npx ou uvx. Lancée dans un conteneur à part, sans accès aux données de Murphy. Mets les secrets dans les variables, jamais dans la commande : les autres serveurs locaux la voient.',
      ),
    ).toBeOnTheScreen();
    await type('Nom', 'Dictionnaire de test');
    await type('Commande', 'bash -c "rm"');
    await press('Ajouter une variable');
    await type('Nom de la variable 1', 'dico');
    const value = screen.getByLabelText('Valeur de dico');
    expect(value.props['secureTextEntry']).toBe(true);
    await fireEvent.changeText(value, VALUE);
    await press('Ajouter');
    await settle();
    expect(screen.getByText('La commande doit commencer par npx ou uvx.')).toBeOnTheScreen();
    expect(
      screen.getByText('Nom de variable invalide : majuscules, chiffres et _ (DICO_CLE).'),
    ).toBeOnTheScreen();
    expect(posts(calls)).toEqual([]);

    await type('Commande', 'uvx exemple-mcp-dico');
    await type('Nom de la variable 1', 'DICO_CLE');
    // Une variable nommée sans valeur est refusée à l'ajout aussi.
    await type('Valeur de DICO_CLE', '');
    await press('Ajouter');
    await settle();
    expect(screen.getByText('Donne une valeur à chaque nouvelle variable.')).toBeOnTheScreen();
    expect(posts(calls)).toEqual([]);

    await type('Valeur de DICO_CLE', VALUE);
    await press('Ajouter une variable');
    await press('Ajouter une variable');
    // Une ligne retirée, une ligne laissée vide : ni l'une ni l'autre ne part.
    const removes = screen.getAllByRole('button', { name: 'Retirer la variable' });
    await fireEvent.press(removes[2] as never);
    await press('Ajouter');
    await settle();

    expect(posts(calls)[0]?.body).toEqual({
      kind: 'local',
      name: 'Dictionnaire de test',
      command: 'uvx exemple-mcp-dico',
      env: [{ name: 'DICO_CLE', value: VALUE }],
    });
    expect(screen).toHavePathname(`/services/${DICO.id}`);
  });

  it('local : jusqu’à 2 minutes, dit pendant l’essai', async () => {
    serveForm({ onAdd: () => new Promise(() => undefined) });
    await openForm();

    await press('Local');
    await type('Nom', 'Dictionnaire de test');
    await type('Commande', 'uvx exemple-mcp-dico');
    await press('Ajouter');
    await settle();
    expect(screen.getByText('Connexion à Dictionnaire de test…')).toBeOnTheScreen();
    expect(
      screen.getByText(
        'Un serveur local télécharge son paquet au premier lancement : jusqu’à 2 minutes.',
      ),
    ).toBeOnTheScreen();
  });

  it('local refusé par le serveur (409 local_unavailable) : l’encadré gris', async () => {
    serveForm({
      onAdd: () => refusal(409, 'conflict', NOT_INSTALLED, 'local_unavailable'),
    });
    await openForm();

    await press('Local');
    await type('Nom', 'Dictionnaire de test');
    await type('Commande', 'uvx exemple-mcp-dico');
    await press('Ajouter');
    await settle();
    expect(screen.getByTestId('local-unavailable')).toHaveTextContent(NOT_INSTALLED);
  });

  it('local arrêté au démarrage : l’encadré rouge, la commande et les variables gardées', async () => {
    serveForm({
      onAdd: () => refusal(502, 'unavailable', 'Le serveur s’est arrêté au démarrage.', 'crashed'),
    });
    await openForm();

    await press('Local');
    await type('Nom', 'Dictionnaire de test');
    await type('Commande', 'uvx exemple-mcp-dico');
    await press('Ajouter une variable');
    await type('Nom de la variable 1', 'DICO_CLE');
    await type('Valeur de DICO_CLE', VALUE);
    await press('Ajouter');
    await settle();
    expect(screen.getByTestId('add-error')).toHaveTextContent(
      'Le serveur s’est arrêté au démarrage.',
    );
    expect(screen.getByLabelText('Commande').props['value']).toBe('uvx exemple-mcp-dico');
    expect(screen.getByLabelText('Valeur de DICO_CLE').props['value']).toBe(VALUE);
  });

  it('local arrêté au démarrage : le code de sortie et la dernière ligne, comme la maquette', async () => {
    serveForm({
      onAdd: () =>
        json(
          {
            error: {
              code: 'unavailable',
              message: 'Le serveur s’est arrêté au démarrage.',
              reason: 'crashed',
              lastLine: 'DICO_CLE manquante',
              exitCode: 1,
            },
          },
          502,
        ),
    });
    await openForm();

    await press('Local');
    await type('Nom', 'Dictionnaire de test');
    await type('Commande', 'npx -y murphy-mcp-test --fail-without DICO_CLE');
    await press('Ajouter');
    await settle();
    expect(screen.getByTestId('add-error')).toHaveTextContent(
      'Le serveur s’est arrêté au démarrage (code 1). Dernière ligne : DICO_CLE manquante',
    );
    expect(screen.getByText('DICO_CLE manquante')).toHaveStyle({ fontFamily: fontFamily.mono });
  });

  it('chaque champ et le bouton ont leur identifiant, pour les parcours Maestro', async () => {
    serveForm();
    await openForm();

    expect(screen.getByTestId('service-name')).toBe(screen.getByLabelText('Nom'));
    expect(screen.getByTestId('service-url')).toBe(screen.getByLabelText('Adresse'));
    expect(screen.getByTestId('service-submit')).toBe(
      screen.getByRole('button', { name: 'Ajouter' }),
    );
    await press('Local');
    await press('Ajouter une variable');
    expect(screen.getByTestId('service-command')).toBe(screen.getByLabelText('Commande'));
    expect(screen.getByTestId('env-name-1')).toBe(screen.getByLabelText('Nom de la variable 1'));
    expect(screen.getByTestId('env-value-1')).toBe(
      screen.getByLabelText('Valeur de la variable 1'),
    );
  });

  it('« Modifier » : une nouvelle variable demande sa valeur ; « non installé » dans l’encadré', async () => {
    const calls = serveForm({
      extra: (call) =>
        call.method === 'PATCH'
          ? refusal(409, 'conflict', NOT_INSTALLED, 'local_unavailable')
          : undefined,
    });
    await openForm(`/services/add?edit=${DICO.id}`);

    await press('Ajouter une variable');
    await type('Nom de la variable 3', 'DICO_REGION');
    expect(screen.getByLabelText('Valeur de DICO_REGION').props['placeholder']).toBe('Valeur');
    await press('Enregistrer');
    await settle();
    expect(screen.getByText('Donne une valeur à chaque nouvelle variable.')).toBeOnTheScreen();
    expect(calls.filter((call) => call.method === 'PATCH')).toEqual([]);

    await type('Valeur de DICO_REGION', VALUE);
    await press('Enregistrer');
    await settle();
    expect(screen.getByTestId('add-error')).toHaveTextContent(NOT_INSTALLED);
  });

  it('« Modifier » un serveur local : la commande et les noms, valeurs vides gardées', async () => {
    const calls = serveForm({
      extra: (call) => (call.method === 'PATCH' ? json({ server: DICO, tools: [] }) : undefined),
    });
    await openForm(`/services/add?edit=${DICO.id}`);

    expect(JSON.stringify(screen.toJSON())).toContain('"title":"Modifier le serveur"');
    expect(screen.queryByRole('button', { name: 'En ligne' })).toBeNull();
    expect(screen.getByText('Dictionnaire de test')).toBeOnTheScreen();
    expect(screen.getByLabelText('Commande').props['value']).toBe('uvx exemple-mcp-dico');
    expect(screen.getByLabelText('Nom de la variable 1').props['value']).toBe('DICO_LANGUE');
    const kept = screen.getByLabelText('Valeur de DICO_LANGUE');
    expect(kept.props['value']).toBe('');
    expect(kept.props['placeholder']).toBe('Inchangée');
    expect(
      screen.getByText('Une valeur laissée vide garde celle qui est enregistrée.'),
    ).toBeOnTheScreen();

    await type('Commande', 'uvx exemple-mcp-dico@1.2.3');
    await type('Valeur de DICO_CLE', VALUE);
    await press('Enregistrer');
    await settle();

    expect(calls).toContainEqual({
      method: 'PATCH',
      path: `/mcp/servers/${DICO.id}/local`,
      body: {
        command: 'uvx exemple-mcp-dico@1.2.3',
        env: [{ name: 'DICO_LANGUE' }, { name: 'DICO_CLE', value: VALUE }],
      },
    });
    expect(screen).toHavePathname(`/services/${DICO.id}`);
  });
});
