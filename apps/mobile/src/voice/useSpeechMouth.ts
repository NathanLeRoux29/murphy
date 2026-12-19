import { useEffect, useRef, useState, type RefObject } from 'react';
import { Animated } from 'react-native';

import { useReducedMotion } from '../components/useReducedMotion';
import { useSpeechStore, type createSpeechStore } from './speech';

/** How long the mouth takes to reach the volume just read, in ms. */
const MOUTH_MS = 60;

/**
 * How long the sound plays without any volume read before the mouth moves to a regular rhythm
 * instead: the player cannot give the samples of its sound (#415).
 */
export const RHYTHM_AFTER_MS = 300;

/** The regular rhythm: half a syllable, and how far the mouth opens and closes then. */
const RHYTHM_MS = 140;
const RHYTHM_OPEN = 0.8;
const RHYTHM_SHUT = 0.2;

/** The mouth that does not move (fewer animations): half open while the sound plays. */
const STILL_OPEN = 0.4;

type Rhythm = RefObject<Animated.CompositeAnimation | null>;

function stopRhythm(rhythm: Rhythm): void {
  rhythm.current?.stop();
  rhythm.current = null;
}

/** Moves the mouth to `toValue`, quickly, on the native thread. */
function moveMouth(mouth: Animated.Value, toValue: number): void {
  Animated.timing(mouth, { toValue, duration: MOUTH_MS, useNativeDriver: true }).start();
}

/**
 * How far the mouth of Murphy opens while he speaks, from 0 to 1, for `Murphy`'s `mouth` (#415):
 * the volume of the sound played, read by the players of `expo-audio`, and closed between two
 * pieces. A player that gives no volume makes the mouth move to a regular rhythm while its sound
 * plays. The animations run on the native thread; with fewer animations, the mouth stays half
 * open while the sound plays.
 */
export function useSpeechMouth(
  store: ReturnType<typeof createSpeechStore> = useSpeechStore,
): Animated.Value {
  const [mouth] = useState(() => new Animated.Value(0));
  const sounding = store((state) => state.sounding);
  const reduceMotion = useReducedMotion();
  /** A volume was read since the sound started: no regular rhythm. */
  const heard = useRef(false);
  const rhythm = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (reduceMotion) return undefined;
    return store.getState().listenLevel((level) => {
      heard.current = true;
      stopRhythm(rhythm);
      moveMouth(mouth, level);
    });
  }, [store, reduceMotion, mouth]);

  useEffect(() => {
    if (!sounding) {
      stopRhythm(rhythm);
      heard.current = false;
      if (reduceMotion) mouth.setValue(0);
      else moveMouth(mouth, 0);
      return undefined;
    }
    if (reduceMotion) {
      mouth.setValue(STILL_OPEN);
      return undefined;
    }
    const timer = setTimeout(() => {
      if (heard.current) return;
      const swing = (toValue: number) =>
        Animated.timing(mouth, { toValue, duration: RHYTHM_MS, useNativeDriver: true });
      rhythm.current = Animated.loop(Animated.sequence([swing(RHYTHM_OPEN), swing(RHYTHM_SHUT)]));
      rhythm.current.start();
    }, RHYTHM_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [sounding, reduceMotion, mouth]);

  // Gone with the screen: the rhythm stops.
  useEffect(
    () => () => {
      stopRhythm(rhythm);
    },
    [],
  );

  return mouth;
}
