import type { DocumentFile } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, StyleSheet } from 'react-native';

import { DocumentCards } from '../../src/components/DocumentCards';
import type { OpenOutcome } from '../../src/documents/open';
import { colors, documentCardColors, iconSize, radii } from '../../src/theme';

const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

function doc(index: number, fields: Partial<DocumentFile> = {}): DocumentFile {
  return {
    id: `00000000-0000-4000-8000-00000000000${String(index)}`,
    name: 'contrat-location-2026.pdf',
    kind: 'pdf',
    bytes: 1200,
    pages: 12,
    ...fields,
  };
}

/** A promise settled from the test. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

beforeEach(() => {
  announce.mockReset();
  announce.mockImplementation(() => undefined);
});

describe('cartes des documents d’un message', () => {
  it('une carte par document, dans l’ordre : icône, nom, ligne grise', async () => {
    await render(
      <DocumentCards
        documents={[
          doc(1),
          doc(2, { name: 'budget-2026.xlsx', kind: 'sheet', pages: undefined, sheets: 3 }),
          doc(3, { name: 'releves-banque-scan.pdf', kind: 'pdf-scanned', pages: 14 }),
        ]}
        onOpen={jest.fn()}
      />,
    );

    expect(screen.getAllByRole('button')).toHaveLength(3);
    const card = (index: number) => screen.getByTestId(`document-card-${String(index)}`);
    expect(within(card(0)).getByText('contrat-location-2026.pdf')).toBeOnTheScreen();
    expect(within(card(0)).getByText('PDF · 12 pages')).toBeOnTheScreen();
    expect(within(card(1)).getByText('Tableur · 3 feuilles')).toBeOnTheScreen();
    expect(within(card(2)).getByText('PDF scanné · 14 pages')).toBeOnTheScreen();
    expect(
      within(card(0)).getByTestId('document-icon-file-text', { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(
      within(card(1)).getByTestId('document-icon-file-spreadsheet', {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(
      within(card(2)).getByTestId('document-icon-scan-text', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it.each<[DocumentFile['kind'], string]>([
    ['pdf', 'file-text'],
    ['word', 'file-text'],
    ['text', 'file-text'],
    ['sheet', 'file-spreadsheet'],
    ['pdf-scanned', 'scan-text'],
  ])('un document %s a l’icône %s', async (kind, icon) => {
    await render(<DocumentCards documents={[doc(1, { kind })]} onOpen={jest.fn()} />);

    expect(
      screen.getByTestId(`document-icon-${icon}`, { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('suit la maquette : carte sombre bordée, tuile violette, nom sur deux lignes', async () => {
    await render(<DocumentCards documents={[doc(1)]} onOpen={jest.fn()} />);

    expect(screen.getByTestId('document-card-0')).toHaveStyle({
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: 60,
      padding: 10,
      gap: 10,
      borderRadius: radii.photo,
      borderWidth: 1,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surface,
    });
    expect(screen.getByTestId('document-tile-0')).toHaveStyle({
      width: 40,
      height: 40,
      borderRadius: radii.photo,
      backgroundColor: colors.accentDim,
    });
    const icon = screen.getByTestId('document-icon-file-text', { includeHiddenElements: true });
    expect(icon.props).toMatchObject({ width: iconSize.medium, stroke: colors.accent });
    const name = screen.getByText('contrat-location-2026.pdf');
    expect(name).toHaveProp('numberOfLines', 2);
    expect(name).toHaveStyle({ color: colors.textStrong, fontSize: 15 });
    expect(screen.getByText('PDF · 12 pages')).toHaveStyle({
      color: colors.textSecondary,
      fontSize: 13,
    });
  });

  it('dit au lecteur d’écran le nom, le type et la taille, et ce que fait le toucher', async () => {
    await render(
      <DocumentCards
        documents={[doc(1), doc(2, { name: 'idees.md', kind: 'text', bytes: 2048 })]}
        onOpen={jest.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'contrat-location-2026.pdf, PDF, 12 pages' }),
    ).toHaveProp('accessibilityHint', 'Ouvre le document avec une appli du téléphone');
    expect(screen.getByRole('button', { name: 'idees.md, Texte, 2 Ko' })).toBeOnTheScreen();
  });

  it('toucher une carte ouvre son document ; une roue pendant le téléchargement', async () => {
    const opening = deferred<OpenOutcome>();
    const onOpen = jest.fn<Promise<OpenOutcome>, [DocumentFile]>(() => opening.promise);
    const second = doc(2, { name: 'cr.docx', kind: 'word', pages: undefined });
    await render(<DocumentCards documents={[doc(1), second]} onOpen={onOpen} />);

    await fireEvent.press(screen.getByRole('button', { name: 'cr.docx, Word' }));

    expect(onOpen).toHaveBeenCalledWith(second);
    const card = screen.getByTestId('document-card-1');
    expect(within(card).getByTestId('document-busy')).toBeOnTheScreen();
    expect(card).toBeBusy();
    expect(card).toHaveStyle({
      backgroundColor: documentCardColors.pressed,
      borderColor: documentCardColors.pressedBorder,
    });
    expect(screen.queryAllByTestId('document-busy')).toHaveLength(1);

    // Touched again while it downloads: nothing more.
    await fireEvent.press(card);
    expect(onOpen).toHaveBeenCalledTimes(1);

    await act(async () => {
      opening.resolve('opened');
      await opening.promise;
    });

    expect(screen.queryByTestId('document-busy')).toBeNull();
    expect(screen.queryByText(/Aucune appli/)).toBeNull();
  });

  it('aucune appli : le message sous la carte, dit au lecteur d’écran', async () => {
    const onOpen = jest.fn(() => Promise.resolve<OpenOutcome>('no-app'));
    await render(<DocumentCards documents={[doc(1), doc(2)]} onOpen={onOpen} />);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    const message = await screen.findByText(
      'Aucune appli du téléphone ne sait ouvrir ce document.',
    );
    expect(message).toHaveStyle({ color: colors.dangerSoft });
    expect(announce).toHaveBeenCalledWith('Aucune appli du téléphone ne sait ouvrir ce document.', {
      queue: true,
    });
    // Under the card touched, before the next one.
    const tree = JSON.stringify(screen.toJSON());
    expect(tree.indexOf('Aucune appli')).toBeGreaterThan(tree.indexOf('document-card-0'));
    expect(tree.indexOf('Aucune appli')).toBeLessThan(tree.indexOf('document-card-1'));
  });

  it('téléchargement impossible : « Ce document n’a pas pu être téléchargé. »', async () => {
    const onOpen = jest.fn(() => Promise.resolve<OpenOutcome>('failed'));
    await render(<DocumentCards documents={[doc(1)]} onOpen={onOpen} />);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    expect(await screen.findByText('Ce document n’a pas pu être téléchargé.')).toBeOnTheScreen();
  });

  it('l’appli qui ouvre échoue : « Ce document n’a pas pu être ouvert. »', async () => {
    const onOpen = jest.fn(() => Promise.resolve<OpenOutcome>('open-failed'));
    await render(<DocumentCards documents={[doc(1)]} onOpen={onOpen} />);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    expect(await screen.findByText('Ce document n’a pas pu être ouvert.')).toBeOnTheScreen();
  });

  it('le message s’en va au toucher suivant', async () => {
    const onOpen = jest
      .fn<Promise<OpenOutcome>, [DocumentFile]>()
      .mockResolvedValueOnce('no-app')
      .mockResolvedValueOnce('opened');
    await render(<DocumentCards documents={[doc(1)]} onOpen={onOpen} />);
    await fireEvent.press(screen.getByTestId('document-card-0'));
    await screen.findByText(/Aucune appli/);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    expect(screen.queryByText(/Aucune appli/)).toBeNull();
  });

  it('pendant l’envoi du message : une roue sur chaque carte, qui ne s’ouvre pas', async () => {
    const onOpen = jest.fn();
    await render(<DocumentCards documents={[doc(1), doc(2)]} onOpen={onOpen} busy />);

    expect(screen.getAllByTestId('document-busy')).toHaveLength(2);
    expect(
      screen.getAllByRole('button', {
        name: 'contrat-location-2026.pdf, PDF, 12 pages, en cours d’envoi',
      }),
    ).toHaveLength(2);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    expect(onOpen).not.toHaveBeenCalled();
  });

  it('sans moyen d’ouvrir (réglages absents), le toucher ne fait rien', async () => {
    await render(<DocumentCards documents={[doc(1)]} />);

    await fireEvent.press(screen.getByTestId('document-card-0'));

    expect(screen.queryByTestId('document-busy')).toBeNull();
  });

  it('un appui long ne fait rien', async () => {
    const onOpen = jest.fn();
    await render(<DocumentCards documents={[doc(1)]} onOpen={onOpen} />);

    await fireEvent(screen.getByTestId('document-card-0'), 'longPress');

    expect(onOpen).not.toHaveBeenCalled();
  });

  it('un nom très long reste sur deux lignes, sans pousser la ligne grise', async () => {
    await render(
      <DocumentCards documents={[doc(1, { name: `${'a'.repeat(190)}.pdf` })]} onOpen={jest.fn()} />,
    );

    const text = StyleSheet.flatten(screen.getByTestId('document-text-0').props['style'] as object);
    expect(text).toMatchObject({ flex: 1, minWidth: 0 });
  });
});

describe('cellule recyclée pendant un téléchargement', () => {
  it('la fin du téléchargement d’un autre document ne laisse ni roue ni message', async () => {
    const opening = deferred<OpenOutcome>();
    const onOpen = jest.fn(() => opening.promise);
    await render(<DocumentCards documents={[doc(1)]} onOpen={onOpen} />);
    await fireEvent.press(screen.getByTestId('document-card-0'));

    await screen.rerender(
      <DocumentCards documents={[doc(2, { name: 'autre.pdf' })]} onOpen={onOpen} />,
    );
    await act(async () => {
      opening.resolve('no-app');
      await opening.promise;
    });

    expect(screen.queryByTestId('document-busy')).toBeNull();
    expect(screen.queryByText(/Aucune appli/)).toBeNull();
    expect(announce).not.toHaveBeenCalled();
  });
});
