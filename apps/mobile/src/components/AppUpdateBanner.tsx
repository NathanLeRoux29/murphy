import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { hideAppUpdateBanner, installAppUpdate, useAppUpdateStore } from '../updates/app';
import { Icon } from './Icon';
import { Download, X } from './icons';

/**
 * The banner of a version ready, at the top of the opening screen (#509, mockup part 1): until it
 * is installed, unless its cross hid it — until the next version.
 */
export function AppUpdateBanner() {
  const status = useAppUpdateStore((state) => state.status);
  const hidden = useAppUpdateStore((state) => state.hidden);
  if (status.kind !== 'ready' || hidden === status.release.versionCode) return null;
  const { release } = status;
  return (
    <View testID="update-banner" style={styles.banner}>
      <Icon icon={Download} size={iconSize.small} color={colors.accent} />
      <Text style={styles.text} numberOfLines={1}>
        <Text style={styles.version}>Version {release.version}</Text> prête
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Installer la version ${release.version}`}
        style={styles.install}
        onPress={() => void installAppUpdate()}
      >
        <Text style={styles.installText}>Installer</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cacher la mise à jour"
        style={styles.hide}
        onPress={() => void hideAppUpdateBanner(release.versionCode)}
      >
        <Icon icon={X} size={iconSize.small} color={colors.textSecondary} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    marginHorizontal: spacing[3],
    paddingLeft: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  text: { flex: 1, color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  version: { color: colors.textStrong, fontFamily: fontFamily.semiBold },
  install: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[2],
  },
  installText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  hide: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
