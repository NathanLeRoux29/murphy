import { RECIPE_CATEGORY_LABELS, type RecipeActionCard, type RecipeWarning } from '@murphy/shared';
import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  recipeDeleteLine,
  recipeDuplicateLine,
  recipeMiniLine,
  recipeMiniParts,
  recipeWarningText,
  type SavedRecipe,
} from '../format/recipeCards';
import {
  ingredientQuantityLabel,
  recipeTimesLabel,
  servingsLabel,
  stepDurationLabel,
} from '../format/recipes';
import { colors, fontFamily, fontSize, iconSize, radii, recipeColors, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';
import { BottomSheet, SheetAction } from './BottomSheet';
import { Icon } from './Icon';
import { BookOpen, Timer, TriangleAlert } from './icons';
import { RecipePhoto } from './RecipeParts';

/** The side of the photo, or of the open book, beside the title of a card. */
const THUMB = 44;

export interface RecipeCardBodyProps {
  /** Prefixes the test ids: `<testID>-recipe-mini`, `<testID>-recipe-warning`. */
  testID: string;
  card: RecipeActionCard;
  /** A deletion or a keeping that did not happen after all: its title struck out in grey. */
  struck?: boolean;
  /** The title is said elsewhere (the heading of the card): screen readers skip it here. */
  titleHidden?: boolean;
  /** « Now », for the day a recipe was kept; injected by the tests. */
  now?: Date;
}

/**
 * The body of a card of the notebook (#587, mockup, sections 4 to 6), in `ActionCard`: the photo
 * or the open book, the title and the line under it, then for a recipe to keep the mini-card (the
 * first ingredients, how many steps) and the warning to read it again. The texts may come from a
 * page or a photo: plain text, never markup nor a link.
 */
export function RecipeCardBody({
  testID,
  card,
  struck = false,
  titleHidden = false,
  now,
}: RecipeCardBodyProps) {
  if (card.kind === 'delete') {
    return (
      <TitleRow
        title={card.recipe.title}
        line={recipeDeleteLine(card.recipe, now)}
        struck={struck}
        titleHidden={titleHidden}
        thumb={
          <RecipePhoto
            id={card.recipe.id}
            hasPhoto={card.recipe.hasPhoto}
            size={THUMB}
            iconSize={iconSize.small}
          />
        }
      />
    );
  }
  if (card.duplicate !== null) {
    return (
      <>
        <TitleRow
          title={card.duplicate.title}
          line={recipeDuplicateLine(card.duplicate, now)}
          struck={struck}
          titleHidden={titleHidden}
        />
        <Warning testID={testID} warning={card.warning} />
      </>
    );
  }
  const { ingredients, steps } = recipeMiniParts(card.recipe);
  return (
    <>
      <TitleRow
        title={card.recipe.title}
        line={recipeMiniLine(card.recipe)}
        struck={struck}
        titleHidden={titleHidden}
      />
      <Text testID={`${testID}-recipe-mini`} style={styles.mini}>
        <Text style={styles.strong}>Ingrédients : </Text>
        {ingredients} <Text style={styles.strong}>{steps}</Text>
      </Text>
      <Warning testID={testID} warning={card.warning} />
    </>
  );
}

/** Why the recipe is to be read again before keeping it: read on a photo, or put in shape. */
function Warning({ testID, warning }: { testID: string; warning: RecipeWarning | null }) {
  if (warning === null) return null;
  return (
    <View testID={`${testID}-recipe-warning`} style={styles.warning}>
      <Icon icon={TriangleAlert} size={iconSize.small} color={colors.warning} />
      <Text style={styles.warningText}>{recipeWarningText(warning)}</Text>
    </View>
  );
}

/** The photo or the open book, the title, and the line under it. */
function TitleRow({
  title,
  line,
  struck,
  titleHidden,
  thumb,
}: {
  title: string;
  line: string;
  struck: boolean;
  titleHidden: boolean;
  thumb?: ReactNode;
}) {
  return (
    <View style={styles.titleRow}>
      {thumb ?? (
        <View style={styles.book} {...HIDDEN}>
          <Icon icon={BookOpen} size={iconSize.small} color={colors.textSecondary} />
        </View>
      )}
      <View style={styles.titleTexts}>
        <Text style={[styles.title, struck && commonStyles.struck]} {...(titleHidden && HIDDEN)}>
          {title}
        </Text>
        <Text style={styles.line}>{line}</Text>
      </View>
    </View>
  );
}

/**
 * « Voir tout » (#587): the whole recipe a card proposes to keep, before it enters the notebook —
 * its times, servings and kind, every ingredient and every step with its timer. Plain text only.
 */
export function RecipeWholeSheet({
  recipe,
  onClose,
}: {
  recipe: SavedRecipe;
  onClose: () => void;
}) {
  const meta = [
    recipeTimesLabel(recipe.prepMinutes, recipe.cookMinutes),
    servingsLabel(recipe.servings),
    RECIPE_CATEGORY_LABELS[recipe.category],
    recipe.source.kind === 'link' ? recipe.source.site : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
  return (
    <BottomSheet testID="recipe-whole-sheet" title={recipe.title} titleLines={3} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.whole}>
        <Text style={styles.line}>{meta}</Text>
        <Text accessibilityRole="header" style={styles.section}>
          Ingrédients
        </Text>
        {recipe.ingredients.map((ingredient, index) => (
          // Les ingrédients n'ont pas d'identifiant : leur place les distingue.
          <View key={index} style={styles.ingredient}>
            <Text style={styles.quantity}>
              {ingredientQuantityLabel(ingredient.quantity, ingredient.unit)}
            </Text>
            <Text style={styles.ingredientName}>
              {ingredient.name}
              {ingredient.detail !== null && (
                <Text style={styles.detail}>{` · ${ingredient.detail}`}</Text>
              )}
            </Text>
          </View>
        ))}
        <Text accessibilityRole="header" style={styles.section}>
          Étapes
        </Text>
        {recipe.steps.map((step, index) => (
          <View key={index} style={styles.step}>
            <Text style={styles.stepNumber}>{String(index + 1)}</Text>
            <View style={styles.stepBody}>
              <Text style={styles.stepText}>{step.text}</Text>
              {step.durationSeconds !== null && (
                <View style={styles.duration}>
                  <Icon icon={Timer} size={13} color={colors.accent} />
                  <Text style={styles.durationText}>{stepDurationLabel(step.durationSeconds)}</Text>
                </View>
              )}
            </View>
          </View>
        ))}
      </ScrollView>
      <SheetAction testID="recipe-whole-close" label="Fermer" onPress={onClose} />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] + 2 },
  book: {
    width: THUMB,
    height: THUMB,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.photo,
    backgroundColor: recipeColors.noPhoto,
  },
  titleTexts: { flex: 1, gap: 2 },
  title: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  line: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  mini: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  strong: { color: colors.textStrong, fontFamily: fontFamily.bold },
  warning: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing[2] },
  warningText: {
    flex: 1,
    color: colors.warning,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  whole: { gap: spacing[2], paddingBottom: spacing[2] },
  section: {
    marginTop: spacing[2],
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  ingredient: { flexDirection: 'row', gap: spacing[3] },
  quantity: {
    minWidth: 64,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  ingredientName: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  detail: { color: colors.textSecondary },
  step: { flexDirection: 'row', gap: spacing[3] },
  stepNumber: {
    minWidth: 20,
    color: colors.accent,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  stepBody: { flex: 1, gap: spacing[1] },
  stepText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  duration: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  durationText: {
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
