import type { TrainingSessionDetail, TrainingSessionRescheduleRequest } from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { longDate, pendingSetsLabel, sendingLabel, weekDays } from '../format/training';
import {
  exercisePlan,
  loadText,
  parseLoad,
  parseSetCount,
  sessionHeading,
} from '../format/trainingSession';
import {
  queuedTrainingFeedback,
  queuedTrainingSets,
  sendTrainingSet,
  takeTrainingFeedbackDrop,
  takeTrainingSetDrops,
} from '../reminders/app';
import type { TrainingFeedbackAction, TrainingSetAction } from '../reminders/queue';
import { isOffline, keptWeek, readTraining } from '../training/offline';
import { useConversationStore } from '../state/conversations';
import { useTrainingQueueStore } from '../state/trainingQueue';
import { exerciseCopy, exerciseIdsOf } from '../training/exerciseCopy';
import { weekCopy } from '../training/weekCopy';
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
import { announcePolitely } from './announcePolitely';
import { BackButton } from './BackButton';
import { Icon } from './Icon';
import { Check, ChevronRight, EllipsisVertical, Timer } from './icons';
import {
  OfflineBand,
  SendingBand,
  useOffline,
  useOwnOfflineBand,
  useRereadOnReconnect,
} from './OfflineBand';
import { useSessionTimer, useSessionTimerShown } from './sessionTimer';
import { SessionTimerBar } from './SessionTimerBar';
import { RetryButton, SessionTypeIcon, trainingStyles } from './TrainingParts';
import { RunSection, useOpenFeeling } from './TrainingRun';
import { TrainingSessionMenu } from './TrainingSessionMenu';
import { useKeyboardShown } from './useKeyboardShown';

type SessionExercise = TrainingSessionDetail['exercises'][number];

/** The numbers of a set that can be typed. */
type Field = 'load' | 'reps' | 'duration';

/** How long « Séance déplacée au… » stays on screen. */
const NOTICE_MS = 5_000;

/** What the screen reads: the session, the server's day and the sessions of its week. */
interface SessionRead {
  session: TrainingSessionDetail;
  today: string;
  /** The days of the session's week (4 to 10); none when the program is no longer active. */
  days: string[];
  week: readonly TrainingSessionDetail[];
}

/**
 * Reads the session, and its week to know which days are free: the current week comes with the
 * program, and is kept on the phone (#463); another one (a session postponed) is read on its own.
 * Out of reach, the session is read from the copy of the week, today being the phone's; `null`
 * when the copy does not hold it (« Cette séance n'est pas sur le téléphone »).
 */
async function readSession(id: string): Promise<SessionRead | null> {
  const started = weekCopy.startRead();
  try {
    const [session, active] = await Promise.all([
      readTraining((api) => api.getSession(id)),
      readTraining((api) => api.getProgram()),
    ]);
    void weekCopy.keepWeek(started, active);
    void exerciseCopy.keepWeek(exerciseIdsOf(active));
    const { program, today } = active;
    if (program?.id !== session.programId) return { session, today, days: [], week: [] };
    const week =
      active.currentWeek === session.weekNumber
        ? active.sessions
        : (await readTraining((api) => api.getWeek(session.weekNumber))).sessions;
    return { session, today, days: weekDays(program, session.weekNumber), week };
  } catch (error) {
    if (!isOffline(error)) throw error;
    return sessionFromCopy(id);
  }
}

/** The session as the copy of the week gives it (#463); `null` when the copy does not hold it. */
async function sessionFromCopy(id: string): Promise<SessionRead | null> {
  const kept = await keptWeek();
  const session = kept?.active.sessions.find((one) => one.id === id);
  if (kept === null || session === undefined) return null;
  const { program, today, sessions } = kept.active;
  // The copy holds the current week of the active program: the session's.
  const days = program === null ? [] : weekDays(program, session.weekNumber);
  return { session, today, days, week: sessions };
}

/**
 * The session as the phone shows it while its feeling waits in the queue (#463, mockup section 3):
 * done, with that feeling, until the server takes it (or refuses it).
 */
