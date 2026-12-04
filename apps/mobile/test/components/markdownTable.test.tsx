import { render, screen } from '@testing-library/react-native';
import { Dimensions, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { MIN_COLUMN_WIDTH, REPLY_PADDING } from '../../src/components/markdown';

/** The width the text of a reply takes: the screen, less the margins of the cell. */
const replyWidth = Dimensions.get('window').width - 2 * REPLY_PADDING;

/** The line on the left of a table, which its columns leave room for. */
const TABLE_BORDER = 1;

function table(columns: number, alignment = '---'): string {
  const cells = (prefix: string) =>
    Array.from({ length: columns }, (_, index) => `${prefix} ${String(index + 1)}`);
  return [
    `| ${cells('Titre').join(' | ')} |`,
    `| ${Array<string>(columns).fill(alignment).join(' | ')} |`,
    `| ${cells('Valeur').join(' | ')} |`,
  ].join('\n');
}

async function renderReply(content: string) {
  await render(<AssistantMessage content={content} status="complete" onCopy={jest.fn()} />);
}

function flat(style: unknown): ViewStyle & TextStyle {
  return StyleSheet.flatten(style as ViewStyle & TextStyle) ?? {};
}

function cellWidths(): number[] {
  return screen
    .getAllByTestId('reply-table-cell')
    .map((cell) => flat(cell.props['style']).width as number);
}

describe('tableau dans une réponse (#206)', () => {
  it.each([2, 3, 4])(
    'montre les %i colonnes d’un petit tableau dans la largeur de la réponse',
    async (columns) => {
      await renderReply(table(columns));

      for (let column = 1; column <= columns; column += 1) {
        expect(screen.getByText(`Titre ${String(column)}`)).toBeOnTheScreen();
        expect(screen.getByText(`Valeur ${String(column)}`)).toBeOnTheScreen();
      }
      const widths = cellWidths();
      expect(widths).toHaveLength(2 * columns);
      expect(new Set(widths).size).toBe(1);
      const width = widths[0] ?? Infinity;
      // Les colonnes et la bordure tiennent dans la réponse : rien n'est coupé, rien ne défile.
      expect(columns * width + TABLE_BORDER).toBeLessThanOrEqual(replyWidth);
      expect(columns * width + TABLE_BORDER).toBeGreaterThan(replyWidth - columns);
    },
  );

  it('range les cellules d’une ligne côte à côte', async () => {
    await renderReply(table(3));

    const [cell] = screen.getAllByTestId('reply-table-cell');
    expect(flat(cell?.parent?.props['style']).flexDirection).toBe('row');
  });

  it('garde l’alignement des colonnes', async () => {
    await renderReply('| G | C | D |\n|:-|:-:|-:|\n| g | c | d |');

    expect(flat(screen.getByText('g').props['style']).textAlign).toBe('left');
    expect(flat(screen.getByText('c').props['style']).textAlign).toBe('center');
    expect(flat(screen.getByText('d').props['style']).textAlign).toBe('right');
  });

  it('fait défiler un tableau trop large, sa barre de défilement toujours affichée', async () => {
    const columns = Math.ceil(replyWidth / MIN_COLUMN_WIDTH) + 1;
    await renderReply(table(columns));

    expect(cellWidths().every((width) => width === MIN_COLUMN_WIDTH)).toBe(true);
    expect(columns * MIN_COLUMN_WIDTH).toBeGreaterThan(replyWidth);
    const scroller = screen.getByTestId('reply-table');
    expect(scroller.props['horizontal']).toBe(true);
    // Sur Android, la barre ne reste affichée au repos qu'avec `persistentScrollbar`.
    expect(scroller.props['persistentScrollbar']).toBe(true);
    expect(screen.getByText(`Valeur ${String(columns)}`)).toBeOnTheScreen();
  });
});
