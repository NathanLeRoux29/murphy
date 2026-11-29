import type { FlashListProps } from '@shopify/flash-list';
import { render, screen } from '@testing-library/react-native';

import { MessageList } from '../../src/components/MessageList';
import { useMessageStore, type ChatMessage } from '../../src/state/messages';

/** The props of each FlashList render; the real FlashList still renders the cells. */
const flashListProps: FlashListProps<string>[] = [];
jest.mock('@shopify/flash-list', () => {
  const actual = jest.requireActual<typeof import('@shopify/flash-list')>('@shopify/flash-list');
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    FlashList: (props: FlashListProps<string>) => {
      flashListProps.push(props);
      return createElement(actual.FlashList<string>, props);
    },
  };
});

function chat(key: string, role: ChatMessage['role'], content: string): ChatMessage {
  return { key, id: key, role, content, status: 'complete' };
}

function lastProps(): FlashListProps<string> {
  const props = flashListProps.at(-1);
  if (props === undefined) throw new Error('FlashList non rendue');
  return props;
}

beforeEach(() => {
  flashListProps.length = 0;
  useMessageStore.setState({
    keys: ['u1', 'a1'],
    messages: { u1: chat('u1', 'user', 'Question'), a1: chat('a1', 'assistant', 'Réponse') },
  });
});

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
    expect(position?.autoscrollToBottomThreshold).toEqual(expect.any(Number));
    expect(position?.disabled).not.toBe(true);
  });

  it('range les cellules par rôle, pour ne recycler une bulle qu’en bulle', async () => {
    await render(<MessageList onCopy={jest.fn()} />);

    const { getItemType } = lastProps();
    expect(getItemType?.('u1', 0)).toBe('user');
    expect(getItemType?.('a1', 1)).toBe('assistant');
  });
});