function withFeeling(
  session: TrainingSessionDetail,
  feeling: TrainingFeedbackAction | null,
): TrainingSessionDetail {
  if (feeling === null) return session;
  const { difficulty, form, note, at } = feeling;
  return {
    ...session,
    status: 'done',
    feedback: { sessionId: session.id, difficulty, form, note, at },
    painsDuring: feeling.pains,
  };
}

/** The feeling of a session waiting in the queue, read again each time the queue changes. */
function useQueuedFeeling(sessionId: string | undefined): TrainingFeedbackAction | null {
  const version = useTrainingQueueStore((state) => state.version);
  const [seen, setSeen] = useState<{
    version: number;
    sessionId: string | undefined;
    feeling: TrainingFeedbackAction | null;
  }>(() => ({
    version,
    sessionId,
    feeling: sessionId === undefined ? null : queuedTrainingFeedback(sessionId),
  }));
  if (seen.version !== version || seen.sessionId !== sessionId) {
    const feeling = sessionId === undefined ? null : queuedTrainingFeedback(sessionId);
    setSeen({ version, sessionId, feeling });
    return feeling;
  }
  return seen.feeling;
}

/** Said in place of a session out of reach that the copy of the week does not hold (#463). */
const NOT_KEPT = 'Cette séance n’est pas sur le téléphone. Elle s’ouvrira avec le réseau.';

/** What « Séance déplacée au… » or « Séance reportée au… » says; a skip says it in the status. */
function noticeOf(
  change: TrainingSessionRescheduleRequest,
  next: TrainingSessionDetail,
): string | null {
  if (change.action === 'move') return `Séance déplacée au ${longDate(next.day)}.`;
  if (change.action === 'postpone') return `Séance reportée au ${longDate(next.day)}.`;
  return null;
}

/** A set as the screen keeps it: what will be sent, and whether it is ticked. */
interface SetEntry {
  reps: number | null;
  loadKg: number | null;
  durationSeconds: number | null;
  done: boolean;
}

function setKey(rowId: string, setNumber: number): string {
  return `${rowId}#${String(setNumber)}`;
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

/** A set waiting in the offline queue: ticked, with what it holds. */
function queuedEntry(action: TrainingSetAction): SetEntry {
  return {
    reps: action.reps,
    loadKg: action.loadKg,
    durationSeconds: action.durationSeconds,
    done: true,
  };
}

/** What a field reads; `undefined` when it cannot be read. */
function parseField(field: Field, text: string): number | null | undefined {
  if (field === 'load') return parseLoad(text);
  return parseSetCount(text, field === 'reps' ? 'reps' : 'duration');
}

/** What a field shows of a set. */
function fieldText(field: Field, entry: SetEntry): string {
  if (field === 'load') return loadText(entry.loadKg);
  const value = field === 'reps' ? entry.reps : entry.durationSeconds;
  return value === null ? '' : String(value);
}

function patchOf(field: Field, value: number | null): Partial<SetEntry> {
  if (field === 'load') return { loadKg: value };
  return field === 'reps' ? { reps: value } : { durationSeconds: value };
}

/** A copy of `record` without the keys `drop` names. */
function without<T>(record: Record<string, T>, drop: (key: string) => boolean): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !drop(key)));
}

/** « Série 1 de « Squat » », as the messages name a set. */
function setName(setNumber: number, exercise: string): string {
  return `Série ${String(setNumber)} de « ${exercise} »`;
}

/** What is said of a value that cannot be read, put back to the previous one. */
function unreadableText(
  field: Field,
  typed: string,
  exercise: SessionExercise,
  setNumber: number,
  entry: SetEntry,
): string {
  const of = `de la série ${String(setNumber)} de « ${exercise.name} »`;
  const kept = fieldText(field, entry);
  const what =
    field === 'reps'
      ? `les répétitions ${of} restent à ${kept}`
      : field === 'load'
        ? `la charge ${of} ${kept === '' ? 'reste vide' : `reste à ${kept}`}`
        : `la durée ${of} reste à ${kept} s`;
  return `« ${typed} » ne se lit pas : ${what}.`;
}

