import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { useKeyboardShown } from './useKeyboardShown';

export interface BottomSheetProps {
  /** The modal's; its veil and its panel get `<testID>-veil` and `<testID>-sheet`. */
  testID: string;
  /** Read first, as a header. */
  title: string;
  /** Beside the title, in grey: the dates of a week of the program (#472). */
  subtitle?: string;
  /** How many lines the title may take before it is cut. */
  titleLines?: number;
  /**
   * At the top of the screen, for a text field: the keyboard cannot cover it, whether or not the
   * window makes room for the keyboard (an edge-to-edge modal on Android does not).
   */
  atTop?: boolean;
  /** Android's back button, the screen readers' escape gesture and a press beside the panel. */
  onClose: () => void;
  children: ReactNode;
}

/**
 * A panel that slides up from the bottom over a dimmed screen (spec §3.3): its title, as a header,
 * then its content. Screen readers stay inside it.
 */
export function BottomSheet({
  testID,
  title,
  subtitle,
  titleLines = 2,
  atTop = false,
  onClose,
  children,
}: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  return (
    <Modal
      testID={testID}
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {/* Dims the whole screen, the corners beside the rounded panel too. The panel comes first,
          for screen readers; at the bottom, the reversed direction draws it there. At the top,
          the veil leaves the keyboard the part of the screen it covers: a panel taller than
          what is left shrinks above it, its buttons in sight — whether or not the window makes
          room for the keyboard, « padding » counts only what it really covers. */}
      <KeyboardAvoidingView
        testID={`${testID}-veil`}
        behavior="padding"
        enabled={atTop}
        style={[styles.veil, atTop ? styles.veilTop : styles.veilBottom]}
      >
        <View
          testID={`${testID}-sheet`}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          style={[
            styles.sheet,
            atTop
              ? [styles.sheetTop, { paddingTop: insets.top + spacing[4] }]
              : [
                  styles.sheetBottom,
                  // With the keyboard open, the gesture bar is under it.
                  { paddingBottom: (keyboardShown ? 0 : insets.bottom) + spacing[4] },
                ],
          ]}
        >
          {subtitle === undefined ? (
            <Text accessibilityRole="header" numberOfLines={titleLines} style={styles.title}>
              {title}
            </Text>
          ) : (
            <View style={styles.titleRow}>
              <Text accessibilityRole="header" numberOfLines={titleLines} style={styles.bigTitle}>
                {title}
              </Text>
              <Text style={styles.subtitle}>{subtitle}</Text>
            </View>
          )}
          {children}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer le panneau"
          style={styles.backdrop}
          onPress={onClose}
        />
      </KeyboardAvoidingView>
    </Modal>
  );
}

interface SheetActionProps {
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** Waiting for the server: disabled, and said so to screen readers. */
  busy?: boolean;
  disabled?: boolean;
  /** For the end-to-end flows. */
  testID?: string;
}

/** A button of a panel, 44 px high; « Supprimer » and the like in red (`danger`). */
export function SheetAction({
  label,
  onPress,
  danger = false,
  busy = false,
  disabled = false,
  testID,
}: SheetActionProps) {
  const off = busy || disabled;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: off }}
      disabled={off}
      style={[styles.action, off && styles.off]}
      onPress={onPress}
    >
      <Text style={[styles.actionText, danger && styles.danger]}>{label}</Text>
    </Pressable>
  );
}

/** The failure of the last try, read out by screen readers as it appears. */
export function SheetError({ message, testID }: { message: string | null; testID?: string }) {
  if (message === null) return null;
  return (
    <Text testID={testID} accessibilityLiveRegion="polite" style={styles.error}>
      {message}
    </Text>
  );
}

/** The styles a panel's content shares: its text, its field, its row of choices. */
export const sheetStyles = StyleSheet.create({
  body: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  choices: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] },
});

const styles = StyleSheet.create({
  veil: { flex: 1, backgroundColor: colors.backdrop },
  veilTop: { flexDirection: 'column' },
  veilBottom: { flexDirection: 'column-reverse' },
  backdrop: { flex: 1 },
  sheet: {
    // Never taller than the screen: a long content shrinks with it, and scrolls when it can.
    flexShrink: 1,
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    paddingTop: spacing[4],
    paddingBottom: spacing[4],
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
  },
  sheetTop: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radii.sheet,
    borderBottomRightRadius: radii.sheet,
  },
  sheetBottom: {
    borderTopWidth: 1,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
  },
  title: {
    paddingBottom: spacing[2],
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  titleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: spacing[2],
  },
  bigTitle: { color: colors.textStrong, fontFamily: fontFamily.extraBold, fontSize: 19 },
  subtitle: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption + 1,
  },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  action: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
  },
  off: { opacity: 0.4 },
  actionText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  danger: { color: colors.danger },
});
