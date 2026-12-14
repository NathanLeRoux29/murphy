import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useConversationStore } from '../state/conversations';
import { useMessageStore } from '../state/messages';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

export interface StartDiscussionButtonProps {
  /** The button's text, also said to screen readers. */
  label: string;
  /** The first message of the discussion, ready made. */
  message: string;
  /** Called just before the discussion opens: a panel that holds the button closes there. */
  onStarted?: () => void;
}

/**
 * A button that creates a discussion and sends it a first message, ready made, then opens it
 * (mockup of the training, section 8): « Construire mon programme avec Murphy », « Préparer la
 * suite avec Murphy ». A failed creation is said under it, and the page stays. If the user left
 * the screen while the discussion was being created, nothing is sent and nobody is brought back,
 * as on the home screen.
 */
export function StartDiscussionButton({ label, message, onStarted }: StartDiscussionButtonProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at once: a second press in the same frame, before the button shows it is busy, does
  // nothing.
  const starting = useRef(false);
  // Counts the times the screen was left: a creation that ends after it does not bring the user
  // back.
  const leaves = useRef(0);
  useFocusEffect(
    useCallback(
      () => () => {
        leaves.current += 1;
      },
      [],
    ),
  );

  async function start(): Promise<void> {
    if (starting.current) return;
    starting.current = true;
    const leavesAtStart = leaves.current;
    setBusy(true);
    setError(null);
    const created = await useConversationStore.getState().create();
    starting.current = false;
    setBusy(false);
    if (!created.ok) {
      setError(created.message);
      return;
    }
    if (leaves.current !== leavesAtStart) return;
    useMessageStore.getState().sendFirst(created.value.id, message);
    onStarted?.();
    router.navigate({ pathname: '/c/[id]', params: { id: created.value.id } });
  }

  return (
    <View style={styles.box}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ busy }}
        disabled={busy}
        style={styles.button}
        onPress={() => {
          void start();
        }}
      >
        <Text style={styles.text}>{label}</Text>
      </Pressable>
      {error !== null && (
        <Text testID="training-start-failed" accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing[2] },
  button: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
    backgroundColor: colors.accent,
  },
  text: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
