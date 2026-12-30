import type { ListToolResult } from '@murphy/shared';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { listCardAisles, listCardKey, listCardValue } from '../format/lists';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

/** Opens a list's page: what « Voir la liste » does, unless the tests give their own. */
function openListScreen(id: string): void {
  router.push(`/lists/${id}`);
}

export interface ListCardsProps {
  /** The cards of the actions of Murphy on the lists, in the order of the tool calls. */
  cards: readonly ListToolResult[];
  /** Opens the page of the list a card is about; injected by the tests. */
  onOpenList?: ((id: string) => void) | undefined;
}

/**
 * The small cards of what Murphy did to the lists (maquette de l'étape 6, section 3), under his
 * reply: « Courses · ajouté », the items touched, and « Voir la liste », which opens the list's
 * own page. They take the place of the tool bubbles they come with (`StepList` leaves those out).
 */
export const ListCards = memo(function ListCards({
  cards,
  onOpenList = openListScreen,
}: ListCardsProps) {
  if (cards.length === 0) return null;
  return (
    <View testID="list-cards">
      {cards.map((card, index) => {
        const aisles = listCardAisles(card);
        const value = aisles === null ? listCardValue(card) : undefined;
        return (
          // The cards are only ever added at the end: their place is their key. Not `accessible`
          // as a whole: the pill would disappear from screen readers — the key line, the items
          // and the button are read in order, which says the whole card. The button names its
          // list: with several cards, a screen reader tells their « Voir la liste » apart.
          <View key={index} testID="list-card" style={styles.card}>
            <Text testID={`list-card-${String(index + 1)}`} style={styles.key}>
              {listCardKey(card)}
            </Text>
            {aisles?.map((item, line) => (
              // The items of a card never move: their place is their key.
              <Text key={line} style={styles.value}>
                {item.aisle !== null && <Text style={styles.aisle}>{`${item.aisle} · `}</Text>}
                {item.text}
              </Text>
            ))}
            {value !== undefined && (
              <Text testID={`list-card-value-${String(index + 1)}`} style={styles.value}>
                {value}
              </Text>
            )}
            <Pressable
              testID={`list-card-open-${String(index + 1)}`}
              accessibilityRole="button"
              accessibilityLabel={`Voir la liste ${card.list.name}`}
              style={styles.pill}
              onPress={() => {
                onOpenList(card.list.id);
              }}
            >
              <Text style={styles.pillText}>Voir la liste</Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
});

/** The cards sit under the reply, out of its cell, like the memory lines: their margin is theirs. */
const styles = StyleSheet.create({
  card: {
    gap: 2,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[3] + 2,
    paddingVertical: spacing[2] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  // La clé de la maquette : petite, discrète, en gras.
  key: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  value: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  // Le rayon d'un élément ajouté (#602), en gras devant lui, comme la maquette de la semaine.
  aisle: { fontFamily: fontFamily.bold },
  pill: {
    alignSelf: 'flex-start',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginTop: spacing[1],
    paddingHorizontal: spacing[3] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  pillText: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
