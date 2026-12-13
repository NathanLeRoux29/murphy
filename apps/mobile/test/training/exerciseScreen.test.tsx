import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { DRAWING_HOLD_MS } from '../../src/components/ExerciseDrawings';
import { colors } from '../../src/theme';
import { drawing, EXERCISE_ID, squat, svgResponse } from '../exerciseFixtures';
import { json, serve, type Request } from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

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

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  reduceMotion.mockResolvedValue(false);
});

type Handler = (request: Request) => Response | undefined;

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

function segment(name: string) {
  return screen.getByRole('button', { name });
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
      jest.advanceTimersByTime(DRAWING_HOLD_MS * 2);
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

  it('montre le conseil lié à une douleur qu’on lui passe', async () => {
    catalog();
    const tip = 'Pour ton genou droit : descends seulement jusqu’où ça reste à 5/10 au plus.';
    await open(`?painTip=${encodeURIComponent(tip)}`);

    expect(screen.getByTestId('exercise-pain-tip')).toHaveTextContent(tip);
  });

  it('ignore un conseil trop long', async () => {
    catalog();
    await open(`?painTip=${'a'.repeat(301)}`);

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
    expect(requests.some((request) => request.path.includes('/images/'))).toBe(false);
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
