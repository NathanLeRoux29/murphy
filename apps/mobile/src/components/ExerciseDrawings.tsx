import { useCallback, useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { SvgXml } from 'react-native-svg';

import { exercisesApi } from '../api';
import {
  cropViewBox,
  DEFAULT_FRAME_RATIO,
  frameRatio,
  prepareDrawing,
  type PreparedDrawing,
} from '../format/exerciseDrawing';
import { colors, exerciseColors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { useReducedMotion } from './useReducedMotion';
import { useScreenReader } from './useScreenReader';

/** How long each position stays on screen while the drawings play by themselves. */
export const DRAWING_HOLD_MS = 1600;

/** The crossfade from one position to the other. */
const FADE_MS = 350;

type Position = 0 | 1;

const POSITIONS = [
  { position: 0, label: 'Départ', testID: 'exercise-drawing-start' },
  { position: 1, label: 'Fin', testID: 'exercise-drawing-end' },
] as const;

type DrawingsLoad =
  | { stage: 'loading' }
  | { stage: 'failed' }
  | {
      stage: 'ready';
      drawings: [PreparedDrawing, PreparedDrawing];
      viewBox: string | undefined;
      /** The width over the height of the frame, from the crop (`frameRatio`). */
      ratio: number;
    };

/**
 * The two drawings of an entry of the catalog, read once, repainted for the dark theme and framed
 * together on the figure (`format/exerciseDrawing.ts`); `retry` reads them again after a failure.
 * For another entry, the component is mounted again (its `key`), so nothing of the previous one is
 * shown.
 */
function useExerciseDrawings(exerciseId: string): { load: DrawingsLoad; retry: () => void } {
  const [load, setLoad] = useState<DrawingsLoad>({ stage: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    Promise.all([exercisesApi.getDrawing(exerciseId, 0), exercisesApi.getDrawing(exerciseId, 1)])
      .then(([start, end]) => {
        if (!current) return;
        const drawings = [
          prepareDrawing(start, exerciseColors.ink),
          prepareDrawing(end, exerciseColors.ink),
        ] as [PreparedDrawing, PreparedDrawing];
        const boxes = drawings.flatMap(({ bounds }) => (bounds === undefined ? [] : [bounds]));
        const viewBox = cropViewBox(boxes);
        setLoad({ stage: 'ready', drawings, viewBox, ratio: frameRatio(viewBox) });
      })
      .catch(() => {
        // The failure is not detailed: the sheet stays readable without its drawings.
        if (current) setLoad({ stage: 'failed' });
      });
    return () => {
      current = false;
    };
  }, [exerciseId, attempt]);
  const retry = useCallback(() => {
    setLoad({ stage: 'loading' });
    setAttempt((n) => n + 1);
  }, []);
  return { load, retry };
}

/**
 * The drawings of an exercise (issue #329): one frame where the start and the end take turns, in a
 * crossfade, and under it « Départ » and « Fin » — the position on screen, and the buttons that
 * stop on one. They play by themselves until one is touched, never when the system asks for fewer
 * animations nor with a screen reader on. The frame takes the shape of the figure: taller than wide
 * for one standing, wide for one lying down.
 */
export function ExerciseDrawings({ exerciseId }: { exerciseId: string }) {
  const { load, retry } = useExerciseDrawings(exerciseId);
  const reduced = useReducedMotion();
  const screenReader = useScreenReader();
  const [position, setPosition] = useState<Position>(0);
  const [playing, setPlaying] = useState(true);
  const [progress] = useState(() => new Animated.Value(0));
  // The two layers' opacities: the start fades out as the end fades in.
  const [opacities] = useState(() => [
    progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
    progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] }),
  ]);
  const ready = load.stage === 'ready';

  useEffect(() => {
    if (!ready || !playing || reduced || screenReader) return undefined;
    const timer = setInterval(() => {
      setPosition((shown) => (shown === 0 ? 1 : 0));
    }, DRAWING_HOLD_MS);
    return () => {
      clearInterval(timer);
    };
  }, [ready, playing, reduced, screenReader]);

  useEffect(() => {
    if (reduced) {
      progress.setValue(position);
      return undefined;
    }
    const fade = Animated.timing(progress, {
      toValue: position,
      duration: FADE_MS,
      useNativeDriver: true,
    });
    fade.start();
    return () => {
      fade.stop();
    };
  }, [position, reduced, progress]);

  if (load.stage !== 'ready') {
    return (
      <View
        testID="exercise-drawings"
        style={[styles.card, styles.frame, styles.centered, { aspectRatio: DEFAULT_FRAME_RATIO }]}
      >
        <Text style={styles.hint}>
          {load.stage === 'loading' ? 'Chargement des dessins…' : 'Dessins indisponibles.'}
        </Text>
        {load.stage === 'failed' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer"
            style={styles.retry}
            onPress={retry}
          >
            <Text style={styles.retryText}>Réessayer</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View testID="exercise-drawings" style={styles.card}>
      <View
        accessible
        accessibilityRole="image"
        // Stable: the drawings take turns by themselves; « Départ » and « Fin » say which is shown.
        accessibilityLabel="Dessins de l’exercice : départ et fin"
        style={[styles.frame, { aspectRatio: load.ratio }]}
      >
        {POSITIONS.map(({ position: layer, testID }) => (
          <Animated.View
            key={testID}
            style={[StyleSheet.absoluteFill, styles.layer, { opacity: opacities[layer] }]}
          >
            <SvgXml
              testID={testID}
              xml={load.drawings[layer].xml}
              width="100%"
              height="100%"
              preserveAspectRatio="xMidYMid meet"
              {...(load.viewBox !== undefined && { viewBox: load.viewBox })}
            />
          </Animated.View>
        ))}
      </View>
      <View style={styles.segments}>
        {POSITIONS.map(({ position: target, label }) => {
          const selected = position === target;
          return (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              style={[styles.segment, selected && styles.segmentSelected]}
              onPress={() => {
                setPlaying(false);
                setPosition(target);
              }}
            >
              <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radii.card,
    backgroundColor: exerciseColors.frame,
    overflow: 'hidden',
  },
  frame: { width: '100%' },
  centered: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[3],
    padding: spacing[4],
  },
  layer: { padding: spacing[2] },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  retry: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  retryText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  segments: { flexDirection: 'row', gap: spacing[1], padding: spacing[1] },
  segment: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  segmentSelected: { backgroundColor: colors.accentDim },
  segmentText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  segmentTextSelected: { color: colors.textStrong },
});
