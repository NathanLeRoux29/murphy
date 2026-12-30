import { StyleSheet, Text } from 'react-native';

import { colors, fontFamily, spacing } from '../theme';

/**
 * The title of an aisle (#601, mockup section 3): small grey capitals, over its items, on the
 * screen « Faire les courses » and in the list « Courses ». Screen readers hear it as a header.
 */
export function AisleTitle({ label }: { label: string }) {
  return (
    <Text accessibilityRole="header" style={styles.title}>
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  title: {
    paddingTop: spacing[2],
    paddingBottom: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: 12,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
});
