import type { MealToolResult } from '@murphy/shared';
import { router, type Href } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { mealShownText } from '../format/mealCards';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { ChangeBubble } from './ChangeBubble';
import { Icon } from './Icon';
import { ShoppingCart } from './icons';

/** A card of Murphy's tool of the week, and the label of the bubble it takes the place of. */
export interface MealCardItem {
  label: string;
  card: MealToolResult;
}

/** Opens the tab Semaine of the Cuisine page. */
function openMealWeek(): void {
  router.push({ pathname: '/recipes', params: { tab: 'week' } });
}

/**
 * Opens « Faire les courses » for the week of `start` (#601): the screen of the shopping of the
 * week, from today.
 */
function openShopping(start: string): void {
  // L'écran des courses arrive avec #601 : la route n'est pas encore connue des routes typées.
  router.push(`/recipes/shopping?start=${encodeURIComponent(start)}` as Href);
}

export interface MealCardsProps {
  /** The cards of the tool `meals`, in the order of the tool calls. */
  cards: readonly MealCardItem[];
  /** Opens the tab Semaine; injected by the tests. */
  onOpenWeek?: (() => void) | undefined;
  /** Opens « Faire les courses » for a week; injected by the tests. */
  onShopping?: ((start: string) => void) | undefined;
}

/**
 * The cards of Murphy's tool of the week under his reply (#602, mockup of the week, section 4), in
 * the place of their bubbles: a slot changed directly shows its bubble, which opens on before and
 * after; `meals shopping` with something to buy shows « Faire les courses », which opens the
 * screen of the shopping of the week. The titles may come from a page: plain text only.
 */
export const MealCards = memo(function MealCards({
  cards,
  onOpenWeek = openMealWeek,
  onShopping = openShopping,
}: MealCardsProps) {
  if (cards.length === 0) return null;
  return (
    <View testID="meal-cards">
      {cards.map(({ label, card }, index) =>
        // The cards are only ever added at the end: their place is their key.
        card.action === 'changed' ? (
          <ChangeBubble
            key={index}
            testID={`meal-change-${String(index + 1)}`}
            label={label}
            before={mealShownText(card.before)}
            after={mealShownText(card.after)}
            link={{
              text: 'Voir la semaine',
              accessibilityLabel: 'Voir la semaine',
              onPress: onOpenWeek,
            }}
          />
        ) : (
          <Pressable
            key={index}
            testID={`meal-shopping-${String(index + 1)}`}
            accessibilityRole="button"
            accessibilityLabel="Faire les courses"
            style={styles.shopping}
            onPress={() => {
              onShopping(card.start);
            }}
          >
            <Icon icon={ShoppingCart} size={iconSize.small} color={colors.textStrong} />
            <Text style={styles.pillText}>Faire les courses</Text>
          </Pressable>
        ),
      )}
    </View>
  );
});

/** « Faire les courses » sits under the reply, out of its cell, like the cards of the lists. */
const styles = StyleSheet.create({
  shopping: {
    alignSelf: 'flex-start',
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[3] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  pillText: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
