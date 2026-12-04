import { render, screen } from '@testing-library/react-native';
import { Dimensions, StyleSheet, type ViewStyle } from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { MIN_COLUMN_WIDTH, REPLY_PADDING } from '../../src/components/markdown';

/** The width the text of a reply takes: the screen, less the margins of the cell. */
const replyWidth = Dimensions.get('window').width - 2 * REPLY_PADDING;

function table(columns: number): string {
  const cells = (prefix: string) =>
    Array.from({ length: columns }, (_, index) => `${prefix} ${String(index + 1)}`);
  return [
    `| ${cells('Titre').join(' | ')} |`,
    `| ${Array<string>(columns).fill('---').join(' | ')} |`,
    `| ${cells('Valeur').join(' | ')} |`,
  ].join('\n');
}

async function renderTable(columns: number) {
  await render(<AssistantMessage content={table(columns)} status="complete" onCopy={jest.fn()} />);
}

function cellWidths(): number[] {
  return screen
    .getAllByTestId('reply-table-cell')
    .map((cell) => StyleSheet.flatten(cell.props['style'] as ViewStyle)?.width as number);
}

describe('tableau dans une réponse (#206)', () => {
  it('montre toutes les colonnes d’un petit tableau dans la largeur de la réponse', async () => {
    await renderTable(3);

    for (const text of ['Titre 1', 'Titre 2', 'Titre 3', 'Valeur 3']) {
      expect(screen.getByText(text)).toBeOnTheScreen();
    }
    const widths = cellWidths();
    expect(widths).toHaveLength(6);
    expect(new Set(widths).size).toBe(1);
    // Les trois colonnes tiennent dans la réponse : rien n'est coupé.
    expect(3 * (widths[0] ?? Infinity)).toBeLessThanOrEqual(replyWidth);
    expect(3 * (widths[0] ?? 0)).toBeGreaterThan(replyWidth - 3);
  });

  it('fait défiler un tableau trop large, avec la barre de défilement visible', async () => {
    const columns = Math.ceil(replyWidth / MIN_COLUMN_WIDTH) + 1;
    await renderTable(columns);

    expect(cellWidths().every((width) => width === MIN_COLUMN_WIDTH)).toBe(true);
    expect(columns * MIN_COLUMN_WIDTH).toBeGreaterThan(replyWidth);
    const scroller = screen.getByTestId('reply-table');
    expect(scroller.props['horizontal']).toBe(true);
    expect(scroller.props['showsHorizontalScrollIndicator']).toBe(true);
    expect(screen.getByText(`Valeur ${String(columns)}`)).toBeOnTheScreen();
  });
});
