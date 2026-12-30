import type { MealPlanCard, MealPlanLine } from '@murphy/shared';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  mealPlanLineLabel,
  mealPlanLineMeta,
  mealPlanLineTitle,
  mealPlanLineWhen,
} from '../format/mealCards';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { commonStyles, HIDDEN } from './common';
import { BottomSheet, SheetAction } from './BottomSheet';
import { Icon } from './Icon';
import { Check, Sparkle } from './icons';
import { RecipeWholeSheet } from './RecipeCardBody';

/** How many lines the card shows before « + N autres repas »: « Voir tout » shows the rest. */
const SHOWN_LINES = 5;

/** « + 1 autre repas », « + 4 autres repas ». */
function moreLabel(count: number): string {
  return count === 1 ? '+ 1 autre repas' : `+ ${String(count)} autres repas`;
}

export interface MealPlanCardBodyProps {
  /** Prefixes the test ids: `<testID>-plan-new-<n>`, the sparkle of the n-th line. */
  testID: string;
  card: MealPlanCard;
  /** Checks or unchecks a line; absent, the lines are read only (a card decided). */
  onToggle?: ((line: MealPlanLine) => void) | undefined;
  /** The lines are inert for now: a change being sent, the card sent. */
  disabled?: boolean;
  /** Shows every line, not the first ones only. */
  whole?: boolean;
  /** Opens the whole recipe a line proposes (« Voir la recette »), in « Voir tout ». */
  onOpenRecipe?: ((line: MealPlanLine) => void) | undefined;
  /** The card did not happen after all: the titles struck out in grey. */
  struck?: boolean;
}

/**
 * The body of the card « Remplir la semaine du … ? » (#602, mockup of the week, section 4): one
 * line per slot — its day, its meal, what it puts there, the sparkle of a recipe Murphy proposes,
 * the time and the servings, « remplace : … » — and its checkbox. Unchecking a line leaves its
 * slot as it is: the card sends the change and comes back from the server. The first five lines,
 * then « + N autres repas »; « Voir tout » shows them all.
 */
export function MealPlanCardBody({
  testID,
  card,
  onToggle,
  disabled = false,
  whole = false,
  onOpenRecipe,
  struck = false,
}: MealPlanCardBodyProps) {
  const shown = whole ? card.lines : card.lines.slice(0, SHOWN_LINES);
  const more = card.lines.length - shown.length;
  return (
    <View style={styles.lines}>
      {shown.map((line, index) => (
        <PlanLine
          key={`${line.date}-${line.meal}`}
          testID={`${testID}-plan-new-${String(index + 1)}`}
          line={line}
          onToggle={onToggle}
          disabled={disabled}
          onOpenRecipe={onOpenRecipe}
          struck={struck}
        />
      ))}
      {more > 0 && <Text style={styles.more}>{moreLabel(more)}</Text>}
    </View>
  );
}

