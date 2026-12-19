import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize, iconSize, radii, spacing } from '../theme';
import { BottomSheet } from './BottomSheet';
import { Camera, FileText, ImageIcon } from './icons';
import { Icon } from './Icon';
import type { PickSource } from './usePhotoDraft';

export interface AddPhotoSheetProps {
  /** How many attachments (photos and documents) the message may still take. */
  room: number;
  onPick: (source: PickSource) => void;
  onClose: () => void;
}

/** A choice of the panel, 48 px high, with its icon in violet (mockup of step 7). */
function Choice({ label, icon, onPress }: { label: string; icon: ReactNode; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.choice}
      onPress={onPress}
    >
      {icon}
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

/** « Encore 3 pièces jointes », « Encore 1 pièce jointe ». */
function roomText(room: number): string {
  return room > 1 ? `Encore ${String(room)} pièces jointes` : `Encore ${String(room)} pièce jointe`;
}

/**
 * The panel of the « + » of the input bar (mockup of the documents, section 1, after the one of
 * step 7): « Prendre une photo », « Choisir dans la galerie » or « Choisir un document », with
 * how many attachments the message may still take.
 */
export function AddPhotoSheet({ room, onPick, onClose }: AddPhotoSheetProps) {
  return (
    <BottomSheet testID="add-photo-sheet" title="Ajouter une pièce jointe" onClose={onClose}>
      <Text style={styles.meta}>{roomText(room)}</Text>
      <Choice
        label="Prendre une photo"
        icon={<Icon icon={Camera} size={ICON_SIZE} color={colors.accent} />}
        onPress={() => {
          onPick('camera');
        }}
      />
      <Choice
        label="Choisir dans la galerie"
        icon={<Icon icon={ImageIcon} size={ICON_SIZE} color={colors.accent} />}
        onPress={() => {
          onPick('gallery');
        }}
      />
      <Choice
        label="Choisir un document"
        icon={
          <Icon icon={FileText} size={ICON_SIZE} color={colors.accent} testID="add-document-icon" />
        }
        onPress={() => {
          onPick('document');
        }}
      />
    </BottomSheet>
  );
}

const ICON_SIZE = iconSize.medium;

const styles = StyleSheet.create({
  meta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  choice: {
    minHeight: spacing[12],
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
  },
  label: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
