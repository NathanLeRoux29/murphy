import { memo, useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';

import type { PhotoSource } from '../api/photos';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

export interface PhotoGridProps {
  /** One to three photos, in the order sent: from the server, or files of the phone. */
  photos: readonly PhotoSource[];
  /** Called with the place of the photo touched: it opens full screen. */
  onOpen: (index: number) => void;
}

/** Between two photos of the grid, in px (mockup of step 7). */
const GAP = 3;

/** What the grid crops to, width over height, by number of photos (mockup of step 7). */
const ASPECT_RATIOS: Readonly<Record<number, number>> = { 1: 4 / 3, 2: 2, 3: 3 / 2 };

function ignore(): void {
  // A long press on a photo does nothing: no menu, and the text of the bubble is not copied.
}

/** The words a screen reader says of a photo: its place, then what touching it does. */
export function photoLabel(index: number, count: number): string {
  return `Photo ${String(index + 1)} sur ${String(count)}`;
}

interface PhotoCellProps {
  photo: PhotoSource;
  index: number;
  count: number;
  onOpen: (index: number) => void;
  /** Its share of the row or the column. */
  flex: number;
}

/**
 * One photo of the grid, cropped to its cell and decoded at the size of the cell, on the
 * background of the bubbles until it shows. A photo that does not load leaves « Photo
 * indisponible » in its place; it still opens full screen, which tries again.
 */
function PhotoCell({ photo, index, count, onOpen, flex }: PhotoCellProps) {
  const [failed, setFailed] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${photoLabel(index, count)}, ${failed ? 'indisponible' : 'la voir en grand'}`}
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
          source={{ ...photo, ...(photo.headers && { headers: { ...photo.headers } }) }}
          resizeMode="cover"
          resizeMethod="resize"
          accessibilityIgnoresInvertColors
          style={StyleSheet.absoluteFill}
          onError={() => {
            setFailed(true);
          }}
        />
      )}
    </Pressable>
  );
}

/**
 * The photos of a message, in a grid that fills the width it is given (mockup of step 7, option
 * A): one photo in 4:3, two side by side in 2:1, three in 3:2, one large on the left and two small
 * ones stacked on the right. Its size is known before any photo loads: nothing jumps.
 */
export const PhotoGrid = memo(function PhotoGrid({ photos, onOpen }: PhotoGridProps) {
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
  grid: { width: '100%', gap: GAP, borderRadius: radii.control, overflow: 'hidden' },
  row: { flexDirection: 'row' },
  column: { flex: 1, gap: GAP },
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
