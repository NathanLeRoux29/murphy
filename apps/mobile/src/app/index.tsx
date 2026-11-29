import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { api } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

/**
 * Opens the most recent conversation, or creates one when there is none. `isLeft` tells whether
 * the screen was left meanwhile: nothing is done then.
 */
async function openMostRecent(isLeft: () => boolean, onError: (message: string) => void) {
  try {
    const conversations = await api.listConversations();
    // The server lists the most recently updated conversation first.
    const target = conversations[0] ?? (await api.createConversation());
    if (!isLeft()) router.replace({ pathname: '/c/[id]', params: { id: target.id } });
  } catch (caught) {
    if (isLeft()) return;
    const failure = failureOf(caught);
    onError(failureMessage(failure));
    if (failure.kind === 'unauthorized')
      router.push({ pathname: '/settings', params: { error: 'unauthorized' } });
  }
}

/**
 * Opening of the app (provisional, replaced by the "Nouvelle discussion" screen in task 10).
 * Runs each time the screen comes into view, e.g. back from Réglages.
 */
export default function HomeScreen() {
  const [error, setError] = useState<string | null>(null);
  // One per time the screen is in view: an answer that comes back after it was left is ignored.
  const visit = useRef({ left: true });

  useFocusEffect(
    useCallback(() => {
      const current = { left: false };
      visit.current = current;
      void openMostRecent(() => current.left, setError);
      return () => {
        current.left = true;
      };
    }, []),
  );

  return (
    <View testID="home-screen" style={styles.screen}>
      <Text style={styles.title}>Murphy</Text>
      {error !== null && (
        <>
          <Text accessibilityLiveRegion="polite" style={styles.error}>
            {error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer"
            style={styles.button}
            onPress={() => {
              setError(null);
              const current = visit.current;
              void openMostRecent(() => current.left, setError);
            }}
          >
            <Text style={styles.buttonText}>Réessayer</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[4],
    padding: spacing[6],
    backgroundColor: colors.background,
  },
  title: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.title,
  },
  error: {
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  button: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  buttonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
});
