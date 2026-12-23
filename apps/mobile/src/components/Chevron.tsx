import { StyleSheet, View } from 'react-native';

import { colors, iconSize } from '../theme';
import { Icon } from './Icon';
import { ChevronDown } from './icons';

/**
 * The chevron of a button that shows or hides a list, turned over while the list shows: the same
 * for the pill of the sources and for « N étapes ». For the eye only: the button itself says
 * whether the list shows.
 */
export function Chevron({
  expanded,
  testID,
  color = colors.textSecondary,
}: {
  expanded: boolean;
  testID: string;
  /** Grey by default; the button of the program's card draws it violet, as its text. */
  color?: string;
}) {
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={expanded && styles.expanded}
    >
      <Icon icon={ChevronDown} size={iconSize.small} color={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  expanded: { transform: [{ rotate: '180deg' }] },
});
