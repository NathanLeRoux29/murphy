import type { DocumentFile } from '@murphy/shared';
import { useRecyclingState } from '@shopify/flash-list';
import { memo, useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { PhotoSource } from '../api/photos';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import type { OpenOutcome } from '../documents/open';
import { announcePolitely } from './announcePolitely';
import { DocumentCards } from './DocumentCards';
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
  /**
   * Given for a message waiting for the network (#463): « En attente · partira au retour du
   * réseau » shows under the bubble; a touch on the bubble offers « Annuler l’envoi », which calls
   * it.
   */
  onCancel?: (() => void) | undefined;
  /** The photos of the message, in the order sent: a grid above the text. */
  photos?: readonly PhotoSource[] | undefined;
  /** The documents of the message, in the order sent: a card each, under the photos. */
  documents?: readonly DocumentFile[] | undefined;
  /** Downloads a document touched and opens it with an app of the phone. */
  onOpenDocument?: ((document: DocumentFile) => Promise<OpenOutcome>) | undefined;
  /** Its photos are being sent: a wheel on each one, and on each document. */
  sending?: boolean | undefined;
  /**
   * The message shown, in a list whose cells are recycled: the photo full screen stays open while
   * it is the same message, even when its photos change address (the phone's copies, then the
   * server's). Without it, the photos' addresses tell the messages apart.
   */
  messageKey?: string | undefined;
}

const NO_PHOTOS: readonly PhotoSource[] = [];
const NO_DOCUMENTS: readonly DocumentFile[] = [];

/** The addresses of the photos, in order: the same for the same photos read again. */
function photosKey(photos: readonly PhotoSource[]): string {
  return photos.map(({ uri }) => uri).join('\n');
}

/**
 * A message of the user: a bubble on the right, its text as typed (no Markdown). Its photos make
 * a grid in the bubble, above the text (mockup of step 7, option A); touching one opens it full
 * screen. Its documents come next, a card each (mockup of the documents, section 3); touching one
 * opens it with an app of the phone. A long press on the text copies it; on a photo or a card, it
 * does nothing.
 */
export const MessageBubble = memo(function MessageBubble({
  content,
  onCopy,
  onResend,
  onCancel,
  photos = NO_PHOTOS,
  documents = NO_DOCUMENTS,
  onOpenDocument,
  sending = false,
  messageKey,
}: MessageBubbleProps) {
  const key = messageKey ?? photosKey(photos);
  // Held like the other states of a cell: reset when it shows another message (a cell recycled),
  // kept for the same message whose photos are read again. Neither changes its size.
  const [shown, setShown] = useRecyclingState<number | null>(null, [key]);
  const [attempt, setAttempt] = useRecyclingState(0, [key]);
  // « Annuler l’envoi », offered by a touch on a message waiting; closed in a recycled cell.
  const [cancelShown, setCancelShown] = useRecyclingState(false, [key]);
  const open = useCallback(
    (index: number) => {
      setShown(index, true);
    },
    [setShown],
  );
  const close = useCallback(() => {
    setShown(null, true);
  }, [setShown]);
  // A photo the full screen loaded: the thumbnails that failed try again.
  const retryFailed = useCallback(() => {
    setAttempt((value) => value + 1, true);
  }, [setAttempt]);
  const copy = () => {
    onCopy(content);
  };
  // The touch may resend text or photos: screen readers are told the new attempt, once per touch.
  const resend = () => {
    announcePolitely('Nouvel essai');
    onResend?.();
  };
  return (
    <>
      {photos.length === 0 && documents.length === 0 ? (
        <Pressable
          testID="user-message"
          style={styles.bubble}
          accessibilityHint={
            onCancel === undefined
              ? 'Appui long pour copier le message'
              : 'Touche pour annuler l’envoi, appui long pour copier le message'
          }
          onLongPress={copy}
          {...(onCancel !== undefined && {
            onPress: () => {
              setCancelShown((shownNow) => !shownNow, true);
            },
          })}
        >
          <Text selectable={false} style={styles.text}>
            {content}
          </Text>
        </Pressable>
      ) : (
        // Not one element for screen readers: they reach each photo, each document, then the text.
        <View
          testID="user-message"
          style={[
            styles.bubble,
            styles.withAttachments,
            documents.length > 0 && styles.withDocuments,
          ]}
        >
          {photos.length > 0 && (
            <PhotoGrid photos={photos} onOpen={open} attempt={attempt} busy={sending} />
          )}
          <DocumentCards documents={documents} onOpen={onOpenDocument} busy={sending} />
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
      {shown !== null && (
        <PhotoViewer photos={photos} initialIndex={shown} onClose={close} onLoaded={retryFailed} />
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
            onPress={resend}
          >
            <Text style={styles.resendText}>Réessayer</Text>
          </Pressable>
        </View>
      )}
      {onCancel !== undefined && (
        <View style={styles.unsent}>
          <Text testID="waiting-note" accessibilityLiveRegion="polite" style={styles.unsentText}>
            En attente · partira au retour du réseau
          </Text>
          {cancelShown && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Annuler l’envoi"
              style={styles.resend}
              onPress={onCancel}
            >
              <Text style={styles.resendText}>Annuler l’envoi</Text>
            </Pressable>
          )}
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
  withAttachments: { width: '85%', paddingHorizontal: spacing[1], paddingVertical: spacing[1] },
  /** 4 px between the photos, the cards and the text (mockup of the documents). */
  withDocuments: { gap: spacing[1] },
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
