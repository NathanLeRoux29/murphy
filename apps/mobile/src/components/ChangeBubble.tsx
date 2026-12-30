import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { capitalize } from '../format/activity';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Chevron } from './Chevron';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { Check } from './icons';

export interface ChangeBubbleProps {
  testID: string;
  /** What Murphy did, as his bubble says it: written with a capital here. */
  label: string;
  before: string;
  after: string;
  /** The pill under before and after: « Voir la recette », « Voir la semaine ». */
  link: { text: string; accessibilityLabel: string; onPress: () => void };
}

/**
 * The bubble of a small change Murphy made directly, under his reply, in the place of his tool
 * bubble: its check, what he did, and — once open — before, after, and a pill to what changed. A
 * small change of the notebook (#587) and a slot of the week changed (#602) share it.
 */
export function ChangeBubble({ testID, label, before, after, link }: ChangeBubbleProps) {
  const [open, setOpen] = useState(false);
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
            accessibilityLabel={link.accessibilityLabel}
            style={styles.pill}
            onPress={link.onPress}
          >
            <Text style={styles.pillText}>{link.text}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** Under the reply, out of its cell, like the cards of the lists. */
const styles = StyleSheet.create({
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
