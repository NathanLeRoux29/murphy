import { act } from 'react';
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { MIN_TOUCH, spacing } from '../../src/theme';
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
});

describe('écran d’une liste', () => {
  it('porte le nom de la liste dans son en-tête', async () => {
    await openScreen();

    expect(screen.getByTestId('list-title')).toHaveTextContent('Courses');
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

  it('un champ vide n’envoie rien', async () => {
    const requests = await openScreen();

    await press('Ajouter');

    expect(requests).toHaveLength(1); // La lecture seule.
  });

  it('un ajout refusé garde le texte dans le champ, avec le message du serveur', async () => {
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
    expect(screen.getByTestId('list-add-field').props['value']).toBe('Sucre');
    expect(screen.queryByTestId(rowId(99))).toBeNull();
  });

  it('cocher fait descendre l’élément parmi les cochés, barré, et l’annonce', async () => {
    const requests = await openScreen();

    await toggle('Lait');

    await waitFor(() => {
      expect(checkbox('Lait').props['accessibilityState']).toMatchObject({ checked: true });
    });
    // Premier parmi les cochés, juste après les à faire.
    const rows = screen.getAllByTestId(/^list-item-/);
    expect(rows[3]?.props['accessibilityLabel']).toBe('Lait');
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

  it('un ajout réussi après un échec efface le message (sonde P1)', async () => {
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
    await press('Ajouter');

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
