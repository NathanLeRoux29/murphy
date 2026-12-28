import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Animated,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ImageLoadEvent,
} from 'react-native';
import { SvgXml } from 'react-native-svg';

import { exercisesApi } from '../api';
import { exercisePhotoSource } from '../api/photos';
import {
  cropViewBox,
  DEFAULT_FRAME_RATIO,
  frameRatio,
  prepareDrawing,
  type PreparedDrawing,
} from '../format/exerciseDrawing';
import { useSettingsStore } from '../settings/store';
import { useConversationStore } from '../state/conversations';
import { exerciseCopy } from '../training/exerciseCopy';
import { isOffline } from '../training/offline';
import { useOffline } from './OfflineBand';
import { colors, exerciseColors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { useReducedMotion } from './useReducedMotion';
import { useScreenReader } from './useScreenReader';

/** How long each position stays on screen while the drawings play by themselves. */
export const DRAWING_HOLD_MS = 1600;

/** The crossfade from one position to the other. */
const FADE_MS = 350;

type Position = 0 | 1;

const POSITIONS = [
  {
    position: 0,
    label: 'Départ',
    drawingID: 'exercise-drawing-start',
    photoID: 'exercise-photo-start',
  },
  { position: 1, label: 'Fin', drawingID: 'exercise-drawing-end', photoID: 'exercise-photo-end' },
] as const;

/** The shape of a photo until it says its own: that of free-exercise-db, 850 × 567. */
const DEFAULT_PHOTO_RATIO = 850 / 567;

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
 * The two drawings of an entry, from the server, or out of reach from the copy kept with the week
 * (#463), checked again as they are read back; `null` when neither gives both.
 */
async function readDrawings(exerciseId: string): Promise<[string, string] | null> {
  // Already out of reach (#576): the drawings kept, at once; they do not change on the server.
  if (useConversationStore.getState().connectivity === 'offline') {
    const kept = (await exerciseCopy.read(exerciseId))?.drawings;
    if (kept != null) return kept;
  }
  try {
    return await Promise.all([
      exercisesApi.getDrawing(exerciseId, 0),
      exercisesApi.getDrawing(exerciseId, 1),
    ]);
  } catch (error) {
    if (!isOffline(error)) return null;
    return (await exerciseCopy.read(exerciseId))?.drawings ?? null;
  }
}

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
    readDrawings(exerciseId)
      .then((read) => {
        if (!current) return;
        // The failure is not detailed: the sheet stays readable without its drawings.
        if (read === null) {
          setLoad({ stage: 'failed' });
          return;
        }
        const [start, end] = read;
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
 * The frame where the start and the end of an exercise take turns, in a crossfade, and under it
 * « Départ » and « Fin » — the position on screen, and the buttons that stop on one. They play by
 * themselves once `ready`, until one is touched, never when the system asks for fewer animations
 * nor with a screen reader on. `layer` draws each position; `overlay` lies over the frame while it
 * is not ready.
 */
function TakingTurns({
  ready,
  ratio,
  label,
  layer,
  overlay,
}: {
  ready: boolean;
  ratio: number;
  label: string;
  layer: (position: Position) => ReactNode;
  overlay?: ReactNode;
}) {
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

  return (
    <View testID="exercise-drawings" style={styles.card}>
      <View
        accessible
        accessibilityRole="image"
        // Stable: the positions take turns by themselves; « Départ » and « Fin » say which is shown.
        accessibilityLabel={label}
        style={[styles.frame, { aspectRatio: ratio }]}
      >
        {POSITIONS.map(({ position: shown, drawingID }) => (
          <Animated.View
            key={drawingID}
            style={[StyleSheet.absoluteFill, styles.layer, { opacity: opacities[shown] }]}
          >
            {layer(shown)}
          </Animated.View>
        ))}
        {!ready && overlay}
      </View>
      {ready && (
        <View style={styles.segments}>
          {POSITIONS.map(({ position: target, label: name }) => {
            const selected = position === target;
            return (
              <Pressable
                key={name}
                accessibilityRole="button"
                accessibilityLabel={name}
                accessibilityState={{ selected }}
                style={[styles.segment, selected && styles.segmentSelected]}
                onPress={() => {
                  setPlaying(false);
                  setPosition(target);
                }}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                  {name}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** What stands in the place of the images while they load, or once they failed. */
function Placeholder({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <View
      testID="exercise-drawings"
      style={[styles.card, styles.frame, styles.centered, { aspectRatio: DEFAULT_FRAME_RATIO }]}
    >
      <Text style={styles.hint}>{text}</Text>
      {retry !== undefined && <RetryButton onPress={retry} />}
    </View>
  );
}

function RetryButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Réessayer"
      style={styles.retry}
      onPress={onPress}
    >
      <Text style={styles.retryText}>Réessayer</Text>
    </Pressable>
  );
}

/**
 * The drawings of an exercise (issue #329): one frame where the start and the end take turns
 * (`TakingTurns`). The frame takes the shape of the figure: taller than wide for one standing,
 * wide for one lying down.
 */
export function ExerciseDrawings({ exerciseId }: { exerciseId: string }) {
  const { load, retry } = useExerciseDrawings(exerciseId);
  if (load.stage === 'loading') return <Placeholder text="Chargement des dessins…" />;
  if (load.stage === 'failed') return <Placeholder text="Dessins indisponibles." retry={retry} />;
  const { drawings, viewBox, ratio } = load;
  return (
    <TakingTurns
      ready
      ratio={ratio}
      label="Dessins de l’exercice : départ et fin"
      layer={(position) => (
        <SvgXml
          testID={POSITIONS[position].drawingID}
          xml={drawings[position].xml}
          width="100%"
          height="100%"
          preserveAspectRatio="xMidYMid meet"
          {...(viewBox !== undefined && { viewBox })}
        />
      )}
    />
  );
}

/**
 * The photos of a stretch of free-exercise-db (#395), in the same frame as the drawings
 * (`TakingTurns`): loaded by the images themselves, with the access code (`exercisePhotoSource`),
 * they take turns once both are there. The frame takes the shape of the start photo. A photo that
 * fails shows « Photos indisponibles. » and « Réessayer », which loads both again. Without the
 * network, or once a photo of the server failed, the files kept with the week are shown (#463).
 */
export function ExercisePhotos({ exerciseId }: { exerciseId: string }) {
  const settings = useSettingsStore((state) => state.settings);
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<readonly Position[]>([]);
  const [failed, setFailed] = useState(false);
  const [ratio, setRatio] = useState(DEFAULT_PHOTO_RATIO);
  // The files of the copy of the week (#463), and whether the server's photos failed.
  const [kept, setKept] = useState<readonly [string, string] | null>(null);
  const [serverFailed, setServerFailed] = useState(false);
  const offline = useOffline();
  useEffect(() => {
    let current = true;
    void exerciseCopy.read(exerciseId).then((copy) => {
      if (current) setKept(copy?.photos ?? null);
    });
    return () => {
      current = false;
    };
  }, [exerciseId]);
  const fromCopy = kept !== null && (offline || serverFailed);
  const sources = useMemo(() => {
    if (fromCopy) return kept.map((uri) => ({ uri }));
    return settings == null
      ? undefined
      : ([0, 1] as const).map((position) => exercisePhotoSource(settings, exerciseId, position));
  }, [fromCopy, kept, settings, exerciseId]);
  const retry = useCallback(() => {
    setLoaded([]);
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  // Without settings, the server cannot be reached: trying again would never succeed.
  if (sources === undefined) return <Placeholder text="Photos indisponibles." />;
  if (failed) return <Placeholder text="Photos indisponibles." retry={retry} />;
  const ready = loaded.length === 2;
  return (
    <TakingTurns
      // Mounted again for another attempt, or for the files of the copy: the images load afresh.
      key={`${String(attempt)}${fromCopy ? '-copy' : ''}`}
      ready={ready}
      ratio={ratio}
      label="Photos de l’exercice : départ et fin"
      overlay={
        <View style={[StyleSheet.absoluteFill, styles.centered]}>
          <Text style={styles.hint}>Chargement des photos…</Text>
        </View>
      }
      layer={(position) => (
        <Image
          testID={POSITIONS[position].photoID}
          source={sources[position]}
          resizeMode="contain"
          style={styles.photo}
          onLoad={(event: ImageLoadEvent) => {
            const { width, height } = event.nativeEvent.source;
            if (position === 0 && width > 0 && height > 0) setRatio(width / height);
            setLoaded((done) => (done.includes(position) ? done : [...done, position]));
          }}
          onError={() => {
            // The server's photo failed: the copy's, when the week kept it, else it is said.
            if (kept !== null && !fromCopy) {
              setServerFailed(true);
              setLoaded([]);
            } else setFailed(true);
          }}
        />
      )}
    />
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
  photo: { width: '100%', height: '100%' },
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
