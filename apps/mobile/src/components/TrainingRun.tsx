import { MAX_TRAINING_NOTE_LENGTH, type TrainingSessionDetail } from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  blockBadge,
  blockMeta,
  EMPTY_RUN_FORM,
  plannedIntervals,
  readRunForm,
  runFormPace,
  runLogSummary,
  type RunForm,
  type RunFormError,
} from '../format/trainingRun';
import {
  queuedTrainingRun,
  sendTrainingRun,
  syncAppReminders,
  takeTrainingRunDrop,
} from '../reminders/app';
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
import { Icon } from './Icon';
import { SquarePen, X } from './icons';

/** How often a run waiting in the queue is sent again while the screen is open. */
const FLUSH_MS = 30_000;

/**
 * Opens « C’était comment ? » (#334) of the session, after it: once its sets or its run are
 * noted. Once only (#357): a second touch before the screen shows opens nothing more; back on
 * this screen, it opens again.
 */
export function useOpenFeeling(sessionId: string): () => void {
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      opened.current = false;
    }, []),
  );
  return useCallback(() => {
    if (opened.current) return;
    opened.current = true;
    router.push({ pathname: '/feeling/[id]', params: { id: sessionId } });
  }, [sessionId]);
}

/** The run planned (#332, mockup of the training, section 3): its blocks, then why. */
function RunPlan({ session }: { session: TrainingSessionDetail }) {
  return (
    <>
      {session.runBlocks.length > 0 && (
        <View testID="run-blocks" style={styles.blocks}>
          {session.runBlocks.map((block, index) => (
            <View
              // The blocks have no id: their order is what they are.
              key={index}
              style={[
                styles.block,
                index > 0 && styles.blockSeparated,
                block.repetitions !== null && styles.blockHot,
              ]}
            >
              <Text style={styles.blockBadge}>{blockBadge(block)}</Text>
              <View style={styles.blockTexts}>
                <Text style={styles.blockName}>{block.label}</Text>
                <Text style={styles.blockMeta}>{blockMeta(block)}</Text>
              </View>
            </View>
          ))}
        </View>
      )}
      {session.why !== null && (
        <View style={styles.mini}>
          <Text style={styles.miniKey}>Pourquoi cette séance</Text>
          <Text style={styles.miniText}>{session.why}</Text>
        </View>
      )}
    </>
  );
}

/**
 * The run of the session's screen (#332): the run planned, then « Noter ma sortie », which opens
 * « Ma sortie » — distance, duration (the only field required), elevation, the pace computed,
 * the intervals held, a word. The run noted goes through the offline queue of #311, like the
 * sets: out of reach, it waits there, said on the screen, and is sent again now and then. Once
 * sent, « C’était comment ? » (#334) opens. A run done shows what was noted of it.
 */
