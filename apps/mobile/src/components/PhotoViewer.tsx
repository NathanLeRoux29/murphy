import { memo, useEffect, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';

import type { PhotoSource } from '../api/photos';
import { colors, fontFamily, fontSize, MIN_TOUCH, photoViewerColors, spacing } from '../theme';
import { announcePolitely } from './announcePolitely';
import { photoLabel, usePhotoImage } from './PhotoGrid';
import { useReducedMotion } from './useReducedMotion';

export interface PhotoViewerProps {
  /** The photos of the message, in the order sent. */
  photos: readonly PhotoSource[];
  /** The place of the photo touched, shown first. */
  initialIndex: number;
  /** The cross, Android's back button and the screen readers' escape gesture. */
  onClose: () => void;
  /**
   * Called with the place of each photo that loaded: the grid tries again a photo it could not
   * load.
   */
  onLoaded?: ((index: number) => void) | undefined;
}

/** The size of a dot of the pagination, in px (mockup of step 7). */
const DOT_SIZE = 7;
/** The size of the cross drawn in the close button, in px. */
const CROSS_SIZE = 16;
/** The size of the arrows ‹ ›, and their line, in px (mockup of step 7). */
const ARROW_GLYPH_SIZE = 28;
const ARROW_GLYPH_LINE = 32;

/** The cross of « Fermer la photo », drawn on a 24 × 24 grid like the mockup's. */
function Cross() {
  return (
    <Svg width={CROSS_SIZE} height={CROSS_SIZE} viewBox="0 0 24 24">
      <Path
        d="M6 6l12 12M18 6L6 18"
        stroke={colors.textStrong}
        strokeWidth={2.6}
        strokeLinecap="round"
      />
    </Svg>
  );
}

interface PageProps {
  photo: PhotoSource;
  index: number;
  count: number;
  width: number;
  /** Whether it is the photo shown: screen readers reach it only then. */
  current: boolean;
  onLoaded?: ((index: number) => void) | undefined;
}

/**
 * One photo, whole on the black background; « Photo indisponible » when it does not load. Only
 * the photo shown is read: a screen reader that reached another one would scroll the pages
 * without the counter knowing; it goes through the arrows instead.
 */
const Page = memo(function Page({ photo, index, count, width, current, onLoaded }: PageProps) {
  const { source, failed, onError } = usePhotoImage(photo);
  const label = photoLabel(index, count);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={failed ? `${label}, indisponible` : label}
      accessibilityElementsHidden={!current}
      importantForAccessibility={current ? 'auto' : 'no-hide-descendants'}
      style={[styles.page, { width }]}
    >
      {failed ? (
        <Text style={styles.failed}>Photo indisponible</Text>
      ) : (
        <Image
          testID={`photo-viewer-image-${String(index)}`}
          source={source}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
          style={styles.image}
          onError={onError}
          onLoad={() => {
            onLoaded?.(index);
          }}
        />
      )}
    </View>
  );
});

interface ArrowProps {
  label: string;
  glyph: string;
  side: 'left' | 'right';
  onPress: () => void;
}

function Arrow({ label, glyph, side, onPress }: ArrowProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[styles.arrow, side === 'left' ? styles.arrowLeft : styles.arrowRight]}
      onPress={onPress}
    >
      <Text style={styles.arrowGlyph}>{glyph}</Text>
    </Pressable>
  );
}

/**
 * The photos of a message full screen, on black (mockup of step 7, part 4): each photo whole,
 * the cross « Fermer la photo » at the top, « 1/3 » and the dots of the pagination, the next photo
 * by a swipe (a paged horizontal ScrollView: no native module) or by the arrows, which screen
 * readers use instead. One photo has no counter, no arrows and no dots. No zoom at this step.
 * Each change of photo is said politely; when the system asks for fewer animations, the arrows
 * change photo at once and the screen opens without a fade.
 */
