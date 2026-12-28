import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library';
import { AccessibilityInfo, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { DRAWING_HOLD_MS } from '../../src/components/ExerciseDrawings';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { exerciseCopy, exerciseCopyDirectory } from '../../src/training/exerciseCopy';
import { colors } from '../../src/theme';
import { catStretch, drawing, EXERCISE_ID, squat, svgResponse } from '../exerciseFixtures';
import { json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';
import { session as trainingSession } from '../trainingFixtures';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// `SvgXml` stands in as a plain host element: the tests read what it is given (the repainted
// drawing, its frame). The real one parses it in `exerciseDrawings.test.tsx`.
jest.mock('react-native-svg', () => {
  const actual = jest.requireActual<typeof import('react-native-svg')>('react-native-svg');
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    __esModule: true,
    SvgXml: (props: Record<string, unknown>) => createElement('SvgXmlStandIn', props),
  };
});

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;
const reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');
const screenReader = jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled');
const addEventListener = jest.spyOn(AccessibilityInfo, 'addEventListener');
/** The listeners of the system's accessibility events, by event. */
let listeners: Record<string, ((enabled: boolean) => void) | undefined> = {};
const OTHER_ID = '7c2e4d6f-8a9b-4c1d-9e2f-3a4b5c6d7e8f';

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  reduceMotion.mockResolvedValue(false);
  screenReader.mockResolvedValue(false);
  listeners = {};
  addEventListener.mockImplementation((event: string, handler: (enabled: boolean) => void) => {
    listeners[event] = handler;
    return { remove: jest.fn() };
  });
});

type Handler = (request: Request) => Response | Promise<Response> | undefined;

/** The catalog: the squat, its start 100 high and its end 150 high, unless `override` answers. */
function catalog(override: Handler = () => undefined): Request[] {
  return serve(fetchMock, BASE, (request) => {
    const answer = override(request);
    if (answer !== undefined) return answer;
    if (request.path === `/exercises/${EXERCISE_ID}`) return json(squat());
    if (request.path === `/exercises/${EXERCISE_ID}/images/0`) return svgResponse(drawing(100));
    if (request.path === `/exercises/${EXERCISE_ID}/images/1`) return svgResponse(drawing(150));
    return json({ conversations: [] });
  });
}

