import type { Source } from '@murphy/shared';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Renderer } from 'react-native-marked';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { source } from '../fakeServer';

/*
 * The text of a reply coming in (#525): the blocks already finished keep their elements, only the
 * last one is read again at each piece of the stream, and the reply once over is rendered exactly
 * as if it had come in one go.
 */

const SOURCES: Source[] = [source(1, 'meteo.example')];
const onCopy = jest.fn<undefined, [string]>();

/** Replies of every kind of block: titles, lists, code with blank lines, a table, a citation. */
const REPLIES = [
  'Premier paragraphe.\n\nSecond paragraphe, plus long, sur deux lignes\nqui se suivent.',
  '# Titre\n\nUn texte **gras** et *penché* [1].\n\n## Sous-titre\n\n- un\n- deux\n\nFin.',
  'Liste aérée :\n\n1. un\n\n2. deux\n\n3. trois\n\nAprès la liste.',
  'Du code :\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nEt la suite.',
  '| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> Une citation\n\nFin du tableau.',
  '- un\n\n  suite indentée\n\n- deux\n\nFin.',
];

/** Renders the reply piece by piece, `size` characters at a time, then over. */
async function streamed(text: string, size: number): Promise<void> {
  await render(
    <AssistantMessage content="" status="streaming" sources={SOURCES} onCopy={onCopy} />,
  );
  for (let end = size; end < text.length + size; end += size) {
    await screen.rerender(
      <AssistantMessage
        content={text.slice(0, end)}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );
  }
  await screen.rerender(
    <AssistantMessage content={text} status="complete" sources={SOURCES} onCopy={onCopy} />,
  );
}

async function inOneGo(text: string): Promise<string> {
  await render(
    <AssistantMessage content={text} status="complete" sources={SOURCES} onCopy={onCopy} />,
  );
  const tree = JSON.stringify(screen.toJSON());
  await screen.unmount();
  return tree;
}

describe('the text of a reply coming in (#525)', () => {
  it.each(REPLIES)('is rendered at the end exactly as in one go: %j', async (text) => {
    const expected = await inOneGo(text);
    for (const size of [1, 7, 40]) {
      await streamed(text, size);
      expect(JSON.stringify(screen.toJSON())).toBe(expected);
      await screen.unmount();
    }
  });

  it('draws again only the last block at each piece, never the blocks already finished', async () => {
    const paragraph = jest.spyOn(Renderer.prototype, 'paragraph');
    await render(
      <AssistantMessage
        content={'Premier.\n\nSecond.\n\nTroi'}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );
    paragraph.mockClear();

    await screen.rerender(
      <AssistantMessage
        content={'Premier.\n\nSecond.\n\nTroisième.'}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );

    expect(paragraph).toHaveBeenCalledTimes(1);
    paragraph.mockRestore();
  });

  it('copies the whole reply as it is now on a long press on a source number', async () => {
    onCopy.mockClear();
    await render(
      <AssistantMessage
        content={'Selon [1].\n\nPuis'}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );
    await screen.rerender(
      <AssistantMessage
        content={'Selon [1].\n\nPuis la suite.'}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );

    await fireEvent(screen.getByTestId('citation-1'), 'longPress');

    expect(onCopy).toHaveBeenCalledWith('Selon [1].\n\nPuis la suite.');
  });

  it('keeps the elements of every block when the reply ends', async () => {
    await render(
      <AssistantMessage
        content={'Premier.\n\nSecond.'}
        status="streaming"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );
    const first = screen.getByText('Premier.');
    const last = screen.getByText('Second.');

    await screen.rerender(
      <AssistantMessage
        content={'Premier.\n\nSecond.'}
        status="complete"
        sources={SOURCES}
        onCopy={onCopy}
      />,
    );

    expect(screen.getByText('Premier.')).toBe(first);
    expect(screen.getByText('Second.')).toBe(last);
  });
});
