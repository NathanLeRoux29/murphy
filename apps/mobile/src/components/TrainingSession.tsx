import type { TrainingSessionDetail } from '@murphy/shared';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { weekDays } from '../format/training';
import {
  exercisePlan,
  formatCountdown,
  loadText,
  parseLoad,
  parseSetCount,
  sessionHeading,
} from '../format/trainingSession';
import {
  colors,
  exerciseColors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  spacing,
} from '../theme';
import { BackButton } from './BackButton';
import { Icon } from './Icon';
import { Check, ChevronRight, EllipsisVertical, Timer } from './icons';
import { SessionTypeIcon, RetryButton, trainingStyles } from './TrainingParts';
import { TrainingSessionMenu, type RescheduleDone } from './TrainingSessionMenu';
import { useFocusLoad } from './useFocusLoad';

type SessionExercise = TrainingSessionDetail['exercises'][number];

/** What the screen reads: the session, the server's day and the sessions of its week. */
interface SessionRead {
  session: TrainingSessionDetail;
  today: string;
  /** The seven days of the session's week; none when the program is no longer active. */
  days: string[];
  week: readonly TrainingSessionDetail[];
}

/**
 * Reads the session, and its week to know which days are free: the current week comes with the
 * program; another one (a session postponed) is read on its own.
 */
async function readSession(id: string): Promise<SessionRead> {
  const [session, active] = await Promise.all([
    trainingApi.getSession(id),
    trainingApi.getProgram(),
  ]);
  const { program, today } = active;
  if (program?.id !== session.programId) {
    return { session, today, days: [], week: [] };
  }
  const week =
    active.currentWeek === session.weekNumber
      ? active.sessions
      : (await trainingApi.getWeek(session.weekNumber)).sessions;
  return { session, today, days: weekDays(program, session.weekNumber), week };
}

/** A set as the screen keeps it: what will be sent, and whether it is ticked. */
interface SetEntry {
  reps: number | null;
  loadKg: number | null;
  durationSeconds: number | null;
  done: boolean;
}

function setKey(exercise: SessionExercise, setNumber: number): string {
  return `${exercise.id}#${String(setNumber)}`;
}

/** A set as the session gives it: done with what was noted, or else as planned. */
function entryOf(
  session: TrainingSessionDetail,
  exercise: SessionExercise,
  setNumber: number,
): SetEntry {
  const log = session.setLogs.find(
    (set) => set.sessionExerciseId === exercise.id && set.setNumber === setNumber,
  );
  if (log === undefined) {
    return {
      reps: exercise.reps,
      loadKg: exercise.loadKg,
      durationSeconds: exercise.durationSeconds,
      done: false,
    };
  }
  return {
    reps: exercise.reps === null ? null : (log.reps ?? exercise.reps),
    loadKg: log.loadKg,
    durationSeconds:
      exercise.reps === null ? (log.durationSeconds ?? exercise.durationSeconds) : null,
    done: true,
  };
}

