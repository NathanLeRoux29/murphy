import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { crashedText } from '../format/mcp';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  mascotColors,
  MIN_TOUCH,
  radii,
  spacing,
} from '../theme';
import { Icon } from './Icon';
import { CircleX, Info, TriangleAlert } from './icons';

/**
 * The pieces Réglages › Services shares between its screens (#479, maquette MCP): its boxes, its
 * buttons and its switch. Every text a server gave (names, descriptions, errors) goes in a plain
 * `Text`: never a link, never markdown.
 */

/** The four boxes of the maquette: information (grey, violet icon), warning, refusal, and off. */
export type BoxTone = 'info' | 'warning' | 'danger' | 'off';

const BOX_ICONS: Readonly<Record<Exclude<BoxTone, 'off'>, LucideIcon>> = Object.freeze({
  info: Info,
  warning: TriangleAlert,
  danger: CircleX,
});

export function McpBox({
  tone,
  testID,
  children,
}: {
  tone: BoxTone;
  testID?: string;
  children: ReactNode;
}) {
  const icon = tone === 'off' ? null : BOX_ICONS[tone];
  return (
    <View testID={testID} style={[styles.box, boxStyles[tone]]}>
      {icon !== null && (
        <View style={styles.boxIcon}>
          <Icon icon={icon} size={iconSize.small} color={boxIconColors[tone]} />
        </View>
      )}
      <Text
        // A refusal is said as it comes; the other boxes are read with the screen.
        accessibilityLiveRegion={tone === 'danger' ? 'polite' : 'none'}
        style={[styles.boxText, boxTextStyles[tone]]}
      >
        {children}
      </Text>
    </View>
  );
}

const boxIconColors: Readonly<Record<BoxTone, string>> = Object.freeze({
  info: colors.accent,
  warning: colors.warning,
  danger: colors.dangerSoft,
  off: colors.text,
});

/**
 * The text of a local server that stopped as it started, for a red box (maquette MCP, partie 6):
 * « Le serveur s’est arrêté au démarrage (code 1). Dernière ligne : DICO_CLE manquante », the line
 * as the server wrote it (the values of its variables hidden by the runner), in plain monospace
 * text, never a link.
 */
export function McpCrash({
  exitCode,
  lastLine,
}: {
  exitCode?: number | undefined;
  lastLine?: string | undefined;
}) {
  return (
    <>
      {crashedText(exitCode)}
      {lastLine !== undefined && (
        <>
          {' Dernière ligne : '}
          <Text style={styles.code}>{lastLine}</Text>
        </>
      )}
    </>
  );
}

/** The color of a server's state: its dot, and its word in the list. */
export const MCP_STATE_COLORS = Object.freeze({
  connected: colors.success,
  unreachable: colors.warning,
  error: colors.danger,
});

/** « Connexion à Notes de test… », with its spinner, while a server is tried. */
export function McpTrying({ name }: { name: string }) {
  return (
    <View accessible accessibilityLiveRegion="polite" style={styles.trying}>
      <ActivityIndicator color={colors.accent} />
      <Text style={styles.tryingText}>{`Connexion à ${name}…`}</Text>
    </View>
  );
}

/** A button of the maquette: white (`primary`), outlined (`secondary`), red (`danger`). */
export function McpButton({
  label,
  kind,
  icon,
  disabled = false,
  busy = false,
  onPress,
  accessibilityLabel,
  testID,
}: {
  label: string;
  kind: 'primary' | 'secondary' | 'danger';
  icon?: LucideIcon;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const textColor =
    kind === 'primary'
      ? colors.onPrimaryButton
      : kind === 'danger'
        ? colors.dangerSoft
        : colors.textStrong;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, busy }}
      disabled={disabled}
      style={[styles.button, buttonStyles[kind], disabled && styles.buttonOff]}
      onPress={onPress}
    >
      {icon !== undefined && <Icon icon={icon} size={iconSize.small} color={textColor} />}
      <Text
        style={[
          styles.buttonText,
          { color: textColor },
          kind === 'primary' && styles.buttonTextBold,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

/** A switch of the maquette: a violet track with a dark thumb on the right when on. */
export function McpSwitch({
  label,
  checked,
  disabled = false,
  busy = false,
  onPress,
  testID,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled, busy }}
      disabled={disabled}
      hitSlop={6}
      style={styles.switchArea}
      onPress={onPress}
    >
      <View style={[styles.track, checked && styles.trackOn]}>
        <View style={[styles.thumb, checked && styles.thumbOn]} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderRadius: radii.control,
  },
  boxIcon: { paddingTop: 3 },
  boxText: { flex: 1, fontSize: fontSize.caption, lineHeight: 19 },
  code: { fontFamily: fontFamily.mono, fontSize: 12.5 },
  button: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
  },
  buttonOff: { opacity: 0.45 },
  buttonText: { fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  buttonTextBold: { fontFamily: fontFamily.bold },
  trying: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: MIN_TOUCH },
  tryingText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  switchArea: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, justifyContent: 'center' },
  track: {
    width: 52,
    height: 32,
    borderRadius: 16,
    padding: 4,
    justifyContent: 'center',
    alignItems: 'flex-start',
    backgroundColor: colors.borderStrong,
  },
  trackOn: { alignItems: 'flex-end', backgroundColor: colors.accent },
  thumb: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.textSecondary },
  thumbOn: { backgroundColor: mascotColors.face },
});

const boxStyles = StyleSheet.create({
  info: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.borderStrong },
  warning: { backgroundColor: colors.warningBackground },
  danger: {
    backgroundColor: colors.dangerBackground,
    borderWidth: 1,
    borderColor: colors.dangerBorder,
  },
  off: { backgroundColor: colors.userBubble },
});

const boxTextStyles = StyleSheet.create({
  info: { color: colors.textSecondary, fontFamily: fontFamily.regular },
  warning: { color: colors.warning, fontFamily: fontFamily.semiBold },
  danger: { color: colors.dangerSoft, fontFamily: fontFamily.semiBold },
  off: { color: colors.text, fontFamily: fontFamily.medium },
});

const buttonStyles = StyleSheet.create({
  primary: { backgroundColor: colors.primaryButton },
  secondary: { borderWidth: 1, borderColor: colors.borderStrong },
  danger: {
    backgroundColor: colors.dangerBackground,
    borderWidth: 1,
    borderColor: colors.dangerBorderSoft,
  },
});
