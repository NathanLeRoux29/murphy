import {
  MAX_TRAINING_NOTE_LENGTH,
  type TrainingForm,
  type TrainingPain,
  type TrainingSessionDetail,
} from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { failureMessage, failureOf } from '../api/errors';
import { scheduleTrainingNextMorning, sendTrainingFeedback } from '../reminders/app';
import { openTrainingTurn } from '../state/trainingTurn';
import { isOffline, keptWeek, readTraining } from '../training/offline';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  spacing,
  trainingColors,
} from '../theme';
import { announcePolitely } from './announcePolitely';
import { BackButton } from './BackButton';
import { Icon } from './Icon';
import { SquarePen } from './icons';
import { OfflineBand, useOffline, useOwnOfflineBand, useRereadOnReconnect } from './OfflineBand';
import { RetryButton, trainingStyles } from './TrainingParts';
import { useKeyboardShown } from './useKeyboardShown';

/** The highest pain during the effort that stays acceptable. */
const PAIN_LIMIT = 5;

const DIFFICULTIES = Array.from({ length: 10 }, (_, index) => index + 1);
const PAIN_VALUES = Array.from({ length: 11 }, (_, index) => index);

const FORMS: readonly { value: TrainingForm; label: string }[] = [
  { value: 'tired', label: 'Fatigué' },
  { value: 'normal', label: 'Normale' },
  { value: 'fresh', label: 'En forme' },
];

const MISSING_DIFFICULTY = 'Choisis la difficulté de la séance.';

/** What the screen reads: the session, and the pains to ask about. */
interface FeelingRead {
  session: TrainingSessionDetail;
  /** The pains followed, and those already noted during this session. */
  pains: TrainingPain[];
}

/** The pains to ask about: those followed, and those already noted during the session. */
function feelingOf(session: TrainingSessionDetail, pains: readonly TrainingPain[]): FeelingRead {
  const noted = new Set(session.painsDuring.map((pain) => pain.painId));
  return {
    session,
    pains: pains.filter((pain) => pain.status === 'active' || noted.has(pain.id)),
  };
}

/**
 * Reads the session and the pains; out of reach (#463), from the copy of the week, `null` when it
 * does not hold the session.
 */
async function readFeeling(id: string): Promise<FeelingRead | null> {
  try {
    const [session, pains] = await Promise.all([
      readTraining((api) => api.getSession(id)),
      readTraining((api) => api.getPains()),
    ]);
    return feelingOf(session, pains);
  } catch (error) {
    if (!isOffline(error)) throw error;
    const kept = await keptWeek();
    const session = kept?.active.sessions.find((one) => one.id === id);
    if (kept === null || session === undefined) return null;
    return feelingOf(session, kept.pains ?? []);
  }
}

/** Said in place of a session out of reach that the copy of the week does not hold (#463). */
const NOT_KEPT = 'Cette séance n’est pas sur le téléphone. Elle s’ouvrira avec le réseau.';

/** Said when the feeling waits in the queue, before going back to the session (#463). */
const KEPT_FOR_LATER = 'Ressenti gardé : il partira avec le réseau.';

function backToSession(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/training');
}

/**
 * « C’était comment ? » (#334, mockup of the training, section 4): the difficulty of the session
 * from 1 to 10, the form before it, the pain during it for each pain followed (orange beyond
 * 5/10), and a word. « Enregistrer » sends the feeling, then opens the conversation of the week
 * where Murphy reacts (the turn launched by the app, #333). A feeling already given comes back.
 * Refused, it is said, and the screen stays. Out of reach (#463), the session and the pains come
 * from the copy of the week, and the feeling waits in the offline queue with the moment it was
 * given: the screen goes back to the session, done on the phone; the note of the next morning and
 * Murphy's turn follow once the server takes it (`reminders/app.ts`).
 */
export function TrainingFeeling({ sessionId }: { sessionId: string | undefined }) {
  const insets = useSafeAreaInsets();
  const [data, setData] = useState<FeelingRead | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  // Out of reach and not in the copy of the week (#463).
  const [notKept, setNotKept] = useState(false);
  const offline = useOffline();
  useOwnOfflineBand();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const read = useCallback(async (): Promise<void> => {
    if (sessionId === undefined) return;
    try {
      const value = await readFeeling(sessionId);
      if (!alive.current) return;
      setNotKept(value === null);
      if (value !== null) setData(value);
      setReadError(null);
    } catch (error) {
      if (alive.current) setReadError(failureMessage(failureOf(error)));
    }
  }, [sessionId]);

  // Read once, on the first focus: what is being answered is never thrown away by a read again.
  const readOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (readOnce.current) return;
      readOnce.current = true;
      void read();
    }, [read]),
  );
  // Back with the network, a session that could not be read is read; what is answered stays.
  const readAgain = useCallback(() => {
    if (data === null) void read();
  }, [data, read]);
  useRereadOnReconnect(readAgain);

  return (
    // The keyboard opened, the screen ends at its top edge: the word typed stays in sight (#408).
    <KeyboardAvoidingView testID="feeling-screen" behavior="padding" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton label="Retour" onPress={backToSession} />
        <Text accessibilityRole="header" style={styles.title}>
          C’était comment ?
        </Text>
      </View>
      {offline && (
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
                void read();
              }}
            />
          )}
        </View>
      )}
      {data !== null && <FeelingForm read={data} bottomInset={insets.bottom} />}
    </KeyboardAvoidingView>
  );
}

