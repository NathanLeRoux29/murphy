import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Dimensions, ScrollView, type ScrollViewInstance } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import type { PhotoSource } from '../../src/api/photos';
import { PhotoViewer } from '../../src/components/PhotoViewer';
import { colors, MIN_TOUCH, photoViewerColors } from '../../src/theme';

const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
const HEADERS = { Authorization: 'Bearer code-de-test' };
const WIDTH = Dimensions.get('window').width;

// The ScrollView of React Native's Jest preset is a class whose methods are mocks, shared by
// every instance.
const scrollViewMock = ScrollView as unknown as {
  prototype: Pick<ScrollViewInstance, 'scrollTo'>;
};
const scrollTo = jest.mocked(scrollViewMock.prototype.scrollTo);
// Already mocks of React Native's Jest preset: restoring them would leave them without an answer.
const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
const reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');

beforeEach(() => {
  scrollTo.mockClear();
  announce.mockReset();
  announce.mockImplementation(() => undefined);
});

afterEach(() => {
  reduceMotion.mockResolvedValue(false);
});

function photos(count: number): PhotoSource[] {
  return Array.from({ length: count }, (_, index) => ({
    uri: `http://h:3000/photos/${String(index + 1)}`,
    headers: HEADERS,
  }));
}

async function renderViewer(count: number, initialIndex = 0, onClose = jest.fn()) {
  await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: WIDTH, height: 1334 }, insets: INSETS }}
    >
      <PhotoViewer photos={photos(count)} initialIndex={initialIndex} onClose={onClose} />
    </SafeAreaProvider>,
  );
  return onClose;
}

function pages() {
  return screen.getByTestId('photo-viewer-pages');
}

/** A swipe that ends on the page `index`, as the paged ScrollView reports it. */
async function swipeTo(index: number) {
  await fireEvent(pages(), 'momentumScrollEnd', {
    nativeEvent: { contentOffset: { x: index * WIDTH, y: 0 } },
  });
}

/** The row of the dots: hidden from screen readers, as the dots in it. */
function dotRow() {
  return screen.getByTestId('photo-viewer-dots', { includeHiddenElements: true });
}

function dots() {
  return within(dotRow()).queryAllByTestId(/^photo-viewer-dot-/, { includeHiddenElements: true });
}

