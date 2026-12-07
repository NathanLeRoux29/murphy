import { useEffect, useLayoutEffect, useState } from 'react';
import { Animated, StyleSheet } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';

import { WINK_ENDS_MS, MurphyWink } from './Murphy';
import { useReducedMotion } from './useReducedMotion';
import { colors } from '../theme';

/**
 * The width the mascot takes on the native splash screen, in px (`imageWidth` of the
 * `expo-splash-screen` plugin in `app.json`): the drawn screen must draw it just as wide, and
 * centred like the plugin does, so that the swap between the two goes unseen.
 */
export const SPLASH_IMAGE_WIDTH = 100;

/** A last beat after the wink, then how long the fade to the app takes (maquette of 2026-12-07). */
const FADE_GAP_MS = 100;
const FADE_MS = 250;

interface StartupSplashProps {
  /** Called once the overlay has faded away: it can then be removed. */
  onDone: () => void;
}

/**
 * The screen that replaces the native splash screen once the app is ready: the same black ground
 * and the same mascot, at the same size and position, which winks (see `MurphyWink`) and fades to
 * the app. It plays once per cold launch: it is mounted only there, and never again while the app
 * stays open, even coming back from the background. It keeps no toucher and says nothing to the
 * screen readers: nothing useful to announce, the app behind is the one that speaks.
 */
export function StartupSplash({ onDone }: StartupSplashProps) {
  const reduceMotion = useReducedMotion();
  const [opacity] = useState(() => new Animated.Value(1));

  // L'écran natif est caché seulement une fois le dessin posé : sinon, le temps que React le
  // peigne, un écran noir ou l'appli pouvait passer entre les deux.
  useLayoutEffect(() => {
    SplashScreen.hide();
  }, []);

  // The JS driver: a single one-shot fade, on one view, for a fraction of a second (see `useFade`).
  useEffect(() => {
    const fade = Animated.sequence([
      Animated.delay(reduceMotion ? 0 : WINK_ENDS_MS + FADE_GAP_MS),
      Animated.timing(opacity, { toValue: 0, duration: FADE_MS, useNativeDriver: false }),
    ]);
    fade.start(({ finished }) => {
      if (finished) onDone();
    });
    return () => {
      fade.stop();
    };
  }, [opacity, reduceMotion, onDone]);

  return (
    <Animated.View
      testID="startup-splash"
      style={[StyleSheet.absoluteFill, styles.splash, { opacity }]}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      <MurphyWink size={SPLASH_IMAGE_WIDTH} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  splash: {
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