async function open(query = ''): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/exercises/${EXERCISE_ID}${query}` });
  await screen.findByTestId('exercise-content');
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

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

/** A promise the test settles when it wants: an answer of the server that waits. */
function pending(): { promise: Promise<Response>; resolve: (response: Response) => void } {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function segment(name: string) {
  return screen.getByRole('button', { name });
}

/** A session holding one exercise of the catalog, `exerciseId`, with this tip. */
function gymSession(painTip: string, exerciseId = EXERCISE_ID) {
  const base = trainingSession(3, { day: '2026-12-30', title: 'Salle' });
  return {
    ...base,
    exercises: [
      {
        id: 'a1b2c3d4-0000-4000-9000-000000000300',
        sessionId: base.id,
        position: 0,
        exerciseId,
        name: 'Squat avec haltères',
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg: 16,
        restSeconds: 90,
        painTip,
      },
    ],
  };
}

describe('fiche d’exercice', () => {
  it('montre le nom, les muscles, les étapes et les erreurs à éviter', async () => {
    catalog();
    await open();

    expect(screen.getByRole('header', { name: 'Squat avec haltères' })).toBeOnTheScreen();
    expect(
      screen.getByLabelText(
        'Muscles : quadriceps, fessiers. Aussi : ischio-jambiers. Matériel : haltères. Niveau : débutant.',
      ),
    ).toBeOnTheScreen();
    expect(screen.getByText('Débutant')).toBeOnTheScreen();
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(
      screen.getByText('Descends en poussant les hanches en arrière, le dos droit.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('2.')).toBeOnTheScreen();
    expect(screen.getByText('À éviter')).toBeOnTheScreen();
    expect(screen.getByText('Les talons qui décollent.')).toBeOnTheScreen();
    expect(screen.queryByTestId('exercise-pain-tip')).toBeNull();
  });

  it('repeint les deux dessins à l’encre claire, cadrés ensemble sur le personnage', async () => {
    const requests = catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    const start = hostNode('exercise-drawing-start');
    const end = hostNode('exercise-drawing-end');
    expect(start.props['xml']).toContain(`fill="${colors.text}"`);
    expect(start.props['xml']).not.toContain('#333');
    // Réunion des deux personnages : 60..90 × 40..190 ; marge de 4 % de 150, soit 6.
    expect(start.props['viewBox']).toBe('54 34 42 162');
    expect(end.props['viewBox']).toBe('54 34 42 162');
    expect(requests.map((request) => request.path)).toEqual(
      expect.arrayContaining([
        `/exercises/${EXERCISE_ID}/images/0`,
        `/exercises/${EXERCISE_ID}/images/1`,
      ]),
    );
  });

  it('donne au cadre la proportion du personnage, entre 0,8 et 1,4', async () => {
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    // Cadrage de 42 × 162 : un personnage debout, le cadre le plus haut permis.
    const frame = screen.getByLabelText('Dessins de l’exercice : départ et fin');
    expect(flatStyle(frame).aspectRatio).toBe(0.8);
  });

  it('dit « Chargement des dessins… » tant qu’ils n’ont pas répondu', async () => {
    const start = pending();
    catalog((request) => (request.path.endsWith('/images/0') ? start.promise : undefined));
    await open();

    expect(screen.getByText('Chargement des dessins…')).toBeOnTheScreen();
    await act(async () => {
      start.resolve(svgResponse(drawing(100)));
      await Promise.resolve();
    });
    expect(await screen.findByTestId('exercise-drawing-start')).toBeOnTheScreen();
  });

  it('« Réessayer » relit des dessins indisponibles', async () => {
    let fail = true;
    catalog((request) =>
      fail && request.path.endsWith('/images/1')
        ? json({ error: { code: 'internal', message: 'Erreur du serveur.' } }, 500)
        : undefined,
    );
    await open();
    await screen.findByText('Dessins indisponibles.');

    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByTestId('exercise-drawing-start')).toBeOnTheScreen();
    expect(screen.queryByText('Dessins indisponibles.')).toBeNull();
  });

  it('ne bouge pas seul avec un lecteur d’écran', async () => {
    screenReader.mockResolvedValue(true);
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS);
    });
    expect(segment('Départ')).toBeSelected();
  });

  it('s’arrête quand un lecteur d’écran s’allume', async () => {
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    await act(() => {
      listeners['screenReaderChanged']?.(true);
    });
    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS);
    });
    expect(segment('Départ')).toBeSelected();
  });

  it('repart du chargement pour un autre exercice', async () => {
    const other = pending();
    catalog((request) => (request.path === `/exercises/${OTHER_ID}` ? other.promise : undefined));
    await open();
    expect(screen.getByRole('header', { name: 'Squat avec haltères' })).toBeOnTheScreen();

    await act(() => {
      router.setParams({ id: OTHER_ID });
    });
    expect(screen.getByText('Chargement…')).toBeOnTheScreen();
    expect(screen.queryByTestId('exercise-content')).toBeNull();
    expect(screen.getByRole('header', { name: 'Exercice' })).toBeOnTheScreen();

    await act(async () => {
      other.resolve(json(squat({ id: OTHER_ID, name: 'Fente arrière', images: null })));
      await Promise.resolve();
    });
    expect(await screen.findByRole('header', { name: 'Fente arrière' })).toBeOnTheScreen();
  });

  it('passe seul du départ à la fin, puis revient', async () => {
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    expect(segment('Départ')).toBeSelected();
    expect(segment('Fin')).not.toBeSelected();
    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS);
    });
    expect(segment('Fin')).toBeSelected();
    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS);
    });
    expect(segment('Départ')).toBeSelected();
  });

  it('s’arrête sur la position touchée', async () => {
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    await fireEvent.press(segment('Fin'));
    expect(segment('Fin')).toBeSelected();
    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS * 3);
    });
    expect(segment('Fin')).toBeSelected();
    await fireEvent.press(segment('Départ'));
    expect(segment('Départ')).toBeSelected();
  });

  it('ne bouge pas seul quand le système demande moins d’animations', async () => {
    reduceMotion.mockResolvedValue(true);
    catalog();
    await open();
    await screen.findByTestId('exercise-drawing-start');

    await act(() => {
      jest.advanceTimersByTime(DRAWING_HOLD_MS);
    });
    expect(segment('Départ')).toBeSelected();
  });

  it('cite Everkinetic et sa licence, et mène aux crédits', async () => {
    catalog();
    await open();

    await fireEvent.press(
      screen.getByRole('button', { name: 'Dessins et étapes : Everkinetic, CC BY-SA 4.0' }),
    );
    expect(await screen.findByTestId('credits-screen')).toBeOnTheScreen();
  });

  describe('un étirement de free-exercise-db', () => {
    /** The catalog holding the cat stretch in the place of the squat. */
    function stretchCatalog(): Request[] {
      return catalog((request) =>
        request.path === `/exercises/${EXERCISE_ID}` ? json(catStretch()) : undefined,
      );
    }

    /** The two photos reported loaded, the start 850 × 567 as the real ones. */
    async function loadPhotos(): Promise<void> {
      await fireEvent(screen.getByTestId('exercise-photo-start'), 'load', {
        nativeEvent: { source: { width: 850, height: 567 } },
      });
      await fireEvent(screen.getByTestId('exercise-photo-end'), 'load', {
        nativeEvent: { source: { width: 850, height: 567 } },
      });
    }

    it('montre ses deux photos, chargées par l’image avec le code d’accès', async () => {
      const requests = stretchCatalog();
      await open();

      const start = hostNode('exercise-photo-start');
      const end = hostNode('exercise-photo-end');
      const headers = { Authorization: `Bearer ${TEST_SETTINGS.accessToken}` };
      expect(start.props['source']).toEqual({
        uri: `${BASE}/exercises/${EXERCISE_ID}/images/0`,
        headers,
      });
      expect(end.props['source']).toEqual({
        uri: `${BASE}/exercises/${EXERCISE_ID}/images/1`,
        headers,
      });
      // Loaded by the images themselves: no SVG is asked for.
      expect(requests.some((request) => request.path.includes('/images/'))).toBe(false);
      expect(screen.queryByTestId('exercise-drawing-start')).toBeNull();
      expect(screen.getByLabelText('Photos de l’exercice : départ et fin')).toBeOnTheScreen();
    });

    it('dit « Chargement des photos… » jusqu’à les avoir toutes deux, puis les fait alterner', async () => {
      stretchCatalog();
      await open();

      expect(screen.getByText('Chargement des photos…')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Départ' })).toBeNull();
      await loadPhotos();

      expect(screen.queryByText('Chargement des photos…')).toBeNull();
      expect(segment('Départ')).toBeSelected();
      const frame = screen.getByLabelText('Photos de l’exercice : départ et fin');
      expect(flatStyle(frame).aspectRatio).toBeCloseTo(850 / 567);
      await act(() => {
        jest.advanceTimersByTime(DRAWING_HOLD_MS);
      });
      expect(segment('Fin')).toBeSelected();
    });

    it('« Réessayer » recharge des photos indisponibles', async () => {
      stretchCatalog();
      await open();

      await fireEvent(screen.getByTestId('exercise-photo-end'), 'error');
      expect(await screen.findByText('Photos indisponibles.')).toBeOnTheScreen();
      expect(screen.queryByTestId('exercise-photo-start')).toBeNull();

      await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
      expect(screen.queryByText('Photos indisponibles.')).toBeNull();
      expect(screen.getByTestId('exercise-photo-end')).toBeOnTheScreen();
      await loadPhotos();
      expect(segment('Départ')).toBeSelected();
    });

    it('cite free-exercise-db, domaine public, et mène aux crédits', async () => {
      stretchCatalog();
      await open();

      expect(screen.queryByText(/Everkinetic/u)).toBeNull();
      await fireEvent.press(
        screen.getByRole('button', {
          name: 'Photos et étapes : free-exercise-db (domaine public)',
        }),
      );
      expect(await screen.findByTestId('credits-screen')).toBeOnTheScreen();
    });
  });

  it('montre le conseil lié à une douleur, lu dans la séance qui l’ouvre', async () => {
    const tip = 'Pour ton genou droit : descends seulement jusqu’où ça reste à 5/10 au plus.';
    const session = gymSession(tip);
    const requests = catalog((request) =>
      request.path === `/training/sessions/${session.id}` ? json(session) : undefined,
    );
    await open(`?session=${session.id}`);

    expect(await screen.findByTestId('exercise-pain-tip')).toHaveTextContent(tip);
    expect(requests.some((request) => request.path === `/training/sessions/${session.id}`)).toBe(
      true,
    );
  });

  it('ne lit jamais un conseil dans l’adresse : un lien extérieur ne peut pas en écrire', async () => {
    catalog();
    await open(`?painTip=${encodeURIComponent('Conseil venu d’ailleurs.')}`);

    expect(screen.queryByTestId('exercise-pain-tip')).toBeNull();
    expect(screen.queryByText('Conseil venu d’ailleurs.')).toBeNull();
  });

  it('sans conseil pour cet exercice dans la séance, ou si elle ne se lit pas, n’en montre pas', async () => {
    const session = gymSession('Pour un autre exercice.', OTHER_ID);
    catalog((request) =>
      request.path === `/training/sessions/${session.id}` ? json(session) : undefined,
    );
    await open(`?session=${session.id}`);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('exercise-pain-tip')).toBeNull();
  });

  it('sans dessin : les étapes et les muscles seulement, sans crédit', async () => {
    const requests = catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}`
        ? json(
            squat({
              source: 'murphy',
              images: null,
              license: null,
              mistakes: [],
              name: 'Chaise contre le mur',
            }),
          )
        : undefined,
    );
    await open();

    expect(screen.getByRole('header', { name: 'Chaise contre le mur' })).toBeOnTheScreen();
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(screen.queryByTestId('exercise-drawings')).toBeNull();
    expect(screen.queryByText('À éviter')).toBeNull();
    expect(screen.queryByText(/Everkinetic/u)).toBeNull();
    expect(screen.getByText('Pas de dessin pour cet exercice.')).toBeOnTheScreen();
    expect(requests.some((request) => request.path.includes('/images/'))).toBe(false);
  });

  it('dit qu’un exercice du catalogue n’a pas de dessin, son crédit gardé (#394)', async () => {
    const requests = catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}` ? json(squat({ images: null })) : undefined,
    );
    await open();

    expect(screen.getByText('Pas de dessin pour cet exercice.')).toBeOnTheScreen();
    expect(screen.queryByTestId('exercise-drawings')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Étapes : Everkinetic, CC BY-SA 4.0' }),
    ).toBeOnTheScreen();
    expect(requests.some((request) => request.path.includes('/images/'))).toBe(false);
  });

  it('ne dit rien de tel pour un exercice qui a ses dessins (#394)', async () => {
    catalog();
    await open();

    expect(await screen.findByTestId('exercise-drawings')).toBeOnTheScreen();
    expect(screen.queryByText('Pas de dessin pour cet exercice.')).toBeNull();
  });

  it('dit qu’un exercice n’est pas encore traduit', async () => {
    catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}` ? json(squat({ translated: false })) : undefined,
    );
    await open();

    expect(screen.getByText('Texte en anglais : pas encore traduit.')).toBeOnTheScreen();
  });

  it('garde la fiche quand un dessin manque', async () => {
    catalog((request) =>
      request.path.endsWith('/images/1')
        ? json({ error: { code: 'not_found', message: 'Dessin introuvable.' } }, 404)
        : undefined,
    );
    await open();

    expect(await screen.findByText('Dessins indisponibles.')).toBeOnTheScreen();
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(screen.queryByTestId('exercise-drawing-start')).toBeNull();
  });

  it('dit l’échec de la lecture, puis réessaie', async () => {
    let fail = true;
    catalog((request) =>
      fail && request.path === `/exercises/${EXERCISE_ID}`
        ? json({ error: { code: 'internal', message: 'Erreur du serveur.' } }, 500)
        : undefined,
    );
    await renderRouter('./src/app', { initialUrl: `/exercises/${EXERCISE_ID}` });

    expect(await screen.findByText('Erreur du serveur.')).toBeOnTheScreen();
    fail = false;
    await fireEvent.press(screen.getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByTestId('exercise-content')).toBeOnTheScreen();
  });

  it('revient à l’écran d’où elle a été ouverte', async () => {
    catalog();
    await renderRouter('./src/app', { initialUrl: '/settings' });
    await act(() => {
      router.push(`/exercises/${EXERCISE_ID}`);
    });
    await screen.findByTestId('exercise-content');

    await fireEvent.press(screen.getByRole('button', { name: 'Retour' }));
    expect(screen).toHavePathname('/settings');
  });

  it('refuse un identifiant qui n’en est pas un, sans rien demander', async () => {
    const requests = catalog();
    await renderRouter('./src/app', { initialUrl: '/exercises/pas-un-identifiant' });

    expect(await screen.findByText('Exercice introuvable.')).toBeOnTheScreen();
    expect(requests.some((request) => request.path.startsWith('/exercises'))).toBe(false);
  });
});

