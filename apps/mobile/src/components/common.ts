import { StyleSheet } from 'react-native';

import { colors } from '../theme';

/** Spread on what is for the eye only (an icon, a mark, a chevron): screen readers skip it. */
export const HIDDEN = {
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;

/** The styles several components share. */
export const commonStyles = StyleSheet.create({
  /** What is gone or cancelled: struck out in grey. Screen readers hear it from the words. */
  struck: { color: colors.textSecondary, textDecorationLine: 'line-through' },
});
