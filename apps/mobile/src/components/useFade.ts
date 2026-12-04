import { useEffect, useState } from 'react';
import { Animated } from 'react-native';

/**
 * An opacity that fades to 1 while `shown`, and back to 0, in `durationMs`; at once when the
 * system asks for fewer animations (`reduceMotion`). For a highlight laid behind what it shows out.
 */
export function useFade(shown: boolean, reduceMotion: boolean, durationMs: number): Animated.Value {
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const target = shown ? 1 : 0;
    if (reduceMotion) {
      opacity.setValue(target);
      return undefined;
    }
    const fade = Animated.timing(opacity, {
      toValue: target,
      duration: durationMs,
      // The JS driver: the fade runs once, on one small view, for a fraction of a second. It may
      // run while the list scrolls (the message cited, opened from another conversation): it then
      // shares the JS thread with the list's layout, and can lose a few frames, never the scroll,
      // which the platform draws. The opacity stays in step in JS, where the jump of reduced
      // motion (`setValue`) starts from it.
      useNativeDriver: false,
    });
    fade.start();
    return () => {
      fade.stop();
    };
  }, [opacity, shown, reduceMotion, durationMs]);
  return opacity;
}
