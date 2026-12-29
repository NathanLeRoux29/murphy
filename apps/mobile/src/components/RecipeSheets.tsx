import type { LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, recipeColors, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { Icon } from './Icon';
import { Camera, ImageIcon, Link, Pencil, Star, Trash2 } from './icons';

/** Where a photo comes from: the camera, or the phone's photo picker. */
export type RecipePhotoSource = 'camera' | 'gallery';

/** A choice of a panel, 48 px high, with its icon in violet, as the panel of the input bar. */
function Choice({
  label,
  icon,
  danger = false,
  disabled = false,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.choice, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.medium} color={danger ? colors.danger : colors.accent} />
      <Text style={[styles.label, danger && styles.danger]}>{label}</Text>
    </Pressable>
  );
}

/** The two ways to take a photo. */
function PhotoChoices({
  disabled = false,
  onPick,
}: {
  disabled?: boolean;
  onPick: (source: RecipePhotoSource) => void;
}) {
  return (
    <>
      <Choice
        label="Prendre une photo"
        icon={Camera}
        disabled={disabled}
        onPress={() => {
          onPick('camera');
        }}
      />
      <Choice
        label="Choisir dans la galerie"
        icon={ImageIcon}
        disabled={disabled}
        onPress={() => {
          onPick('gallery');
        }}
      />
    </>
  );
}

export interface RecipeAddSheetProps {
  /** « À la main »: the form of a new recipe. */
  onManual: () => void;
  /** « Depuis un lien »: a new discussion, its message ready. */
  onLink: () => void;
  /** « Depuis une photo », then the camera or the picker: a new discussion with the photo. */
  onPhoto: (source: RecipePhotoSource) => void;
  onClose: () => void;
}

/**
 * The panel of the « + » of the Cuisine page (#586, mockup, section 4): « À la main », « Depuis un
 * lien » and « Depuis une photo ». The last two go through a discussion with Murphy, who shows the
 * recipe on a card before it enters the notebook; the photo is taken or picked first.
 */
export function RecipeAddSheet({ onManual, onLink, onPhoto, onClose }: RecipeAddSheetProps) {
  const [step, setStep] = useState<'choices' | 'photo'>('choices');
  return (
    <BottomSheet
      testID="recipes-add-sheet"
      title={step === 'choices' ? 'Ajouter une recette' : 'Depuis une photo'}
      onClose={onClose}
    >
      <Text style={styles.meta}>
        {step === 'choices'
          ? 'Un lien ou une photo passent par une discussion : Murphy te montre la recette avant de la garder.'
          : 'La photo d’un livre ou d’une fiche : elle sert seulement à lire la recette.'}
      </Text>
      {step === 'choices' ? (
        <>
          <Choice label="À la main" icon={Pencil} onPress={onManual} />
          <Choice label="Depuis un lien" icon={Link} onPress={onLink} />
          <Choice
            label="Depuis une photo"
            icon={Camera}
            onPress={() => {
              setStep('photo');
            }}
          />
        </>
      ) : (
        <PhotoChoices onPick={onPhoto} />
      )}
    </BottomSheet>
  );
}

export interface RecipePhotoSheetProps {
  hasPhoto: boolean;
  /** The photo is on its way: the choices wait. */
  busy: boolean;
  /** The failure of the last try, if any. */
  error: string | null;
  onPick: (source: RecipePhotoSource) => void;
  onRemove: () => void;
  onClose: () => void;
}

/**
 * The panel of « Ta photo » on a recipe (#586, mockup, section 2): a photo of the dish taken or
 * picked, which replaces the one kept, or « Retirer la photo ». It stays open while the photo is
 * sent, and says the failure, if any.
 */
export function RecipePhotoSheet({
  hasPhoto,
  busy,
  error,
  onPick,
  onRemove,
  onClose,
}: RecipePhotoSheetProps) {
  return (
    <BottomSheet
      testID="recipe-photo-sheet"
      title="Photo du plat"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <PhotoChoices disabled={busy} onPick={onPick} />
      {hasPhoto && (
        <Choice label="Retirer la photo" icon={Trash2} danger disabled={busy} onPress={onRemove} />
      )}
      {busy && <Text style={styles.meta}>Envoi de la photo…</Text>}
      <SheetError message={error} />
      <SheetAction label="Fermer" disabled={busy} onPress={onClose} />
    </BottomSheet>
  );
}

export interface RecipeRateSheetProps {
  /** The stars already given, if any. */
  rating: number | null;
  /** The stars are on their way: the choices wait. */
  busy: boolean;
  error: string | null;
  onRate: (rating: number) => void;
  onClose: () => void;
}

/**
 * The proposal to rate a recipe just cooked (#588, design: « Terminé » proposes to rate it): five
 * stars, one touch, or « Plus tard ».
 */
export function RecipeRateSheet({ rating, busy, error, onRate, onClose }: RecipeRateSheetProps) {
  return (
    <BottomSheet
      testID="recipe-rate-sheet"
      title="Bon appétit !"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <Text style={sheetStyles.body}>Comment c’était ? Tes étoiles aideront à la retrouver.</Text>
      <View style={styles.stars}>
        {[1, 2, 3, 4, 5].map((star) => {
          const filled = rating !== null && star <= rating;
          return (
            <Pressable
              key={star}
              accessibilityRole="button"
              accessibilityLabel={star === 1 ? '1 étoile sur 5' : `${String(star)} étoiles sur 5`}
              accessibilityState={{ disabled: busy, selected: rating === star }}
              disabled={busy}
              style={styles.star}
              onPress={() => {
                onRate(star);
              }}
            >
              <Icon
                icon={Star}
                size={32}
                color={filled ? recipeColors.star : recipeColors.starEmpty}
                fill={filled ? recipeColors.star : 'none'}
              />
            </Pressable>
          );
        })}
      </View>
      <SheetError message={error} />
      <SheetAction label="Plus tard" disabled={busy} onPress={onClose} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  stars: { flexDirection: 'row', justifyContent: 'center' },
  star: { minWidth: 52, minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  meta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  choice: {
    minHeight: Math.max(MIN_TOUCH, 48),
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  off: { opacity: 0.5 },
  label: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  danger: { color: colors.danger },
});
