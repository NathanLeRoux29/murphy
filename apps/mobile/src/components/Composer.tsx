import { MAX_ATTACHMENTS_PER_MESSAGE, type DocumentFile } from '@murphy/shared';
import { memo, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { LocalPhoto } from '../photos/files';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../photos/notices';
import { isSharedImage } from '../share/received';
import type { Share } from '../share/store';
import { messageContent } from '../state/messageContent';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { AddPhotoSheet } from './AddPhotoSheet';
import { announcePolitely } from './announcePolitely';
import { Icon } from './Icon';
import { PendingPhotos } from './PendingPhotos';
import { PhotoViewer } from './PhotoViewer';
import { ArrowUp, Plus, Square } from './icons';
import { useDocumentDraft } from './useDocumentDraft';
import { usePhotoDraft } from './usePhotoDraft';

export interface ComposerProps {
  /** A reply is coming: the send button is a stop button. */
  replying: boolean;
  /**
   * Sends the text, the photos and the documents, ready; returns `false` when they were not sent
   * (they then stay). Once sent, the files of the photos belong to the message.
   */
  onSend: (
    text: string,
    photos: readonly LocalPhoto[],
    documents: readonly DocumentFile[],
  ) => boolean;
  onStop: () => void;
  /** Called with the text each time the user changes it. */
  onTextChange?: (text: string) => void;
  /**
   * Files shared to Murphy from another app, to add to the draft: the images as photos, the
   * other files as documents, the first ones within the places left. `onIncomingTaken` is called
   * as soon as they are taken.
   */
  incoming?: Share | null;
  onIncomingTaken?: () => void;
}

/** The most attachments of a message, photos and documents together, as written in the bar. */
const MAX_ATTACHMENTS = String(MAX_ATTACHMENTS_PER_MESSAGE);

/** What screen readers hear as a message leaves with attachments; `null` without any. */
function sendingAnnouncement(photos: number, documents: number): string | null {
  if (photos > 0 && documents > 0) return 'Envoi des pièces jointes';
  if (photos > 0) return photos === 1 ? 'Envoi de la photo' : 'Envoi des photos';
  if (documents > 0) return documents === 1 ? 'Envoi du document' : 'Envoi des documents';
  return null;
}

/** About six lines: the field grows with the text up to this height, then scrolls. */
const MAX_INPUT_HEIGHT = 160;

/**
 * The input bar: the « + » that adds photos and documents (mockups of step 7 and of the documents),
 * the field and the send button, with the attachments waiting above them. Typing and adding stay
 * possible during a reply, to prepare the next message; sending comes back with `done`. The text
 * and the attachments live here: typing renders only this bar. A message may be attachments
 * without text; it leaves once every photo is prepared and every document is on the server.
 */
export const Composer = memo(function Composer({
  replying,
  onSend,
  onStop,
  onTextChange,
  incoming = null,
  onIncomingTaken,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The ready photo shown full screen, by its place among the ready ones. */
  const [shown, setShown] = useState<number | null>(null);
  const draft = usePhotoDraft();
  const documents = useDocumentDraft();
  const count = draft.photos.length + documents.documents.length;
  const full = count >= MAX_ATTACHMENTS_PER_MESSAGE;
  // Same rule as the server: up to 20 000 code points once trimmed, not empty without an
  // attachment.
  const canSend = draft.allReady && documents.allReady && messageContent(text, count) !== null;
  const clearNotices = () => {
    draft.clearNotice();
    documents.clearNotice();
  };

  // A share is taken once, even if it stays given until the screen renders again.
  const taken = useRef<Share | null>(null);
  const { addUris } = draft;
  const { addFiles, count: documentCount } = documents;
  const photoCount = draft.count;
  useEffect(() => {
    if (incoming === null || taken.current === incoming) return;
    taken.current = incoming;
    onIncomingTaken?.();
    // The first files within the places left, in the order of the share; those after are left.
    const room = MAX_ATTACHMENTS_PER_MESSAGE - photoCount() - documentCount();
    const kept = incoming.files.slice(0, Math.max(0, room));
    addUris(
      kept.filter((file) => isSharedImage(file)).map(({ uri }) => uri),
      documentCount,
    );
    addFiles(
      kept.filter((file) => !isSharedImage(file)),
      photoCount(),
    );
  }, [incoming, onIncomingTaken, addUris, addFiles, documentCount, photoCount]);

  return (
    <View style={styles.composer}>
      <View style={styles.bar}>
        {count > 0 && (
          <PendingPhotos
            photos={draft.photos}
            onRemove={draft.remove}
            onOpen={setShown}
            documents={documents.documents}
            onRemoveDocument={documents.remove}
          />
        )}
        <View style={styles.line}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ajouter une pièce jointe"
            accessibilityHint={full ? `${MAX_ATTACHMENTS} pièces jointes au plus` : undefined}
            accessibilityState={{ disabled: full }}
            disabled={full}
            style={[styles.add, full && styles.disabled]}
            onPress={() => {
              clearNotices();
              setSheetOpen(true);
            }}
          >
            <Icon icon={Plus} size={iconSize.medium} color={colors.text} />
          </Pressable>
          <TextInput
            accessibilityLabel="Message pour Murphy"
            style={styles.input}
            value={text}
            onChangeText={(value) => {
              setText(value);
              clearNotices();
              onTextChange?.(value);
            }}
            placeholder="Écris à Murphy…"
            placeholderTextColor={colors.textSecondary}
            multiline
          />
          {replying ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Arrêter la réponse"
              style={styles.button}
              onPress={onStop}
            >
              <Icon icon={Square} size={iconSize.medium} color={colors.onPrimaryButton} />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Envoyer"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              style={[styles.button, !canSend && styles.disabled]}
              onPress={() => {
                if (!onSend(text, draft.ready, documents.ready)) return;
                const announcement = sendingAnnouncement(
                  draft.ready.length,
                  documents.ready.length,
                );
                if (announcement !== null) announcePolitely(announcement);
                setText('');
                draft.handOver();
                documents.handOver();
              }}
            >
              <Icon icon={ArrowUp} size={iconSize.medium} color={colors.onPrimaryButton} />
            </Pressable>
          )}
        </View>
      </View>
      {full && <Text style={styles.hint}>{MAX_ATTACHMENTS} pièces jointes au plus.</Text>}
      {draft.notice === 'camera-denied' && (
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            {CAMERA_DENIED} Autorise-le dans les réglages du téléphone.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ouvrir les réglages"
            style={styles.settings}
            onPress={() => {
              void Linking.openSettings();
            }}
          >
            <Text style={styles.settingsText}>Ouvrir les réglages</Text>
          </Pressable>
        </View>
      )}
      {draft.notice === 'unprepared' && (
        <View style={[styles.notice, styles.noticeBad]}>
          <Text style={[styles.noticeText, styles.noticeBadText]}>{PHOTO_UNPREPARED}</Text>
        </View>
      )}
      {documents.notice !== null && (
        <View style={[styles.notice, styles.noticeBad]}>
          <Text style={[styles.noticeText, styles.noticeBadText]}>{documents.notice}</Text>
        </View>
      )}
      {shown !== null && draft.ready.length > 0 && (
        <PhotoViewer
          photos={draft.ready}
          initialIndex={Math.min(shown, draft.ready.length - 1)}
          onClose={() => {
            setShown(null);
          }}
        />
      )}
      {sheetOpen && (
        <AddPhotoSheet
          room={MAX_ATTACHMENTS_PER_MESSAGE - count}
          onClose={() => {
            setSheetOpen(false);
          }}
          onPick={(source) => {
            setSheetOpen(false);
            if (source === 'document') void documents.pick(draft.count);
            else void draft.add(source, documents.count);
          }}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  composer: { gap: spacing[1], marginHorizontal: spacing[3], marginTop: spacing[2] },
  bar: {
    gap: spacing[2],
    padding: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.composer,
    backgroundColor: colors.surface,
  },
  line: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing[2] },
  add: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  input: {
    flex: 1,
    minHeight: MIN_TOUCH,
    maxHeight: MAX_INPUT_HEIGHT,
    paddingHorizontal: spacing[1],
    paddingVertical: spacing[3],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.primaryButton,
  },
  disabled: { opacity: 0.4 },
  hint: {
    paddingHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  notice: {
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  noticeBad: { borderColor: colors.dangerBackground, backgroundColor: colors.dangerBackground },
  noticeText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  noticeBadText: { color: colors.dangerSoft },
  settings: {
    alignSelf: 'flex-start',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  settingsText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
});
