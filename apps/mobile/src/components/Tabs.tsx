import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

/**
 * Tabs as one control, the one chosen lit: the tabs of the Entraînement page (#328) and of the
 * Cuisine page (Carnet | Semaine, #600).
 */
export function Tabs<K extends string>({
  tabs,
  tab,
  onChange,
  testID,
}: {
  tabs: readonly { key: K; label: string }[];
  tab: K;
  onChange: (tab: K) => void;
  testID?: string;
}) {
  return (
    <View testID={testID} accessibilityRole="tablist" style={styles.tabs}>
      {tabs.map(({ key, label }) => (
        <Pressable
          key={key}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: tab === key }}
          style={[styles.tab, tab === key && styles.tabOn]}
          onPress={() => {
            onChange(key);
          }}
        >
          <Text style={[styles.tabText, tab === key && styles.tabTextOn]}>{label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    gap: spacing[1],
    padding: spacing[1],
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  tab: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 9,
  },
  tabOn: { backgroundColor: colors.userBubble },
  tabText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  tabTextOn: { color: colors.textStrong },
});
