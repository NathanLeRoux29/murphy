import { act } from 'react';
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { MAX_LIST_ITEM_LENGTH } from '@murphy/shared';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { notifyListsChanged } from '../../src/state/listsRefresh';
import { colors, fontFamily, MIN_TOUCH, radii, spacing } from '../../src/theme';
import { serve } from '../fakeServer';
import { item, itemId, list, listsServer, stateOf, type ListsState } from '../listsFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone avec une barre d'état et une barre de gestes : les marges doivent être appliquées.
const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

const COURSES = list(1, 'Courses');

/** Courses: Lait, 6 œufs, Pain complet, Lessive to do; Tomates, then Café, checked. */
function initialState(): ListsState {
  return stateOf(
    [COURSES],
    [
      item(10, COURSES.id, 'Lait'),
      item(11, COURSES.id, '6 œufs'),
      item(12, COURSES.id, 'Pain complet'),
      item(13, COURSES.id, 'Lessive'),
      item(14, COURSES.id, 'Tomates', true, '2026-12-08T11:00:00.000Z'),
      item(15, COURSES.id, 'Café', true, '2026-12-08T10:30:00.000Z'),
    ],
  );
}

/** Opens the lists page, then the list: its screen is pushed, so back returns to the lists. */
async function openViaLists(): Promise<ReturnType<typeof serve>> {
  let requests!: ReturnType<typeof serve>;
  listsServer((handler) => {
    requests = serve(fetchMock, BASE, handler);
  }, initialState());
  await renderRouter('./src/app', { initialUrl: '/lists' });
  await screen.findByTestId('lists-content');
  await fireEvent.press(screen.getByRole('button', { name: /^Courses,/ }));
  await screen.findByTestId('list-content');
  return requests;
}

/** Opens the list's screen on this fake server; the requests it received come back. */
async function openScreen(
  state: ListsState = initialState(),
  override?: Parameters<typeof listsServer>[2],
  awaitContent = 'list-content',
): Promise<ReturnType<typeof serve>> {
  let requests!: ReturnType<typeof serve>;
  listsServer(
    (handler) => {
      requests = serve(fetchMock, BASE, handler);
    },
    state,
    override,
  );
  await renderRouter('./src/app', { initialUrl: `/lists/${COURSES.id}` });
  await screen.findByTestId(awaitContent);
  return requests;
}

function checkbox(name: string) {
  return screen.getByRole('checkbox', { name });
}

function toDoRow(n: number) {
  return screen.getByTestId(`list-item-${itemId(n)}`);
}

/** The testID of a row, by its fixture number: the rows carry the item's id, not its text. */
function rowId(n: number): string {
  return `list-item-${itemId(n)}`;
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** The rendered host node carrying this testID. */
function hostNode(testId: string): HostNode {
  const pending: unknown[] = [screen.toJSON()];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
      continue;
    }
    if (node === null || typeof node !== 'object') continue;
    const host = node as HostNode;
    if (host.props['testID'] === testId) return host;
    pending.push(...(host.children ?? []));
  }
  throw new Error(`Aucun élément ${testId} dans l’arbre rendu`);
}

/** The native header configurations still in the rendered tree, with their visibility. */
function nativeHeaders(): { title: unknown; hidden: unknown }[] {
  const pending: unknown[] = [screen.toJSON()];
  const headers: { title: unknown; hidden: unknown }[] = [];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
      continue;
    }
    if (node === null || typeof node !== 'object') continue;
    const host = node as { type: string; props: Record<string, unknown>; children?: unknown[] };
    if (host.type === 'RNSScreenStackHeaderConfig') {
      headers.push({ title: host.props['title'], hidden: host.props['hidden'] });
    }
    pending.push(...(host.children ?? []));
  }
  return headers;
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function toggle(name: string): Promise<void> {
  await fireEvent.press(checkbox(name));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function calls(requests: ReturnType<typeof serve>, method: string, path: RegExp): number {
  return requests.filter((r) => r.method === method && path.test(r.path)).length;
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
  // Les appels enregistrés ne passent pas d'un test à l'autre : un test ne doit pas réussir
  // parce que le précédent a déjà annoncé la même chose.
  jest.clearAllMocks();
});