describe('la fiche sans réseau (#463 B)', () => {
  /** Keeps the exercise as the copy of the server of the tests' Réglages, through `answer`. */
  async function keep(answer: Handler = () => undefined): Promise<void> {
    catalog(answer);
    const { settings } = useSettingsStore.getState();
    useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
    await exerciseCopy.keepWeek([EXERCISE_ID]);
    useSettingsStore.setState({ settings });
  }

  /** No network: every request fails before the server. */
  function down(): Request[] {
    return serve(fetchMock, BASE, () => {
      throw new Error('coupé');
    });
  }

  beforeEach(() => {
    const folder = exerciseCopyDirectory();
    if (folder.exists) folder.delete();
    useConversationStore.setState({ connectivity: 'online' });
  });

  it('la fiche et ses dessins se lisent depuis la copie', async () => {
    await keep();
    down();

    await open();

    expect(screen.getByRole('header', { name: 'Squat avec haltères' })).toBeOnTheScreen();
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(await screen.findByTestId('exercise-drawing-start')).toBeOnTheScreen();
    expect(screen.queryByText('Dessins indisponibles.')).toBeNull();
  });

  it('un dessin absent de la copie : la fiche reste, les dessins sont dits indisponibles', async () => {
    await keep((request) =>
      request.path.endsWith('/images/1')
        ? json({ error: { code: 'not_found', message: 'Dessin introuvable.' } }, 404)
        : undefined,
    );
    down();

    await open();

    expect(await screen.findByText('Dessins indisponibles.')).toBeOnTheScreen();
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
  });

  it('les photos se montrent depuis les fichiers de la copie', async () => {
    const photo = (byte: number) =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff, byte]), {
        headers: { 'content-type': 'image/jpeg' },
      });
    await keep((request) => {
      if (request.path === `/exercises/${EXERCISE_ID}`) return json(catStretch());
      if (request.path.endsWith('/images/0')) return photo(0);
      if (request.path.endsWith('/images/1')) return photo(1);
      return undefined;
    });
    down();
    // La séance, lue sans réseau, l'a déjà dit à toute l'appli.
    useConversationStore.setState({ connectivity: 'offline' });

    await open();

    await waitFor(() => {
      const start = hostNode('exercise-photo-start').props['source'] as { uri: string };
      expect(start.uri).toMatch(/^file:\/\/.*training-exercises\/.*-0\.jpg$/u);
      expect(start).not.toHaveProperty('headers');
    });
  });

  it('une photo qui ne se charge pas du serveur se montre depuis la copie', async () => {
    const photo = new Response(new Uint8Array([0xff, 0xd8, 0xff, 0]), {
      headers: { 'content-type': 'image/jpeg' },
    });
    await keep((request) => {
      if (request.path === `/exercises/${EXERCISE_ID}`) return json(catStretch());
      if (request.path.includes('/images/')) return photo.clone();
      return undefined;
    });
    catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}` ? json(catStretch()) : undefined,
    );
    await open();

    await fireEvent(screen.getByTestId('exercise-photo-end'), 'error');

    expect(screen.queryByText('Photos indisponibles.')).toBeNull();
    await waitFor(() => {
      const end = hostNode('exercise-photo-end').props['source'] as { uri: string };
      expect(end.uri).toMatch(/-1\.jpg$/u);
    });
  });

  /** A network that never answers (Tailscale with no coverage, say): every request waits. */
  function hanging(): Request[] {
    return serve(fetchMock, BASE, () => new Promise<Response>(() => undefined));
  }

  it('déjà hors connexion : la fiche et ses dessins viennent de la copie sans attendre le serveur (#576)', async () => {
    await keep();
    hanging();
    useConversationStore.setState({ connectivity: 'offline' });

    await open();

    expect(screen.getByRole('header', { name: 'Squat avec haltères' })).toBeOnTheScreen();
    expect(await screen.findByTestId('exercise-drawing-start')).toBeOnTheScreen();
    expect(screen.queryByText('Chargement…')).toBeNull();
  });

  it('déjà hors connexion : la réponse du serveur remplace ensuite la copie (#576)', async () => {
    await keep();
    const answer = pending();
    catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}` ? answer.promise : undefined,
    );
    useConversationStore.setState({ connectivity: 'offline' });
    await open();
    expect(screen.getByRole('header', { name: 'Squat avec haltères' })).toBeOnTheScreen();

    await act(async () => {
      answer.resolve(json({ ...squat(), name: 'Squat goblet' }));
      await Promise.resolve();
    });

    expect(await screen.findByRole('header', { name: 'Squat goblet' })).toBeOnTheScreen();
  });

  it('déjà hors connexion : un échec du serveur laisse la fiche de la copie (#576)', async () => {
    await keep();
    down();
    useConversationStore.setState({ connectivity: 'offline' });

    await open();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(screen.queryByText('Murphy fait dodo : impossible de joindre le serveur.')).toBeNull();
  });

  it('déjà hors connexion : une page d’erreur d’un relais (502) laisse la fiche de la copie (#576)', async () => {
    await keep();
    catalog((request) =>
      request.path === `/exercises/${EXERCISE_ID}`
        ? new Response('<html>Bad Gateway</html>', { status: 502 })
        : undefined,
    );
    useConversationStore.setState({ connectivity: 'offline' });

    await open();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    // The answer of the relay read through: the fake timers leave the microtasks alone.
    await act(async () => {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    expect(screen.getByText('Le mouvement')).toBeOnTheScreen();
    expect(screen.queryByText('Murphy fait dodo : impossible de joindre le serveur.')).toBeNull();
  });

  it('une fiche absente de la copie dit l’échec, comme avant', async () => {
    down();
    await renderRouter('./src/app', { initialUrl: `/exercises/${EXERCISE_ID}` });

    expect(
      await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
  });
});
