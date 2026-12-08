import { ChevronDown } from 'lucide-react-native';
import { StyleSheet, View } from 'react-native';

import { colors, iconSize } from '../theme';
import { Icon } from './Icon';

/**
 * The chevron of a button that shows or hides a list, turned over while the list shows: the same
 * for the pill of the sources and for « N étapes ». For the eye only: the button itself says
 * whether the list shows.
 */
export function Chevron({ expanded, testID }: { expanded: boolean; testID: string }) {
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.chevron, expanded && styles.expanded]}
    >
      <Icon icon={ChevronDown} size={iconSize.small} color={colors.textSecondary} />
    </View>
  );
}

const styles = StyleSheet.create({
  chevron: {},
  expanded: { transform: [{ rotate: '180deg' }] },
});
