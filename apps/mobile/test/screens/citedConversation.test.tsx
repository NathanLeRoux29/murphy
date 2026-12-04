import type { Message } from '@murphy/shared';
import { act, fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library';
import { AccessibilityInfo, Animated, BackHandler, StyleSheet, type ViewStyle } from 'react-native';

import { fetch as appFetch } from '../../src/api/fetch';
import { useSettingsStore } from '../../src/settings/store';
import { useCitedConversationStore } from '../../src/state/citedConversations';
import { useConversationStore } from '../../src/state/conversations';
import { useMessageStore } from '../../src/state/messages';
import { colors, MIN_TOUCH } from '../../src/theme';
import {
  CONVERSATION_ID,
  conversation,
  conversationSource,
  delta,
  done,
  envelope,
  fakeStream,
  json,
  message,
  serve,
  start as startEvent,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { TEST_SETTINGS, resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

/** Each `scrollToIndex` asked of the message list: Jest lays nothing out, so none can be seen. */
const mockScrollToIndex = jest.fn();
jest.mock('@shopify/flash-list', () => {
  const actual = jest.requireActual<typeof import('@shopify/flash-list')>('@shopify/flash-list');
  const { createElement, useImperativeHandle, useRef } =
    jest.requireActual<typeof import('react')>('react');
  function SpiedFlashList({ ref, ...props }: { ref?: unknown } & Record<string, unknown>) {
    const inner = useRef<Record<string, unknown>>(null);
    useImperativeHandle(ref as never, () => {
      const list = inner.current ?? {};
      return new Proxy(list, {
        get(target, key: string) {
          if (key === 'scrollToIndex') {
            return (params: unknown) => {
              mockScrollToIndex(params);
              return Promise.resolve();
            };
          }
          return target[key];
        },
      });
    });
    return createElement(actual.FlashList as never, { ...props, ref: inner });
  }
  return { ...actual, FlashList: SpiedFlashList };
});

const fetchMock = jest.mocked(appFetch);
const cited = conversationSource(1);
const CITED_ID = cited.conversationId;

/** The conversation open first: a reply of Murphy that cites a message of an earlier one. */
const start = [
  message('user', 'C’était quoi la recette du far ?'),
  {
    ...message('assistant', 'Voici la recette que tu avais gardée [1].'),
    sources: [cited],
  },
];

/** The earlier conversation: the message cited is the second of four. */
function earlier(): Message[] {
  return [
    message('user', 'Une recette de far breton ?', 'complete', CITED_ID),
    {
      ...message('assistant', '250 g de farine, 4 œufs, des pruneaux.', 'complete', CITED_ID),
      id: cited.messageId,
    },
    message('user', 'Parfait, je le fais dimanche.', 'complete', CITED_ID),
    message('assistant', 'Bonne dégustation !', 'complete', CITED_ID),
  ];
}

function startServer(override?: (request: Request) => Response | undefined): Request[] {
  return serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = override?.(request);
    if (answer !== undefined) return answer;
    if (request.path === '/conversations') {
      return json({
        conversations: [conversation(CONVERSATION_ID), conversation(CITED_ID, 'Far breton')],
      });
    }
    if (request.path === `/conversations/${CONVERSATION_ID}/messages`) {
      return json({ messages: start });
    }
    if (request.path === `/conversations/${CITED_ID}/messages`) {
      return json({ messages: earlier() });
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
}

async function openStart(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: `/c/${CONVERSATION_ID}` });
  expect(await screen.findByText('C’était quoi la recette du far ?')).toBeOnTheScreen();
}

/** Unfolds the sources of the reply, then touches the cited conversation. */
async function touchCited(): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: '1 source' }));
  await fireEvent.press(screen.getByTestId('source-1'));
}

async function waitForCited(): Promise<void> {
  expect(await screen.findByText('250 g de farine, 4 œufs, des pruneaux.')).toBeOnTheScreen();
}

function citedHighlight() {
  return screen.queryByTestId(`message-highlight-${cited.messageId}`, {
    includeHiddenElements: true,
  });
}

function highlightOpacity(): unknown {
  const element = citedHighlight();
  if (element === null) throw new Error('Pas de mise en évidence');
  return StyleSheet.flatten(element.props['style'] as ViewStyle)?.opacity;
}

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];

/** The listeners the app gave to Android's back button, the latest last. */
const backListeners: BackListener[] = [];

/** Android's back button: the latest listener first; `true` when the app handled it. */
async function pressBack(): Promise<boolean> {
  let handled = false;
  await act(() => {
    const event = { type: 'hardwareBackPress', timeStamp: Date.now() };
    handled = [...backListeners].reverse().some((listener) => listener(event) === true);
  });
  return handled;
}

