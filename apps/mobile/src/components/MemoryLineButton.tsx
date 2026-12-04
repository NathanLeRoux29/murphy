import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { memoryLine, memoryLineHint } from '../format/memoryLine';
import type { ChatMemoryEvent } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

const HIDDEN = {
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;

const ICON_SIZE = 16;

interface LineProps {
  label: string;
  hint: string;
  /** The fact is gone: the bookmark turns grey. */
  gone: boolean;
  onPress: () => void;
  children: ReactNode;
}

/**
 * A line of option A of the mockup (the discreet line): the bookmark, the text, « › »; a button of
 * 44 px, read as a whole, the bookmark and « › » for the eye only.
 */
function Line({ label, hint, gone, onPress, children }: LineProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={styles.line}
      onPress={onPress}
    >
      <View testID="memory-line-icon" {...HIDDEN}>
        <Svg width={ICON_SIZE} height={ICON_SIZE} viewBox="0 0 24 24">
          <Path
            d="M6 3h12v18l-6-4-6 4z"
            fill="none"
            stroke={gone ? colors.textSecondary : colors.accent}
            strokeWidth={2}
            strokeLinejoin="round"
          />
        </Svg>
      </View>
      {children}
      <Text style={styles.chevron} {...HIDDEN}>
        ›
      </Text>
    </Pressable>
  );
}

export interface MemoryLineButtonProps {
  event: ChatMemoryEvent;
  onPress: () => void;
}

/**
 * One line, « Murphy a retenu : Habite à Annecy › »: under the reply, and in the list of a grouped
 * line. A fact gone is struck out, which screen readers do not say: the verb carries the meaning.
 */
export function MemoryLineButton({ event, onPress }: MemoryLineButtonProps) {
  const parts = memoryLine(event);
  return (
    <Line label={parts.label} hint={memoryLineHint(event)} gone={parts.struck} onPress={onPress}>
      <Text style={styles.text}>
        <Text style={styles.lead}>{`${parts.lead} :`}</Text>{' '}
        <Text style={parts.struck && memoryStyles.struck}>{parts.text}</Text>
        {parts.notes.length > 0 && <Text>{` ${parts.notes.join(' ')}`}</Text>}
      </Text>
    </Line>
  );
}

/** The grouped line, « Murphy a retenu 3 choses › », which opens the list of the lines. */
export function MemoryGroupButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Line label={label} hint="Ouvre la liste" gone={false} onPress={onPress}>
      <Text style={[styles.text, styles.lead]}>{label}</Text>
    </Line>
  );
}

/** The styles the line and its panel share: a fact gone, struck out in grey. */
export const memoryStyles = StyleSheet.create({
  struck: { color: colors.textSecondary, textDecorationLine: 'line-through' },
});

const styles = StyleSheet.create({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    minHeight: MIN_TOUCH,
    marginHorizontal: spacing[2],
    paddingHorizontal: spacing[2],
    borderRadius: radii.control,
  },
  text: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  lead: { color: colors.text, fontFamily: fontFamily.semiBold },
  chevron: { color: colors.textSecondary, fontSize: fontSize.body },
});
