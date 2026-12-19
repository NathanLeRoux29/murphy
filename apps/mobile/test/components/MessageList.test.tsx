import type { FlashListProps } from '@shopify/flash-list';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { Ref } from 'react';
import { AccessibilityInfo } from 'react-native';

import { MessageList } from '../../src/components/MessageList';
import { useSettingsStore } from '../../src/settings/store';
import { useMessageStore, type ActivityStep, type ChatMessage } from '../../src/state/messages';
import { useVoiceStore } from '../../src/state/voice';
import { useSpeechStore } from '../../src/voice/speech';
import { MIN_TOUCH } from '../../src/theme';
import { source } from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';

/** Each time a reply's Markdown is prepared again, to be rendered whole. */
const mockReplyMarkdown = jest.fn();
jest.mock('../../src/components/markdown', () => {
  const actual = jest.requireActual<typeof import('../../src/components/markdown')>(
    '../../src/components/markdown',
  );
  return {
    ...actual,
    replyMarkdown: (...args: Parameters<typeof actual.replyMarkdown>) => {
      mockReplyMarkdown();
      return actual.replyMarkdown(...args);
    },
  };
});

/** The props of each FlashList render; the real FlashList still renders the cells. */
const flashListProps: FlashListProps<string>[] = [];
/** What the list asks of the FlashList it holds through its ref. */
const mockOpenDocument = jest.fn();
jest.mock('../../src/documents/open', () => ({
  ...jest.requireActual<typeof import('../../src/documents/open')>('../../src/documents/open'),
  openDocument: (...args: unknown[]) => mockOpenDocument(...args) as unknown,
}));

const mockScrollToEnd = jest.fn();
const mockScrollToIndex = jest.fn(() => Promise.resolve());
/** Where FlashList laid out each cell: none by default, as before any layout. */
const mockGetLayout = jest.fn<
  { x: number; y: number; width: number; height: number } | undefined,
  [number]
>(() => undefined);
/** How far the list is scrolled, and how tall it is on the screen. */
const mockScroll = { offset: 0, windowHeight: 600 };
jest.mock('@shopify/flash-list', () => {
  const actual = jest.requireActual<typeof import('@shopify/flash-list')>('@shopify/flash-list');
  const { createElement, useImperativeHandle } =
    jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    FlashList: ({ ref, ...props }: FlashListProps<string> & { ref?: Ref<unknown> }) => {
      flashListProps.push(props);
      useImperativeHandle(
        ref,
        () => ({
          scrollToEnd: mockScrollToEnd,
          scrollToIndex: mockScrollToIndex,
          getLayout: mockGetLayout,
          getFirstItemOffset: () => 0,
          getAbsoluteLastScrollOffset: () => mockScroll.offset,
          getWindowSize: () => ({ width: 400, height: mockScroll.windowHeight }),
        }),
        [],
      );
      return createElement(actual.FlashList<string>, props);
    },
  };
});

function chat(
  key: string,
  role: ChatMessage['role'],
  content: string,
  status: ChatMessage['status'] = 'complete',
): ChatMessage {
  return { key, id: key, role, content, status };
}

function lastProps(): FlashListProps<string> {
  const props = flashListProps.at(-1);
  if (props === undefined) throw new Error('FlashList non rendue');
  return props;
}

/** The store as the app creates it, put back after these tests. */
const initialState = useMessageStore.getState();
const retryMock = jest.fn(() => true);
const sendMock = jest.fn(() => true);
const resendMock = jest.fn(() => true);

beforeEach(() => {
  flashListProps.length = 0;
  mockScrollToEnd.mockClear();
  mockScrollToIndex.mockClear();
  mockGetLayout.mockReset();
  mockGetLayout.mockReturnValue(undefined);
  mockScroll.offset = 0;
  mockScroll.windowHeight = 600;
  retryMock.mockClear();
  sendMock.mockClear();
  resendMock.mockClear();
  useMessageStore.setState({
    keys: ['u1', 'a1'],
    messages: { u1: chat('u1', 'user', 'Question'), a1: chat('a1', 'assistant', 'Réponse') },
    replying: false,
    retry: retryMock,
    send: sendMock,
    resend: resendMock,
  });
});

afterAll(() => {
  useMessageStore.setState(initialState, true);
});

/** Puts these messages in the store, in this order. */
function showMessages(...items: ChatMessage[]): void {
  useMessageStore.setState({
    keys: items.map((item) => item.key),
    messages: Object.fromEntries(items.map((item) => [item.key, item])),
  });
}

function retryButtons() {
  return screen.queryAllByRole('button', { name: 'Réessayer la réponse' });
}