/** The answers, once the session and the pains are read. */
function FeelingForm({ read, bottomInset }: { read: FeelingRead; bottomInset: number }) {
  const { session, pains } = read;
  const [difficulty, setDifficulty] = useState<number | null>(session.feedback?.difficulty ?? null);
  const [form, setForm] = useState<TrainingForm>(session.feedback?.form ?? 'normal');
  const [painValues, setPainValues] = useState<Record<string, number>>(() =>
    Object.fromEntries(session.painsDuring.map((pain) => [pain.painId, pain.value])),
  );
  const [note, setNote] = useState(session.feedback?.note ?? '');
  const [missing, setMissing] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // A feeling on its way: a second touch sends nothing.
  const savingNow = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const keyboardShown = useKeyboardShown();
  /** The form that scrolls, brought back to the word typed when the keyboard covers it. */
  const scroller = useRef<ScrollViewInstance>(null);
  /** Where the word stands in the scrolled content, and whether it is being typed. */
  const noteTop = useRef<number | null>(null);
  const noteFocused = useRef(false);

  /** Scrolls the word typed to the top of the scrolled zone, a little room above it. */
  function scrollToNote() {
    if (!keyboardShown || !noteFocused.current || noteTop.current === null) return;
    scroller.current?.scrollTo({ y: Math.max(0, noteTop.current - spacing[4]), animated: true });
  }

  // The keyboard opens over the form: the word typed comes back in sight.
  useEffect(scrollToNote, [keyboardShown]);

  function say(text: string): void {
    setFailure(text);
    announcePolitely(text);
  }

  async function save(): Promise<void> {
    if (savingNow.current) return;
    if (difficulty === null) {
      setMissing(true);
      setFailure(null);
      announcePolitely(MISSING_DIFFICULTY);
      return;
    }
    setMissing(false);
    setFailure(null);
    savingNow.current = true;
    setSaving(true);
    try {
      const word = note.trim();
      const sent = await sendTrainingFeedback({
        kind: 'training-feedback',
        sessionId: session.id,
        difficulty,
        form,
        note: word === '' ? null : word,
        pains: pains.flatMap((pain) => {
          const value = painValues[pain.id];
          return value === undefined ? [] : [{ painId: pain.id, value }];
        }),
        zones: Object.fromEntries(
          pains.flatMap((pain) =>
            painValues[pain.id] === undefined ? [] : [[pain.id, pain.zone] as const],
          ),
        ),
        at: new Date().toISOString(),
      });
      if (sent.outcome === 'refused') {
        if (alive.current) say(`Ressenti non enregistré : ${sent.message}`);
        return;
      }
      if (sent.outcome === 'queued') {
        // Gardé dans la file (#463) : la séance, faite sur le téléphone, le dit sous le bandeau.
        announcePolitely(KEPT_FOR_LATER);
        if (alive.current) backToSession();
        return;
      }
      // Seulement après la réponse 200 : le serveur refuse la réponse du lendemain d'une séance
      // pas faite ou d'une douleur pas notée (#335).
      await scheduleTrainingNextMorning(sent.session, pains);
      // In the place of this screen: going back leads to the session, not to a feeling sent again.
      const opened = await openTrainingTurn(
        { reason: 'session-done', sessionId: session.id },
        { replace: true },
      );
      if (!opened.ok && alive.current) {
        say(`Ressenti enregistré, mais Murphy n’a pas pu être lancé : ${opened.message}`);
      }
    } finally {
      savingNow.current = false;
      if (alive.current) setSaving(false);
    }
  }

  return (
    <ScrollView
      ref={scroller}
      testID="feeling-content"
      // Shrunk above the keyboard, the zone brings the word typed back in sight.
      onLayout={() => {
        scrollToNote();
      }}
      style={styles.body}
      // The keyboard already covers the gesture bar: its margin would leave a gap above it.
      contentContainerStyle={[
        styles.content,
        { paddingBottom: (keyboardShown ? 0 : bottomInset) + spacing[4] },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.label}>Difficulté de la séance</Text>
      <Scale
        group="Difficulté de la séance"
        values={DIFFICULTIES}
        selected={difficulty}
        tone="accent"
        name={(value) => `Difficulté ${String(value)} sur 10`}
        low="très facile"
        high="maximale"
        onSelect={(value) => {
          setDifficulty(value);
          setMissing(false);
        }}
      />
      {missing && (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {MISSING_DIFFICULTY}
        </Text>
      )}
      <Text style={styles.label}>Ta forme avant de commencer</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Ta forme" style={styles.segments}>
        {FORMS.map((one) => {
          const on = form === one.value;
          return (
            <Pressable
              key={one.value}
              accessibilityRole="radio"
              accessibilityLabel={one.label}
              accessibilityState={{ checked: on }}
              style={[styles.segment, on && styles.segmentOn]}
              onPress={() => {
                setForm(one.value);
              }}
            >
              <Text style={[styles.segmentText, on && styles.segmentTextOn]}>{one.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {pains.map((pain) => {
        const value = painValues[pain.id] ?? null;
        return (
          <View key={pain.id} style={styles.pain}>
            <Text style={styles.label}>{`${pain.zone}, pendant la séance`}</Text>
            <Scale
              group={`${pain.zone}, pendant la séance`}
              values={PAIN_VALUES}
              selected={value}
              tone="pain"
              name={(n) => `${pain.zone} : ${String(n)} sur 10`}
              low="aucune douleur"
              high="forte"
              onSelect={(n) => {
                setPainValues((known) => ({ ...known, [pain.id]: n }));
              }}
            />
            {value !== null && value > PAIN_LIMIT && (
              <Text accessibilityLiveRegion="polite" style={styles.painWarning}>
                Au-delà de 5/10 pendant l’effort : Murphy en tiendra compte pour la suite.
              </Text>
            )}
          </View>
        );
      })}
      <View
        testID="feeling-note-row"
        style={styles.noteRow}
        onLayout={(event) => {
          noteTop.current = event.nativeEvent.layout.y;
        }}
      >
        <Icon icon={SquarePen} size={iconSize.menu} color={colors.accent} />
        <TextInput
          accessibilityLabel="Autre chose à dire ? (facultatif)"
          placeholder="Autre chose à dire ? (facultatif)"
          placeholderTextColor={colors.textSecondary}
          value={note}
          maxLength={MAX_TRAINING_NOTE_LENGTH}
          multiline
          style={styles.noteInput}
          onChangeText={setNote}
          onFocus={() => {
            noteFocused.current = true;
            // The keyboard already open (back to the word): it comes in sight too.
            scrollToNote();
          }}
          onBlur={() => {
            noteFocused.current = false;
          }}
        />
      </View>
      {failure !== null && (
        <Text testID="feeling-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
          {failure}
        </Text>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Enregistrer"
        accessibilityState={{ disabled: saving, busy: saving }}
        disabled={saving}
        style={[styles.big, saving && styles.bigBusy]}
        onPress={() => {
          void save();
        }}
      >
        <Text style={styles.bigText}>{saving ? 'Enregistrement…' : 'Enregistrer'}</Text>
      </Pressable>
    </ScrollView>
  );
}

/** A row of numbers to pick one from, with what its two ends mean. */
function Scale({
  group,
  values,
  selected,
  tone,
  name,
  low,
  high,
  onSelect,
}: {
  group: string;
  values: readonly number[];
  selected: number | null;
  /** The accent for the difficulty, the orange of the pains for a pain. */
  tone: 'accent' | 'pain';
  name: (value: number) => string;
  low: string;
  high: string;
  onSelect: (value: number) => void;
}) {
  const on = tone === 'accent' ? styles.stepOn : styles.stepPain;
  const onText = tone === 'accent' ? styles.stepTextOn : styles.stepTextPain;
  return (
    <View>
      <View accessibilityRole="radiogroup" accessibilityLabel={group} style={styles.scale}>
        {values.map((value) => {
          const chosen = value === selected;
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={name(value)}
              accessibilityState={{ checked: chosen }}
              style={[styles.step, chosen && on]}
              onPress={() => {
                onSelect(value);
              }}
            >
              <Text style={[styles.stepText, chosen && onText]}>{String(value)}</Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.ends}>
        <Text style={styles.end}>{low}</Text>
        <Text style={styles.end}>{high}</Text>
      </View>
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
    paddingRight: spacing[3],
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
  hint: { ...trainingStyles.hint, padding: spacing[4] },
  band: { paddingHorizontal: spacing[4], paddingTop: spacing[3] },
  failed: { padding: spacing[4], gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  label: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  scale: { flexDirection: 'row', gap: 4 },
  step: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  stepOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  stepPain: {
    backgroundColor: trainingColors.painOrangeBackground,
    borderColor: trainingColors.painOrange,
  },
  stepText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  stepTextOn: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold },
  stepTextPain: { color: trainingColors.painOrange, fontFamily: fontFamily.bold },
  ends: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing[1] },
  end: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 12 },
  segments: { flexDirection: 'row', gap: spacing[2] },
  segment: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  segmentOn: { backgroundColor: colors.accentDim, borderColor: colors.accent },
  segmentText: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  segmentTextOn: { color: colors.textStrong, fontFamily: fontFamily.bold },
  pain: { gap: spacing[2] },
  painWarning: {
    color: trainingColors.painOrange,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  noteRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
  },
  noteInput: {
    flex: 1,
    minHeight: MIN_TOUCH,
    color: colors.textStrong,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  big: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
    backgroundColor: colors.accent,
  },
  bigBusy: { opacity: 0.6 },
  bigText: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: fontSize.body },
});
