import { memo, useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ImageURISource,
} from 'react-native';

import type { PhotoSource } from '../api/photos';
import { colors, photoOverlayColors, fontFamily, fontSize, radii, spacing } from '../theme';

export interface PhotoGridProps {
  /** One to three photos, in the order sent: from the server, or files of the phone. */
  photos: readonly PhotoSource[];
  /** Called with the place of the photo touched: it opens full screen. */
  onOpen: (index: number) => void;
  /**
   * A new value makes the photos that failed try again: the full screen loaded one of them, the
   * failure was passing.
   */
  attempt?: number | undefined;
  /** The photos are being sent (a message written here): a wheel on each one. */
  busy?: boolean | undefined;
}

/** Between two photos of the grid, in px (mockup of step 7). */
const GAP = 3;

/** What the grid crops to, width over height, by number of photos (mockup of step 7). */
const ASPECT_RATIOS: Readonly<Record<number, number>> = { 1: 4 / 3, 2: 2, 3: 3 / 2 };

function ignore(): void {
  // A long press on a photo does nothing: no menu, and the text of the bubble is not copied.
}

/** The words a screen reader says of a photo: its place among the photos of the message. */
export function photoLabel(index: number, count: number): string {
  return `Photo ${String(index + 1)} sur ${String(count)}`;
}

/** What an `Image` loads a photo from, and whether it failed to. */
interface PhotoImage {
  source: ImageURISource;
  /** The load of this very source failed: « Photo indisponible » shows instead. */
  failed: boolean;
  onError: () => void;
}

/**
 * The source of a photo for an `Image`: the same object while its address and its headers keep
 * their values, so that a photo read again from the server is not loaded again. A failure holds
 * for its source and its `attempt` only: another access code, or a new attempt, tries again.
 */
export function usePhotoImage(photo: PhotoSource, attempt = 0): PhotoImage {
  const { uri, headers } = photo;
  const headersKey = headers === undefined ? '' : JSON.stringify(headers);
  const source = useMemo<ImageURISource>(
    () =>
      headersKey === ''
        ? { uri }
        : { uri, headers: JSON.parse(headersKey) as Record<string, string> },
    [uri, headersKey],
  );
  const [failure, setFailure] = useState<{ source: ImageURISource; attempt: number } | null>(null);
  const onError = useCallback(() => {
    setFailure({ source, attempt });
  }, [source, attempt]);
  const failed = failure !== null && failure.source === source && failure.attempt === attempt;
  return { source, failed, onError };
}

interface PhotoCellProps {
  photo: PhotoSource;
  index: number;
  count: number;
  onOpen: (index: number) => void;
  /** Its share of the row or the column. */
  flex: number;
  attempt: number;
  busy: boolean;
}

/**
 * One photo of the grid, cropped to its cell and decoded at the size of the cell, on the
 * background of the bubbles until it shows. A photo that does not load leaves « Photo
 * indisponible » in its place; it still opens full screen, which tries again.
 */
const PhotoCell = memo(function PhotoCell({
  photo,
  index,
  count,
  onOpen,
  flex,
  attempt,
  busy,
}: PhotoCellProps) {
  const { source, failed, onError } = usePhotoImage(photo, attempt);
  const label = busy ? `${photoLabel(index, count)}, en cours d’envoi` : photoLabel(index, count);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        failed ? `${label}, indisponible, la voir en grand` : `${label}, la voir en grand`
      }
      style={[styles.cell, { flex }]}
      onPress={() => {
        onOpen(index);
      }}
      onLongPress={ignore}
    >
      {failed ? (
        <Text style={styles.failed}>Photo indisponible</Text>
      ) : (
        <Image
          testID={`photo-image-${String(index)}`}
          source={source}
          resizeMode="cover"
          resizeMethod="resize"
          accessibilityIgnoresInvertColors
          style={StyleSheet.absoluteFill}
          onError={onError}
        />
      )}
      {busy && (
        <View testID="photo-busy" style={styles.busy}>
          <ActivityIndicator size="small" color={photoOverlayColors.spinner} />
        </View>
      )}
    </Pressable>
  );
});

/**
 * The photos of a message, in a grid that fills the width it is given (mockup of step 7, option
 * A): one photo in 4:3, two side by side in 2:1, three in 3:2, one large on the left and two small
 * ones stacked on the right. Its size is known before any photo loads: nothing jumps.
 */
export const PhotoGrid = memo(function PhotoGrid({
  photos,
  onOpen,
  attempt = 0,
  busy = false,
}: PhotoGridProps) {
  const count = photos.length;
  // A new photo in a place loads afresh: its cell is not the one of the photo that failed.
  const cells = photos.map((photo, index) => (
    <PhotoCell
      key={`${String(index)}:${photo.uri}`}
      photo={photo}
      index={index}
      count={count}
      onOpen={onOpen}
      flex={count === 3 && index === 0 ? 2 : 1}
      attempt={attempt}
      busy={busy}
    />
  ));
  return (
    <View
      testID="photo-grid"
      style={[
        styles.grid,
        count > 1 && styles.row,
        { aspectRatio: ASPECT_RATIOS[count] ?? ASPECT_RATIOS[1] },
      ]}
    >
      {count === 3 ? (
        <>
          {cells[0]}
          <View testID="photo-grid-column" style={styles.column}>
            {cells.slice(1)}
          </View>
        </>
      ) : (
        cells
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  grid: { width: '100%', gap: GAP, borderRadius: radii.photo, overflow: 'hidden' },
  row: { flexDirection: 'row' },
  column: { flex: 1, gap: GAP },
  /** A dark veil under the wheel of a photo being sent (mockup of step 7). */
  busy: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: photoOverlayColors.veil,
  },
  cell: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.userBubble,
  },
  failed: {
    padding: spacing[1],
    textAlign: 'center',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