describe('liste des messages', () => {
  it('donne les clés des messages à FlashList, la clé servant d’identifiant', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    const props = lastProps();
    expect(props.data).toBe(useMessageStore.getState().keys);
    expect(props.keyExtractor?.('a1', 1)).toBe('a1');
    expect(await screen.findByText('Question')).toBeOnTheScreen();
    expect(await screen.findByText('Réponse')).toBeOnTheScreen();
  });

  it('commence en bas et suit le bas quand du texte arrive', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    const position = lastProps().maintainVisibleContentPosition;
    expect(position).toMatchObject({ startRenderingFromBottom: true });
    // Un cinquième d'écran : le même seuil fait apparaître le bouton « tout en bas ».
    expect(position?.autoscrollToBottomThreshold).toBe(0.2);
    expect(position?.disabled).not.toBe(true);
  });

  describe('la dernière cellule qui grandit', () => {
    /** The height FlashList measured for each cell, by index. */
    const heights = new Map<number, number>();

    beforeEach(() => {
      heights.clear();
      mockGetLayout.mockImplementation((index) => {
        const height = heights.get(index);
        return height === undefined ? undefined : { x: 0, y: index * 300, width: 400, height };
      });
    });

    /** FlashList has measured the cells again and committed their layout. */
    async function commitLayout() {
      await act(() => {
        lastProps().onCommitLayoutEffect?.();
      });
    }

    /** The list scrolled so that its top edge is `y` px below the top of 3 000 px of content. */
    async function scrollTo(y: number): Promise<void> {
      await fireEvent.scroll(screen.getByTestId('message-list'), {
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 400, height: 3_000 },
          layoutMeasurement: { width: 400, height: 600 },
        },
      });
    }

    it('suit le bas quand une carte agrandit d’un coup la réponse, la liste étant en bas', async () => {
      // FlashList ne suit le bas que si la cellule grandit de moins d'un cinquième d'écran, et
      // seulement loin d'un défilement (100 ms) : une carte qui arrive d'un coup lui échappe.
      heights.set(1, 200);
      await render(<MessageList onCopy={jest.fn()} />);
      await commitLayout();
      expect(mockScrollToEnd).not.toHaveBeenCalled();

      heights.set(1, 900);
      await commitLayout();

      expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
      expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });
      // Une mise en page de plus, sans croissance : rien.
      await commitLayout();
      expect(mockScrollToEnd).toHaveBeenCalledTimes(1);
    });

    it('ne bouge pas quand l’utilisateur est remonté lire plus haut', async () => {
      heights.set(1, 200);
      await render(<MessageList onCopy={jest.fn()} />);
      await commitLayout();
      await scrollTo(1_000);

      heights.set(1, 900);
      await commitLayout();

      expect(mockScrollToEnd).not.toHaveBeenCalled();
    });

    it('ne bouge pas quand c’est une autre cellule qui grandit', async () => {
      heights.set(0, 100);
      heights.set(1, 200);
      await render(<MessageList onCopy={jest.fn()} />);
      await commitLayout();

      heights.set(0, 700);
      await commitLayout();

      expect(mockScrollToEnd).not.toHaveBeenCalled();
    });

    it('laisse en place le message cité, ouvert depuis une autre discussion', async () => {
      heights.set(1, 200);
      await render(<MessageList onCopy={jest.fn()} citedMessage="a1" />);
      await commitLayout();

      heights.set(1, 900);
      await commitLayout();

      expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
      expect(mockScrollToEnd).not.toHaveBeenCalled();
    });

    it('un nouveau dernier message n’est pas une croissance : FlashList le suit déjà', async () => {
      heights.set(1, 200);
      await render(<MessageList onCopy={jest.fn()} />);
      await commitLayout();

      await act(() => {
        showMessages(
          chat('u1', 'user', 'Question'),
          chat('a1', 'assistant', 'Réponse'),
          chat('u2', 'user', 'Autre question'),
        );
      });
      heights.set(2, 900);
      await commitLayout();

      expect(mockScrollToEnd).not.toHaveBeenCalled();
    });
  });

  it('range les cellules par rôle, pour ne recycler une bulle qu’en bulle', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    const { getItemType } = lastProps();
    expect(getItemType?.('u1', 0)).toBe('user');
    expect(getItemType?.('a1', 1)).toBe('assistant');
  });
});