export function RunSection({
  session,
  reread,
}: {
  session: TrainingSessionDetail;
  /** Reads the session again: once a queued run left the queue, it is done. */
  reread: () => Promise<void>;
}) {
  const planned = plannedIntervals(session);
  const openFeeling = useOpenFeeling(session.id);
  const [form, setForm] = useState<RunForm>(EMPTY_RUN_FORM);
  const [open, setOpen] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<RunFormError, string>>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [dropped, setDropped] = useState<string | null>(null);
  const [queued, setQueued] = useState(() => queuedTrainingRun(session.id));
  const [saving, setSaving] = useState(false);
  // A run on its way: a second touch sends nothing.
  const savingNow = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The session read again: the queue may have been replayed meanwhile.
  const [seenSession, setSeenSession] = useState(session);
  if (seenSession !== session) {
    setSeenSession(session);
    setQueued(queuedTrainingRun(session.id));
  }

  /** The run the server refused for good while the queue was replayed: said, to note again. */
  const takeDrop = useCallback((): boolean => {
    const drop = takeTrainingRunDrop(session.id);
    if (drop === null) return false;
    setDropped(`Sortie non notée : ${drop.message}`);
    setQueued(null);
    return true;
  }, [session.id]);

  useFocusEffect(
    useCallback(() => {
      takeDrop();
    }, [takeDrop]),
  );

  const waiting = queued !== null;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => {
      void syncAppReminders().then(() => {
        if (!alive.current || takeDrop()) return;
        // Sent: the session, read again, says it is done.
        if (queuedTrainingRun(session.id) === null) void reread();
      });
    }, FLUSH_MS);
    return () => {
      clearInterval(timer);
    };
  }, [waiting, session.id, takeDrop, reread]);

  async function save(): Promise<void> {
    if (savingNow.current) return;
    const read = readRunForm(form, planned);
    if ('errors' in read) {
      setErrors(read.errors);
      setFailure(null);
      const first = Object.values(read.errors)[0];
      if (first !== undefined) announcePolitely(first);
      return;
    }
    setErrors({});
    setFailure(null);
    savingNow.current = true;
    setSaving(true);
    try {
      const result = await sendTrainingRun({
        kind: 'training-run',
        sessionId: session.id,
        ...read.run,
      });
      if (!alive.current) return;
      if (result.outcome === 'refused') {
        const text = `Sortie non notée : ${result.message}`;
        setFailure(text);
        announcePolitely(text);
        return;
      }
      if (result.outcome === 'sent') {
        setOpen(false);
        openFeeling();
        return;
      }
      setDropped(null);
      setQueued(queuedTrainingRun(session.id));
      setOpen(false);
    } finally {
      savingNow.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const noted = queued ?? session.runLog;
  return (
    <>
      <RunPlan session={session} />
      {dropped !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {dropped}
        </Text>
      )}
      {noted !== null && (
        <View style={styles.mini}>
          <Text style={[styles.miniKey, queued !== null && styles.pendingKey]}>
            {queued === null ? 'Ma sortie' : 'Ma sortie · en attente d’envoi'}
          </Text>
          <Text style={styles.miniValue}>{runLogSummary(noted, planned)}</Text>
          {noted.note !== null && <Text style={styles.miniText}>{noted.note}</Text>}
        </View>
      )}
      {session.status === 'planned' && queued === null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Noter ma sortie"
          style={styles.big}
          onPress={() => {
            setOpen(true);
          }}
        >
          <Text style={styles.bigText}>Noter ma sortie</Text>
        </Pressable>
      )}
      {open && (
        <RunForm
          form={form}
          planned={planned}
          errors={errors}
          failure={failure}
          saving={saving}
          onChange={(patch) => {
            setForm((known) => ({ ...known, ...patch }));
          }}
          onSave={() => {
            void save();
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

/** « Ma sortie »: the run noted, field by field, each refusal under its field. */
function RunForm({
  form,
  planned,
  errors,
  failure,
  saving,
  onChange,
  onSave,
  onClose,
}: {
  form: RunForm;
  planned: number | null;
  errors: Partial<Record<RunFormError, string>>;
  /** The server's refusal. */
  failure: string | null;
  saving: boolean;
  onChange: (patch: Partial<RunForm>) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const pace = runFormPace(form);

  function error(key: RunFormError) {
    const text = errors[key];
    if (text === undefined) return null;
    return (
      <Text testID={`run-error-${key}`} style={styles.fieldError}>
        {text}
      </Text>
    );
  }

  function field(
    key: Exclude<keyof RunForm, 'note'>,
    name: string,
    label: string,
    unit: string,
    keyboardType: KeyboardTypeOptions,
    placeholder: string,
  ) {
    return (
      <View>
        <View style={styles.field}>
          <Text style={styles.fieldName}>{name}</Text>
          <TextInput
            accessibilityLabel={label}
            value={form[key]}
            keyboardType={keyboardType}
            placeholder={placeholder}
            placeholderTextColor={colors.textSecondary}
            maxLength={10}
            style={styles.input}
            onChangeText={(text) => {
              onChange({ [key]: text });
            }}
          />
          {unit !== '' && <Text style={styles.unit}>{unit}</Text>}
        </View>
        {error(key)}
      </View>
    );
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        testID="run-form"
        style={styles.form}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.formHeader, { paddingTop: insets.top + spacing[2] }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Fermer"
            style={styles.close}
            onPress={onClose}
          >
            <Icon icon={X} size={iconSize.header} color={colors.textStrong} />
          </Pressable>
          <Text accessibilityRole="header" style={styles.formTitle}>
            Ma sortie
          </Text>
        </View>
        <ScrollView
          contentContainerStyle={[
            styles.formContent,
            { paddingBottom: insets.bottom + spacing[4] },
          ]}
          keyboardShouldPersistTaps="handled"
        >
          {field('distance', 'Distance', 'Distance, en km', 'km', 'decimal-pad', '7,4')}
          {field(
            'duration',
            'Durée',
            'Durée, en minutes, mm:ss ou h:mm:ss',
            '',
            'numbers-and-punctuation',
            '46:20',
          )}
          {field('elevation', 'Dénivelé positif', 'Dénivelé positif, en m', 'm', 'number-pad', '0')}
          <View>
            <View style={[styles.field, styles.fieldComputed]}>
              <Text style={styles.fieldName}>Allure moyenne</Text>
              <Text testID="run-pace" style={styles.pace}>
                {pace === null ? '—' : `${pace} · calculée`}
              </Text>
            </View>
            {error('pace')}
          </View>
          {planned !== null &&
            field(
              'intervals',
              'Fractions tenues',
              `Fractions tenues, sur ${String(planned)}`,
              `sur ${String(planned)}`,
              'number-pad',
              String(planned),
            )}
          <View style={styles.noteRow}>
            <Icon icon={SquarePen} size={iconSize.menu} color={colors.accent} />
            <TextInput
              accessibilityLabel="Un mot sur la sortie (facultatif)"
              placeholder="Un mot sur la sortie (facultatif)"
              placeholderTextColor={colors.textSecondary}
              value={form.note}
              maxLength={MAX_TRAINING_NOTE_LENGTH}
              style={styles.noteInput}
              onChangeText={(note) => {
                onChange({ note });
              }}
            />
          </View>
          {failure !== null && (
            <Text accessibilityLiveRegion="polite" style={styles.errorText}>
              {failure}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enregistrer ma sortie"
            accessibilityState={{ disabled: saving, busy: saving }}
            disabled={saving}
            style={[styles.big, saving && styles.bigBusy]}
            onPress={onSave}
          >
            <Text style={styles.bigText}>
              {saving ? 'Enregistrement…' : 'Enregistrer ma sortie'}
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  blocks: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    overflow: 'hidden',
  },
  block: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
  blockSeparated: { borderTopWidth: 1, borderTopColor: colors.border },
  blockHot: { backgroundColor: trainingColors.todayRow },
  blockBadge: {
    minWidth: 56,
    color: colors.accent,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.body,
  },
  blockTexts: { flex: 1, gap: 2 },
  blockName: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  blockMeta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  mini: {
    gap: 2,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
  },
  miniKey: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  pendingKey: { color: colors.warning },
  miniValue: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  miniText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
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
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  form: { flex: 1, backgroundColor: colors.background },
  formHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[3],
    paddingBottom: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  close: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  formTitle: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  formContent: { padding: spacing[4], gap: spacing[3] },
  field: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  fieldComputed: { borderStyle: 'dashed' },
  fieldName: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
  },
  input: {
    minWidth: 72,
    minHeight: MIN_TOUCH,
    textAlign: 'right',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  unit: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  pace: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  fieldError: {
    marginTop: spacing[1],
    color: colors.danger,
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
});
