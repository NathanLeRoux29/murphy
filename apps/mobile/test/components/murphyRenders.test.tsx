import { render, screen } from '@testing-library/react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';

/** How many times the mascot's `Svg` rendered. */
const mockSvgRenders = { count: 0 };

jest.mock('react-native-svg', () => {
  const actual = jest.requireActual<typeof import('react-native-svg')>('react-native-svg');
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  function CountedSvg(props: import('react').ComponentProps<typeof actual.default>) {
    mockSvgRenders.count += 1;
    return createElement(actual.default, props);
  }
  return { ...actual, __esModule: true, default: CountedSvg };
});

beforeEach(() => {
  mockSvgRenders.count = 0;
});

describe('coût de la mascotte dans une réponse', () => {
  it('ne redessine la mascotte que quand son humeur change, pas à chaque delta', async () => {
    const onCopy = jest.fn();
    await render(<AssistantMessage content="" status="streaming" onCopy={onCopy} />);

    // En « réfléchit » : le dessin, ses yeux qui cherchent et sa bulle de pensée (#261).
    const thinking = mockSvgRenders.count;
    expect(thinking).toBeGreaterThanOrEqual(1);

    await screen.rerender(
      <AssistantMessage content="premier mot" status="streaming" onCopy={onCopy} />,
    );
    // En « écrit » : le crayon s'est monté en plus.
    const writing = mockSvgRenders.count;
    expect(writing).toBeGreaterThanOrEqual(thinking + 1);

    let content = 'premier mot';
    for (let i = 0; i < 20; i += 1) {
      content += ` mot${String(i)}`;
      await screen.rerender(
        <AssistantMessage content={content} status="streaming" onCopy={onCopy} />,
      );
    }
    expect(mockSvgRenders.count).toBe(writing);
    expect(screen.getByText(content.trim())).toBeOnTheScreen();

    await screen.rerender(<AssistantMessage content={content} status="complete" onCopy={onCopy} />);
    // Fini : au plus le dessin redessiné, le crayon est parti.
    expect(mockSvgRenders.count).toBeLessThanOrEqual(writing + 1);
  });
});