export function PhotoViewer({ photos, initialIndex, onClose, onLoaded }: PhotoViewerProps) {
  const count = photos.length;
  const last = Math.max(0, count - 1);
  const clamp = (index: number) => Math.min(last, Math.max(0, index));
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const scroll = useRef<ScrollViewInstance>(null);
  const [index, setIndex] = useState(() => clamp(initialIndex));
  // Where the pages start, given once: a new value at each change would scroll them again.
  const [startOffset] = useState(() => ({ x: index * width, y: 0 }));
  const several = count > 1;

  // Each change is said, not the opening: the screen reader reads what it reaches then.
  const said = useRef(index);
  useEffect(() => {
    if (said.current === index) return;
    said.current = index;
    announcePolitely(photoLabel(index, count));
  }, [index, count]);

  const go = (next: number) => {
    const target = clamp(next);
    setIndex(target);
    scroll.current?.scrollTo({ x: target * width, y: 0, animated: !reduceMotion });
  };
  const onSwipeEnd = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    setIndex(clamp(Math.round(nativeEvent.contentOffset.x / width)));
  };

  return (
    <Modal
      testID="photo-viewer"
      visible
      animationType={reduceMotion ? 'none' : 'fade'}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View
        testID="photo-viewer-screen"
        accessibilityViewIsModal
        onAccessibilityEscape={onClose}
        style={styles.screen}
      >
        <View style={[styles.top, { paddingTop: insets.top + spacing[2] }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Fermer la photo"
            style={styles.close}
            onPress={onClose}
          >
            <Cross />
          </Pressable>
          {several && (
            <Text accessibilityLabel={photoLabel(index, count)} style={styles.count}>
              {`${String(index + 1)}/${String(count)}`}
            </Text>
          )}
          <View style={styles.balance} />
        </View>
        <View style={styles.stage}>
          <ScrollView
            ref={scroll}
            testID="photo-viewer-pages"
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            contentOffset={startOffset}
            onLayout={() => {
              // At its place on opening, and again when the width changes (the phone turned).
              scroll.current?.scrollTo({ x: index * width, y: 0, animated: false });
            }}
            onMomentumScrollEnd={onSwipeEnd}
          >
            {photos.map((photo, place) => (
              <Page
                key={`${String(place)}:${photo.uri}`}
                photo={photo}
                index={place}
                count={count}
                width={width}
                current={place === index}
                onLoaded={onLoaded}
              />
            ))}
          </ScrollView>
          {several && index > 0 && (
            <Arrow
              label="Photo précédente"
              glyph={'‹'}
              side="left"
              onPress={() => {
                go(index - 1);
              }}
            />
          )}
          {several && index < last && (
            <Arrow
              label="Photo suivante"
              glyph={'›'}
              side="right"
              onPress={() => {
                go(index + 1);
              }}
            />
          )}
        </View>
        <View
          testID="photo-viewer-dots"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.dots, { paddingBottom: insets.bottom + spacing[5] }]}
        >
          {several &&
            photos.map((photo, place) => (
              <View
                key={`${String(place)}:${photo.uri}`}
                testID={`photo-viewer-dot-${String(place)}`}
                style={[styles.dot, place === index && styles.dotCurrent]}
              />
            ))}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing[2],
    paddingBottom: spacing[2],
  },
  close: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: MIN_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: photoViewerColors.closeDisc,
  },
  count: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  /** As wide as the cross: the counter stays in the middle. */
  balance: { width: MIN_TOUCH },
  stage: { flex: 1 },
  page: { height: '100%', paddingBottom: spacing[3], justifyContent: 'center' },
  image: { flex: 1, width: '100%' },
  failed: {
    textAlign: 'center',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  arrow: {
    position: 'absolute',
    top: '50%',
    marginTop: -MIN_TOUCH / 2,
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    borderRadius: MIN_TOUCH / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: photoViewerColors.arrowDisc,
  },
  arrowLeft: { left: spacing[2] },
  arrowRight: { right: spacing[2] },
  arrowGlyph: {
    color: colors.textStrong,
    fontSize: ARROW_GLYPH_SIZE,
    lineHeight: ARROW_GLYPH_LINE,
  },
  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing[2],
    paddingTop: spacing[3],
    minHeight: DOT_SIZE,
  },
  dot: {
    width: DOT_SIZE,
    height: DOT_SIZE,
    borderRadius: DOT_SIZE / 2,
    backgroundColor: photoViewerColors.dot,
  },
  dotCurrent: { backgroundColor: photoViewerColors.dotCurrent },
});
