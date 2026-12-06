import { memo, useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { PhotoSource } from '../api/photos';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { PhotoGrid } from './PhotoGrid';
import { PhotoViewer } from './PhotoViewer';

export interface MessageBubbleProps {
  content: string;
  /** Called with the text on a long press. */
  onCopy: (content: string) => void;
  /**
   * Given for a message the server did not get: « Non envoyé · Réessayer » shows under the
   * bubble, and « Réessayer » calls it.
   */
  onResend?: (() => void) | undefined;
  /** The photos of the message, in the order sent: a grid above the text. */
  photos?: readonly PhotoSource[] | undefined;
}

const NO_PHOTOS: readonly PhotoSource[] = [];

/** The photo shown full screen, and the addresses of the photos it belongs to (`photosKey`). */
interface Shown {
  photosKey: string;
  index: number;
}

/** The addresses of the photos, in order: the same for the same photos read again. */
function photosKey(photos: readonly PhotoSource[]): string {
  return photos.map(({ uri }) => uri).join('\n');
}

/**
 * A message of the user: a bubble on the right, its text as typed (no Markdown). Its photos make
 * a grid in the bubble, above the text (mockup of step 7, option A); touching one opens it full
 * screen. A long press on the text copies it; on a photo, it does nothing.
 */
export const MessageBubble = memo(function MessageBubble({
  content,
  onCopy,
  onResend,
  photos = NO_PHOTOS,
}: MessageBubbleProps) {
  const [shown, setShown] = useState<Shown | null>(null);
  const key = photosKey(photos);
  const open = useCallback(
    (index: number) => {
      setShown({ photosKey: key, index });
    },
    [key],
  );
  const close = useCallback(() => {
    setShown(null);
  }, []);
  const copy = () => {
    onCopy(content);
  };
  return (
    <>
      {photos.length === 0 ? (
        <Pressable
          testID="user-message"
          style={styles.bubble}
          accessibilityHint="Appui long pour copier le message"
          onLongPress={copy}
        >
          <Text selectable={false} style={styles.text}>
            {content}
          </Text>
        </Pressable>
      ) : (
        // Not one element for screen readers: they reach each photo, then the text.
        <View testID="user-message" style={[styles.bubble, styles.withPhotos]}>
          <PhotoGrid photos={photos} onOpen={open} />
          {content !== '' && (
            <Pressable
              accessibilityHint="Appui long pour copier le message"
              style={styles.caption}
              onLongPress={copy}
            >
              <Text selectable={false} style={styles.text}>
                {content}
              </Text>
            </Pressable>
          )}
        </View>
      )}
      {/* Only for the photos it was opened from, even read again: a cell recycled for another
          message closes it. */}
      {shown !== null && shown.photosKey === key && (
        <PhotoViewer photos={photos} initialIndex={shown.index} onClose={close} />
      )}
      {onResend !== undefined && (
        <View style={styles.unsent}>
          <Text accessibilityLiveRegion="polite" style={styles.unsentText}>
            Non envoyé ·
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer l’envoi"
            style={styles.resend}
            onPress={onResend}
          >
            <Text style={styles.resendText}>Réessayer</Text>
          </Pressable>
        </View>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  bubble: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    marginHorizontal: spacing[4],
    marginVertical: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderRadius: radii.bubble,
    backgroundColor: colors.userBubble,
  },
  /** As wide as a bubble may be, the photos 4 px from its edge (mockup of step 7). */
  withPhotos: { width: '85%', paddingHorizontal: spacing[1], paddingVertical: spacing[1] },
  caption: { paddingHorizontal: spacing[2], paddingTop: spacing[1], paddingBottom: spacing[1] },
  text: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    lineHeight: 24,
  },
  unsent: {
    alignSelf: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    marginRight: spacing[4],
  },
  unsentText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  resend: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  resendText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
});