// Already a mock of React Native's Jest preset: restoring it would leave it without an answer.
const reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  useSettingsStore.setState({ settings: undefined });
  fetchMock.mockReset();
  mockScrollToIndex.mockReset();
  reduceMotion.mockResolvedValue(false);
  // Comme au lancement de l'appli (les stores survivent aux tests).
  useMessageStore.setState({ conversationId: null, loaded: false });
  useConversationStore.setState({
    conversations: [],
    loaded: false,
    error: null,
    redirect: null,
    connectivity: 'online',
  });
  useCitedConversationStore.setState({ deleted: new Set() });
  backListeners.length = 0;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_type, listener) => {
    backListeners.push(listener);
    return {
      remove: () => {
        backListeners.splice(backListeners.indexOf(listener), 1);
      },
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('discussion citée', () => {
  it('s’ouvre au message cité : défilement jusqu’à lui, puis mise en évidence', async () => {
    startServer();
    await openStart();

    await touchCited();

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CITED_ID}`);
    });
    await waitForCited();
    await waitFor(() => {
      expect(mockScrollToIndex).toHaveBeenCalledWith(
        expect.objectContaining({ index: 1, viewPosition: 0.5 }),
      );
    });
    expect(citedHighlight()).not.toBeNull();
    expect(StyleSheet.flatten(citedHighlight()?.props['style'] as ViewStyle)).toMatchObject({
      backgroundColor: colors.accentDim,
    });
    // Pour l'œil seulement.
    expect(citedHighlight()?.props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
  });

  it('la mise en évidence apparaît en fondu, dure un instant, puis s’efface en fondu', async () => {
    startServer();
    await openStart();
    jest.useFakeTimers();
    const timing = jest.spyOn(Animated, 'timing');
    const fades = () =>
      timing.mock.calls
        .map(([, config]) => config)
        .filter((config) => config.duration === 600)
        .map((config) => config.toValue);

    await touchCited();
    await waitFor(() => {
      expect(citedHighlight()).not.toBeNull();
    });
    expect(fades()).toEqual([1]);

    await act(() => {
      jest.advanceTimersByTime(1_600);
    });
    expect(citedHighlight()).not.toBeNull();
    expect(fades()).toEqual([1, 0]);

    await act(() => {
      jest.advanceTimersByTime(600);
    });
    expect(citedHighlight()).toBeNull();
  });

  it('une cellule démontée avant la fin (recyclée) ne rejoue pas la mise en évidence à son retour', async () => {
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();
    await waitFor(() => {
      expect(citedHighlight()).not.toBeNull();
    });
    const { keys } = useMessageStore.getState();

    // La cellule du message cité sort de la liste, puis y revient.
    await act(() => {
      useMessageStore.setState({ keys: keys.filter((key) => key !== cited.messageId) });
    });
    expect(screen.queryByText('250 g de farine, 4 œufs, des pruneaux.')).toBeNull();
    await act(() => {
      useMessageStore.setState({ keys });
    });

    expect(screen.getByText('250 g de farine, 4 œufs, des pruneaux.')).toBeOnTheScreen();
    expect(citedHighlight()).toBeNull();
  });

  it('avec « réduire les animations », la mise en évidence est là d’un coup, sans défilement animé', async () => {
    reduceMotion.mockResolvedValue(true);
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();

    await waitFor(() => {
      expect(citedHighlight()).not.toBeNull();
    });
    expect(highlightOpacity()).toBe(1);
    expect(mockScrollToIndex).toHaveBeenCalledWith(expect.objectContaining({ animated: false }));
  });

  it('l’en-tête montre un retour à la place de ☰, qui ramène à la discussion de départ', async () => {
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();

    expect(screen.queryByRole('button', { name: 'Ouvrir le menu' })).toBeNull();
    const back = screen.getByRole('button', { name: 'Retour à la discussion' });
    expect(StyleSheet.flatten(back.props['style'] as ViewStyle)).toMatchObject({
      minWidth: MIN_TOUCH,
      minHeight: MIN_TOUCH,
    });

    await fireEvent.press(back);

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    // Plus de message cité ni de retour : la discussion de départ redevient ordinaire.
    expect(screen).toHaveSearchParams({ id: CONVERSATION_ID });
    expect(await screen.findByText('C’était quoi la recette du far ?')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Ouvrir le menu' })).toBeOnTheScreen();
  });

  it('le retour du système ramène aussi à la discussion de départ, puis reprend son rôle', async () => {
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();

    expect(await pressBack()).toBe(true);

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    });
    expect(await screen.findByText('C’était quoi la recette du far ?')).toBeOnTheScreen();
    // Sur la discussion de départ, le retour n'est plus à elle : il fait ce qu'il faisait.
    expect(await pressBack()).toBe(false);
  });

  it('le retour du système ferme d’abord le menu ouvert', async () => {
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();
    // Sans ☰, le menu s'ouvre en glissant depuis le bord.
    await fireEvent.press(screen.getByTestId('drawer-edge-swipe', { includeHiddenElements: true }));
    expect(screen.getByTestId('drawer-content')).toBeOnTheScreen();
    expect(await pressBack()).toBe(true);

    expect(screen.queryByTestId('drawer-content')).toBeNull();
    expect(screen).toHavePathname(`/c/${CITED_ID}`);
  });

  it('hors de l’écran de la discussion citée, le retour du système ne ramène plus à celle de départ', async () => {
    startServer();
    await openStart();
    await touchCited();
    await waitForCited();
    await fireEvent.press(screen.getByTestId('drawer-edge-swipe', { includeHiddenElements: true }));
    await fireEvent.press(
      within(screen.getByTestId('drawer-content')).getByRole('button', {
        name: 'Nouvelle discussion',
      }),
    );
    expect(screen).toHavePathname('/');

    expect(await pressBack()).toBe(true);

    // Le retour du menu : l'écran visité juste avant.
    expect(screen).toHavePathname(`/c/${CITED_ID}`);
  });

  it('ignore un retour qui n’est pas un identifiant : l’en-tête garde ☰', async () => {
    startServer();
    await renderRouter('./src/app', {
      initialUrl: `/c/${CITED_ID}?message=${cited.messageId}&from=ailleurs`,
    });
    await waitForCited();

    expect(screen.getByRole('button', { name: 'Ouvrir le menu' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Retour à la discussion' })).toBeNull();
    expect(await pressBack()).toBe(false);
    // Le message cité, lui, est valable.
    await waitFor(() => {
      expect(citedHighlight()).not.toBeNull();
    });
  });

  it('ignore un message cité répété dans l’adresse : rien n’est mis en évidence', async () => {
    startServer();
    await renderRouter('./src/app', {
      initialUrl: `/c/${CITED_ID}?message=${cited.messageId}&message=${cited.messageId}&from=${CONVERSATION_ID}`,
    });
    await waitForCited();

    expect(screen.getByRole('button', { name: 'Retour à la discussion' })).toBeOnTheScreen();
    expect(citedHighlight()).toBeNull();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
  });

  it('si le message cité n’est plus dans la discussion, elle s’ouvre quand même, sans mise en évidence', async () => {
    startServer((request) =>
      request.path === `/conversations/${CITED_ID}/messages`
        ? json({ messages: earlier().filter((item) => item.id !== cited.messageId) })
        : undefined,
    );
    await openStart();
    await touchCited();

    expect(await screen.findByText('Bonne dégustation !')).toBeOnTheScreen();
    expect(screen).toHavePathname(`/c/${CITED_ID}`);
    expect(citedHighlight()).toBeNull();
    expect(mockScrollToIndex).not.toHaveBeenCalled();
  });

  it('pendant que Murphy écrit, la ligne ne se touche pas et la réponse continue ; à la fin, elle ouvre la discussion', async () => {
    const streams: FakeStream[] = [];
    const requests = startServer((request) => {
      if (request.method !== 'POST') return undefined;
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    });
    await openStart();
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Et la cuisson ?');
    await fireEvent.press(screen.getByRole('button', { name: 'Envoyer' }));
    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });
    const stream = streams[0];
    if (stream === undefined) throw new Error('Flux absent');
    stream.push(startEvent, delta('Une heure à 180 °C.'));
    expect(await screen.findByText('Une heure à 180 °C.')).toBeOnTheScreen();

    await touchCited();

    const row = screen.getByTestId('source-1');
    expect(row.props['accessibilityState']).toMatchObject({ disabled: true });
    expect(requests.some((r) => r.path === `/conversations/${CITED_ID}/messages`)).toBe(false);
    expect(stream.aborted()).toBe(false);
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);

    stream.push(done);
    stream.close();
    await waitFor(() => {
      expect(screen.getByTestId('source-1').props['accessibilityState']).toMatchObject({
        disabled: false,
      });
    });
    await fireEvent.press(screen.getByTestId('source-1'));

    await waitFor(() => {
      expect(screen).toHavePathname(`/c/${CITED_ID}`);
    });
  });

  it('supprimée depuis : la ligne devient grise, « Discussion supprimée », et l’appli reste là', async () => {
    const requests = startServer((request) =>
      request.path === `/conversations/${CITED_ID}/messages`
        ? envelope(404, 'not_found', 'Conversation introuvable.')
        : undefined,
    );
    await openStart();

    await touchCited();

    const row = screen.getByTestId('source-1');
    expect(await within(row).findByText('Discussion supprimée')).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen).toHavePathname(`/c/${CONVERSATION_ID}`);
    expect(screen.getByText('C’était quoi la recette du far ?')).toBeOnTheScreen();
    expect(useConversationStore.getState().redirect).toBeNull();

    // Ne se touche plus : rien n'est redemandé au serveur.
    const reads = requests.filter((r) => r.path === `/conversations/${CITED_ID}/messages`).length;
    await fireEvent.press(row);
    expect(requests.filter((r) => r.path === `/conversations/${CITED_ID}/messages`)).toHaveLength(
      reads,
    );
  });
});
