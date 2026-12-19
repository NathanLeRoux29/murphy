import { MAX_PHOTOS_PER_MESSAGE } from '@murphy/shared';
import { memo, useState } from 'react';
import { Keyboard, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { LocalPhoto } from '../photos/files';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../photos/notices';
import { messageContent } from '../state/messageContent';
import { transcriptionReady, useVoiceStore } from '../state/voice';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { appendDictation } from '../voice/recording';
import { useSpeechStore } from '../voice/speech';
import { useDictation } from '../voice/useDictation';
import { AddPhotoSheet } from './AddPhotoSheet';
import { announcePolitely } from './announcePolitely';
import { DictationBar } from './DictationBar';
import { Icon } from './Icon';
import { PendingPhotos } from './PendingPhotos';
import { PhotoViewer } from './PhotoViewer';
import { ArrowUp, Mic, Plus, Square } from './icons';
import { usePhotoDraft } from './usePhotoDraft';

export interface ComposerProps {
  /** A reply is coming: the send button is a stop button. */
  replying: boolean;
  /**
   * Sends the text and the photos, ready; returns `false` when they were not sent (they then
   * stay). Once sent, the files of the photos belong to the message.
   */
  onSend: (text: string, photos: readonly LocalPhoto[]) => boolean;
  onStop: () => void;
  /** Called with the text each time the user changes it. */
  onTextChange?: (text: string) => void;
  /**
   * The screen is in sight; `false` while another screen or the side menu covers it (Réglages,
   * another conversation, the open menu): a dictation under way is then given up. True by default.
   */
  focused?: boolean;
}

/** The most photos of a message, as written in the bar. */
const MAX_PHOTOS = String(MAX_PHOTOS_PER_MESSAGE);

/** About six lines: the field grows with the text up to this height, then scrolls. */
const MAX_INPUT_HEIGHT = 160;

/**
 * The input bar: the « + » that adds photos (mockup of step 7), the field and the send button,
 * with the photos waiting above them. Typing and adding photos stay possible during a reply, to
 * prepare the next message; sending comes back with `done`. The text and the photos live here:
 * typing renders only this bar. A message may be photos without text; it leaves once every photo
 * is prepared. An empty field, without photo, offers the dictation in place of the send button
 * (#413), when the server's recognition is ready: the text heard joins the field, to read again
 * before sending.
 */
export const Composer = memo(function Composer({
  replying,
  onSend,
  onStop,
  onTextChange,
  focused = true,
}: ComposerProps) {
  const [text, setText] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  /** The ready photo shown full screen, by its place among the ready ones. */
  const [shown, setShown] = useState<number | null>(null);
  const draft = usePhotoDraft();
  const count = draft.photos.length;
  const full = count >= MAX_PHOTOS_PER_MESSAGE;
  // Same rule as the server: up to 20 000 code points once trimmed, not empty without a photo.
  const canSend = draft.allReady && messageContent(text, count) !== null;
  const dictationReady = useVoiceStore(transcriptionReady);
  const dictation = useDictation((heard) => {
    const next = appendDictation(text, heard);
    setText(next);
    onTextChange?.(next);
  }, focused);
  const dictating = dictation.phase === 'recording' || dictation.phase === 'transcribing';
  // A reply that could not be read aloud (#414) is said here too, under the field.
  const speechNotice = useSpeechStore((state) => state.notice);
  const offerDictation = !replying && dictationReady && text.trim() === '' && count === 0;

  return (
    <View style={styles.composer}>
      <View style={styles.bar}>
        {count > 0 && (
          <PendingPhotos photos={draft.photos} onRemove={draft.remove} onOpen={setShown} />
        )}
        {dictating ? (
          <DictationBar dictation={dictation} />
        ) : (
          <View style={styles.line}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Ajouter une photo"
              accessibilityHint={full ? `${MAX_PHOTOS} photos au plus` : undefined}
              accessibilityState={{ disabled: full }}
              disabled={full}
              style={[styles.add, full && styles.disabled]}
              onPress={() => {
                draft.clearNotice();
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
                draft.clearNotice();
                dictation.clearNotice();
                if (speechNotice !== null) useSpeechStore.getState().clearNotice();
                onTextChange?.(value);
              }}
              placeholder="Écris à Murphy…"
              placeholderTextColor={colors.textSecondary}
              multiline
            />
            {replying && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Arrêter la réponse"
                style={styles.button}
                onPress={onStop}
              >
                <Icon icon={Square} size={iconSize.medium} color={colors.onPrimaryButton} />
              </Pressable>
            )}
            {offerDictation && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Dicter un message"
                accessibilityState={{ disabled: dictation.phase === 'starting' }}
                disabled={dictation.phase === 'starting'}
                style={styles.mic}
                onPress={() => {
                  Keyboard.dismiss();
                  draft.clearNotice();
                  // The microphone would hear Murphy reading aloud (#414).
                  useSpeechStore.getState().stop();
                  dictation.start();
                }}
              >
                <Icon icon={Mic} size={iconSize.medium} color={colors.text} />
              </Pressable>
            )}
            {!replying && !offerDictation && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Envoyer"
                accessibilityState={{ disabled: !canSend }}
                disabled={!canSend}
                style={[styles.button, !canSend && styles.disabled]}
                onPress={() => {
                  if (!onSend(text, draft.ready)) return;
                  if (draft.ready.length > 0) announcePolitely('Envoi des photos');
                  setText('');
                  draft.handOver();
                }}
              >
                <Icon icon={ArrowUp} size={iconSize.medium} color={colors.onPrimaryButton} />
              </Pressable>
            )}
          </View>
        )}
      </View>
      {full && <Text style={styles.hint}>{MAX_PHOTOS} photos au plus.</Text>}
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
      {[dictation.notice, speechNotice].map(
        (notice) =>
          notice !== null && (
            <View key={notice} style={[styles.notice, styles.noticeBad]}>
              <Text
                accessibilityLiveRegion="polite"
                style={[styles.noticeText, styles.noticeBadText]}
              >
                {notice}
              </Text>
            </View>
          ),
      )}
      {draft.notice === 'unprepared' && (
        <View style={[styles.notice, styles.noticeBad]}>
          <Text style={[styles.noticeText, styles.noticeBadText]}>{PHOTO_UNPREPARED}</Text>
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
          room={MAX_PHOTOS_PER_MESSAGE - count}
          onClose={() => {
            setSheetOpen(false);
          }}
          onPick={(source) => {
            setSheetOpen(false);
            void draft.add(source);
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
  /** The microphone of the dictation: an icon on the bar, no background (mockup « Voix »). */
  mic: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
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
