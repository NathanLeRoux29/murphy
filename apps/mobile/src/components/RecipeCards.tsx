import { RECIPE_CATEGORY_LABELS, type RecipeSummary, type RecipeToolResult } from '@murphy/shared';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { capitalize } from '../format/activity';
import { recipeChangeLines } from '../format/recipeCards';
import { minutesLabel, recipeSummaryLabel, recipeTotalMinutes } from '../format/recipes';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { ChangeBubble } from './ChangeBubble';
import { Icon } from './Icon';
import { Clock } from './icons';
import { openRecipeScreen, RecipePhoto, RecipeStars } from './RecipeParts';

/** The side of the photo, or of the open book, of a small card. */
const THUMB = 40;

/** A card of Murphy's tool of the notebook, and the label of the bubble it takes the place of. */
export interface RecipeCardItem {
  label: string;
  card: RecipeToolResult;
}

export interface RecipeCardsProps {
  /** The cards of the tool `recipes`, in the order of the tool calls. */
  cards: readonly RecipeCardItem[];
  /** Opens a recipe; injected by the tests. */
  onOpenRecipe?: ((id: string) => void) | undefined;
}

/**
 * The cards of Murphy's tool of the notebook under his reply (#587, mockup, section 5), in the
 * place of their bubbles: a search shows the recipes it found as small cards, each opening its
 * recipe; a small change made directly shows its bubble, which opens on before and after. The
 * texts may come from a page: plain text only.
 */
export const RecipeCards = memo(function RecipeCards({
  cards,
  onOpenRecipe = openRecipeScreen,
}: RecipeCardsProps) {
  if (cards.length === 0) return null;
  return (
    <View testID="recipe-cards">
      {cards.map(({ label, card }, index) => {
        const number = String(index + 1);
        // The cards are only ever added at the end: their place is their key.
        return card.action === 'found' ? (
          <View key={index} testID={`recipe-found-${number}`} style={styles.found}>
            <Text style={styles.key}>{capitalize(label)}</Text>
            {card.recipes.map((summary) => (
              <FoundRecipe key={summary.id} summary={summary} onOpen={onOpenRecipe} />
            ))}
          </View>
        ) : (
          <RecipeChangeBubble
            key={index}
            testID={`recipe-change-${number}`}
            label={label}
            card={card}
            onOpen={onOpenRecipe}
          />
        );
      })}
    </View>
  );
});

/** A recipe a search found: its photo or the book, its title, its time, its stars. */
function FoundRecipe({
  summary,
  onOpen,
}: {
  summary: RecipeSummary;
  onOpen: (id: string) => void;
}) {
  const total = recipeTotalMinutes(summary);
  return (
    <Pressable
      testID="recipe-found-row"
      accessibilityRole="button"
      accessibilityLabel={recipeSummaryLabel(summary)}
      accessibilityHint="Ouvre la recette"
      style={styles.row}
      onPress={() => {
        onOpen(summary.id);
      }}
    >
      <RecipePhoto
        id={summary.id}
        hasPhoto={summary.hasPhoto}
        size={THUMB}
        iconSize={iconSize.small}
      />
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {summary.title}
        </Text>
        <View style={styles.rowMeta}>
          {total !== null && (
            <View style={styles.metaItem}>
              <Icon icon={Clock} size={13} color={colors.textSecondary} />
              <Text style={styles.metaText}>{minutesLabel(total)}</Text>
            </View>
          )}
          {summary.rating === null ? (
            <Text style={styles.metaText}>{RECIPE_CATEGORY_LABELS[summary.category]}</Text>
          ) : (
            <RecipeStars rating={summary.rating} size={13} />
          )}
        </View>
      </View>
    </Pressable>
  );
}

/** The bubble of a small change: before and after once open, and the recipe it touched. */
function RecipeChangeBubble({
  testID,
  label,
  card,
  onOpen,
}: {
  testID: string;
  label: string;
  card: Extract<RecipeToolResult, { action: 'updated' }>;
  onOpen: (id: string) => void;
}) {
  const { before, after } = recipeChangeLines(card.change);
  return (
    <ChangeBubble
      testID={testID}
      label={label}
      before={before}
      after={after}
      link={{
        text: 'Voir la recette',
        accessibilityLabel: `Voir la recette ${card.recipe.title}`,
        onPress: () => {
          onOpen(card.recipe.id);
        },
      }}
    />
  );
}

/** The cards sit under the reply, out of its cell, like the cards of the lists. */
const styles = StyleSheet.create({
  found: {
    gap: spacing[1] + 2,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
  },
  key: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  row: {
    minHeight: MIN_TOUCH + spacing[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2] + 2,
    padding: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  rowMeta: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  metaText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