/**
 * The session's screen (#331, mockup of the training, sections 2 and 5): each exercise and its
 * sets, the load and the repetitions (or the duration) filled in and editable, a box to tick.
 * Ticking sends the set at once, through the offline queue of #311 when the server is out of
 * reach; the rest starts once the set is noted or queued, in a band fixed at the bottom (#406).
 * A set of an exercise in time can be timed (« Lancer 45 s », #407), its time in the same band.
 * A touch on an exercise of the catalog opens its sheet. The ⋮ menu moves, postpones or skips the session — each change sent once, never
 * queued — or asks Murphy for a variant of an exercise. The sets already noted come back when the
 * screen opens again. A read again that fails keeps what is on screen and says so. A run shows
 * its blocks and « Ma sortie » instead (#332, `TrainingRun.tsx`). « Terminer la séance » opens
 * « C’était comment ? » (#334); a session done without its feeling offers « Mon ressenti ».
 * Without the network (#463), it is read from the copy of the week, under the band « Hors
 * connexion · N séries en attente », and read again once the server answers; the menu then greys
 * what changes the program. A feeling waiting in the queue shows the session done (« séance et
 * ressenti en attente »); the network back, the band says « Envoi de N séries… » while they leave.
 */
export function TrainingSession({ sessionId }: { sessionId: string | undefined }) {
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<SessionRead | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  // Out of reach and not in the copy of the week, with nothing on screen (#463).
  const [notKept, setNotKept] = useState(false);
  const offline = useOffline();
  useOwnOfflineBand();
  const [notice, setNotice] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // A change on its way, held here: a menu closed and opened again cannot send it twice.
  const [rescheduling, setRescheduling] = useState(false);
  const reschedulingNow = useRef(false);
  const [menuError, setMenuError] = useState<string | null>(null);
  const readCount = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reread = useCallback(async (): Promise<void> => {
    if (sessionId === undefined) return;
    readCount.current += 1;
    const mine = readCount.current;
    // Already out of reach (#463): the copy is shown at once while the server is tried (a Wi-Fi
    // without Internet may take its 15 s to fail), unless something is shown already.
    if (useConversationStore.getState().connectivity === 'offline') {
      void sessionFromCopy(sessionId).then((kept) => {
        if (kept === null || !alive.current || mine !== readCount.current) return;
        setData((shown) => shown ?? kept);
      });
    }
    try {
      const value = await readSession(sessionId);
      if (!alive.current || mine !== readCount.current) return;
      setReadError(null);
      // Not on the phone: what is on screen stays, under the band; with nothing, it is said.
      setNotKept(value === null);
      if (value !== null) setData(value);
    } catch (error) {
      if (alive.current && mine === readCount.current) {
        setReadError(failureMessage(failureOf(error)));
      }
    }
  }, [sessionId]);

  useFocusEffect(
    useCallback(() => {
      setNotice(null);
      void reread();
    }, [reread]),
  );
  useRereadOnReconnect(reread);

  useEffect(() => {
    if (notice === null) return undefined;
    const timer = setTimeout(() => {
      setNotice(null);
    }, NOTICE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [notice]);

  const reschedule = useCallback(
    (change: TrainingSessionRescheduleRequest) => {
      if (sessionId === undefined || reschedulingNow.current) return;
      reschedulingNow.current = true;
      setRescheduling(true);
      setMenuError(null);
      void (async () => {
        try {
          const next = await trainingApi.reschedule(sessionId, change);
          if (!alive.current) return;
          setData((known) => (known === null ? known : { ...known, session: next }));
          setNotice(noticeOf(change, next));
          setMenuOpen(false);
          // Its week may have changed: read again before the menu can open on the old one.
          await reread();
        } catch (error) {
          const failure = failureOf(error);
          if (alive.current) setMenuError(failureMessage(failure));
          // Without a readable answer, the change may have reached the server: the session is
          // read again before another try, so a postponement is never sent a second time blind.
          if (failure.kind === 'offline' || failure.kind === 'invalid-response') await reread();
        } finally {
          reschedulingNow.current = false;
          if (alive.current) setRescheduling(false);
        }
      })();
    },
    [sessionId, reread],
  );

  // A feeling waiting in the queue (#463): the session shows done.
  const feeling = useQueuedFeeling(sessionId);
  const shownSession = useMemo(
    () => (data === null ? null : withFeeling(data.session, feeling)),
    [data, feeling],
  );
  const session = shownSession;

  return (
    // The keyboard opened, the screen ends at its top edge: the set typed stays in sight (#517).
    <KeyboardAvoidingView testID="session-screen" behavior="padding" style={styles.screen}>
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
      {offline && data === null && (
        <View style={styles.band}>
          <OfflineBand />
        </View>
      )}
      {data === null && notKept && <Text style={styles.hint}>{NOT_KEPT}</Text>}
      {data === null && sessionId !== undefined && readError === null && !notKept && (
        <Text style={styles.hint}>Chargement…</Text>
      )}
      {data === null && (sessionId === undefined || readError !== null) && (
        <View style={styles.failed}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {readError ?? 'Séance introuvable.'}
          </Text>
          {sessionId !== undefined && (
            <RetryButton
              onPress={() => {
                setReadError(null);
                void reread();
              }}
            />
          )}
        </View>
      )}
      {data !== null && session !== null && (
        <SessionBody
          key={data.session.id}
          session={session}
          feelingWaits={feeling !== null}
          notice={notice}
          readError={readError}
          onRetry={() => {
            void reread();
          }}
          reread={reread}
          bottomInset={insets.bottom}
        />
      )}
      <SessionTimerBar sessionId={data?.session.id} />
      {menuOpen && data !== null && (
        <TrainingSessionMenu
          session={data.session}
          today={data.today}
          days={data.days}
          week={data.week}
          busy={rescheduling}
          error={menuError}
          offline={offline}
          onApply={reschedule}
          onClose={() => {
            setMenuOpen(false);
          }}
        />
      )}
    </KeyboardAvoidingView>
  );
}

/** The content of the screen, once the session is read. */
function SessionBody({
  session,
  feelingWaits,
  notice,
  readError,
  onRetry,
  reread,
  bottomInset,
}: {
  session: TrainingSessionDetail;
  /** Its feeling waits in the queue (#463): the band says so. */
  feelingWaits: boolean;
  notice: string | null;
  /** The failure of the last read again: what is on screen stays. */
  readError: string | null;
  onRetry: () => void;
  /** Reads the session again; the same function from one render to the next. */
  reread: () => Promise<void>;
  bottomInset: number;
}) {
  // The sets changed on this screen; the others are read from the queue, then the session.
  const [entries, setEntries] = useState<Record<string, SetEntry>>({});
  // What is being typed, read when the typing ends or when the set is ticked.
  const [drafts, setDrafts] = useState<Record<string, Partial<Record<Field, string>>>>({});
  const [queued, setQueued] = useState(() => queuedTrainingSets(session.id));
  const [failure, setFailure] = useState<string | null>(null);
  const [fieldNotice, setFieldNotice] = useState<string | null>(null);
  // The sets being ticked: a second touch sends nothing.
  const ticking = useRef(new Set<string>());
  // The last send of each set: only its answer counts.
  const tickets = useRef(new Map<string, number>());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const offline = useOffline();
  const startRest = useSessionTimer((state) => state.startRest);
  const keyboardShown = useKeyboardShown();
  const startWork = useSessionTimer((state) => state.startWork);
  const clearTimer = useSessionTimer((state) => state.clear);
  const dropStaleRing = useSessionTimer((state) => state.dropStaleRing);
  const timing = useSessionTimer(
    (state) => state.timer?.sessionId === session.id && state.timer.kind !== 'rest',
  );
  const bandShown = useSessionTimerShown(session.id);
  const openFeeling = useOpenFeeling(session.id);

  // The session opened: a ring left by a launch killed during a set goes; the session left, its
  // timer goes with it, nothing noted.
  useEffect(() => {
    dropStaleRing();
    return () => {
      clearTimer(session.id);
    };
  }, [dropStaleRing, clearTimer, session.id]);

  // The session read again: the queue may have been replayed meanwhile.
  const [seenSession, setSeenSession] = useState(session);
  if (seenSession !== session) {
    setSeenSession(session);
    setQueued(queuedTrainingSets(session.id));
  }

  const refreshQueued = useCallback(() => {
    setQueued(queuedTrainingSets(session.id));
  }, [session.id]);

  /**
   * What the server refused for good while the queue was replayed: the sets, unticked, and the
   * feeling (#463), the session to finish again; the last one said.
   */
  const takeDrops = useCallback(() => {
    const drops = takeTrainingSetDrops(session.id);
    const last = drops.at(-1);
    if (last !== undefined) {
      const dropped = new Set(
        drops.map(({ action }) => setKey(action.sessionExerciseId, action.setNumber)),
      );
      setEntries((known) => without(known, (key) => dropped.has(key)));
      const exercise = session.exercises.find((one) => one.id === last.action.sessionExerciseId);
      setFailure(
        `${setName(last.action.setNumber, exercise?.name ?? '')} non notée : ${last.message}`,
      );
    }
    const feelingDrop = takeTrainingFeedbackDrop(session.id);
    if (feelingDrop !== null) setFailure(`Ressenti non enregistré : ${feelingDrop.message}`);
  }, [session]);

  useFocusEffect(
    useCallback(() => {
      takeDrops();
    }, [takeDrops]),
  );

  // The queue changed (a replay, global since #463, or a send): what was queued stays ticked
  // once sent, until the session is read again; what the server refused is said.
  const version = useTrainingQueueStore((state) => state.version);
  const sending = useTrainingQueueStore((state) => state.sending);
  const lastQueued = useRef(queued);
  useEffect(() => {
    lastQueued.current = queued;
  }, [queued]);
  const seenVersion = useRef(version);
  useEffect(() => {
    if (seenVersion.current === version) return;
    seenVersion.current = version;
    const before = lastQueued.current;
    setEntries((known) => {
      const next = { ...known };
      for (const [key, action] of before) next[key] ??= queuedEntry(action);
      return next;
    });
    refreshQueued();
    takeDrops();
  }, [version, refreshQueued, takeDrops]);

  function entry(exercise: SessionExercise, setNumber: number): SetEntry {
    const key = setKey(exercise.id, setNumber);
    const local = entries[key];
    if (local !== undefined) return local;
    const waitingSet = queued.get(key);
    return waitingSet === undefined
      ? entryOf(session, exercise, setNumber)
      : queuedEntry(waitingSet);
  }

  function sayUnreadable(text: string): void {
    setFieldNotice(text);
    announcePolitely(text);
  }

  async function send(
    exercise: SessionExercise,
    setNumber: number,
    next: SetEntry,
    previous: SetEntry,
    fresh: boolean,
  ): Promise<void> {
    const key = setKey(exercise.id, setNumber);
    const ticket = (tickets.current.get(key) ?? 0) + 1;
    tickets.current.set(key, ticket);
    setEntries((known) => ({ ...known, [key]: next }));
    setFailure(null);
    // The rest starts with the tick, not with the answer: a sync of the reminders in progress can
    // hold the send for long (#517). A refusal stops it.
    const rest = fresh ? beginRest(exercise.restSeconds) : null;
    const result = await sendTrainingSet({
      kind: 'training-set',
      sessionId: session.id,
      sessionExerciseId: exercise.id,
      setNumber,
      reps: next.reps,
      loadKg: next.loadKg,
      durationSeconds: next.durationSeconds,
      at: new Date().toISOString(),
    });
    if (!alive.current) return;
    refreshQueued();
    // A later send of the same set went out meanwhile: this answer no longer counts.
    if (tickets.current.get(key) !== ticket) return;
    if (result.outcome === 'refused') {
      if (rest !== null) stopRest(rest);
      setEntries((known) => ({ ...known, [key]: previous }));
      setFailure(`${setName(setNumber, exercise.name)} non notée : ${result.message}`);
    }
  }

  /** Starts the rest of a set ticked; gives its end, that names it, if it started. */
  function beginRest(seconds: number): number | null {
    if (seconds <= 0) return null;
    startRest(session.id, seconds);
    const timer = useSessionTimer.getState().timer;
    return timer?.kind === 'rest' && timer.sessionId === session.id ? timer.until : null;
  }

  /** Stops this rest, if it still runs: the rest of a later set stays. */
  function stopRest(until: number): void {
    const { timer, stop } = useSessionTimer.getState();
    if (timer?.kind === 'rest' && timer.sessionId === session.id && timer.until === until) stop();
  }

  /** The set with what is being typed in it; a value that cannot be read gives way, said. */
  function withDrafts(exercise: SessionExercise, setNumber: number): SetEntry {
    const key = setKey(exercise.id, setNumber);
    let current = entry(exercise, setNumber);
    for (const [field, text] of Object.entries(drafts[key] ?? {}) as [Field, string][]) {
      const value = parseField(field, text);
      if (value === undefined) {
        if (text !== fieldText(field, current)) {
          sayUnreadable(unreadableText(field, text, exercise, setNumber, current));
        }
      } else current = { ...current, ...patchOf(field, value) };
    }
    setDrafts((known) => without(known, (one) => one === key));
    return current;
  }

  function tick(exercise: SessionExercise, setNumber: number): void {
    const key = setKey(exercise.id, setNumber);
    if (ticking.current.has(key) || entry(exercise, setNumber).done) return;
    ticking.current.add(key);
    const current = withDrafts(exercise, setNumber);
    void send(
      exercise,
      setNumber,
      { ...current, done: true },
      { ...current, done: false },
      true,
    ).finally(() => {
      ticking.current.delete(key);
    });
  }

  /** A set timed, at its end or stopped before: noted as held, as a tick would note it. */
  function noteTimed(exercise: SessionExercise, setNumber: number, held: number): void {
    const key = setKey(exercise.id, setNumber);
    if (ticking.current.has(key) || entry(exercise, setNumber).done) return;
    ticking.current.add(key);
    const current = withDrafts(exercise, setNumber);
    void send(
      exercise,
      setNumber,
      { ...current, durationSeconds: held, done: true },
      { ...current, done: false },
      true,
    ).finally(() => {
      ticking.current.delete(key);
    });
  }

  // The end of a set timed reaches the screen as it is then, not as it was at the start.
  const noteTimedNow = useRef(noteTimed);
  useEffect(() => {
    noteTimedNow.current = noteTimed;
  });

  /** The set in progress of an exercise: its first one not done, `null` once all are. */
  function currentSet(exercise: SessionExercise): number | null {
    for (let setNumber = 1; setNumber <= exercise.sets; setNumber += 1) {
      if (!entry(exercise, setNumber).done) return setNumber;
    }
    return null;
  }

  /** « Lancer 45 s »: times the set with the duration it shows. */
  function launch(exercise: SessionExercise, setNumber: number, seconds: number): void {
    startWork(
      session.id,
      { rowId: exercise.id, setNumber, name: exercise.name, seconds },
      (held) => {
        noteTimedNow.current(exercise, setNumber, held);
      },
    );
  }

  function type(exercise: SessionExercise, setNumber: number, field: Field, text: string): void {
    const key = setKey(exercise.id, setNumber);
    setDrafts((known) => ({ ...known, [key]: { ...known[key], [field]: text } }));
  }

  function endTyping(exercise: SessionExercise, setNumber: number, field: Field): void {
    const key = setKey(exercise.id, setNumber);
    const text = drafts[key]?.[field];
    if (text === undefined) return;
    setDrafts((known) => ({
      ...known,
      [key]: without(known[key] ?? {}, (one) => one === field),
    }));
    const current = entry(exercise, setNumber);
    const value = parseField(field, text);
    if (value === undefined) {
      if (text !== fieldText(field, current)) {
        sayUnreadable(unreadableText(field, text, exercise, setNumber, current));
      }
      return;
    }
    const next = { ...current, ...patchOf(field, value) };
    if (fieldText(field, next) === fieldText(field, current)) return;
    // A set already noted is sent again with its correction: the server replaces it.
    if (current.done) void send(exercise, setNumber, next, current, false);
    else setEntries((known) => ({ ...known, [key]: next }));
  }

  const lifting = session.type === 'gym' || session.type === 'home';
  const checkable = session.status === 'planned';

  return (
    <>
      {offline && (
        <View style={styles.band}>
          <OfflineBand detail={waitingLabel(queued.size, feelingWaits)} />
        </View>
      )}
      {!offline && sending && (queued.size > 0 || feelingWaits) && (
        <View style={styles.band}>
          <SendingBand text={sendingLabel(queued.size)} />
        </View>
      )}
      <ScrollView
        testID="session-content"
        style={styles.body}
        // The band of the timer, or the keyboard, covers the gesture bar: the list ends above it.
        contentContainerStyle={[
          styles.content,
          { paddingBottom: (bandShown || keyboardShown ? 0 : bottomInset) + spacing[4] },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.meta}>{sessionHeading(session)}</Text>
        {session.status === 'skipped' && <Text style={styles.status}>Séance sautée.</Text>}
        {session.status === 'done' && <Text style={styles.status}>Séance faite.</Text>}
        {readError !== null && (
          <View style={styles.readFailed}>
            <Text accessibilityLiveRegion="polite" style={styles.errorText}>
              {`La séance n’a pas pu être relue : ${readError}`}
            </Text>
            <RetryButton onPress={onRetry} />
          </View>
        )}
        {notice !== null && (
          <Text testID="session-notice" accessibilityLiveRegion="polite" style={styles.notice}>
            {notice}
          </Text>
        )}
        {failure !== null && (
          <Text
            testID="session-set-failed"
            accessibilityLiveRegion="polite"
            style={styles.errorText}
          >
            {failure}
          </Text>
        )}
        {fieldNotice !== null && (
          <Text testID="session-field-notice" style={styles.fieldNotice}>
            {fieldNotice}
          </Text>
        )}
        {lifting && session.why !== null && <Text style={styles.why}>{session.why}</Text>}
        {!lifting && <RunSection session={session} reread={reread} />}
        {lifting &&
          session.exercises.map((exercise) => (
            <View key={exercise.id} style={styles.exercise}>
              <ExerciseHeader session={session} exercise={exercise} />
              {exercise.exerciseId === null && exercise.painTip !== null && (
                <Text style={styles.tip}>{exercise.painTip}</Text>
              )}
              {Array.from({ length: exercise.sets }, (_, index) => index + 1).map((setNumber) => {
                const key = setKey(exercise.id, setNumber);
                const shown = entry(exercise, setNumber);
                const text = (field: Field) => drafts[key]?.[field] ?? fieldText(field, shown);
                return (
                  <SetRow
                    key={setNumber}
                    exercise={exercise}
                    setNumber={setNumber}
                    done={shown.done}
                    pending={queued.has(key) && entries[key]?.done !== false}
                    text={text}
                    checkable={checkable}
                    onTick={() => {
                      tick(exercise, setNumber);
                    }}
                    onType={(field, typed) => {
                      type(exercise, setNumber, field, typed);
                    }}
                    onEndTyping={(field) => {
                      endTyping(exercise, setNumber, field);
                    }}
                  />
                );
              })}
              {checkable && exercise.reps === null && (
                <TimedSetButton
                  exercise={exercise}
                  setNumber={currentSet(exercise)}
                  seconds={(setNumber) => entry(exercise, setNumber).durationSeconds}
                  disabled={timing}
                  onLaunch={(setNumber, seconds) => {
                    launch(exercise, setNumber, seconds);
                  }}
                />
              )}
            </View>
          ))}
        {lifting && checkable && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Terminer la séance"
            style={styles.finish}
            onPress={() => {
              openFeeling();
            }}
          >
            <Text style={styles.finishText}>Terminer la séance</Text>
          </Pressable>
        )}
        {session.status === 'done' && session.feedback === null && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Mon ressenti"
            style={styles.finish}
            onPress={() => {
              openFeeling();
            }}
          >
            <Text style={styles.finishText}>Mon ressenti</Text>
          </Pressable>
        )}
      </ScrollView>
    </>
  );
}

/** What the band says waits (#463): the session and its feeling, or the sets; nothing else. */
function waitingLabel(sets: number, feelingWaits: boolean): string | null {
  if (feelingWaits) return 'séance et ressenti en attente';
  return sets > 0 ? pendingSetsLabel(sets) : null;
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

/** « Lancer 45 s » (#407): times the set in progress of an exercise in time. */
function TimedSetButton({
  exercise,
  setNumber,
  seconds,
  disabled,
  onLaunch,
}: {
  exercise: SessionExercise;
  /** The set in progress; `null` once all are done. */
  setNumber: number | null;
  /** The duration a set shows. */
  seconds: (setNumber: number) => number | null;
  /** Another set is being timed: one at a time. */
  disabled: boolean;
  onLaunch: (setNumber: number, seconds: number) => void;
}) {
  if (setNumber === null) return null;
  const planned = seconds(setNumber);
  if (planned === null || planned <= 0) return null;
  const text = `Lancer ${String(planned)} s`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${text} pour la série ${String(setNumber)} de « ${exercise.name} »`}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.launch, disabled && styles.launchOff]}
      onPress={() => {
        onLaunch(setNumber, planned);
      }}
    >
      <Icon icon={Timer} size={iconSize.menu} color={colors.accent} />
      <Text style={styles.launchText}>{text}</Text>
    </Pressable>
  );
}

/** A set: its number, its load, its repetitions or its duration, and its box. */
function SetRow({
  exercise,
  setNumber,
  done,
  pending,
  text,
  checkable,
  onTick,
  onType,
  onEndTyping,
}: {
  exercise: SessionExercise;
  setNumber: number;
  done: boolean;
  /** Ticked, waiting in the offline queue. */
  pending: boolean;
  text: (field: Field) => string;
  /** A session still planned: neither done nor skipped. */
  checkable: boolean;
  onTick: () => void;
  onType: (field: Field, text: string) => void;
  onEndTyping: (field: Field) => void;
}) {
  const n = String(setNumber);
  const { name } = exercise;
  const count: Field = exercise.reps === null ? 'duration' : 'reps';
  const field = (which: Field, label: string, unit: string) => (
    <View style={styles.field}>
      <TextInput
        accessibilityLabel={label}
        value={text(which)}
        editable={checkable}
        keyboardType={which === 'load' ? 'decimal-pad' : 'number-pad'}
        maxLength={6}
        selectTextOnFocus
        style={[styles.input, done && styles.inputDone]}
        onChangeText={(typed) => {
          onType(which, typed);
        }}
        onEndEditing={() => {
          onEndTyping(which);
        }}
      />
      <Text style={styles.unit}>{unit}</Text>
    </View>
  );
  return (
    <View testID={`session-set-${exercise.id}-${n}`}>
      <View style={styles.set}>
        <Text style={styles.setNumber}>{n}</Text>
        {field('load', `${name}, charge de la série ${n}, en kg`, 'kg')}
        {count === 'reps'
          ? field('reps', `${name}, répétitions de la série ${n}`, 'rép.')
          : field('duration', `${name}, durée de la série ${n}, en secondes`, 's')}
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={`${name}, série ${n} faite${pending ? ', en attente d’envoi' : ''}`}
          accessibilityState={{ checked: done, disabled: !checkable || done }}
          disabled={!checkable || done}
          style={styles.checkbox}
          onPress={onTick}
        >
          <View style={[styles.box, done && styles.boxOn, !checkable && styles.boxOff]}>
            {done && <Icon icon={Check} size={iconSize.step} color={colors.onPrimaryButton} />}
          </View>
        </Pressable>
      </View>
      {pending && <Text style={styles.pending}>en attente d’envoi</Text>}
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
  band: { paddingHorizontal: spacing[4], paddingTop: spacing[3] },
  failed: { padding: spacing[4], gap: spacing[3] },
  readFailed: { gap: spacing[2] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  fieldNotice: { color: colors.warning, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  meta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  status: { color: colors.textSecondary, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  notice: { color: colors.success, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  why: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  launch: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: radii.control,
  },
  launchOff: { opacity: 0.4 },
  launchText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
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
  pending: {
    alignSelf: 'flex-end',
    color: colors.warning,
    fontFamily: fontFamily.medium,
    fontSize: 11,
  },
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