describe('sources sous une réponse', () => {
  const sources = [source(1, 'recettes.exemple.test', 'Recette fictive des crêpes')];

  it('montre la pastille d’une réponse qui cite des sources, pas des autres', async () => {
    showMessages(
      chat('u1', 'user', 'Question'),
      { ...chat('a1', 'assistant', 'Pâte [1].'), sources },
      chat('u2', 'user', 'Autre question'),
      chat('a2', 'assistant', 'Sans source.'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    // Toutes les cellules rendues (FlashList part du bas) avant de compter les pastilles.
    expect(await screen.findByText(/^Pâte /)).toBeOnTheScreen();
    expect(await screen.findByText('Sans source.')).toBeOnTheScreen();
    expect(screen.getAllByTestId('sources-pill')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '1 source' })).toBeOnTheScreen();
  });

  it('une liste dépliée ne passe pas à un autre message qui reprend la même cellule, recyclée', async () => {
    showMessages(chat('u1', 'user', 'Question'), {
      ...chat('a1', 'assistant', 'Pâte [1].'),
      sources,
    });
    await render(<MessageList onCopy={jest.fn()} />);
    await fireEvent.press(await screen.findByTestId('sources-pill'));
    expect(screen.getByText('Recette fictive des crêpes')).toBeOnTheScreen();
    const cell = screen.getByTestId('assistant-message');

    await act(() => {
      showMessages(chat('u1', 'user', 'Question'), {
        ...chat('a9', 'assistant', 'Autre [1].'),
        sources,
      });
    });

    expect(await screen.findByText(/^Autre /)).toBeOnTheScreen();
    expect(screen.getByTestId('sources-pill')).toBeOnTheScreen();
    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
    // La cellule est recyclée, pas recréée.
    expect(screen.getByTestId('assistant-message')).toBe(cell);
  });

  describe('étapes de Murphy', () => {
    const activity = [{ label: 'a cherché « crêpes » sur internet', state: 'done' }] as const;

    it('le bouton d’une réponse avec outils déplie « Ce que Murphy a fait »', async () => {
      showMessages(chat('u1', 'user', 'Question'), {
        ...chat('a1', 'assistant', 'Voici.'),
        activity,
      });
      await render(<MessageList onCopy={jest.fn()} />);

      await fireEvent.press(await screen.findByRole('button', { name: '1 étape de Murphy' }));

      expect(screen.getByText('A cherché « crêpes » sur internet')).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: '1 étape de Murphy' }).props).toMatchObject({
        accessibilityState: { expanded: true },
      });
    });

    it('une liste dépliée ne passe pas à un autre message qui reprend la même cellule, recyclée', async () => {
      showMessages(chat('u1', 'user', 'Question'), {
        ...chat('a1', 'assistant', 'Voici.'),
        activity,
      });
      await render(<MessageList onCopy={jest.fn()} />);
      await fireEvent.press(await screen.findByTestId('steps-button'));
      expect(screen.getByText('Ce que Murphy a fait')).toBeOnTheScreen();
      const cell = screen.getByTestId('assistant-message');

      await act(() => {
        showMessages(chat('u1', 'user', 'Question'), {
          ...chat('a9', 'assistant', 'Autre.'),
          activity,
        });
      });

      expect(await screen.findByText('Autre.')).toBeOnTheScreen();
      expect(screen.getByTestId('steps-button')).toBeOnTheScreen();
      expect(screen.queryByText('Ce que Murphy a fait')).toBeNull();
      expect(screen.getByTestId('assistant-message')).toBe(cell);
    });

    describe('cellule recyclée pendant une réponse', () => {
      const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
      const random = jest.spyOn(Math, 'random');

      beforeEach(() => {
        announce.mockReset();
        announce.mockImplementation(() => undefined);
        random.mockReturnValue(0);
      });

      afterAll(() => {
        announce.mockRestore();
        random.mockRestore();
      });

      function accessory(): unknown {
        return screen.getByTestId(/^murphy-accessory-/, { includeHiddenElements: true }).props[
          'testID'
        ];
      }

      async function recycle(activity: ActivityStep[]) {
        await act(() => {
          showMessages(chat('u1', 'user', 'Question'), {
            ...chat('a9', 'assistant', '', 'streaming'),
            activity,
          });
        });
      }

      it('ne dit pas ce que montre déjà l’autre message', async () => {
        showMessages(chat('u1', 'user', 'Question'), {
          ...chat('a1', 'assistant', '', 'streaming'),
          activity: [{ label: 'cherche « crêpes »', state: 'running', toolCallId: 'appel-1' }],
        });
        await render(<MessageList onCopy={jest.fn()} />);
        const cell = await screen.findByTestId('assistant-message');
        announce.mockClear();

        await recycle([
          { label: 'n’a pas pu lire la page', state: 'failed', toolCallId: 'appel-2' },
          { label: 'cherche « galettes »', state: 'running', toolCallId: 'appel-3' },
        ]);

        expect(await screen.findByText(/galettes/)).toBeOnTheScreen();
        expect(screen.getByTestId('assistant-message')).toBe(cell);
        expect(announce).not.toHaveBeenCalled();
      });

      it('tire un nouvel accessoire pour l’autre message', async () => {
        const searching: ActivityStep = { label: 'cherche', state: 'running', tool: 'web_search' };
        showMessages(chat('u1', 'user', 'Question'), {
          ...chat('a1', 'assistant', '', 'streaming'),
          activity: [searching],
        });
        await render(<MessageList onCopy={jest.fn()} />);
        await screen.findByTestId('assistant-message');
        const first = accessory();
        random.mockReturnValue(0.6);

        await recycle([searching]);

        expect(accessory()).not.toBe(first);
      });
    });
  });

  describe('numéros dans le texte', () => {
    const cited = [
      source(1, 'recettes.exemple.test', 'Recette fictive des crêpes'),
      source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive'),
    ];

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function renderCited() {
      showMessages(chat('u1', 'user', 'Question'), {
        ...chat('a1', 'assistant', 'Pâte [1], beurre [2].'),
        sources: cited,
      });
      await render(<MessageList onCopy={jest.fn()} />);
    }

    function number(n: number) {
      return screen.getByRole('button', { name: new RegExp(`^Source ${String(n)} : `) });
    }

    function selected(n: number): boolean {
      const state = screen.getByTestId(`source-${String(n)}`).props['accessibilityState'] as
        { selected?: boolean } | undefined;
      return state?.selected === true;
    }

    async function advance(ms: number) {
      await act(() => {
        jest.advanceTimersByTime(ms);
      });
    }

    it('toucher un numéro déplie la liste et met sa source en évidence', async () => {
      await renderCited();
      expect(await screen.findByTestId('sources-pill')).toBeOnTheScreen();
      expect(screen.queryByTestId('source-1')).toBeNull();

      await fireEvent.press(number(2));

      expect(screen.getByTestId('source-1')).toBeOnTheScreen();
      expect(selected(2)).toBe(true);
      expect(selected(1)).toBe(false);
    });

    it('la mise en évidence s’efface au bout de 1,6 s, la liste restant dépliée', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));

      await advance(1599);
      expect(selected(2)).toBe(true);
      await advance(1);

      expect(selected(2)).toBe(false);
      expect(screen.getByTestId('source-2')).toBeOnTheScreen();
    });

    it('un autre numéro déplace la mise en évidence et relance les 1,6 s', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));
      await advance(1000);

      await fireEvent.press(number(1));
      expect(selected(1)).toBe(true);
      expect(selected(2)).toBe(false);
      await advance(1000);
      expect(selected(1)).toBe(true);
      await advance(600);

      expect(selected(1)).toBe(false);
    });

    it('toucher de nouveau le même numéro relance les 1,6 s', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));
      await advance(1000);

      await fireEvent.press(number(2));
      await advance(1000);
      expect(selected(2)).toBe(true);
      await advance(600);

      expect(selected(2)).toBe(false);
    });

    it('une source mise en évidence ne passe pas à un autre message qui reprend la cellule', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));
      const cell = screen.getByTestId('assistant-message');

      await act(() => {
        showMessages(chat('u1', 'user', 'Question'), {
          ...chat('a9', 'assistant', 'Autre [1], encore [2].'),
          sources: cited,
        });
      });
      expect(await screen.findByText(/^Autre /)).toBeOnTheScreen();
      // La cellule est recyclée : sa liste repart repliée, et la pastille la déplie sans rien
      // mettre en évidence.
      expect(screen.getByTestId('assistant-message')).toBe(cell);
      expect(screen.queryByTestId('source-2')).toBeNull();
      await fireEvent.press(screen.getByTestId('sources-pill'));

      expect(selected(2)).toBe(false);
    });

    it('démontée, la cellule ne laisse aucun minuteur derrière elle', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));
      expect(jest.getTimerCount()).toBeGreaterThan(0);

      await screen.unmount();

      expect(jest.getTimerCount()).toBe(0);
    });

    it('replier la pastille efface la mise en évidence', async () => {
      await renderCited();
      await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));

      await fireEvent.press(screen.getByTestId('sources-pill'));
      expect(screen.queryByTestId('source-2')).toBeNull();
      await fireEvent.press(screen.getByTestId('sources-pill'));

      expect(selected(2)).toBe(false);
    });

    it('déplier et replier la pastille ne refait pas le rendu du texte de la réponse', async () => {
      await renderCited();
      const pill = await screen.findByTestId('sources-pill');
      mockReplyMarkdown.mockClear();

      await fireEvent.press(pill);
      await fireEvent.press(pill);

      expect(mockReplyMarkdown).not.toHaveBeenCalled();
    });

    it('deux touchers sur la pastille avant le rendu suivant comptent pour deux', async () => {
      await renderCited();
      const pill = await screen.findByTestId('sources-pill');

      await act(async () => {
        await Promise.all([fireEvent.press(pill), fireEvent.press(pill)]);
      });

      // Dépliée puis repliée : la liste est fermée, comme avant.
      expect(screen.queryByTestId('source-1')).toBeNull();
    });

    it('l’action « Afficher la source 2 » de la cellule déplie la liste et met la source en évidence', async () => {
      await renderCited();
      const cell = await screen.findByTestId('assistant-message');
      expect(cell.props['accessibilityActions']).toContainEqual({
        name: 'source-2',
        label: 'Afficher la source 2',
      });

      await fireEvent(cell, 'accessibilityAction', { nativeEvent: { actionName: 'source-2' } });

      expect(screen.getByTestId('source-1')).toBeOnTheScreen();
      expect(selected(2)).toBe(true);
      expect(selected(1)).toBe(false);
    });

    describe('défilement jusqu’à la liste des sources', () => {
      /**
       * The reply, second cell of the list, as FlashList measures it: from 300 px, 200 px tall,
       * 400 px with its list of sources open. The screen shows 600 px: the cell fits in it
       * closed (to 500 px), not open (to 700 px).
       */
      beforeEach(() => {
        mockGetLayout.mockImplementation((index) =>
          index === 1
            ? {
                x: 0,
                y: 300,
                width: 400,
                height: sourcesOpen() ? 400 : 200,
              }
            : undefined,
        );
      });

      /** Whether the list of sources is open — closed while the first render is under way. */
      function sourcesOpen(): boolean {
        try {
          return screen.queryByTestId('source-1') !== null;
        } catch {
          return false;
        }
      }

      /** FlashList has measured the cells again and committed their layout. */
      async function commitLayout() {
        await act(() => {
          lastProps().onCommitLayoutEffect?.();
        });
      }

      it('une fois la cellule remesurée, amène en vue la liste dépliée sous l’écran', async () => {
        await renderCited();

        await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));

        // Le bas de la cellule, sous la liste des sources, vient au bas de l'écran ; une seule
        // fois, d'après sa nouvelle hauteur.
        expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
        expect(mockScrollToIndex).toHaveBeenCalledWith(
          expect.objectContaining({ index: 1, viewPosition: 1 }),
        );
        // Une mise en page suivante ne fait plus défiler, et la liste ne file pas tout en bas.
        await commitLayout();
        expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
        expect(mockScrollToEnd).not.toHaveBeenCalled();
      });

      it('ne défile pas quand la liste dépliée est déjà à l’écran', async () => {
        mockScroll.offset = 100;
        await renderCited();

        await fireEvent.press(await screen.findByRole('button', { name: /^Source 2 : / }));
        await commitLayout();

        expect(mockScrollToIndex).not.toHaveBeenCalled();
      });

      it('défile tout de suite quand la liste était déjà dépliée, hors de l’écran', async () => {
        await renderCited();
        await fireEvent.press(await screen.findByTestId('sources-pill'));
        await commitLayout();

        await fireEvent.press(number(1));

        expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
        expect(mockScrollToIndex).toHaveBeenCalledWith(
          expect.objectContaining({ index: 1, viewPosition: 1 }),
        );
      });

      it('déplier la liste par la pastille ne fait pas défiler', async () => {
        await renderCited();

        await fireEvent.press(await screen.findByTestId('sources-pill'));
        await commitLayout();

        expect(mockScrollToIndex).not.toHaveBeenCalled();
      });
    });
  });
});

