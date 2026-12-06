import { fireEvent, render, screen } from '@testing-library/react-native';
import { Pressable } from 'react-native';

import type { PhotoSource } from '../../src/api/photos';
import { PhotoGrid } from '../../src/components/PhotoGrid';
import { colors, fontSize, radii } from '../../src/theme';

const HEADERS = { Authorization: 'Bearer code-de-test' };

function photos(count: number): PhotoSource[] {
  return Array.from({ length: count }, (_, index) => ({
    uri: `http://h:3000/photos/${String(index + 1)}`,
    headers: HEADERS,
  }));
}

function cell(index: number, count: number) {
  return screen.getByRole('button', {
    name: `Photo ${String(index + 1)} sur ${String(count)}, la voir en grand`,
  });
}

describe('grille des photos d’un message', () => {
  it('une photo : recadrée en 4:3 sur toute la largeur, coins arrondis de 8 px', async () => {
    await render(<PhotoGrid photos={photos(1)} onOpen={jest.fn()} />);

    expect(screen.getByTestId('photo-grid')).toHaveStyle({
      width: '100%',
      aspectRatio: 4 / 3,
      borderRadius: radii.photo,
      overflow: 'hidden',
    });
    expect(cell(0, 1)).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('deux photos : côte à côte, en 2:1, séparées de 3 px', async () => {
    await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);

    expect(screen.getByTestId('photo-grid')).toHaveStyle({
      flexDirection: 'row',
      aspectRatio: 2,
      gap: 3,
    });
    expect(cell(0, 2)).toHaveStyle({ flex: 1 });
    expect(cell(1, 2)).toHaveStyle({ flex: 1 });
  });

  it('trois photos : une grande à gauche et deux petites l’une sur l’autre, en 3:2', async () => {
    await render(<PhotoGrid photos={photos(3)} onOpen={jest.fn()} />);

    expect(screen.getByTestId('photo-grid')).toHaveStyle({
      flexDirection: 'row',
      aspectRatio: 3 / 2,
      gap: 3,
    });
    // La grande prend deux tiers de la largeur ; les petites se partagent la colonne restante.
    expect(cell(0, 3)).toHaveStyle({ flex: 2 });
    expect(screen.getByTestId('photo-grid-column')).toHaveStyle({ flex: 1, gap: 3 });
    expect(cell(1, 3)).toHaveStyle({ flex: 1 });
    expect(cell(2, 3)).toHaveStyle({ flex: 1 });
  });

  it('charge chaque photo avec ses en-têtes, recadrée et réduite à la taille de la vignette', async () => {
    await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);

    const image = screen.getByTestId('photo-image-1');
    expect(image.props).toMatchObject({
      source: { uri: 'http://h:3000/photos/2', headers: HEADERS },
      resizeMode: 'cover',
      resizeMethod: 'resize',
    });
  });

  it('montre aussi un fichier du téléphone, sans en-tête', async () => {
    await render(<PhotoGrid photos={[{ uri: 'file:///cache/photo.jpg' }]} onOpen={jest.fn()} />);

    expect(screen.getByTestId('photo-image-0').props).toMatchObject({
      source: { uri: 'file:///cache/photo.jpg' },
    });
    expect(screen.getByTestId('photo-image-0').props['source']).not.toHaveProperty('headers');
  });

  it('réserve la place de la vignette avant le chargement, sur le fond des bulles', async () => {
    await render(<PhotoGrid photos={photos(1)} onOpen={jest.fn()} />);

    expect(cell(0, 1)).toHaveStyle({ backgroundColor: colors.userBubble });
  });

  it('toucher une vignette demande à l’ouvrir en grand, avec sa place', async () => {
    const onOpen = jest.fn();
    await render(<PhotoGrid photos={photos(3)} onOpen={onOpen} />);

    await fireEvent.press(cell(2, 3));

    expect(onOpen).toHaveBeenCalledWith(2);
  });

  it('un appui long sur une vignette ne fait rien, ni pour elle ni pour la bulle autour', async () => {
    const onOpen = jest.fn();
    const onBubbleLongPress = jest.fn();
    await render(
      <Pressable onLongPress={onBubbleLongPress}>
        <PhotoGrid photos={photos(2)} onOpen={onOpen} />
      </Pressable>,
    );

    await fireEvent(cell(0, 2), 'longPress');

    expect(onOpen).not.toHaveBeenCalled();
    expect(onBubbleLongPress).not.toHaveBeenCalled();
  });

  describe('photo qui ne charge pas', () => {
    it('montre à sa place « Photo indisponible », discret, et le dit', async () => {
      await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);

      await fireEvent(screen.getByTestId('photo-image-0'), 'error');

      expect(screen.getByText('Photo indisponible', { includeHiddenElements: true })).toHaveStyle({
        color: colors.textSecondary,
        fontSize: fontSize.caption,
      });
      expect(screen.queryByTestId('photo-image-0')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Photo 1 sur 2, indisponible, la voir en grand' }),
      ).toBeOnTheScreen();
      // L'autre photo n'est pas touchée.
      expect(screen.getByTestId('photo-image-1')).toBeOnTheScreen();
    });

    it('s’ouvre quand même en grand, où un nouvel essai est fait', async () => {
      const onOpen = jest.fn();
      await render(<PhotoGrid photos={photos(1)} onOpen={onOpen} />);
      await fireEvent(screen.getByTestId('photo-image-0'), 'error');

      await fireEvent.press(
        screen.getByRole('button', { name: 'Photo 1 sur 1, indisponible, la voir en grand' }),
      );

      expect(onOpen).toHaveBeenCalledWith(0);
    });

    it('un nouveau code d’accès la charge de nouveau, à la même adresse', async () => {
      await render(<PhotoGrid photos={photos(1)} onOpen={jest.fn()} />);
      await fireEvent(screen.getByTestId('photo-image-0'), 'error');

      const renewed = [
        { uri: 'http://h:3000/photos/1', headers: { Authorization: 'Bearer neuf' } },
      ];
      await screen.rerender(<PhotoGrid photos={renewed} onOpen={jest.fn()} />);

      expect(screen.getByTestId('photo-image-0').props).toMatchObject({
        source: { uri: 'http://h:3000/photos/1', headers: { Authorization: 'Bearer neuf' } },
      });
    });

    it('les mêmes photos relues ne sont pas rechargées : leur source reste la même', async () => {
      await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);
      const before = screen.getByTestId('photo-image-1').props['source'] as unknown;

      await screen.rerender(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);

      expect(screen.getByTestId('photo-image-1').props['source']).toBe(before);
    });

    it('une autre photo à la même place est chargée de nouveau', async () => {
      await render(<PhotoGrid photos={photos(1)} onOpen={jest.fn()} />);
      await fireEvent(screen.getByTestId('photo-image-0'), 'error');

      await screen.rerender(
        <PhotoGrid photos={[{ uri: 'http://h:3000/photos/autre' }]} onOpen={jest.fn()} />,
      );

      expect(screen.getByTestId('photo-image-0')).toBeOnTheScreen();
      expect(screen.queryByText('Photo indisponible', { includeHiddenElements: true })).toBeNull();
    });
  });

  describe('photos en cours d’envoi', () => {
    it('une roue sur chaque photo, dite « en cours d’envoi »', async () => {
      await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} busy />);

      expect(screen.getAllByTestId('photo-busy')).toHaveLength(2);
      expect(
        screen.getByRole('button', { name: 'Photo 1 sur 2, en cours d’envoi, la voir en grand' }),
      ).toBeOnTheScreen();
    });

    it('sans envoi en cours, aucune roue', async () => {
      await render(<PhotoGrid photos={photos(2)} onOpen={jest.fn()} />);

      expect(screen.queryByTestId('photo-busy')).toBeNull();
    });
  });
});
