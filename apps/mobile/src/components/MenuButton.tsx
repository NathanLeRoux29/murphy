import { useNavigation } from 'expo-router';
import type { DrawerNavigationProp } from 'expo-router/drawer';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontSize, MIN_TOUCH } from '../theme';

/** The ☰ button of a screen's header: it opens the side menu. */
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
      <Text style={styles.icon}>☰</Text>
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
  icon: { color: colors.textStrong, fontSize: fontSize.title },
});
