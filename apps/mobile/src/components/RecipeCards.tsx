import { RECIPE_CATEGORY_LABELS, type RecipeSummary, type RecipeToolResult } from '@murphy/shared';
import { router } from 'expo-router';
import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { capitalize } from '../format/activity';
import { recipeChangeLines } from '../format/recipeCards';
import { minutesLabel, recipeSummaryLabel, recipeTotalMinutes } from '../format/recipes';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Chevron } from './Chevron';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { Check, Clock } from './icons';
import { RecipePhoto, RecipeStars } from './RecipeParts';

/** The side of the photo, or of the open book, of a small card. */
const THUMB = 40;

/** Opens a recipe of the notebook: what a small card does, unless the tests give their own. */
function openRecipeScreen(id: string): void {
  router.push(`/recipes/${id}`);
}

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
          <ChangeBubble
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

/** The bubble of a small change: its check, what Murphy did, and before and after once open. */
function ChangeBubble({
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
  const [open, setOpen] = useState(false);
  const { before, after } = recipeChangeLines(card.change);
  const text = capitalize(label);
  return (
    <View testID={testID} style={styles.change}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={text}
        accessibilityState={{ expanded: open }}
        style={styles.bubble}
        onPress={() => {
          setOpen(!open);
        }}
      >
        <View {...HIDDEN}>
          <Icon icon={Check} size={iconSize.step} color={colors.success} />
        </View>
        <Text style={styles.bubbleText}>{text}</Text>
        <Chevron testID={`${testID}-chevron`} expanded={open} />
      </Pressable>
      {open && (
        <View style={styles.sides}>
          <Text style={styles.side}>Avant</Text>
          <Text style={styles.value}>{before}</Text>
          <Text style={styles.side}>Après</Text>
          <Text style={styles.value}>{after}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Voir la recette ${card.recipe.title}`}
            style={styles.pill}
            onPress={() => {
              onOpen(card.recipe.id);
            }}
          >
            <Text style={styles.pillText}>Voir la recette</Text>
          </Pressable>
        </View>
      )}
    </View>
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
  change: {
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  bubble: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
  },
  bubbleText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  sides: {
    gap: 2,
    paddingHorizontal: spacing[3],
    paddingBottom: spacing[2] + 2,
  },
  side: {
    marginTop: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  value: { color: colors.textStrong, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  pill: {
    alignSelf: 'flex-start',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginTop: spacing[2],
    paddingHorizontal: spacing[3] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  pillText: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