/** The rest that runs: when it ends, on the phone's clock. */
function useRest(): {
  remaining: number | null;
  start: (seconds: number) => void;
  skip: () => void;
} {
  const [rest, setRest] = useState<{ until: number; remaining: number } | null>(null);
  const until = rest?.until;
  useEffect(() => {
    if (until === undefined) return undefined;
    const timer = setInterval(() => {
      const left = Math.ceil((until - Date.now()) / 1000);
      setRest(left <= 0 ? null : { until, remaining: left });
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [until]);
  const start = useCallback((seconds: number) => {
    setRest(seconds > 0 ? { until: Date.now() + seconds * 1000, remaining: seconds } : null);
  }, []);
  const skip = useCallback(() => {
    setRest(null);
  }, []);
  return { remaining: rest?.remaining ?? null, start, skip };
}

/**
 * The session's screen (#331, mockup of the training, sections 2 and 5): each exercise and its
 * sets, the load and the repetitions (or the duration) filled in and editable, a box to tick;
 * ticking sends the set to the server at once and starts the rest. A touch on an exercise of the
 * catalog opens its sheet. The ⋮ menu moves, postpones or skips the session, or asks Murphy for a
 * variant of an exercise. The sets already noted come back when the screen opens again: the
 * server keeps them.
 */
export function TrainingSession({ sessionId }: { sessionId: string | undefined }) {
  const insets = useSafeAreaInsets();
  const read = useCallback(
    () =>
      sessionId === undefined
        ? Promise.reject(new Error('Séance introuvable.'))
        : readSession(sessionId),
    [sessionId],
  );
  const { load, retry } = useFocusLoad(read);
  // What a move, a postponement or a skip gave back, until the next read.
  const [changed, setChanged] = useState<TrainingSessionDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // A new read of the server replaces what a change gave back.
  const [seenLoad, setSeenLoad] = useState(load);
  if (seenLoad !== load) {
    setSeenLoad(load);
    setChanged(null);
  }

  const value = load.stage === 'ready' ? load.value : null;
  const session = changed ?? value?.session ?? null;

  return (
    <View testID="session-screen" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour"
          onPress={() => {
            if (router.canGoBack()) router.back();
            else router.replace('/training');
          }}
        />
        <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
          {session?.title ?? 'Séance'}
        </Text>
        {session !== null && session.status !== 'done' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Menu de la séance"
            style={styles.menuButton}
            onPress={() => {
              setMenuOpen(true);
            }}
          >
            <Icon icon={EllipsisVertical} size={iconSize.header} color={colors.textStrong} />
          </Pressable>
        )}
      </View>
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <View style={styles.failed}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {sessionId === undefined ? 'Séance introuvable.' : load.message}
          </Text>
          {sessionId !== undefined && <RetryButton onPress={retry} />}
        </View>
      )}
      {session !== null && value !== null && (
        <SessionBody
          key={session.id}
          session={session}
          notice={notice}
          bottomInset={insets.bottom}
        />
      )}
      {menuOpen && session !== null && value !== null && (
        <TrainingSessionMenu
          session={session}
          today={value.today}
          days={value.days}
          week={value.week}
          onClose={() => {
            setMenuOpen(false);
          }}
          onDone={({ session: next, notice: said }: RescheduleDone) => {
            setChanged(next);
            setNotice(said);
            setMenuOpen(false);
          }}
        />
      )}
    </View>
  );
}

