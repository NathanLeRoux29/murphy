import { MAX_ATTACHMENTS_PER_MESSAGE } from '@murphy/shared';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';

import { documentSize, middleCut, TYPE_NAMES } from '../format/documents';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  photoOverlayColors,
  radii,
} from '../theme';
import { pendingDocumentIcon } from './documentIcons';
import { photoLabel } from './PhotoGrid';
import { X } from './icons';
import { Icon } from './Icon';
import type { DraftDocument } from './useDocumentDraft';
import type { DraftPhoto } from './usePhotoDraft';

export interface PendingPhotosProps {
  photos: readonly DraftPhoto[];
  onRemove: (key: number) => void;
  /** Called with the place of a ready photo among the ready ones: it opens full screen. */
  onOpen: (readyIndex: number) => void;
  /** The documents of the draft, after the photos. */
  documents?: readonly DraftDocument[] | undefined;
  /** Called with the key of a document and its place among all the attachments (from 1). */
  onRemoveDocument?: ((key: number, place: number) => void) | undefined;
}

/** A thumbnail, in px (mockup of step 7). */
const THUMB = 64;
/**
 * How far the 44 px touch area of the cross goes past the thumbnail's corner, in px: its 22 px disc
 * sits 8 px inside the corner (mockup of step 7).
 */
const CROSS_OVERHANG = 14;
const DISC = 22;
/** The name and the weight of a waiting document: 12 px, as in the mockup of the documents. */
const DOCUMENT_TEXT_SIZE = 12;

/** A waiting document, in px (mockup of the documents, section 2): wider than a photo. */
const DOCUMENT_WIDTH = 160;
/** The longest name a waiting document shows, on its two lines. */
const NAME_LENGTH = 30;

/** « 2 pièces jointes sur 3 »: the counter as screen readers say it. */
function countLabel(count: number): string {
  const unit = count > 1 ? 'pièces jointes' : 'pièce jointe';
  return `${String(count)} ${unit} sur ${String(MAX_ATTACHMENTS_PER_MESSAGE)}`;
}

/** What a screen reader says of a waiting document: its name, its type once known, its weight. */
function documentItemLabel({ name, size, document }: DraftDocument): string {
  const parts = [name];
  if (document !== null) parts.push(TYPE_NAMES[document.kind]);
  const bytes = document?.bytes ?? size;
  if (bytes !== null) parts.push(documentSize(bytes));
  const label = parts.join(', ');
  return document === null ? `${label}, en cours d’envoi` : label;
}

/** The cross of a thumbnail, its 44 px touch area over the corner. */
function RemoveCross({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.cross}
      onPress={onPress}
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
  );
}

interface PendingDocumentProps {
  item: DraftDocument;
  index: number;
  /** Its place among all the attachments, from 1. */
  place: number;
  /** 3 attachments: the thumbnail is square, its icon alone. */
  compact: boolean;
  onRemove: ((key: number, place: number) => void) | undefined;
}

/**
 * A document waiting to be sent (mockup of the documents, section 2): the icon of its type, its
 * name on two lines, cut in the middle when too long, and its weight; a wheel while it is sent to
 * the server. Touching it does nothing: there is nothing to enlarge.
 */
function PendingDocument({ item, index, place, compact, onRemove }: PendingDocumentProps) {
  const { icon } = pendingDocumentIcon(item.document?.kind, item.name);
  const bytes = item.document?.bytes ?? item.size;
  const id = `pending-document-${String(index)}`;
  return (
    <View style={[styles.item, !compact && styles.documentItem]}>
      <View
        testID={id}
        accessible
        accessibilityLabel={documentItemLabel(item)}
        style={[styles.thumb, compact ? styles.squareDocument : styles.document]}
      >
        <View testID={`${id}-tile`} style={compact ? styles.bigTile : styles.tile}>
          <Icon icon={icon} size={iconSize.header} color={colors.accent} />
        </View>
        {!compact && (
          <View style={styles.documentText}>
            <Text numberOfLines={2} style={styles.documentName}>
              {middleCut(item.name, NAME_LENGTH)}
            </Text>
            {bytes !== null && <Text style={styles.documentSize}>{documentSize(bytes)}</Text>}
          </View>
        )}
        {item.document === null && (
          <View testID={`${id}-busy`} style={styles.veil}>
            <ActivityIndicator size="small" color={photoOverlayColors.spinner} />
          </View>
        )}
      </View>
      <RemoveCross
        label={`Retirer le document ${String(place)}`}
        onPress={() => {
          onRemove?.(item.key, place);
        }}
      />
    </View>
  );
}

/**
 * The attachments of the message being written, at the top of the input bar (mockup of step 7):
 * a 64 px thumbnail each photo, the photo picked dimmed under a small wheel while it is being
 * prepared, that opens it full screen once ready, and its cross « Retirer la photo N »; then the
 * documents (mockup of the documents, section 2), then the counter « 2/3 » of them all. Each
 * thumbnail sits in a box that holds the whole touch area of its cross: Android takes no touch
 * outside a view's box.
 */
export function PendingPhotos({
  photos,
  onRemove,
  onOpen,
  documents = [],
  onRemoveDocument,
}: PendingPhotosProps) {
  const count = photos.length + documents.length;
  const compact = count >= MAX_ATTACHMENTS_PER_MESSAGE;
  // The place of each photo among the ready ones: the full screen shows only those.
  const readyPlaces = photos.map(
    (_, index) => photos.slice(0, index).filter((item) => item.photo !== null).length,
  );
  return (
    <View style={styles.tray}>
      {photos.map(({ key, photo, previewUri }, index) => {
        const label = photoLabel(index, photos.length);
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
            <RemoveCross
              label={`Retirer la photo ${String(index + 1)}`}
              onPress={() => {
                onRemove(key);
              }}
            />
          </View>
        );
      })}
      {documents.map((item, index) => (
        <PendingDocument
          key={item.key}
          item={item}
          index={index}
          place={photos.length + index + 1}
          compact={compact}
          onRemove={onRemoveDocument}
        />
      ))}
      <Text accessibilityLabel={countLabel(count)} style={styles.count}>
        {count}/{MAX_ATTACHMENTS_PER_MESSAGE}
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
  documentItem: { width: DOCUMENT_WIDTH + CROSS_OVERHANG },
  /** Room on the right for the cross, which lies over the corner (mockup of the documents). */
  document: {
    width: DOCUMENT_WIDTH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 6,
    paddingRight: 20,
  },
  squareDocument: { alignItems: 'center', justifyContent: 'center' },
  tile: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.accentDim,
  },
  bigTile: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.accentDim,
  },
  documentText: { flex: 1, minWidth: 0 },
  documentName: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: DOCUMENT_TEXT_SIZE,
    lineHeight: 15,
  },
  documentSize: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: DOCUMENT_TEXT_SIZE,
    lineHeight: 15,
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