describe('écran d’une liste', () => {
  it('porte le nom de la liste dans son en-tête', async () => {
    await openScreen();

    expect(screen.getByTestId('list-title')).toHaveTextContent('Courses');
  });

  it('relit la liste quand une réponse de Murphy finit, sans attendre le focus (#277)', async () => {
    const requests = await openScreen();
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));

    // La réponse a pu toucher la liste ouverte : l'écran la relit de lui-même.
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });
  });

  it('garde la liste affichée quand cette relecture de fond échoue (#277)', async () => {
    let failing = false;
    const requests = await openScreen(initialState(), (request) =>
      failing && request.method === 'GET' && request.path === `/lists/${COURSES.id}`
        ? json({ error: 'internal', message: 'Panne.' }, 500)
        : undefined,
    );
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));
    failing = true;

    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });

    // Une réponse qui ne touchait peut-être pas à cette liste ne la remplace pas par une erreur.
    expect(checkbox('Lait')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  it('une relecture de fond partie avant un cochage ne le défait pas (#277)', async () => {
    let release: ((response: Response) => void) | null = null;
    let holding = false;
    const requests = await openScreen(initialState(), (request) => {
      if (!holding || request.method !== 'GET' || request.path !== `/lists/${COURSES.id}`) {
        return undefined;
      }
      holding = false;
      return new Promise<Response>((resolve) => {
        release = resolve;
      });
    });
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));
    holding = true;
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });

    await toggle('Lait');
    await waitFor(() => {
      expect(calls(requests, 'PATCH', /checked$/)).toBe(1);
    });
    // La photo prise avant le cochage arrive après : Lait y est encore à faire.
    await act(async () => {
      release?.(json({ list: COURSES, items: initialState().items }));
      await Promise.resolve();
    });

    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    // La relecture ignorée repart une fois le cochage fini : ce que Murphy a changé arrive quand
    // même (#342).
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 2);
    });
    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
  });

  it('une relecture de fond partie pendant un cochage ne le défait pas, et repart ensuite (#342)', async () => {
    const state = initialState();
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    let releaseCheck: (() => void) | null = null;
    let releaseRead: ((response: Response) => void) | null = null;
    let holdingRead = false;
    const requests = await openScreen(state, (request) => {
      if (request.method === 'PATCH' && request.path.endsWith('/checked')) {
        return new Promise<Response>((resolve) => {
          releaseCheck = () => {
            const lait = item(10, COURSES.id, 'Lait');
            const checked = { ...lait, checked: true, checkedAt: '2026-12-08T12:00:00.000Z' };
            state.items = state.items.map((i) => (i.id === checked.id ? checked : i));
            resolve(json(checked));
          };
        });
      }
      if (holdingRead && request.method === 'GET' && request.path === `/lists/${COURSES.id}`) {
        holdingRead = false;
        return new Promise<Response>((resolve) => {
          releaseRead = resolve;
        });
      }
      return undefined;
    });
    const reads = () => calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));
    const readsBefore = reads();

    await toggle('Lait');
    await waitFor(() => {
      expect(calls(requests, 'PATCH', /checked$/)).toBe(1);
    });
    // La relecture part alors que le cochage est en route : sa réponse peut le précéder.
    holdingRead = true;
    await act(async () => {
      notifyListsChanged();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(reads()).toBe(readsBefore + 1);
    });
    await act(async () => {
      releaseCheck?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith('Lait coché');
    });
    // Elle arrive après la fin du cochage, avec Lait encore à faire.
    await act(async () => {
      releaseRead?.(json({ list: COURSES, items: initialState().items }));
      await Promise.resolve();
    });

    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    await waitFor(() => {
      expect(reads()).toBe(readsBefore + 2);
    });
    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
  });

  it('montre « Chargement… » pendant la lecture', async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => null));
    await renderRouter('./src/app', { initialUrl: `/lists/${COURSES.id}` });

    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
  });

  it('montre les à faire dans l’ordre, puis les cochés du plus récent au plus ancien', async () => {
    await openScreen();

    const rows = screen.getAllByTestId(/^list-item-/);
    expect(rows.map((row) => row.props['accessibilityLabel'] as string)).toEqual([
      'Lait',
      '6 œufs',
      'Pain complet',
      'Lessive',
      'Tomates',
      'Café',
    ]);
  });

  it('dit l’échec de la lecture', async () => {
    await openScreen(initialState(), () => new Response(null, { status: 500 }), 'list-failed');

    expect(
      screen.getByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
  });

  it('ajoute un élément à la fin des à faire, et vide le champ', async () => {
    const requests = await openScreen();

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: 'Sucre' })).toBeOnTheScreen();
    });
    expect(screen.getByTestId('list-add-field').props['value']).toBe('');
    expect(
      requests.filter((r) => r.method === 'POST' && r.path === `/lists/${COURSES.id}/items`),
    ).toHaveLength(1);
  });

  it('vide aussi le champ quand le clavier a laissé une espace finale (sonde P6)', async () => {
    await openScreen();

    // La suggestion du clavier Android ajoute une espace après le mot : « Sucre » saisi ainsi
    // doit partir du champ quand même, sans quoi un second appui créerait un doublon.
    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre ');
    await press('Ajouter');

    await screen.findByRole('checkbox', { name: 'Sucre' });
    expect(screen.getByTestId('list-add-field').props['value']).toBe('');
  });

  it('un champ vide n’envoie rien', async () => {
    const requests = await openScreen();

    await press('Ajouter');

    // La lecture seule, hors celles du bilan de la semaine (#336), du briefing (#385), des mails
    // importants (#443) et de la voix (#413) au démarrage.
    expect(
      requests.filter(
        (request) =>
          !request.path.startsWith('/training/') &&
          request.path !== '/briefing/settings' &&
          request.path !== '/meals/settings' &&
          request.path !== '/google/status' &&
          request.path !== '/voice',
      ),
    ).toHaveLength(1);
  });

  it('montre tout de suite un élément ajouté, « en cours d’envoi », puis l’élément enregistré (#538)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openScreen(initialState(), (request) =>
      request.method === 'POST'
        ? gate.then(() => json({ items: [item(99, COURSES.id, 'Sucre')] }, 201))
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');

    // Avant la réponse : le champ est vidé, l'élément est là, marqué en cours d'envoi, sans case.
    expect(screen.getByTestId('list-add-field').props['value']).toBe('');
    const sending = screen.getByLabelText('Sucre, en cours d’envoi');
    expect(within(sending).getByText('Envoi…')).toBeOnTheScreen();
    expect(screen.queryByRole('checkbox', { name: 'Sucre' })).toBeNull();

    await act(async () => {
      release();
      await gate;
    });

    expect(await screen.findByTestId(rowId(99))).toBeOnTheScreen();
    expect(screen.queryByLabelText('Sucre, en cours d’envoi')).toBeNull();
  });

  it('enchaîne deux ajouts sans attendre la réponse du premier (#538)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = await openScreen(initialState(), (request) => {
      if (request.method !== 'POST') return undefined;
      const [text] = (request.body as { items: string[] }).items;
      return gate.then(() =>
        json({ items: [item(text === 'Sucre' ? 98 : 99, COURSES.id, text ?? '')] }, 201),
      );
    });

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Farine');
    await press('Ajouter');

    expect(screen.getByLabelText('Sucre, en cours d’envoi')).toBeOnTheScreen();
    expect(screen.getByLabelText('Farine, en cours d’envoi')).toBeOnTheScreen();
    expect(calls(requests, 'POST', /\/items$/)).toBe(2);
    await act(async () => {
      release();
      await gate;
    });

    await screen.findByTestId(rowId(99));
    expect(screen.getByTestId(rowId(98))).toBeOnTheScreen();
  });

  it('un ajout refusé reste à l’écran, marqué « Pas ajouté », avec le message du serveur (#538)', async () => {
    await openScreen(initialState(), (request) =>
      request.method === 'POST' && request.path.endsWith('/items')
        ? json(
            {
              error: {
                code: 'conflict',
                message: 'Cette liste est pleine (300 éléments) : supprime d’abord des éléments.',
              },
            },
            409,
          )
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');

    expect(await screen.findByTestId('list-error')).toHaveTextContent(
      'Cette liste est pleine (300 éléments) : supprime d’abord des éléments.',
    );
    const refused = screen.getByRole('button', { name: 'Sucre, pas ajouté' });
    expect(within(refused).getByText('Pas ajouté · toucher pour réessayer')).toBeOnTheScreen();
    expect(screen.queryByRole('checkbox', { name: 'Sucre' })).toBeNull();
  });

  it('deux appuis rapides sur un ajout refusé ne le renvoient qu’une fois (#538)', async () => {
    let fail = true;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = await openScreen(initialState(), (request) => {
      if (request.method !== 'POST' || !request.path.endsWith('/items')) return undefined;
      if (fail) return json({ error: { code: 'conflict', message: 'Pleine.' } }, 409);
      return gate.then(() => json({ items: [item(99, COURSES.id, 'Sucre')] }, 201));
    });

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    const refused = await screen.findByRole('button', { name: 'Sucre, pas ajouté' });
    fail = false;
    // Les deux appuis tombent avant que l'écran ne se redessine.
    await act(async () => {
      void fireEvent.press(refused);
      void fireEvent.press(refused);
      await Promise.resolve();
    });
    await act(async () => {
      release();
      await gate;
    });

    await screen.findByTestId(rowId(99));
    expect(calls(requests, 'POST', /\/items$/)).toBe(2);
  });

  it('un ajout qu’une relecture a déjà ramené pendant l’envoi n’apparaît qu’une fois (#538)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = initialState();
    const sucre = item(99, COURSES.id, 'Sucre');
    await openScreen(state, (request) => {
      if (request.method === 'POST' && request.path.endsWith('/items')) {
        // Enregistré sur le serveur aussitôt, la réponse traîne.
        state.items.push(sucre);
        return gate.then(() => json({ items: [sucre] }, 201));
      }
      // « Lait » a disparu ailleurs : son cochage relit la liste au premier plan.
      return request.method === 'PATCH' && request.path.includes(itemId(10))
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined;
    });

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await toggle('Lait');
    await screen.findByTestId(rowId(99));
    await act(async () => {
      release();
      await gate;
    });

    await waitFor(() => {
      expect(screen.queryByLabelText('Sucre, en cours d’envoi')).toBeNull();
    });
    expect(screen.getAllByTestId(rowId(99))).toHaveLength(1);
  });

  it('un ajout réussi pendant une relecture échouée revient une fois à la relecture suivante (#538)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let readFails = false;
    const state = initialState();
    const sucre = item(99, COURSES.id, 'Sucre');
    await openScreen(state, (request) => {
      if (request.method === 'POST' && request.path.endsWith('/items')) {
        state.items.push(sucre);
        return gate.then(() => json({ items: [sucre] }, 201));
      }
      if (readFails && request.method === 'GET' && request.path === `/lists/${COURSES.id}`) {
        return new Response(null, { status: 500 });
      }
      return request.method === 'PATCH' && request.path.includes(itemId(10))
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined;
    });

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    readFails = true;
    await toggle('Lait');
    await screen.findByTestId('list-failed');
    await act(async () => {
      release();
      await gate;
    });

    readFails = false;
    await press('Réessayer');

    await screen.findByTestId(rowId(99));
    expect(screen.getAllByTestId(rowId(99))).toHaveLength(1);
    expect(screen.queryByLabelText(/^Sucre, /)).toBeNull();
  });

  it('« Retirer » efface un ajout refusé, sans requête (#538)', async () => {
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'POST' && request.path.endsWith('/items')
        ? json({ error: { code: 'conflict', message: 'Pleine.' } }, 409)
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await screen.findByRole('button', { name: 'Sucre, pas ajouté' });
    await press('Retirer Sucre');

    expect(screen.queryByRole('button', { name: 'Sucre, pas ajouté' })).toBeNull();
    expect(calls(requests, 'POST', /\/items$/)).toBe(1);
  });

  it('un ajout dont la liste a disparu s’efface, et la liste est relue (#538)', async () => {
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'POST' && request.path.endsWith('/items')
        ? json({ error: { code: 'not_found', message: 'Liste introuvable.' } }, 404)
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');

    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`^/lists/${COURSES.id}$`))).toBe(2);
    });
    expect(screen.queryByLabelText(/^Sucre, /)).toBeNull();
    expect(screen.queryByTestId('list-error')).toBeNull();
  });

  it('cocher fait descendre l’élément parmi les cochés, barré, et l’annonce', async () => {
    const requests = await openScreen();
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);

    await toggle('Lait');

    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    });
    // Premier parmi les cochés, juste après les à faire.
    const rows = screen.getAllByTestId(/^list-item-/);
    expect(rows[3]?.props['accessibilityLabel']).toBe('Lait');
    // Le texte barré, comme dans la maquette.
    expect(flatStyle(screen.getByText('Lait'))).toMatchObject({
      textDecorationLine: 'line-through',
    });
    // L'état est dit au lecteur d'écran, comme pour les autres changements.
    expect(announce).toHaveBeenCalledWith('Lait coché');
    expect(calls(requests, 'PATCH', new RegExp(`/lists/${COURSES.id}/items/[^/]+/checked$`))).toBe(
      1,
    );
  });

  it('un cochage refusé remet l’élément à sa place, avec le message', async () => {
    await openScreen(initialState(), (request) =>
      request.method === 'PATCH' && request.path.endsWith('/checked')
        ? new Response(null, { status: 500 })
        : undefined,
    );

    await toggle('Lait');

    await screen.findByTestId('list-error');
    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: false });
    const rows = screen.getAllByTestId(/^list-item-/);
    expect(rows[0]?.props['accessibilityLabel']).toBe('Lait');
  });

  it('décocher remet l’élément à la fin des à faire', async () => {
    const requests = await openScreen();

    await toggle('Café');

    await waitFor(() => {
      expect(checkbox('Café').props['accessibilityState']).toMatchObject({ checked: false });
    });
    // À la fin des à faire, avant les cochés restants.
    const rows = screen.getAllByTestId(/^list-item-/);
    expect(rows[4]?.props['accessibilityLabel']).toBe('Café');
    expect(calls(requests, 'PATCH', /\/checked$/)).toBe(1);
  });

  it('montre « Cochés (N) » et « Vider les cochés » seulement quand il y en a', async () => {
    await openScreen();

    expect(screen.getByText('Cochés (2)')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Vider les cochés' })).toBeOnTheScreen();
  });

  it('vide les cochés', async () => {
    const requests = await openScreen();

    await press('Vider les cochés');

    await waitFor(() => {
      expect(screen.queryByTestId(rowId(15))).toBeNull();
    });
    expect(screen.queryByTestId(rowId(14))).toBeNull();
    expect(screen.queryByText('Cochés (2)')).toBeNull();
    expect(
      requests.filter((r) => r.method === 'DELETE' && r.path === `/lists/${COURSES.id}/checked`),
    ).toHaveLength(1);
  });

  it('un vidage refusé garde les cochés, avec le message', async () => {
    await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.endsWith('/checked')
        ? new Response(null, { status: 500 })
        : undefined,
    );

    await press('Vider les cochés');

    await screen.findByTestId('list-error');
    expect(screen.getByTestId(rowId(15))).toBeOnTheScreen();
  });

  it('l’appui long sur un élément ouvre « Modifier » et « Supprimer »', async () => {
    await openScreen();

    await fireEvent(toDoRow(10), 'longPress');

    expect(screen.getByTestId('list-item-panel')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Modifier' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Supprimer' })).toBeOnTheScreen();
  });

  it('les actions d’accessibilité tiennent lieu d’appui long', async () => {
    await openScreen();

    await fireEvent(toDoRow(10), 'accessibilityAction', {
      nativeEvent: { actionName: 'modify' },
    });

    expect(screen.getByTestId('list-item-panel')).toBeOnTheScreen();
  });

  it('« Modifier » change le texte de l’élément', async () => {
    const requests = await openScreen();
    await fireEvent(toDoRow(10), 'longPress');
    await press('Modifier');

    await fireEvent.changeText(screen.getByTestId('list-item-text'), 'Lait demi-écrémé');
    await press('Enregistrer');

    await waitFor(() => {
      expect(screen.getByTestId(rowId(10))).toBeOnTheScreen();
    });
    expect(
      requests.filter(
        (r) =>
          r.method === 'PATCH' && /\/items\/[^/]+$/.test(r.path) && !r.path.endsWith('/checked'),
      ),
    ).toHaveLength(1);
  });

  it('« Supprimer » retire l’élément', async () => {
    const requests = await openScreen();
    await fireEvent(toDoRow(10), 'longPress');

    await press('Supprimer');

    await waitFor(() => {
      expect(screen.queryByTestId(rowId(10))).toBeNull();
    });
    expect(
      requests.filter((r) => r.method === 'DELETE' && /\/items\/[^/]+$/.test(r.path)),
    ).toHaveLength(1);
  });

  it('une suppression refusée garde l’élément, avec le message', async () => {
    await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.includes('/items/')
        ? new Response(null, { status: 500 })
        : undefined,
    );
    await fireEvent(toDoRow(10), 'longPress');

    await press('Supprimer');

    // Le message est dit dans le panneau, l'élément reste dans la liste.
    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(screen.getByTestId(rowId(10))).toBeOnTheScreen();
  });

  it('supprimer un élément déjà disparu ferme le panneau et relit la liste (sonde P7)', async () => {
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.includes(itemId(10))
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined,
    );
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));
    await fireEvent(toDoRow(10), 'longPress');
    await screen.findByTestId('list-item-panel');

    await press('Supprimer');

    // Déjà supprimé ailleurs : autant considérer la suppression faite. Le panneau se ferme,
    // la liste est relue, et aucun message d'échec ne s'affiche.
    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });
    expect(screen.queryByTestId('list-error')).toBeNull();
  });

  it('supprimer un élément déjà disparu est annoncé comme une suppression', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.includes(itemId(10))
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined,
    );
    await fireEvent(toDoRow(10), 'longPress');

    await press('Supprimer');

    // Comme une suppression réussie : la suppression est dite au lecteur d'écran, même si le
    // serveur répond que l'élément était déjà parti.
    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith('Supprimé : Lait');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });
    expect(screen.queryByTestId('list-error')).toBeNull();
  });

  it('modifier un élément disparu ferme le panneau, relit la liste et affiche le message', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'PATCH' &&
      /\/items\/[^/]+$/.test(request.path) &&
      !request.path.endsWith('/checked')
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined,
    );
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));
    await fireEvent(toDoRow(10), 'longPress');
    await press('Modifier');

    await fireEvent.changeText(screen.getByTestId('list-item-text'), 'Lait demi-écrémé');
    await press('Enregistrer');

    // Le panneau se ferme, la liste est relue, et l'écran dit ce qui s'est passé.
    await waitFor(() => {
      expect(screen.queryByTestId('list-item-panel')).toBeNull();
    });
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });
    expect(await screen.findByTestId('list-error')).toHaveTextContent('Élément introuvable.');
    // Le message est déjà dans la zone live de l'écran, qui l'annonce : pas de seconde voix.
    expect(announce).not.toHaveBeenCalledWith('Élément introuvable.');
  });

  it('une relecture périmée ne recouvre pas la plus récente', async () => {
    let releaseStale!: () => void;
    const stale = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    let releaseFresh!: () => void;
    const fresh = new Promise<void>((resolve) => {
      releaseFresh = resolve;
    });
    let reads = 0;
    await openScreen(initialState(), (request) => {
      if (
        request.method === 'PATCH' &&
        request.path.includes(itemId(10)) &&
        request.path.endsWith('/checked')
      ) {
        return json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404);
      }
      if (request.method === 'GET' && request.path === `/lists/${COURSES.id}`) {
        reads += 1;
        // La première relecture répond avec « Lait » encore là (elle a commencé plus tôt) ;
        // la seconde, plus récente, répond sans lui.
        if (reads === 2) {
          return stale.then(() => json({ list: COURSES, items: [...initialState().items] }));
        }
        if (reads === 3) {
          return fresh.then(() =>
            json({
              list: COURSES,
              items: initialState().items.filter((i) => i.id !== itemId(10)),
            }),
          );
        }
        return undefined;
      }
      return undefined;
    });

    await toggle('Lait');
    await toggle('Lait');

    // La relecture la plus récente arrive : « Lait » n'y est plus.
    await act(async () => {
      releaseFresh();
      await fresh;
    });
    await waitFor(() => {
      expect(screen.queryByRole('checkbox', { name: 'Lait' })).toBeNull();
    });
    // La première relecture, périmée, arrive après : elle ne doit rien réécrire.
    await act(async () => {
      releaseStale();
      await stale;
    });
    expect(screen.queryByRole('checkbox', { name: 'Lait' })).toBeNull();
  });

  it('n’offre pas de menu sur « À faire », la liste fixe, mais en garde l’ajout et les cases (#457)', async () => {
    const todo = list(2, 'À faire', '2026-12-08T10:00:00.000Z', true);
    listsServer(
      (handler) => {
        serve(fetchMock, BASE, handler);
      },
      stateOf([COURSES, todo], [item(20, todo.id, 'Appeler le plombier')]),
    );
    await renderRouter('./src/app', { initialUrl: `/lists/${todo.id}` });
    await screen.findByTestId('list-content');

    expect(screen.getByTestId('list-title')).toHaveTextContent('À faire');
    expect(screen.queryByRole('button', { name: 'Menu de la liste' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toBeOnTheScreen();
    expect(checkbox('Appeler le plombier')).toBeOnTheScreen();
  });

  it('le menu de la liste ouvre « Renommer » et « Supprimer »', async () => {
    await openScreen();

    await press('Menu de la liste');

    expect(screen.getByTestId('list-menu-panel')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Renommer' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Supprimer' })).toBeOnTheScreen();
  });

  it('« Renommer » change le nom, dans l’en-tête aussi', async () => {
    const requests = await openScreen();
    await press('Menu de la liste');
    await press('Renommer');

    await fireEvent.changeText(screen.getByTestId('list-menu-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Renommer' }));

    await waitFor(() => {
      expect(screen.getByTestId('list-title')).toHaveTextContent('Épicerie');
    });
    expect(
      requests.filter((r) => r.method === 'PATCH' && r.path === `/lists/${COURSES.id}`),
    ).toHaveLength(1);
  });

  it('un renommage refusé laisse le panneau ouvert, avec le message du serveur', async () => {
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'PATCH' && request.path === `/lists/${COURSES.id}`
        ? json({ error: { code: 'conflict', message: 'Une liste porte déjà ce nom.' } }, 409)
        : undefined,
    );
    await press('Menu de la liste');
    await press('Renommer');

    await fireEvent.changeText(screen.getByTestId('list-menu-name'), 'Épicerie');
    await fireEvent.press(screen.getByRole('button', { name: 'Renommer' }));

    expect(await screen.findByText('Une liste porte déjà ce nom.')).toBeOnTheScreen();
    expect(screen.getByTestId('list-title')).toHaveTextContent('Courses');
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
  });

  it('« Supprimer » demande une confirmation, puis revient aux listes', async () => {
    const requests = await openViaLists();
    await press('Menu de la liste');

    await press('Supprimer');
    expect(await screen.findByText(/Cette liste et ses éléments seront effacés/)).toBeOnTheScreen();
    expect(
      requests.filter((r) => r.method === 'DELETE' && r.path === `/lists/${COURSES.id}`),
    ).toHaveLength(0);

    await fireEvent.press(screen.getByRole('button', { name: 'Supprimer' }));

    await waitFor(() => {
      expect(screen).toHavePathname('/lists');
    });
    expect(
      requests.filter((r) => r.method === 'DELETE' && r.path === `/lists/${COURSES.id}`),
    ).toHaveLength(1);
  });

  it('relit la liste au retour sur l’écran', async () => {
    const requests = await openViaLists();
    const readsOnOpen = requests.filter(
      (r) => r.method === 'GET' && r.path === `/lists/${COURSES.id}`,
    ).length;

    await fireEvent.press(screen.getByLabelText('Retour aux listes'));
    expect(screen).toHavePathname('/lists');
    await screen.findByTestId('lists-content');
    await fireEvent.press(screen.getByRole('button', { name: /^Courses,/ }));
    await screen.findByTestId('list-content');

    expect(
      requests.filter((r) => r.method === 'GET' && r.path === `/lists/${COURSES.id}`).length,
    ).toBe(readsOnOpen + 1);
  });

  it('annonce l’état coché à l’écran, avec une case à cocher', async () => {
    await openScreen();

    const box = checkbox('Lait');
    expect(box.props['accessibilityRole']).toBe('checkbox');
    expect(box.props['accessibilityState']).toMatchObject({ checked: false });
    expect(checkbox('Tomates').props['accessibilityState']).toMatchObject({ checked: true });
  });

  it('laisse la place à la barre d’état sur l’en-tête, et à la barre de gestes sous le défilement', async () => {
    await openScreen();

    // L'en-tête descend sous la barre d'état, comme celui de la discussion.
    expect(screen.getByTestId('list-header')).toHaveStyle({ paddingTop: INSETS.top + spacing[2] });
    // Le bas du défilement ne colle pas à la barre de gestes.
    const content = StyleSheet.flatten(
      screen.getByTestId('list-content').props['contentContainerStyle'] as StyleProp<ViewStyle>,
    );
    expect(content).toMatchObject({ paddingBottom: INSETS.bottom });
  });

  it('toucher un ajout refusé le renvoie ; réussi, il efface le message (sonde P1, #538)', async () => {
    let fail = true;
    await openScreen(initialState(), (request) =>
      fail && request.method === 'POST' && request.path.endsWith('/items')
        ? json({ error: { code: 'conflict', message: 'Pleine.' } }, 409)
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await screen.findByTestId('list-error');

    fail = false;
    await press('Sucre, pas ajouté');

    await screen.findByRole('checkbox', { name: 'Sucre' });
    expect(screen.queryByTestId('list-error')).toBeNull();
  });

  it('deux appuis rapides sur « Ajouter » envoient un seul ajout (sonde P2)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'POST' && first
        ? ((first = false), gate.then(() => json({ items: [item(99, COURSES.id, 'Sucre')] }, 201)))
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await press('Ajouter');
    await act(async () => {
      release();
      await gate;
    });

    expect(calls(requests, 'POST', /\/items$/)).toBe(1);
  });

  it('un échec lent sur un élément n’annule pas le cochage réussi d’un autre (sonde P3)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openScreen(initialState(), (request) =>
      request.method === 'PATCH' &&
      request.path.includes('/items/') &&
      request.path.endsWith('/checked') &&
      (request.body as { checked: boolean }).checked &&
      request.path.includes(itemId(10))
        ? gate.then(() => new Response(null, { status: 500 }))
        : undefined,
    );

    // « Lait » reste en attente ; « Lessive », elle, réussit pendant ce temps.
    await toggle('Lait');
    await toggle('Lessive');
    await waitFor(() => {
      expect(checkbox('Lessive').props['accessibilityState']).toMatchObject({ checked: true });
    });

    await act(async () => {
      release();
      await gate;
    });

    // L'échec de « Lait » est dit, mais « Lessive » reste cochée.
    await screen.findByTestId('list-error');
    expect(checkbox('Lessive').props['accessibilityState']).toMatchObject({ checked: true });
  });

  it('le texte tapé pendant un ajout en cours n’est pas effacé (sonde P4)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openScreen(initialState(), (request) =>
      request.method === 'POST'
        ? gate.then(() => json({ items: [item(99, COURSES.id, 'Sucre')] }, 201))
        : undefined,
    );

    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Farine');
    await act(async () => {
      release();
      await gate;
    });

    await screen.findByTestId(rowId(99));
    expect(screen.getByTestId('list-add-field').props['value']).toBe('Farine');
  });

  it('un échec de cochage n’annule pas un ajout réussi entre-temps (sonde P5)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openScreen(initialState(), (request) =>
      request.method === 'PATCH' ? gate.then(() => new Response(null, { status: 500 })) : undefined,
    );

    await toggle('Lait');
    await fireEvent.changeText(screen.getByTestId('list-add-field'), 'Sucre');
    await press('Ajouter');
    await screen.findByRole('checkbox', { name: 'Sucre' });

    await act(async () => {
      release();
      await gate;
    });

    await screen.findByTestId('list-error');
    expect(screen.getByRole('checkbox', { name: 'Sucre' })).toBeOnTheScreen();
  });

  it('un second appui sur un élément en attente n’envoie rien de plus', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'PATCH' && request.path.endsWith('/checked')
        ? gate.then(() => new Response(null, { status: 500 }))
        : undefined,
    );

    await toggle('Lait');
    await toggle('Lait');
    await act(async () => {
      release();
      await gate;
    });

    expect(calls(requests, 'PATCH', /\/checked$/)).toBe(1);
  });

  it('garde le clavier ouvert après un ajout, pour enchaîner les éléments (#518)', async () => {
    await openScreen();

    expect(screen.getByTestId('list-add-field').props['submitBehavior']).toBe('submit');
  });

  it('un second appui pendant l’envoi n’est pas perdu : il part à la fin du premier (#518)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const requests = await openScreen(initialState(), (request) => {
      if (request.method !== 'PATCH' || !request.path.endsWith('/checked') || !first) return;
      first = false;
      return gate.then(() => json(item(10, COURSES.id, 'Lait', true, '2026-12-24T10:00:00.000Z')));
    });

    // Coché par erreur, puis décoché aussitôt, la première requête encore en route.
    await toggle('Lait');
    await toggle('Lait');
    expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: false });
    await act(async () => {
      release();
      await gate;
    });

    await waitFor(() => {
      expect(calls(requests, 'PATCH', /\/checked$/)).toBe(2);
    });
    const sent = requests
      .filter((r) => r.method === 'PATCH' && r.path.endsWith('/checked'))
      .map((r) => (r.body as { checked: boolean }).checked);
    expect(sent).toEqual([true, false]);
    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: false });
    });
  });

  it('trois appuis rapides qui reviennent au premier état n’envoient qu’une requête (#518)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const requests = await openScreen(initialState(), (request) => {
      if (request.method !== 'PATCH' || !request.path.endsWith('/checked') || !first) return;
      first = false;
      return gate.then(() => json(item(10, COURSES.id, 'Lait', true, '2026-12-24T10:00:00.000Z')));
    });

    await toggle('Lait');
    await toggle('Lait');
    await toggle('Lait');
    await act(async () => {
      release();
      await gate;
    });

    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    });
    expect(calls(requests, 'PATCH', /\/checked$/)).toBe(1);
  });

  it('« Vider les cochés » les retire aussitôt, sans attendre le serveur, et une fois (#518)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.endsWith('/checked')
        ? gate.then(() => new Response(null, { status: 204 }))
        : undefined,
    );

    await press('Vider les cochés');

    expect(screen.queryByTestId(rowId(14))).toBeNull();
    expect(screen.queryByTestId(rowId(15))).toBeNull();
    expect(screen.queryByRole('button', { name: 'Vider les cochés' })).toBeNull();
    await act(async () => {
      release();
      await gate;
    });
    expect(calls(requests, 'DELETE', /\/checked$/)).toBe(1);
  });

  it('un vidage réussi retire les cochés qu’une relecture a remis pendant l’envoi (#518)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests = await openScreen(initialState(), (request) => {
      if (request.method === 'DELETE' && request.path.endsWith('/checked')) {
        return gate.then(() => new Response(null, { status: 204 }));
      }
      if (request.method === 'PATCH' && request.path.includes(itemId(10))) {
        return json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404);
      }
      return undefined;
    });
    const reads = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));

    await press('Vider les cochés');
    // Un élément disparu fait relire la liste, qui remet les cochés pas encore vidés.
    await toggle('Lait');
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(reads + 1);
    });
    await screen.findByTestId(rowId(14));
    await act(async () => {
      release();
      await gate;
    });

    await waitFor(() => {
      expect(screen.queryByTestId(rowId(14))).toBeNull();
    });
    expect(screen.queryByTestId(rowId(15))).toBeNull();
  });

  it('un premier envoi refusé n’efface pas le dernier appui retenu : il part une fois (#518)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const requests = await openScreen(initialState(), (request) => {
      if (request.method !== 'PATCH' || !request.path.endsWith('/checked') || !first) return;
      first = false;
      return gate.then(() => new Response(null, { status: 500 }));
    });

    // Cocher, décocher, recocher : la dernière intention est « coché ».
    await toggle('Lait');
    await toggle('Lait');
    await toggle('Lait');
    await act(async () => {
      release();
      await gate;
    });

    await waitFor(() => {
      expect(calls(requests, 'PATCH', /\/checked$/)).toBe(2);
    });
    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    });
    expect(calls(requests, 'PATCH', /\/checked$/)).toBe(2);
  });

  it('un vidage refusé remet les cochés à leur place, avec le message (#518)', async () => {
    await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.endsWith('/checked')
        ? new Response(null, { status: 500 })
        : undefined,
    );

    await press('Vider les cochés');

    await screen.findByTestId('list-error');
    expect(screen.getByText('Cochés (2)')).toBeOnTheScreen();
    const checkedRows = screen
      .getAllByRole('checkbox')
      .filter((box) => (box.props['accessibilityState'] as { checked?: boolean }).checked)
      .map((box) => box.props['accessibilityLabel'] as string);
    expect(checkedRows).toEqual(['Tomates', 'Café']);
  });

  it('n’a pas d’en-tête natif qui porterait « Liste »', async () => {
    await openScreen();

    // Le titre porte par l'écran : la pile native ne dessine rien au-dessus. La configuration
    // morte de la route reste dans l'arbre, mais cachée — `hidden` ne vaut faux que quand un
    // bandeau natif s'affiche vraiment (avec le titre de la route, « lists/[id] »).
    expect(nativeHeaders().every((header) => header.hidden === true)).toBe(true);
  });

  it('montre le titre en 20 gras, comme dans la maquette', async () => {
    await openScreen();

    expect(flatStyle(screen.getByTestId('list-title'))).toMatchObject({
      fontSize: 20,
      fontFamily: fontFamily.bold,
    });
  });

  it('peint la case cochée à l’accent, avec une coche foncée', async () => {
    await openScreen();

    await toggle('Lait');
    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    });

    const box = screen.getByTestId(`list-box-${itemId(10)}`);
    expect(box).toHaveStyle({ backgroundColor: colors.accent });
    const check = screen.getByTestId(`list-box-check-${itemId(10)}`, {
      includeHiddenElements: true,
    });
    expect(check).toHaveProp('stroke', colors.onPrimaryButton);
  });

  it('met le « + » d’ajout à gauche du champ, comme dans la maquette', async () => {
    await openScreen();

    const children = (hostNode('list-add').children ?? []).filter(
      (child): child is HostNode => typeof child === 'object',
    );
    expect(children[0]?.props['accessibilityLabel']).toBe('Ajouter');
    expect(within(screen.getByTestId('list-add')).getByTestId('list-add-field')).toBeOnTheScreen();
    // Le « + » est peint à l'accent, comme celui de « Nouvelle liste ».
    expect(screen.getByTestId('list-add-icon', { includeHiddenElements: true })).toHaveProp(
      'stroke',
      colors.accent,
    );
  });

  it('dessine le « + » et le champ dans le même cadre, comme dans la maquette', async () => {
    await openScreen();

    // La bordure entoure l'ensemble (le « + » dedans), pas le champ seul.
    expect(flatStyle(screen.getByTestId('list-add'))).toMatchObject({
      borderWidth: 1,
      borderColor: colors.borderStrong,
      borderRadius: radii.control,
    });
    expect(flatStyle(screen.getByTestId('list-add-field')).borderWidth).toBeUndefined();
  });

  it('borne le champ d’ajout à la longueur d’un élément', async () => {
    await openScreen();

    expect(screen.getByTestId('list-add-field')).toHaveProp('maxLength', MAX_LIST_ITEM_LENGTH);
  });

  it('dit « Liste introuvable » pour un identifiant qui n’en est pas un, sans requête', async () => {
    let requests!: ReturnType<typeof serve>;
    listsServer((handler) => {
      requests = serve(fetchMock, BASE, handler);
    }, initialState());
    await renderRouter('./src/app', { initialUrl: '/lists/pas-un-identifiant' });

    expect(await screen.findByTestId('list-failed')).toBeOnTheScreen();
    // Aucune requête de la liste ; le démarrage lit seulement le bilan de la semaine (#336), les
    // réglages du briefing (#385), l'interrupteur des mails importants (#443) et l'état de la voix
    // (#413).
    expect(
      requests.filter(
        (request) =>
          !request.path.startsWith('/training/') &&
          request.path !== '/briefing/settings' &&
          request.path !== '/meals/settings' &&
          request.path !== '/google/status' &&
          request.path !== '/voice',
      ),
    ).toHaveLength(0);
  });

  it('un cochage d’élément disparu relit la liste et l’annonce', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    const requests = await openScreen(initialState(), (request) =>
      request.method === 'PATCH' &&
      request.path.includes(itemId(10)) &&
      request.path.endsWith('/checked')
        ? json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404)
        : undefined,
    );
    const readsBefore = calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`));

    await toggle('Lait');

    // La lecture est repartie, et « Lait », effacé à la relecture, est annoncé au lecteur
    // d'écran : il disparaît sans autre explication.
    await waitFor(() => {
      expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(readsBefore + 1);
    });
    await waitFor(() => {
      expect(announce).toHaveBeenCalledWith('Élément introuvable.');
    });
    expect(screen.queryByTestId('list-error')).toBeNull();
  });

  it('un cochage quand la liste entière a disparu n’annonce pas « Élément introuvable »', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    let reads = 0;
    await openScreen(initialState(), (request) => {
      if (request.method === 'PATCH' && request.path.endsWith('/checked')) {
        return json({ error: { code: 'not_found', message: 'Élément introuvable.' } }, 404);
      }
      if (request.method === 'GET' && request.path === `/lists/${COURSES.id}`) {
        reads += 1;
        // La première lecture a ouvert l'écran ; les suivantes trouvent la liste partie.
        if (reads > 1)
          return json({ error: { code: 'not_found', message: 'Liste introuvable.' } }, 404);
      }
      return undefined;
    });

    await toggle('Lait');

    // La relecture découvre la liste disparue : l'écran d'échec le dit, dans sa zone live.
    // « Élément introuvable », lu avant, ne serait qu'une annonce à corriger.
    expect(await screen.findByTestId('list-failed')).toHaveTextContent('Liste introuvable.');
    expect(announce).not.toHaveBeenCalledWith('Élément introuvable.');
  });

  it('supprimer une liste déjà supprimée ramène aux listes', async () => {
    let requests!: ReturnType<typeof serve>;
    listsServer(
      (handler) => {
        requests = serve(fetchMock, BASE, handler);
      },
      initialState(),
      (request) =>
        request.method === 'DELETE' && request.path === `/lists/${COURSES.id}`
          ? new Response(
              JSON.stringify({ error: { code: 'not_found', message: 'Liste introuvable.' } }),
              {
                status: 404,
                headers: { 'content-type': 'application/json; charset=utf-8' },
              },
            )
          : undefined,
    );
    await renderRouter('./src/app', { initialUrl: '/lists' });
    await screen.findByTestId('lists-content');
    await fireEvent.press(screen.getByRole('button', { name: /^Courses,/ }));
    await screen.findByTestId('list-content');

    await press('Menu de la liste');
    await press('Supprimer');
    expect(await screen.findByText(/Cette liste et ses éléments seront effacés/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Supprimer' }));

    await waitFor(() => {
      expect(screen).toHavePathname('/lists');
    });
    expect(calls(requests, 'DELETE', new RegExp(`/lists/${COURSES.id}$`))).toBe(1);
  });

  it('après un échec de lecture, propose « Réessayer »', async () => {
    let fail = true;
    await openScreen(
      initialState(),
      (request) =>
        fail && request.method === 'GET' && request.path === `/lists/${COURSES.id}`
          ? new Response(null, { status: 500 })
          : undefined,
      'list-failed',
    );

    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeOnTheScreen();

    fail = false;
    await press('Réessayer');

    await screen.findByTestId('list-content');
    expect(screen.queryByTestId('list-failed')).toBeNull();
  });

  it('« Réessayer » efface l’ancien message, remontre le chargement, et n’envoie qu’une lecture', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const requests = await openScreen(
      initialState(),
      (request) => {
        if (request.method === 'GET' && request.path === `/lists/${COURSES.id}`) {
          reads += 1;
          if (reads === 1) return new Response(null, { status: 500 });
          return gate.then(() => new Response(null, { status: 500 }));
        }
        return undefined;
      },
      'list-failed',
    );

    await press('Réessayer');

    // L'ancien message s'efface : l'écran repart du chargement, le bouton disparaît — un
    // second appui ne peut donc rien relancer, une seule lecture doit partir.
    expect(screen.queryByTestId('list-failed')).toBeNull();
    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(2);

    await act(async () => {
      release();
      await gate;
    });

    // L'essai échoue encore : le message revient, et toujours deux lectures seulement.
    await screen.findByTestId('list-failed');
    expect(calls(requests, 'GET', new RegExp(`/lists/${COURSES.id}$`))).toBe(2);
  });

  it('masque le menu de la liste tant que la lecture n’a pas réussi', async () => {
    await openScreen(initialState(), () => new Response(null, { status: 500 }), 'list-failed');

    expect(screen.queryByLabelText('Menu de la liste')).toBeNull();
  });

  it('« Modifier » est désactivé pendant une suppression en cours', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openScreen(initialState(), (request) =>
      request.method === 'DELETE' && request.path.includes('/items/')
        ? gate.then(() => new Response(null, { status: 500 }))
        : undefined,
    );
    await fireEvent(toDoRow(10), 'longPress');

    await press('Supprimer');

    expect(
      screen.getByRole('button', { name: 'Modifier' }).props['accessibilityState'],
    ).toMatchObject({ disabled: true });
    await act(async () => {
      release();
      await gate;
    });
  });

  it('donne aux éléments, au champ et aux boutons des cibles d’au moins 44 px', async () => {
    await openScreen();

    for (const n of [10, 14]) {
      expect(toDoRow(n)).toHaveStyle({ minHeight: MIN_TOUCH });
    }
    expect(screen.getByTestId('list-add-field')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ajouter' })).toHaveStyle({ minWidth: MIN_TOUCH });
    expect(screen.getByRole('button', { name: 'Menu de la liste' })).toHaveStyle({
      minWidth: MIN_TOUCH,
    });
  });
});