/** The content of the screen, once the session is read. */
function SessionBody({
  session,
  notice,
  bottomInset,
}: {
  session: TrainingSessionDetail;
  notice: string | null;
  bottomInset: number;
}) {
  // The sets changed on this screen; the others are read from the session.
  const [entries, setEntries] = useState<Record<string, SetEntry>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const rest = useRest();
  const sending = useRef(new Set<string>());

  const entry = (exercise: SessionExercise, setNumber: number): SetEntry =>
    entries[setKey(exercise, setNumber)] ?? entryOf(session, exercise, setNumber);

  const notable = session.status !== 'skipped';

  function send(exercise: SessionExercise, setNumber: number, set: SetEntry, fresh: boolean): void {
    const key = setKey(exercise, setNumber);
    setEntries((known) => ({ ...known, [key]: set }));
    setFailure(null);
    if (fresh) rest.start(exercise.restSeconds);
    sending.current.add(key);
    trainingApi
      .logSet(session.id, {
        sessionExerciseId: exercise.id,
        setNumber,
        reps: set.reps,
        loadKg: set.loadKg,
        durationSeconds: set.durationSeconds,
      })
      .then(
        () => undefined,
        (error: unknown) => {
          setFailure(failureMessage(failureOf(error)));
          // A set ticked that did not reach the server is unticked: it is not noted.
          if (fresh) setEntries((known) => ({ ...known, [key]: { ...set, done: false } }));
        },
      )
      .finally(() => {
        sending.current.delete(key);
      });
  }

  function tick(exercise: SessionExercise, setNumber: number): void {
    const current = entry(exercise, setNumber);
    if (current.done || sending.current.has(setKey(exercise, setNumber))) return;
    send(exercise, setNumber, { ...current, done: true }, true);
  }

  function change(exercise: SessionExercise, setNumber: number, patch: Partial<SetEntry>): void {
    const next = { ...entry(exercise, setNumber), ...patch };
    // A set already noted is sent again with its correction: the server replaces it.
    if (next.done) send(exercise, setNumber, next, false);
    else setEntries((known) => ({ ...known, [setKey(exercise, setNumber)]: next }));
  }

  const lifting = session.type === 'gym' || session.type === 'home';

  return (
    <ScrollView
      testID="session-content"
      style={styles.body}
      contentContainerStyle={[styles.content, { paddingBottom: bottomInset + spacing[4] }]}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.meta}>{sessionHeading(session)}</Text>
      {session.status === 'skipped' && <Text style={styles.status}>Séance sautée.</Text>}
      {session.status === 'done' && <Text style={styles.status}>Séance faite.</Text>}
      {notice !== null && (
        <Text testID="session-notice" accessibilityLiveRegion="polite" style={styles.notice}>
          {notice}
        </Text>
      )}
      {rest.remaining !== null && (
        <View testID="session-rest" style={styles.rest}>
          <Icon icon={Timer} size={iconSize.menu} color={colors.accent} />
          <Text style={styles.restLabel}>Repos</Text>
          <Text accessibilityLiveRegion="none" style={styles.restTime}>
            {formatCountdown(rest.remaining)}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Passer le repos"
            style={styles.restSkip}
            onPress={rest.skip}
          >
            <Text style={styles.restSkipText}>Passer</Text>
          </Pressable>
        </View>
      )}
      {failure !== null && (
        <Text testID="session-set-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
          {failure}
        </Text>
      )}
      {session.why !== null && <Text style={styles.why}>{session.why}</Text>}
      {lifting &&
        session.exercises.map((exercise) => (
          <View key={exercise.id} style={styles.exercise}>
            <ExerciseHeader session={session} exercise={exercise} />
            {exercise.exerciseId === null && exercise.painTip !== null && (
              <Text style={styles.tip}>{exercise.painTip}</Text>
            )}
            {Array.from({ length: exercise.sets }, (_, index) => index + 1).map((setNumber) => (
              <SetRow
                key={setNumber}
                exercise={exercise}
                setNumber={setNumber}
                entry={entry(exercise, setNumber)}
                disabled={!notable}
                onTick={() => {
                  tick(exercise, setNumber);
                }}
                onChange={(patch) => {
                  change(exercise, setNumber, patch);
                }}
              />
            ))}
          </View>
        ))}
      {lifting && session.status === 'planned' && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Terminer la séance"
          style={styles.finish}
          onPress={() => {
            // The feeling screen (#334) comes here; until then, back to the page.
            if (router.canGoBack()) router.back();
            else router.replace('/training');
          }}
        >
          <Text style={styles.finishText}>Terminer la séance</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

/** The name and the plan of an exercise; a touch opens the sheet of an entry of the catalog. */
function ExerciseHeader({
  session,
  exercise,
}: {
  session: TrainingSessionDetail;
  exercise: SessionExercise;
}) {
  const content = (
    <>
      <SessionTypeIcon type={session.type} />
      <View style={trainingStyles.rowTexts}>
        <Text style={trainingStyles.rowName}>{exercise.name}</Text>
        <Text style={trainingStyles.rowMeta}>{exercisePlan(exercise)}</Text>
      </View>
    </>
  );
  const { exerciseId } = exercise;
  if (exerciseId === null) return <View style={styles.exerciseHeader}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${exercise.name}, ouvrir la fiche`}
      style={styles.exerciseHeader}
      onPress={() => {
        // Only ids in the address: the sheet reads the tip from the session (review of #348).
        router.push({
          pathname: '/exercises/[id]',
          params: { id: exerciseId, session: session.id },
        });
      }}
    >
      {content}
      <Icon icon={ChevronRight} size={iconSize.menu} color={colors.textSecondary} />
    </Pressable>
  );
}

/** A set: its number, its load, its repetitions or its duration, and its box. */
function SetRow({
  exercise,
  setNumber,
  entry,
  disabled,
  onTick,
  onChange,
}: {
  exercise: SessionExercise;
  setNumber: number;
  entry: SetEntry;
  disabled: boolean;
  onTick: () => void;
  onChange: (patch: Partial<SetEntry>) => void;
}) {
  const n = String(setNumber);
  const timed = exercise.reps === null;
  return (
    <View testID={`session-set-${exercise.id}-${n}`} style={styles.set}>
      <Text style={styles.setNumber}>{n}</Text>
      <SetField
        label={`Charge de la série ${n}, en kg`}
        unit="kg"
        value={loadText(entry.loadKg)}
        keyboardType="decimal-pad"
        done={entry.done}
        editable={!disabled}
        parse={(text) => {
          const load = parseLoad(text);
          if (load === undefined) return false;
          onChange({ loadKg: load });
          return true;
        }}
      />
      {timed ? (
        <SetField
          label={`Durée de la série ${n}, en secondes`}
          unit="s"
          value={String(entry.durationSeconds ?? '')}
          keyboardType="number-pad"
          done={entry.done}
          editable={!disabled}
          parse={(text) => {
            const seconds = parseSetCount(text, 'duration');
            if (seconds === undefined) return false;
            onChange({ durationSeconds: seconds });
            return true;
          }}
        />
      ) : (
        <SetField
          label={`Répétitions de la série ${n}`}
          unit="rép."
          value={String(entry.reps ?? '')}
          keyboardType="number-pad"
          done={entry.done}
          editable={!disabled}
          parse={(text) => {
            const reps = parseSetCount(text, 'reps');
            if (reps === undefined) return false;
            onChange({ reps });
            return true;
          }}
        />
      )}
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={`Série ${n} faite`}
        accessibilityState={{ checked: entry.done, disabled: disabled || entry.done }}
        disabled={disabled || entry.done}
        style={styles.checkbox}
        onPress={onTick}
      >
        <View style={[styles.box, entry.done && styles.boxOn, disabled && styles.boxOff]}>
          {entry.done && <Icon icon={Check} size={iconSize.step} color={colors.onPrimaryButton} />}
        </View>
      </Pressable>
    </View>
  );
}

/**
 * A number of a set, typed in place. Read when the typing ends: a value that cannot be read (or
 * that the server would refuse) gives way to the previous one.
 */
function SetField({
  label,
  unit,
  value,
  keyboardType,
  done,
  editable,
  parse,
}: {
  label: string;
  unit: string;
  value: string;
  keyboardType: 'decimal-pad' | 'number-pad';
  done: boolean;
  editable: boolean;
  /** Takes the text typed; `false` when it cannot be read. */
  parse: (text: string) => boolean;
}) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value);
  }
  return (
    <View style={styles.field}>
      <TextInput
        accessibilityLabel={label}
        value={text}
        editable={editable}
        keyboardType={keyboardType}
        maxLength={6}
        selectTextOnFocus
        style={[styles.input, done && styles.inputDone]}
        onChangeText={setText}
        onEndEditing={() => {
          if (text === value) return;
          if (!parse(text)) setText(value);
        }}
      />
      <Text style={styles.unit}>{unit}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[1],
    paddingBottom: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  menuButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: { ...trainingStyles.hint, padding: spacing[4] },
  failed: { padding: spacing[4], gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  meta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  status: { color: colors.textSecondary, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  notice: { color: colors.success, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  why: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  rest: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: spacing[3],
    paddingRight: spacing[1],
    borderRadius: radii.card,
    backgroundColor: colors.accentDim,
  },
  restLabel: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  restTime: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: 18,
    fontVariant: ['tabular-nums'],
  },
  restSkip: {
    marginLeft: 'auto',
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  restSkipText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  exercise: {
    gap: spacing[1],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  exerciseHeader: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
  },
  tip: {
    padding: spacing[2],
    borderWidth: 1,
    borderColor: exerciseColors.tipBorder,
    borderRadius: radii.control,
    backgroundColor: colors.warningBackground,
    color: colors.warning,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  set: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  setNumber: {
    width: 24,
    textAlign: 'center',
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  field: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  input: {
    flex: 1,
    minHeight: MIN_TOUCH - 6,
    paddingHorizontal: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  inputDone: { color: colors.textSecondary, borderColor: colors.border },
  unit: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  checkbox: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  box: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: 6,
  },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  boxOff: { opacity: 0.4 },
  finish: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
  },
  finishText: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
});