function PlanLine({
  testID,
  line,
  onToggle,
  disabled,
  onOpenRecipe,
  struck,
}: {
  testID: string;
  line: MealPlanLine;
  onToggle: ((line: MealPlanLine) => void) | undefined;
  disabled: boolean;
  onOpenRecipe: ((line: MealPlanLine) => void) | undefined;
  struck: boolean;
}) {
  const when = mealPlanLineWhen(line);
  const meta = mealPlanLineMeta(line);
  const fresh = line.content.kind === 'newRecipe';
  const title = mealPlanLineTitle(line.content);
  const texts = (
    <>
      <View style={styles.when} {...HIDDEN}>
        <Text style={styles.day}>{when.day}</Text>
        <Text style={styles.meal}>{when.meal}</Text>
      </View>
      <View style={styles.texts} {...(onToggle !== undefined && HIDDEN)}>
        <View style={styles.titleRow}>
          {fresh && (
            <Icon testID={testID} icon={Sparkle} size={iconSize.small} color={colors.accent} />
          )}
          <Text
            style={[
              styles.title,
              line.content.kind === 'leftovers' && styles.italic,
              struck && commonStyles.struck,
            ]}
          >
            {title}
          </Text>
        </View>
        {meta !== '' && <Text style={styles.meta}>{meta}</Text>}
      </View>
    </>
  );
  const recipeLink = fresh && onOpenRecipe !== undefined && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Voir la recette ${title}`}
      style={styles.link}
      onPress={() => {
        onOpenRecipe(line);
      }}
    >
      <Text style={styles.linkText}>Voir la recette</Text>
    </Pressable>
  );
  if (onToggle === undefined) {
    return (
      <View>
        {/* Sans case à cocher, la ligne dit d'un trait son jour, son repas et ce qu'elle porte. */}
        <View style={styles.line} accessible accessibilityLabel={mealPlanLineLabel(line)}>
          {texts}
        </View>
        {recipeLink}
      </View>
    );
  }
  return (
    <View>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={mealPlanLineLabel(line)}
        accessibilityState={{ checked: line.checked, disabled }}
        disabled={disabled}
        style={[styles.line, disabled && styles.off]}
        onPress={() => {
          onToggle(line);
        }}
      >
        {texts}
        <View style={[styles.box, line.checked && styles.boxOn]} {...HIDDEN}>
          {line.checked && (
            <Icon icon={Check} size={iconSize.small} color={colors.onPrimaryButton} />
          )}
        </View>
      </Pressable>
      {recipeLink}
    </View>
  );
}

/**
 * « Voir tout » of the card « Remplir la semaine »: every line, still checked or unchecked here
 * while the card waits, and the whole recipe of a line Murphy proposes.
 */
export function MealPlanSheet({
  card,
  onToggle,
  disabled,
  onClose,
}: {
  card: MealPlanCard;
  onToggle?: ((line: MealPlanLine) => void) | undefined;
  disabled: boolean;
  onClose: () => void;
}) {
  const [recipe, setRecipe] = useState<MealPlanLine | null>(null);
  return (
    <>
      <BottomSheet testID="meal-plan-sheet" title="Toute la semaine proposée" onClose={onClose}>
        <ScrollView contentContainerStyle={styles.sheet}>
          <MealPlanCardBody
            testID="meal-plan-sheet-body"
            card={card}
            whole
            onToggle={onToggle}
            disabled={disabled}
            onOpenRecipe={setRecipe}
          />
        </ScrollView>
        <SheetAction testID="meal-plan-close" label="Fermer" onPress={onClose} />
      </BottomSheet>
      <MealPlanRecipeSheet
        line={recipe}
        onClose={() => {
          setRecipe(null);
        }}
      />
    </>
  );
}

/**
 * The whole recipe of a line Murphy proposes (« Voir la recette »), from « Voir tout » or from the
 * detail of a decided card. Nothing for any other line.
 */
export function MealPlanRecipeSheet({
  line,
  onClose,
}: {
  line: MealPlanLine | null;
  onClose: () => void;
}) {
  if (line?.content.kind !== 'newRecipe') return null;
  return (
    <RecipeWholeSheet
      // Une recette nouvelle de Murphy : elle entrera au carnet avec cette origine.
      recipe={{ ...line.content.recipe, source: { kind: 'murphy' } }}
      onClose={onClose}
    />
  );
}

const styles = StyleSheet.create({
  lines: { gap: 2 },
  line: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingVertical: spacing[1],
  },
  off: { opacity: 0.6 },
  when: { width: 44 },
  day: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  meal: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  texts: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  title: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  italic: { fontFamily: fontFamily.regular, fontStyle: 'italic' },
  meta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  box: {
    width: 24,
    height: 24,
    borderRadius: radii.control,
    borderWidth: 2,
    borderColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  more: {
    paddingVertical: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  link: {
    alignSelf: 'flex-start',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginLeft: 44 + spacing[2],
  },
  linkText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  sheet: { paddingBottom: spacing[2] },
});