describe('photo en plein écran', () => {
  it('s’ouvre en modale sur fond noir, gardée par le lecteur d’écran', async () => {
    await renderViewer(3);

    const viewer = screen.getByTestId('photo-viewer');
    expect(viewer).toHaveProp('visible', true);
    expect(screen.getByTestId('photo-viewer-screen')).toHaveStyle({
      flex: 1,
      backgroundColor: colors.background,
    });
    expect(screen.getByTestId('photo-viewer-screen')).toHaveProp('accessibilityViewIsModal', true);
  });

  it('montre chaque photo entière, sans recadrage, chargée avec ses en-têtes', async () => {
    await renderViewer(2);

    expect(
      screen.getByTestId('photo-viewer-image-1', { includeHiddenElements: true }).props,
    ).toMatchObject({
      source: { uri: 'http://h:3000/photos/2', headers: HEADERS },
      resizeMode: 'contain',
    });
    expect(screen.getByRole('image', { name: 'Photo 1 sur 2' })).toHaveStyle({ width: WIDTH });
  });

  it('seule la photo montrée est lue : le lecteur d’écran passe par les flèches', async () => {
    await renderViewer(3);

    expect(screen.getByRole('image', { name: 'Photo 1 sur 3' })).toBeOnTheScreen();
    expect(screen.queryByRole('image', { name: 'Photo 2 sur 3' })).toBeNull();
    expect(
      screen.getByRole('image', { name: 'Photo 2 sur 3', includeHiddenElements: true }),
    ).toHaveProp('importantForAccessibility', 'no-hide-descendants');

    await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));

    expect(screen.queryByRole('image', { name: 'Photo 1 sur 3' })).toBeNull();
    expect(screen.getByRole('image', { name: 'Photo 2 sur 3' })).toBeOnTheScreen();
  });

  it('défile page par page, à l’horizontale, sans barre de défilement', async () => {
    await renderViewer(3);

    expect(pages().props).toMatchObject({
      horizontal: true,
      pagingEnabled: true,
      showsHorizontalScrollIndicator: false,
    });
  });

  it('s’ouvre sur la photo touchée, à sa place, sans animation', async () => {
    await renderViewer(3, 1);

    expect(screen.getByText('2/3')).toBeOnTheScreen();
    expect(pages().props).toMatchObject({ contentOffset: { x: WIDTH, y: 0 } });
    await fireEvent(pages(), 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width: WIDTH, height: 1000 } },
    });
    expect(scrollTo).toHaveBeenLastCalledWith({ x: WIDTH, y: 0, animated: false });
  });

  describe('fermeture', () => {
    it('par la croix « Fermer la photo », de 44 px, en haut', async () => {
      const onClose = await renderViewer(3);

      const close = screen.getByRole('button', { name: 'Fermer la photo' });
      expect(close).toHaveStyle({ width: MIN_TOUCH, height: MIN_TOUCH });
      await fireEvent.press(close);

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('par le retour d’Android', async () => {
      const onClose = await renderViewer(3);

      await fireEvent(screen.getByTestId('photo-viewer'), 'requestClose');

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('par le geste d’échappement des lecteurs d’écran', async () => {
      const onClose = await renderViewer(1);

      await fireEvent(screen.getByTestId('photo-viewer-screen'), 'accessibilityEscape');

      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('plusieurs photos', () => {
    it('« 1/3 » en haut, lu « Photo 1 sur 3 »', async () => {
      await renderViewer(3);

      expect(screen.getByText('1/3')).toHaveProp('accessibilityLabel', 'Photo 1 sur 3');
    });

    it('la flèche « Photo suivante » passe à la suivante et y défile', async () => {
      await renderViewer(3);

      await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));

      expect(screen.getByText('2/3')).toBeOnTheScreen();
      expect(scrollTo).toHaveBeenLastCalledWith({ x: WIDTH, y: 0, animated: true });
    });

    it('la flèche « Photo précédente » revient à la précédente', async () => {
      await renderViewer(3, 2);

      await fireEvent.press(screen.getByRole('button', { name: 'Photo précédente' }));

      expect(screen.getByText('2/3')).toBeOnTheScreen();
      expect(scrollTo).toHaveBeenLastCalledWith({ x: WIDTH, y: 0, animated: true });
    });

    it('pas de flèche « précédente » sur la première, ni « suivante » sur la dernière', async () => {
      await renderViewer(2);

      expect(screen.queryByRole('button', { name: 'Photo précédente' })).toBeNull();
      const next = screen.getByRole('button', { name: 'Photo suivante' });
      expect(next).toHaveStyle({ width: MIN_TOUCH, height: MIN_TOUCH });
      expect(next).toHaveStyle({ backgroundColor: photoViewerColors.arrowDisc });

      await fireEvent.press(next);

      expect(screen.queryByRole('button', { name: 'Photo suivante' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Photo précédente' })).toBeOnTheScreen();
    });

    it('un glissement passe à la photo où il s’arrête', async () => {
      await renderViewer(3);

      await swipeTo(2);

      expect(screen.getByText('3/3')).toBeOnTheScreen();
    });

    it('un glissement à demi arrêté compte pour la page la plus proche, dans les bornes', async () => {
      await renderViewer(3);

      await fireEvent(pages(), 'momentumScrollEnd', {
        nativeEvent: { contentOffset: { x: WIDTH * 0.6, y: 0 } },
      });
      expect(screen.getByText('2/3')).toBeOnTheScreen();

      await fireEvent(pages(), 'momentumScrollEnd', {
        nativeEvent: { contentOffset: { x: WIDTH * 7, y: 0 } },
      });
      expect(screen.getByText('3/3')).toBeOnTheScreen();
    });

    it('annonce « Photo 2 sur 3 » à chaque changement, pas à l’ouverture', async () => {
      await renderViewer(3);
      expect(announce).not.toHaveBeenCalled();

      await swipeTo(1);
      expect(announce).toHaveBeenLastCalledWith('Photo 2 sur 3', { queue: true });

      await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));
      expect(announce).toHaveBeenLastCalledWith('Photo 3 sur 3', { queue: true });
      expect(announce).toHaveBeenCalledTimes(2);
    });

    it('un point par photo, le point courant en blanc, cachés au lecteur d’écran', async () => {
      await renderViewer(3, 1);

      expect(dots()).toHaveLength(3);
      expect(dots()[0]).toHaveStyle({ backgroundColor: photoViewerColors.dot });
      expect(dots()[1]).toHaveStyle({ backgroundColor: photoViewerColors.dotCurrent });
      expect(dotRow()).toHaveProp('accessibilityElementsHidden', true);

      await swipeTo(2);

      expect(dots()[1]).toHaveStyle({ backgroundColor: photoViewerColors.dot });
      expect(dots()[2]).toHaveStyle({ backgroundColor: photoViewerColors.dotCurrent });
    });
  });

  it('une seule photo : ni compteur, ni flèches, ni points', async () => {
    await renderViewer(1);

    expect(screen.queryByText('1/1')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Photo (précédente|suivante)$/ })).toBeNull();
    expect(dots()).toHaveLength(0);
    expect(screen.getByRole('image', { name: 'Photo 1 sur 1' })).toBeOnTheScreen();
  });

  it('mouvements réduits : les flèches changent de photo d’un coup, et la modale s’ouvre sans fondu', async () => {
    reduceMotion.mockResolvedValue(true);
    await renderViewer(3);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId('photo-viewer')).toHaveProp('animationType', 'none');
    await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));

    expect(scrollTo).toHaveBeenLastCalledWith({ x: WIDTH, y: 0, animated: false });
  });

  it('sans mouvements réduits, la modale s’ouvre en fondu', async () => {
    await renderViewer(1);

    expect(screen.getByTestId('photo-viewer')).toHaveProp('animationType', 'fade');
  });

  it('une photo qui ne charge pas laisse « Photo indisponible » à sa place', async () => {
    await renderViewer(2);

    await fireEvent(screen.getByTestId('photo-viewer-image-0'), 'error');

    expect(screen.getByText('Photo indisponible', { includeHiddenElements: true })).toHaveStyle({
      color: colors.textSecondary,
    });
    expect(screen.getByRole('image', { name: 'Photo 1 sur 2, indisponible' })).toBeOnTheScreen();
    expect(
      screen.getByTestId('photo-viewer-image-1', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('dit chaque photo chargée, avec sa place', async () => {
    const onLoaded = jest.fn();
    await render(
      <SafeAreaProvider
        initialMetrics={{ frame: { x: 0, y: 0, width: WIDTH, height: 1334 }, insets: INSETS }}
      >
        <PhotoViewer photos={photos(3)} initialIndex={0} onClose={jest.fn()} onLoaded={onLoaded} />
      </SafeAreaProvider>,
    );

    await fireEvent(
      screen.getByTestId('photo-viewer-image-2', { includeHiddenElements: true }),
      'load',
    );

    expect(onLoaded).toHaveBeenCalledWith(2);
  });

  it('garde la même source tant que la photo ne change pas : rien n’est rechargé', async () => {
    await renderViewer(3);
    const before = screen.getByTestId('photo-viewer-image-2', { includeHiddenElements: true })
      .props['source'] as unknown;

    await fireEvent.press(screen.getByRole('button', { name: 'Photo suivante' }));

    expect(
      screen.getByTestId('photo-viewer-image-2', { includeHiddenElements: true }).props['source'],
    ).toBe(before);
  });

  it('la croix de fermeture est un disque sombre', async () => {
    await renderViewer(1);

    expect(screen.getByRole('button', { name: 'Fermer la photo' })).toHaveStyle({
      backgroundColor: photoViewerColors.closeDisc,
    });
  });
});