describe('ligne « Murphy a retenu » sous une réponse', () => {
  it('montre ce que Murphy a retenu pendant la réponse, pas sous les autres', async () => {
    showMessages(
      chat('u1', 'user', 'J’habite à Annecy.'),
      {
        ...chat('a1', 'assistant', 'Noté.'),
        memory: [
          {
            id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
            kind: 'saved',
            factId: '3f1c2b4a-5d6e-4f70-8a9b-000000000001',
            text: 'Habite à Annecy',
            undone: false,
          },
        ],
      },
      chat('u2', 'user', 'Merci'),
      chat('a2', 'assistant', 'De rien.'),
    );

    await render(<MessageList onCopy={jest.fn()} />);

    // Toutes les cellules rendues (FlashList part du bas) avant de compter les lignes.
    expect(await screen.findByText('Noté.')).toBeOnTheScreen();
    expect(await screen.findByText('De rien.')).toBeOnTheScreen();
    expect(screen.getAllByRole('button', { name: /^Murphy a retenu/ })).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Murphy a retenu : Habite à Annecy' }),
    ).toBeOnTheScreen();
  });
});

describe('« Réessayer » sous la dernière réponse', () => {
  it.each(['error', 'interrupted'] as const)(
    'la dernière réponse %s propose « Réessayer », qui appelle la reprise, pas un envoi',
    async (status) => {
      showMessages(chat('u1', 'user', 'Question'), chat('a1', 'assistant', 'Il faut', status));
      await render(<MessageList onCopy={jest.fn()} />);

      expect(retryButtons()).toHaveLength(1);
      await fireEvent.press(screen.getByRole('button', { name: 'Réessayer la réponse' }));

      expect(retryMock).toHaveBeenCalledTimes(1);
      expect(sendMock).not.toHaveBeenCalled();
      expect(resendMock).not.toHaveBeenCalled();
    },
  );

  it('seule la dernière réponse en propose un : le serveur ne reprend que celle-là', async () => {
    showMessages(
      chat('u1', 'user', 'Question'),
      chat('a1', 'assistant', 'Première, coupée', 'interrupted'),
      chat('u2', 'user', 'Autre question'),
      chat('a2', 'assistant', '', 'error'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    // Toutes les cellules rendues (FlashList part du bas) avant de compter les boutons.
    expect(await screen.findByText('Première, coupée')).toBeOnTheScreen();
    expect(retryButtons()).toHaveLength(1);
    expect(screen.getByText("Murphy n'a pas pu répondre.")).toBeOnTheScreen();
    // Celle qui n'est plus la dernière garde sa mention, sans bouton.
    expect(screen.getByText('Réponse interrompue.')).toBeOnTheScreen();
  });

  it('aucun bouton quand la dernière réponse est complète', async () => {
    showMessages(
      chat('u1', 'user', 'Question'),
      chat('a1', 'assistant', 'Coupée', 'interrupted'),
      chat('u2', 'user', 'Autre'),
      chat('a2', 'assistant', 'Complète'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Coupée')).toBeOnTheScreen();
    expect(screen.getByText('Complète')).toBeOnTheScreen();
    expect(retryButtons()).toHaveLength(0);
  });

  it('un message non envoyé à la fin n’empêche pas de reprendre la réponse d’avant', async () => {
    showMessages(
      chat('u1', 'user', 'Question'),
      chat('a1', 'assistant', '', 'error'),
      chat('local-user-1', 'user', 'Pas parti', 'unsent'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    // FlashList rend les cellules en partant du bas : la réponse arrive après le message.
    expect(await screen.findByText("Murphy n'a pas pu répondre.")).toBeOnTheScreen();
    expect(retryButtons()).toHaveLength(1);
    expect(screen.getByText('Non envoyé ·')).toBeOnTheScreen();
  });

  it('aucun bouton quand le dernier message est celui de l’utilisateur', async () => {
    showMessages(
      chat('a0', 'assistant', '', 'error'),
      chat('local-user-1', 'user', 'En vérification'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText("Murphy n'a pas pu répondre.")).toBeOnTheScreen();
    expect(screen.getByText('En vérification')).toBeOnTheScreen();
    expect(retryButtons()).toHaveLength(0);
  });

  it('le bouton disparaît quand la reprise commence', async () => {
    showMessages(chat('u1', 'user', 'Question'), chat('a1', 'assistant', 'Il faut', 'interrupted'));
    await render(<MessageList onCopy={jest.fn()} />);
    expect(retryButtons()).toHaveLength(1);

    await act(() => {
      useMessageStore.setState({
        replying: true,
        messages: {
          ...useMessageStore.getState().messages,
          a1: chat('a1', 'assistant', 'Il faut', 'retrying'),
        },
      });
    });

    expect(retryButtons()).toHaveLength(0);
  });
});

describe('bouton « tout en bas »', () => {
  const SCREEN = 800;
  const CONTENT = 3_000;

  /** The list scrolled so that its top edge is `y` px below the top of its content. */
  async function scrollTo(y: number): Promise<void> {
    await fireEvent.scroll(screen.getByTestId('message-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y },
        contentSize: { width: 400, height: CONTENT },
        layoutMeasurement: { width: 400, height: SCREEN },
      },
    });
  }

  function scrollButton() {
    return screen.queryByRole('button', { name: 'Défiler tout en bas' });
  }

  it('n’apparaît pas tant que la liste est en bas', async () => {
    await render(<MessageList onCopy={jest.fn()} />);
    expect(scrollButton()).toBeNull();

    await scrollTo(CONTENT - SCREEN);

    expect(scrollButton()).toBeNull();
  });

  it('apparaît quand l’utilisateur remonte, et ramène la liste en bas', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    await scrollTo(1_000);

    await fireEvent.press(screen.getByRole('button', { name: 'Défiler tout en bas' }));
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: true });
  });

  it('a une zone tactile d’au moins 44 px et une flèche pour seul contenu', async () => {
    await render(<MessageList onCopy={jest.fn()} />);
    await scrollTo(0);

    const button = screen.getByRole('button', { name: 'Défiler tout en bas' });
    expect(button).toHaveStyle({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });
    // La flèche est une icône Lucide, pour l'œil seulement.
    expect(screen.getByTestId('to-bottom-icon', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('reste caché à 0,15 écran du bas, là où la liste suit encore le texte', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    await scrollTo(CONTENT - SCREEN - SCREEN * 0.15);

    expect(scrollButton()).toBeNull();
  });

  it('apparaît à 0,25 écran du bas, là où la liste ne suit plus le texte', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    await scrollTo(CONTENT - SCREEN - SCREEN * 0.25);

    expect(scrollButton()).toBeOnTheScreen();
  });

  it('disparaît quand l’utilisateur revient en bas', async () => {
    await render(<MessageList onCopy={jest.fn()} />);
    await scrollTo(1_000);
    expect(scrollButton()).toBeOnTheScreen();

    await scrollTo(CONTENT - SCREEN);

    expect(scrollButton()).toBeNull();
  });

  it('n’apparaît pas pour une conversation plus courte que l’écran', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    await fireEvent.scroll(screen.getByTestId('message-list'), {
      nativeEvent: {
        contentOffset: { x: 0, y: 0 },
        contentSize: { width: 400, height: 300 },
        layoutMeasurement: { width: 400, height: SCREEN },
      },
    });

    expect(scrollButton()).toBeNull();
  });
});

describe('photos des messages', () => {
  const photo = (n: number) => ({
    id: `00000000-0000-4000-8000-0000000000c${String(n)}`,
    width: 1600,
    height: 1200,
  });
  const initialSettings = useSettingsStore.getState().settings;

  beforeEach(() => {
    useSettingsStore.setState({ settings: TEST_SETTINGS });
  });

  afterAll(() => {
    useSettingsStore.setState({ settings: initialSettings });
  });

  it('montre les photos d’un message en grille, chargées du serveur avec le code d’accès', async () => {
    showMessages(
      { ...chat('u1', 'user', 'Lequel ?'), photos: [photo(1), photo(2)] },
      chat('a1', 'assistant', 'Le muesli.'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByTestId('photo-grid')).toBeOnTheScreen();
    expect(screen.getByTestId('photo-image-1').props).toMatchObject({
      source: {
        uri: `${TEST_SETTINGS.serverUrl}/photos/${photo(2).id}`,
        headers: { Authorization: `Bearer ${TEST_SETTINGS.accessToken}` },
      },
    });
    expect(screen.getByText('Lequel ?')).toBeOnTheScreen();
  });

  it('un message envoyé d’ici montre ses photos depuis le téléphone, une roue pendant leur envoi', async () => {
    const local = (n: number) => ({
      uri: `file:///cache/${String(n)}.jpg`,
      width: 1600,
      height: 1200,
    });
    showMessages({
      ...chat('local-user-1', 'user', 'Lequel ?', 'sending'),
      id: null,
      localPhotos: [local(1), local(2)],
    });
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByTestId('photo-image-1')).toHaveProp('source', {
      uri: 'file:///cache/2.jpg',
    });
    expect(screen.getAllByTestId('photo-busy')).toHaveLength(2);

    await act(() => {
      showMessages({
        ...chat('local-user-1', 'user', 'Lequel ?'),
        id: null,
        localPhotos: [local(1), local(2)],
        photos: [photo(1), photo(2)],
      });
    });

    // Reçues par le serveur : toujours celles du téléphone, sans rien charger, sans roue.
    expect(screen.getByTestId('photo-image-1')).toHaveProp('source', {
      uri: 'file:///cache/2.jpg',
    });
    expect(screen.queryByTestId('photo-busy')).toBeNull();
  });

  it('un message sans photo garde sa bulle de texte', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Question')).toBeOnTheScreen();
    expect(screen.queryByTestId('photo-grid')).toBeNull();
  });

  it('une liste de photos vide compte comme aucune photo : ni grille, ni vignette fantôme', async () => {
    showMessages({ ...chat('u1', 'user', 'Question'), photos: [] });
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Question')).toBeOnTheScreen();
    expect(screen.queryByTestId('photo-grid')).toBeNull();
    expect(screen.queryByTestId('photo-image-0')).toBeNull();
  });

  it('la réponse qui attend dit « Murphy regarde tes photos… » selon le message d’avant', async () => {
    showMessages(
      { ...chat('u1', 'user', ''), photos: [photo(1)] },
      chat('a1', 'assistant', 'Une assiette de pâtes.'),
      { ...chat('u2', 'user', 'Et celles-ci ?'), photos: [photo(2), photo(3)] },
      chat('a2', 'assistant', '', 'streaming'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Murphy regarde tes photos…')).toBeOnTheScreen();
    expect(screen.queryByText('Murphy regarde ta photo…')).toBeNull();
  });

  it('pendant « Réessayer » aussi', async () => {
    showMessages(
      { ...chat('u1', 'user', ''), photos: [photo(1)] },
      chat('a1', 'assistant', 'Une assiette.', 'retrying'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Murphy regarde ta photo…')).toBeOnTheScreen();
  });

  it('suit les réglages : un nouveau code d’accès charge les photos avec lui', async () => {
    showMessages({ ...chat('u1', 'user', ''), photos: [photo(1)] });
    await render(<MessageList onCopy={jest.fn()} />);
    expect(await screen.findByTestId('photo-image-0')).toBeOnTheScreen();

    await act(() => {
      useSettingsStore.setState({
        settings: { serverUrl: 'http://192.168.1.20:3000', accessToken: 'nouveau-code-de-test' },
      });
    });

    expect(screen.getByTestId('photo-image-0').props).toMatchObject({
      source: {
        uri: `http://192.168.1.20:3000/photos/${photo(1).id}`,
        headers: { Authorization: 'Bearer nouveau-code-de-test' },
      },
    });
  });
});

describe('haut-parleur des réponses (#414)', () => {
  const READY = {
    transcription: { ready: true, model: 'whisper' },
    speech: { ready: true, model: 'tts', voices: ['Serena', 'Aiden'], voice: 'Serena' },
  };
  const read = jest.fn();
  const stop = jest.fn();

  beforeEach(() => {
    read.mockClear();
    stop.mockClear();
    useVoiceStore.setState({ status: READY });
    useSpeechStore.setState({ reading: null, read, stop });
  });

  afterEach(() => {
    useVoiceStore.setState({ status: null });
  });

  it('sur chaque réponse finie : la lit en entier au toucher', async () => {
    showMessages(chat('u1', 'user', 'Question'), chat('a1', 'assistant', 'Il fait **beau**.'));
    await render(<MessageList onCopy={jest.fn()} />);

    await fireEvent.press(await screen.findByRole('button', { name: 'Écouter la réponse' }));

    expect(read).toHaveBeenCalledWith('a1', 'Il fait **beau**.');
  });

  it('pendant sa lecture : le carré l’arrête', async () => {
    useSpeechStore.setState({ reading: 'a1' });
    showMessages(chat('a1', 'assistant', 'Réponse'), chat('a2', 'assistant', 'Une autre'));
    await render(<MessageList onCopy={jest.fn()} />);

    await fireEvent.press(await screen.findByRole('button', { name: 'Arrêter la lecture' }));

    expect(stop).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    // L'autre réponse garde son haut-parleur : une seule lecture à la fois.
    expect(screen.getByRole('button', { name: 'Écouter la réponse' })).toBeOnTheScreen();
  });

  it.each([
    ['qui s’écrit encore', chat('a1', 'assistant', 'Il fait', 'streaming')],
    ['interrompue', chat('a1', 'assistant', 'Il fait', 'interrupted')],
    ['en erreur', chat('a1', 'assistant', '', 'error')],
  ])('pas de haut-parleur sur une réponse %s', async (_case, reply) => {
    showMessages(chat('u1', 'user', 'Question'), reply);
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Question')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Écouter la réponse' })).toBeNull();
  });

  it('pas de haut-parleur sur les messages de l’utilisateur, ni quand la voix n’est pas prête', async () => {
    useVoiceStore.setState({ status: { ...READY, speech: { ...READY.speech, ready: false } } });
    showMessages(chat('u1', 'user', 'Question'), chat('a1', 'assistant', 'Réponse'));
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Réponse')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Écouter la réponse' })).toBeNull();
  });
});

describe('documents des messages', () => {
  const document = (n: number) => ({
    id: `00000000-0000-4000-8000-0000000000d${String(n)}`,
    name: `contrat-${String(n)}.pdf`,
    kind: 'pdf' as const,
    bytes: 1200,
    pages: 12,
  });

  const initialSettings = useSettingsStore.getState().settings;

  beforeEach(() => {
    mockOpenDocument.mockReset();
    mockOpenDocument.mockResolvedValue('opened');
    useSettingsStore.setState({ settings: TEST_SETTINGS });
  });

  afterEach(() => {
    useSettingsStore.setState({ settings: initialSettings });
  });

  it('montre une carte par document dans la bulle du propriétaire', async () => {
    showMessages({ ...chat('u1', 'user', 'Résume'), documents: [document(1), document(2)] });
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('contrat-1.pdf')).toBeOnTheScreen();
    expect(screen.getByText('contrat-2.pdf')).toBeOnTheScreen();
    expect(screen.getAllByText('PDF · 12 pages')).toHaveLength(2);
  });

  it('toucher une carte ouvre le document avec les réglages de l’appli', async () => {
    showMessages({ ...chat('u1', 'user', ''), documents: [document(1)] });
    await render(<MessageList onCopy={jest.fn()} />);

    await fireEvent.press(await screen.findByTestId('document-card-0'));

    expect(mockOpenDocument).toHaveBeenCalledWith(TEST_SETTINGS, document(1));
  });

  it('la réponse qui attend dit « Murphy lit tes documents… »', async () => {
    showMessages(
      { ...chat('u1', 'user', ''), documents: [document(1), document(2)] },
      chat('a1', 'assistant', '', 'streaming'),
    );
    await render(<MessageList onCopy={jest.fn()} />);

    expect(await screen.findByText('Murphy lit tes documents…')).toBeOnTheScreen();
  });
});
