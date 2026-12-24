import type { CreateReminderRequest, Reminder, Timer, UpdateReminderRequest } from '@murphy/shared';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { remindersApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { BackButton } from '../components/BackButton';
import { Chevron } from '../components/Chevron';
import { Icon } from '../components/Icon';
import { Plus, Repeat } from '../components/icons';
import { ReminderPanel } from '../components/ReminderPanel';
import { RefreshFailed } from '../components/RefreshFailed';
import { useFocusLoad } from '../components/useFocusLoad';
import type { SendOutcome } from '../components/useSender';
import {
  countdown,
  phoneTimeZone,
  QUEUED_TIMER_STOP,
  reminderDayLabel,
  reminderRepeatLabel,
  reminderSections,
  reminderTime,
  runningTimers,
} from '../format/reminders';
import { askRemindersPermission, stopTimer, syncAppReminders } from '../reminders/app';
import { useRemindersPermission } from '../reminders/state';
import { onRemindersChanged } from '../state/remindersRefresh';
import {
  clockTime,
  exactAlarmAskButton,
  exactAlarmAskNote,
  exactAlarmRefusedNote,
} from '../reminders/texts';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';

/** What the page shows, read together from the server. */
interface Page {
  active: Reminder[];
  past: Reminder[];
  timers: Timer[];
  /** When the answer came: the sections are cut at that moment. */
  at: number;
}

/** The page's read: the active reminders, the past ones and the timers. */
async function readPage(): Promise<Page> {
  const [active, past, timers] = await Promise.all([
    remindersApi.listReminders(),
    remindersApi.listPastReminders(),
    remindersApi.listTimers(),
  ]);
  return { active, past, timers, at: Date.now() };
}

const EMPTY =
  'Aucun rappel à venir. Crée-en un avec +, ou demande à Murphy : « Rappelle-moi d’appeler le garage demain à 18 h ».';

/**
 * The Rappels screen (#282, section 4 of the validated mockup): from top to bottom, the running
 * timers with their countdown and « Arrêter », the reminders to come by date with their
 * repetition, then the ones gone by or done, folded. « + » creates a reminder; a touch on one
 * changes it or cancels it. Each change is followed by a new read and by the synchronisation of
 * the notifications. When the notifications are blocked, the page says so and leads to the
 * settings, or asks again when the system still can.
 */
export default function RemindersScreen() {
  const insets = useSafeAreaInsets();
  const permission = useRemindersPermission((store) => store.state);
  const canAskAgain = useRemindersPermission((store) => store.canAskAgain);
  const exactAlarm = useRemindersPermission((store) => store.exactAlarm);
  const { load, retry, reread } = useFocusLoad(readPage);
  const [tick, setTick] = useState(() => Date.now());
  const [panel, setPanel] = useState<{ reminder: Reminder | null; openedAt: number } | null>(null);
  const [pastOpen, setPastOpen] = useState(false);
  // Les minuteurs arrêtés ici quittent la page tout de suite, même hors ligne.
  const [stopped, setStopped] = useState<ReadonlySet<string>>(() => new Set());
  // The timer the notice speaks of: a successful read that no longer shows it running takes it away.
  const [notice, setNotice] = useState<{ text: string; timerId: string } | null>(null);

  const ready = load.stage === 'ready' ? load.value : null;
  // L'horloge de la page : celle de la dernière lecture, avancée chaque minute.
  const now = Math.max(tick, ready?.at ?? 0);
  const timers =
    ready === null ? [] : runningTimers(ready.timers, now).filter((one) => !stopped.has(one.id));
  const nextTimerEnd = timers.reduce<number | null>((soonest, one) => {
    const end = Date.parse(one.endsAt);
    return soonest === null || end < soonest ? end : soonest;
  }, null);

  // L'horloge de la page avance chaque minute : un rappel dont l'heure passe pendant la
  // consultation quitte « À venir ». Le compte à rebours d'un minuteur avance dans sa seule ligne
  // (`TimerRow`), chaque seconde, sans redessiner la page (#520).
  useEffect(() => {
    const interval = setInterval(() => {
      setTick(Date.now());
    }, 60_000);
    return () => {
      clearInterval(interval);
    };
  }, []);

  // Le premier minuteur qui sonne quitte la page à son heure : l'horloge de la page y avance.
  useEffect(() => {
    if (nextTimerEnd === null) return undefined;
    const timeout = setTimeout(
      () => {
        setTick(Date.now());
      },
      Math.max(0, nextTimerEnd - Date.now()),
    );
    return () => {
      clearTimeout(timeout);
    };
  }, [nextTimerEnd]);

  // Le message d'un arrêt en attente reste tant que la page lue montre ce minuteur en marche
  // (#520) : une relecture réussie sans lui dit que l'arrêt est arrivé. Une relecture échouée
  // garde la page lue, et le message.
  const shownNotice =
    notice !== null &&
    ready !== null &&
    runningTimers(ready.timers, now).some((one) => one.id === notice.timerId)
      ? notice.text
      : null;

  // Une réponse de Murphy a touché aux rappels pendant que la page reste ouverte (#283).
  useEffect(() => onRemindersChanged(reread), [reread]);

  const sections = ready === null ? null : reminderSections(ready.active, ready.past, now);

  /** A change sent from the panel: on success, the panel closes, the page and the phone follow. */
  async function change(
    send: () => Promise<Reminder>,
    said: (one: Reminder) => string,
  ): Promise<SendOutcome> {
    let done: Reminder;
    try {
      done = await send();
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    setPanel(null);
    AccessibilityInfo.announceForAccessibility(said(done));
    reread();
    void syncAppReminders();
    return { ok: true };
  }

  async function stop(timer: Timer): Promise<void> {
    setStopped((current) => new Set(current).add(timer.id));
    const outcome = await stopTimer(timer.id);
    if (outcome === 'queued') {
      setNotice({ text: QUEUED_TIMER_STOP, timerId: timer.id });
    } else {
      reread();
    }
  }

  return (
    <View testID="reminders-screen" style={styles.screen}>
      <View
        testID="reminders-header"
        style={[styles.header, { paddingTop: insets.top + spacing[2] }]}
      >
        <BackButton
          label="Retour"
          onPress={() => {
            // Ouverte par une notification, la page peut être la seule de la pile.
            if (router.canGoBack()) router.back();
            else router.replace('/');
          }}
        />
        <Text
          testID="reminders-title"
          accessibilityRole="header"
          numberOfLines={1}
          style={styles.title}
        >
          Rappels
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Nouveau rappel"
          style={styles.headerButton}
          onPress={() => {
            setPanel({ reminder: null, openedAt: Date.now() });
          }}
        >
          <Icon icon={Plus} size={iconSize.header} color={colors.textStrong} />
        </Pressable>
      </View>
      <ScrollView
        style={styles.body}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
      >
        {permission === 'denied' && (
          <View style={styles.blocked}>
            <Text style={styles.blockedTitle}>Les notifications sont bloquées</Text>
            <Text style={styles.blockedText}>
              Tes rappels sont enregistrés, mais le téléphone ne pourra pas sonner.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (canAskAgain) void askRemindersPermission();
                else void Linking.openSettings();
              }}
              style={styles.outlineButton}
            >
              <Text style={styles.outlineButtonText}>
                {canAskAgain ? 'Redemander' : 'Ouvrir les paramètres'}
              </Text>
            </Pressable>
          </View>
        )}
        {permission === 'granted' && exactAlarm === 'askable' && (
          <View>
            <Text style={styles.note}>{exactAlarmAskNote}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                void askRemindersPermission();
              }}
              style={styles.outlineButton}
            >
              <Text style={styles.outlineButtonText}>{exactAlarmAskButton}</Text>
            </Pressable>
          </View>
        )}
        {exactAlarm === 'refused' && <Text style={styles.note}>{exactAlarmRefusedNote}</Text>}
        {shownNotice !== null && (
          <Text accessibilityLiveRegion="polite" style={styles.note}>
            {shownNotice}
          </Text>
        )}
        {load.stage === 'ready' && load.refreshFailed === true && <RefreshFailed onRetry={retry} />}
        {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <>
            <Text
              testID="reminders-failed"
              accessibilityLiveRegion="polite"
              style={styles.errorText}
            >
              {load.message}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Réessayer"
              style={styles.outlineButton}
              onPress={retry}
            >
              <Text style={styles.retryText}>Réessayer</Text>
            </Pressable>
          </>
        )}
        {sections !== null && (
          <View testID="reminders-content" style={styles.sections}>
            {timers.map((timer) => (
              <TimerRow
                key={timer.id}
                timer={timer}
                now={now}
                onStop={() => {
                  void stop(timer);
                }}
              />
            ))}
            {sections.upcoming.length === 0 && timers.length === 0 && (
              <Text style={styles.empty}>{EMPTY}</Text>
            )}
            {sections.upcoming.length > 0 && (
              <>
                <Text style={styles.sub}>À venir</Text>
                <View testID="reminders-upcoming" style={styles.card}>
                  {sections.upcoming.map((one) => (
                    <ReminderRow
                      key={one.id}
                      reminder={one}
                      now={now}
                      onPress={() => {
                        setPanel({ reminder: one, openedAt: Date.now() });
                      }}
                    />
                  ))}
                </View>
              </>
            )}
            {sections.past.length > 0 && (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Passés et faits (${String(sections.past.length)})`}
                  accessibilityState={{ expanded: pastOpen }}
                  style={styles.fold}
                  onPress={() => {
                    setPastOpen((open) => !open);
                  }}
                >
                  <Text style={styles.foldText}>
                    {`Passés et faits (${String(sections.past.length)})`}
                  </Text>
                  <Chevron expanded={pastOpen} testID="reminders-past-chevron" />
                </Pressable>
                {pastOpen && (
                  <View testID="reminders-past" style={styles.card}>
                    {sections.past.map((one) => (
                      <ReminderRow
                        key={one.id}
                        reminder={one}
                        now={now}
                        dim
                        onPress={
                          one.status === 'active'
                            ? () => {
                                setPanel({ reminder: one, openedAt: Date.now() });
                              }
                            : undefined
                        }
                      />
                    ))}
                  </View>
                )}
              </>
            )}
          </View>
        )}
      </ScrollView>
      {panel !== null && (
        <ReminderPanel
          reminder={panel.reminder}
          now={panel.openedAt}
          timeZone={phoneTimeZone()}
          create={(request: CreateReminderRequest) =>
            change(
              () => remindersApi.createReminder(request),
              (one) => `Rappel créé : ${one.text}`,
            )
          }
          update={(id: string, delta: UpdateReminderRequest) =>
            change(
              () => remindersApi.updateReminder(id, delta),
              (one) => `Rappel modifié : ${one.text}`,
            )
          }
          cancel={(id: string) =>
            change(
              () => remindersApi.cancelReminder(id),
              (one) => `Rappel annulé : ${one.text}`,
            )
          }
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
    </View>
  );
}

/**
 * A running timer: its countdown, its label, and « Arrêter ». The countdown moves each second,
 * so it is never read out: the row says, once, when the timer rings.
 */
function TimerRow({ timer, now, onStop }: { timer: Timer; now: number; onStop: () => void }) {
  const endsAt = Date.parse(timer.endsAt);
  // Son horloge à elle, à la seconde : seule la ligne se redessine (#520).
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => {
      setTick(Date.now());
    }, 1_000);
    return () => {
      clearInterval(interval);
    };
  }, []);
  const shownAt = Math.max(tick, now);
  const name = timer.label === null ? 'Minuteur' : `Minuteur ${timer.label}`;
  return (
    <View style={styles.timer}>
      <View
        testID="timer-row"
        accessible
        accessibilityLabel={`${name}, sonne à ${clockTime(endsAt, phoneTimeZone())}`}
        style={styles.timerInfo}
      >
        <Text testID="timer-countdown" style={styles.countdown}>
          {countdown(endsAt - shownAt)}
        </Text>
        <Text numberOfLines={1} style={styles.timerLabel}>
          {timer.label ?? 'Minuteur'}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          timer.label === null ? 'Arrêter le minuteur' : `Arrêter le minuteur ${timer.label}`
        }
        style={styles.pill}
        onPress={onStop}
      >
        <Text style={styles.pillText}>Arrêter</Text>
      </Pressable>
    </View>
  );
}

/**
 * A reminder's row, as the mockup draws it: the hour and the day on the left, the text and the
 * repetition on the right. A touch opens its panel; a done one has none.
 */
function ReminderRow({
  reminder,
  now,
  dim = false,
  onPress,
}: {
  reminder: Reminder;
  now: number;
  dim?: boolean;
  onPress?: (() => void) | undefined;
}) {
  const time = reminderTime(reminder);
  const day = reminderDayLabel(Date.parse(reminder.dueAt), reminder.timeZone, now);
  const repeat = reminderRepeatLabel(reminder.repeat);
  const done = reminder.status === 'done';
  const label = [`${reminder.text}, ${day} à ${time}`, repeat, done ? 'fait' : null]
    .filter((part) => part !== null)
    .join(', ');
  const content = (
    <>
      <View style={styles.when}>
        <Text style={[styles.whenTime, dim && styles.dimText]}>{time}</Text>
        <Text style={styles.whenDay}>{day}</Text>
      </View>
      <View style={styles.what}>
        <Text testID="reminder-row-text" style={[styles.whatText, dim && styles.dimText]}>
          {reminder.text}
        </Text>
        {repeat !== null && (
          <View style={styles.repeat}>
            <Icon icon={Repeat} size={iconSize.small} color={colors.textSecondary} />
            <Text style={styles.repeatText}>{repeat}</Text>
          </View>
        )}
        {done && <Text style={styles.repeatText}>fait</Text>}
      </View>
    </>
  );
  if (onPress === undefined) {
    return (
      <View accessible accessibilityLabel={label} style={styles.row}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Modifier ou annuler le rappel"
      style={styles.row}
      onPress={onPress}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[2],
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
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  sections: { gap: spacing[3] },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  note: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  empty: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textAlign: 'center',
    paddingTop: spacing[10],
  },
  blocked: {
    borderColor: colors.dangerBorder,
    borderRadius: radii.card,
    borderWidth: 1,
    padding: spacing[4],
  },
  blockedTitle: { color: colors.danger, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  blockedText: {
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    marginTop: spacing[1],
  },
  outlineButton: {
    alignSelf: 'flex-start',
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    borderWidth: 1,
    justifyContent: 'center',
    marginTop: spacing[3],
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[4],
  },
  outlineButtonText: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  timer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    padding: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  timerInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  countdown: {
    color: colors.accent,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.title,
    fontVariant: ['tabular-nums'],
  },
  timerLabel: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.body,
  },
  pill: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  pillText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  sub: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    overflow: 'hidden',
  },
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  when: { width: 72 },
  whenTime: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
    fontVariant: ['tabular-nums'],
  },
  whenDay: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  what: { flex: 1, gap: spacing[1] },
  whatText: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  dimText: { color: colors.textSecondary },
  repeat: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  repeatText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  fold: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  foldText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
});
