import { router } from 'expo-router';
import { useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';

import { recipePhotoSource } from '../api/photos';
import { useSettingsStore } from '../settings/store';
import { colors, radii, recipeColors } from '../theme';
import { Icon } from './Icon';
import { BookOpen, Star } from './icons';

/**
 * Opens a recipe of the notebook (#587): what a card of Murphy does — « Ouvrir », « Gardée dans le
 * carnet › », a small card of a search, « Voir la recette » — unless the tests give their own.
 */
export function openRecipeScreen(id: string): void {
  router.push(`/recipes/${id}`);
}

/**
 * The version of each photo of a dish changed on this phone (the recipe's `updatedAt` once it is
 * sent or removed), so that the Cuisine page does not show the image it kept in place of the new
 * one: the listing does not say when a recipe last changed.
 */
const photoVersions = new Map<string, string>();

/** Notes the version of a recipe's photo, read with the whole recipe or after a change. */
export function rememberPhotoVersion(id: string, version: string): void {
  photoVersions.set(id, version);
}

/** The recipes just cooked (« Terminé » of the cooking mode, #588), whose screen asks for stars. */
const ratingAsks = new Set<string>();

/** « Terminé »: the recipe's screen, shown again, proposes to rate it. */
export function askRating(id: string): void {
  ratingAsks.add(id);
}

/** Whether the recipe's screen should propose to rate it now; asked once. */
export function takeRatingAsk(id: string): boolean {
  return ratingAsks.delete(id);
}

/**
 * The photo of a dish, or the open book when it has none, cannot be loaded, or the settings are
 * not there (#586, mockup, sections 1 and 2). Decorative: the row or the screen says the recipe.
 */
export function RecipePhoto({
  id,
  hasPhoto,
  version,
  attempt = 0,
  size,
  iconSize,
  testID,
}: {
  id: string;
  hasPhoto: boolean;
  /** The recipe's `updatedAt`, when known; else the one noted on this phone, if any. */
  version?: string;
  /** Changes at each read of the page or the screen: a photo that failed is tried again. */
  attempt?: number;
  /** A square of this side, or the whole width when `undefined`. */
  size?: number;
  iconSize: number;
  testID?: string;
}) {
  const settings = useSettingsStore((state) => state.settings);
  const [failed, setFailed] = useState<string | null>(null);
  const shownVersion = version ?? photoVersions.get(id);
  const source = settings == null ? null : recipePhotoSource(settings, id, shownVersion);
  const frame = size === undefined ? styles.wide : { width: size, height: size };
  const tried = source === null ? null : `${source.uri}#${String(attempt)}`;
  if (!hasPhoto || source === null || failed === tried) {
    return (
      <View
        testID={testID === undefined ? undefined : `${testID}-none`}
        style={[styles.frame, styles.none, frame]}
      >
        <Icon icon={BookOpen} size={iconSize} color={colors.textSecondary} />
      </View>
    );
  }
  return (
    <Image
      testID={testID}
      accessible={false}
      source={source}
      resizeMode="cover"
      style={[styles.frame, frame]}
      onError={() => {
        setFailed(tried);
      }}
    />
  );
}

/** The stars of a recipe, filled up to `rating`, the others hollow. */
export function RecipeStars({ rating, size }: { rating: number; size: number }) {
  return (
    <View style={styles.stars}>
      {[1, 2, 3, 4, 5].map((star) => (
        <Icon
          key={star}
          icon={Star}
          size={size}
          color={star <= rating ? recipeColors.star : recipeColors.starEmpty}
          fill={star <= rating ? recipeColors.star : 'none'}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: radii.photo, overflow: 'hidden' },
  wide: { width: '100%', height: 150 },
  none: { backgroundColor: recipeColors.noPhoto, alignItems: 'center', justifyContent: 'center' },
  stars: { flexDirection: 'row', gap: 1 },
});
