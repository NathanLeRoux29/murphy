import { StyleSheet, Text } from 'react-native';

import { colors, fontSize } from '../theme';

/**
 * The « ⌄ » of a button that shows or hides a list, turned over while the list shows: the same
 * for the pill of the sources and for « N étapes ». For the eye only: the button itself says
 * whether the list shows.
 */
export function Chevron({ expanded, testID }: { expanded: boolean; testID: string }) {
  return (
    <Text
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.chevron, expanded && styles.expanded]}
    >
      {'\u2304'}
    </Text>
  );
}

const styles = StyleSheet.create({
  chevron: { color: colors.textSecondary, fontSize: fontSize.caption },
  expanded: { transform: [{ rotate: '180deg' }] },
});
