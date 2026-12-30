import type { LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize, spacing } from '../theme';
import { Icon } from './Icon';

/**
 * A filter of the notebook, on, it is violet: the chips of the Cuisine page (#586) and of the sheet
 * of a slot of the week (#600).
 */
export function FilterChip({
  label,
  icon,
  on,
  onPress,
}: {
  label: string;
  icon?: LucideIcon;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      // 36 px de haut comme la maquette ; la zone tactile atteint 44 px.
      hitSlop={4}
      style={[styles.chip, on && styles.chipOn]}
      onPress={onPress}
    >
      {icon !== undefined && (
        <Icon icon={icon} size={14} color={on ? colors.accent : colors.text} />
      )}
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 999,
  },
  chipOn: { backgroundColor: colors.accentDim, borderColor: colors.accentBorder },
  chipText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  chipTextOn: { color: colors.accent },
});
