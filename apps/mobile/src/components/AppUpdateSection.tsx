import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { updateLine, updateProgress } from '../format/appUpdate';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import {
  checkAppUpdateNow,
  installAppUpdate,
  installedVersion,
  useAppUpdateStore,
} from '../updates/app';
import { Icon } from './Icon';
import { Check, Download, RefreshCw } from './icons';

/**
 * Réglages › Application (#509, mockup part 4): the version installed, then where the next one
 * stands — up to date, downloading, ready, failed — with « Vérifier maintenant », « Installer la
 * version … » or « Réessayer ».
 */
export function AppUpdateSection() {
  const status = useAppUpdateStore((state) => state.status);
  const checking = useAppUpdateStore((state) => state.checking);
  const line = updateLine(status);
  const progress = updateProgress(status);
  const { version } = installedVersion();

  return (
    <View testID="app-update-section" style={styles.section}>
      <Text accessibilityRole="header" style={styles.label}>
        Application
      </Text>
      <View style={styles.card}>
        <Text style={styles.version}>Version {version}</Text>
        {line !== null && (
          <View testID="app-update-state" accessibilityLiveRegion="polite" style={styles.stateRow}>
            {status.kind === 'up-to-date' && (
              <Icon icon={Check} size={iconSize.step} color={colors.success} />
            )}
            <Text style={status.kind === 'up-to-date' ? styles.upToDate : styles.state}>
              {line}
            </Text>
          </View>
        )}
        {progress !== null && (
          <View
            testID="app-update-progress"
            accessible
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}
            style={styles.track}
          >
            <View style={[styles.fill, { width: `${String(Math.round(progress * 100))}%` }]} />
          </View>
        )}
        {status.kind === 'ready' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Installer la version ${status.release.version}`}
            style={[styles.button, styles.primaryButton]}
            onPress={() => void installAppUpdate()}
          >
            <Icon icon={Download} size={iconSize.small} color={colors.onPrimaryButton} />
            <Text style={styles.primaryButtonText}>
              Installer la version {status.release.version}
            </Text>
          </Pressable>
        )}
        {(status.kind === 'idle' || status.kind === 'up-to-date' || status.kind === 'failed') && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={status.kind === 'failed' ? 'Réessayer' : 'Vérifier maintenant'}
            accessibilityState={{ busy: checking, disabled: checking }}
            disabled={checking}
            style={[styles.button, styles.secondaryButton]}
            onPress={() => void checkAppUpdateNow()}
          >
            {checking ? (
              <ActivityIndicator color={colors.accent} />
            ) : (
              <Icon icon={RefreshCw} size={iconSize.small} color={colors.textStrong} />
            )}
            <Text style={styles.secondaryButtonText}>
              {status.kind === 'failed' ? 'Réessayer' : 'Vérifier maintenant'}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing[2], marginTop: spacing[2] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  card: {
    gap: spacing[2],
    padding: spacing[3],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  version: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  stateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  state: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  upToDate: {
    flex: 1,
    color: colors.success,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  track: {
    height: 4,
    borderRadius: radii.control,
    backgroundColor: colors.gaugeTrack,
    overflow: 'hidden',
  },
  fill: { height: 4, backgroundColor: colors.accent },
  button: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    borderRadius: radii.control,
  },
  secondaryButton: { borderWidth: 1, borderColor: colors.borderStrong },
  secondaryButtonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  primaryButton: { backgroundColor: colors.primaryButton },
  primaryButtonText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
});
