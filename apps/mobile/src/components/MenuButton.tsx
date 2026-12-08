import { Menu } from 'lucide-react-native';
import { useNavigation } from 'expo-router';
import type { DrawerNavigationProp } from 'expo-router/drawer';
import { Pressable, StyleSheet } from 'react-native';

import { colors, iconSize, MIN_TOUCH } from '../theme';
import { Icon } from './Icon';

/** The menu button of a screen's header: it opens the side menu. */
export function MenuButton() {
  const navigation = useNavigation<DrawerNavigationProp<Record<string, object | undefined>>>();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Ouvrir le menu"
      style={styles.button}
      onPress={() => {
        navigation.openDrawer();
      }}
    >
      <Icon icon={Menu} size={iconSize.medium} color={colors.textStrong} testID="menu-icon" />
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
