import { MAX_PHOTOS_PER_MESSAGE } from '@murphy/shared';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  photoOverlayColors,
  radii,
} from '../theme';
import { photoLabel } from './PhotoGrid';
import { X } from './icons';
import { Icon } from './Icon';
import type { DraftPhoto } from './usePhotoDraft';

export interface PendingPhotosProps {
  photos: readonly DraftPhoto[];
  onRemove: (key: number) => void;
  /** Called with the place of a ready photo among the ready ones: it opens full screen. */
  onOpen: (readyIndex: number) => void;
}

/** A thumbnail, in px (mockup of step 7). */
const THUMB = 64;
/**
 * How far the 44 px touch area of the cross goes past the thumbnail's corner, in px: its 22 px disc
 * sits 8 px inside the corner (mockup of step 7).
 */
const CROSS_OVERHANG = 14;
const DISC = 22;

/** « 2 photos sur 3 »: the counter as screen readers say it. */
function countLabel(count: number): string {
  return `${String(count)} photo${count > 1 ? 's' : ''} sur ${String(MAX_PHOTOS_PER_MESSAGE)}`;
}

/**
 * The photos of the message being written, at the top of the input bar (mockup of step 7): a
 * 64 px thumbnail each, the photo picked dimmed under a small wheel while it is being prepared,
 * that opens it full screen once ready, and its cross « Retirer la photo N »; then the counter
 * « 2/3 ». Each thumbnail sits in a box that holds the whole touch area of its cross: Android takes
 * no touch outside a view's box.
 */
export function PendingPhotos({ photos, onRemove, onOpen }: PendingPhotosProps) {
  const count = photos.length;
  // The place of each photo among the ready ones: the full screen shows only those.
  const readyPlaces = photos.map(
    (_, index) => photos.slice(0, index).filter((item) => item.photo !== null).length,
  );
  return (
    <View style={styles.tray}>
      {photos.map(({ key, photo, previewUri }, index) => {
        const label = photoLabel(index, count);
        const place = readyPlaces[index] ?? 0;
        return (
          <View key={key} style={styles.item}>
            <View style={styles.thumb}>
              {photo === null ? (
                <View
                  testID={`pending-photo-${String(index)}-preparing`}
                  accessible
                  accessibilityLabel={`${label}, en préparation`}
                  style={styles.image}
                >
                  <Image
                    testID={`pending-photo-${String(index)}-preview`}
                    source={{ uri: previewUri }}
                    resizeMode="cover"
                    resizeMethod="resize"
                    accessibilityIgnoresInvertColors
                    style={styles.image}
                  />
                  <View style={styles.veil}>
                    <ActivityIndicator size="small" color={photoOverlayColors.spinner} />
                  </View>
                </View>
              ) : (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${label}, la voir en grand`}
                  style={styles.image}
                  onPress={() => {
                    onOpen(place);
                  }}
                >
                  <Image
                    testID={`pending-photo-${String(index)}-image`}
                    source={{ uri: photo.uri }}
                    resizeMode="cover"
                    resizeMethod="resize"
                    accessibilityIgnoresInvertColors
                    style={styles.image}
                  />
                </Pressable>
              )}
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retirer la photo ${String(index + 1)}`}
              style={styles.cross}
              onPress={() => {
                onRemove(key);
              }}
            >
              <View style={styles.disc}>
                <Icon
                  icon={X}
                  size={iconSize.overlay}
                  color={photoOverlayColors.removeCross}
                  strokeWidth={1.1}
                  nonScalingStroke
                />
              </View>
            </Pressable>
          </View>
        );
      })}
      <Text accessibilityLabel={countLabel(count)} style={styles.count}>
        {count}/{MAX_PHOTOS_PER_MESSAGE}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tray: { flexDirection: 'row', alignItems: 'flex-end' },
  item: {
    width: THUMB + CROSS_OVERHANG,
    height: THUMB + CROSS_OVERHANG,
    justifyContent: 'flex-end',
  },
  thumb: {
    width: THUMB,
    height: THUMB,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.userBubble,
  },
  image: { width: '100%', height: '100%' },
  veil: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: photoOverlayColors.veil,
  },
  cross: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disc: {
    width: DISC,
    height: DISC,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: photoOverlayColors.removeBorder,
    borderRadius: DISC / 2,
    backgroundColor: photoOverlayColors.removeDisc,
  },
  count: {
    marginLeft: 'auto',
    alignSelf: 'center',
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
