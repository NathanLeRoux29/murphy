import { Pressable, StyleSheet } from 'react-native';

import { colors, iconSize, MIN_TOUCH } from '../theme';
import { Icon } from './Icon';
import { ChevronLeft } from './icons';

/** The back button of a screen's header, in place of the menu button: goes where `onPress` says. */
export function BackButton({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.button}
      onPress={onPress}
    >
      <Icon icon={ChevronLeft} size={iconSize.header} color={colors.textStrong} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
