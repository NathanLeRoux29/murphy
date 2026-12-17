import type { ReminderToolResult, TimerToolResult } from '@murphy/shared';
import { router } from 'expo-router';
import { memo, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { remindersApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import {
  msUntilNextDay,
  QUEUED_TIMER_STOP,
  reminderCardStatusLabel,
  reminderCardWhen,
  reminderRepeatLabel,
  timerCardValue,
} from '../format/reminders';
import { stopTimer, syncAppReminders } from '../reminders/app';
import {
  reminderCardsStore,
  reminderCardStatus,
  timerCardStatus,
  type ReminderCardsStore,
} from '../state/reminderCards';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { Repeat } from './icons';

/** A card of an action of Murphy on the reminders or the timers, in the order of the tools. */
export type ReminderCardItem = { reminder: ReminderToolResult } | { timer: TimerToolResult };

/**
 * How a button of a card ended: a word for the owner when there is one. Done, the card shows the
 * reminder cancelled or the timer stopped — or the reminder `gone`, when the server no longer
 * knows it.
 */
type ReminderCardOutcome =
  { ok: true; notice?: string; gone?: true } | { ok: false; message: string };

/** What the buttons of the cards do; the tests give their own. */
export interface ReminderCardActions {
  cancelReminder: (id: string) => Promise<ReminderCardOutcome>;
  stopTimer: (id: string) => Promise<ReminderCardOutcome>;
  openReminders: () => void;
}

/** A reminder closed meanwhile: the read that follows tells the card whether done or cancelled. */
const NO_LONGER_ACTIVE = 'Ce rappel n’était plus actif.';

/**
 * The app's buttons. « Annuler » goes to the server, like on the Rappels page; « Arrêter » takes
 * the path of the page (#282): the offline queue, and the ring taken off the phone at once. Each
 * is followed by the synchronisation of the notifications, and the cards read where they stand.
 */
export const appReminderCardActions: ReminderCardActions = {
  async cancelReminder(id) {
    try {
      await remindersApi.cancelReminder(id);
    } catch (error) {
      const failure = failureOf(error);
      if (failure.kind === 'server' && failure.status === 404) return { ok: true, gone: true };
      if (failure.kind === 'server' && failure.status === 409) {
        reminderCardsStore.getState().refresh();
        return { ok: false, message: NO_LONGER_ACTIVE };
      }
      return { ok: false, message: failureMessage(failure) };
    }
    void syncAppReminders();
    return { ok: true };
  },
  async stopTimer(id) {
    let outcome: 'sent' | 'queued';
    try {
      outcome = await stopTimer(id);
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    return outcome === 'queued' ? { ok: true, notice: QUEUED_TIMER_STOP } : { ok: true };
  },
  openReminders() {
    router.push('/reminders');
  },
};

export interface ReminderCardsProps {
  cards: readonly ReminderCardItem[];
  /** The app's by default. */
  actions?: ReminderCardActions;
  /** The app's by default. */
  store?: ReminderCardsStore;
}

/** The id a card follows. */
function idOf(card: ReminderCardItem): string {
  return 'reminder' in card ? card.reminder.reminder.id : card.timer.timer.id;
}

/**
 * The small cards of the reminders and the timers Murphy acted on (maquette de l'étape 6, section
 * 6), under his reply: a reminder created, with its date and hour, its repetition, « Annuler »
 * and « Voir les rappels »; a timer, its name and its countdown, with « Arrêter ». A reminder
 * cancelled or a timer stopped elsewhere since says so, without its button. They take the place
 * of the tool bubbles they come with, like the cards of the lists.
 */
export const ReminderCards = memo(function ReminderCards({
  cards,
  actions = appReminderCardActions,
  store = reminderCardsStore,
}: ReminderCardsProps) {
  const ids = cards.map(idOf).join(' ');
  useEffect(() => store.getState().watch(ids.split(' ')), [store, ids]);
  if (cards.length === 0) return null;
  return (
    <View testID="reminder-cards">
      {cards.map((card, index) => {
        // Les cartes ne s'ajoutent qu'à la fin : leur place est leur clé.
        const testID = `reminder-card-${String(index + 1)}`;
        return 'reminder' in card ? (
          <ReminderCard
            key={index}
            testID={testID}
            card={card.reminder}
            actions={actions}
            store={store}
          />
        ) : (
          <TimerCard
            key={index}
            testID={testID}
            card={card.timer}
            actions={actions}
            store={store}
          />
        );
      })}
    </View>
  );
});

interface CardProps<T> {
  testID: string;
  card: T;
  actions: ReminderCardActions;
  store: ReminderCardsStore;
}

/** A button of a card: busy while its action is on its way, so one more press sends nothing. */
function useCardButton(): {
  busy: boolean;
  message: string | null;
  run: (
    action: () => Promise<ReminderCardOutcome>,
    done: (outcome: Extract<ReminderCardOutcome, { ok: true }>) => void,
  ) => void;
} {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return {
    busy,
    message,
    run(action, done) {
      if (busy) return;
      setBusy(true);
      setMessage(null);
      void action().then((outcome) => {
        setBusy(false);
        setMessage(outcome.ok ? (outcome.notice ?? null) : outcome.message);
        if (outcome.ok) done(outcome);
      });
    },
  };
}

function ReminderCard({ testID, card, actions, store }: CardProps<ReminderToolResult>) {
  const { reminder } = card;
  const status = store((state) => reminderCardStatus(state, reminder.id));
  const button = useCardButton();
  // Le jour se dit par rapport au moment où la carte se montre, relu à chaque minuit : une
  // discussion restée ouverte d'un jour à l'autre ne garde pas « demain » pour aujourd'hui (#342).
  const [shownAt, setShownAt] = useState(() => Date.now());
  useEffect(() => {
    const timeout = setTimeout(
      () => {
        setShownAt(Date.now());
      },
      msUntilNextDay(shownAt, reminder.timeZone),
    );
    return () => {
      clearTimeout(timeout);
    };
  }, [shownAt, reminder.timeZone]);
  const repeat = reminderRepeatLabel(reminder.repeat);
  const created = card.action === 'created';
  const statusLabel = created ? reminderCardStatusLabel(status) : null;
  return (
    <View testID={testID} style={styles.card}>
      <Text style={styles.key}>{created ? 'Rappel' : 'Rappel annulé'}</Text>
      <Text style={styles.value}>{reminder.text}</Text>
      <View style={styles.when}>
        <Text style={styles.muted}>{reminderCardWhen(reminder, shownAt)}</Text>
        {repeat !== null && (
          <>
            <Text style={styles.muted}> · </Text>
            <Icon icon={Repeat} size={iconSize.small} color={colors.textSecondary} />
            <Text style={styles.muted}>{repeat}</Text>
          </>
        )}
      </View>
      {statusLabel !== null && (
        // Il change après une relecture : le lecteur d'écran l'annonce.
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {statusLabel}
        </Text>
      )}
      {button.message !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {button.message}
        </Text>
      )}
      <View style={styles.buttons}>
        {created && status === 'active' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Annuler le rappel ${reminder.text}`}
            accessibilityState={{ busy: button.busy }}
            style={styles.pill}
            onPress={() => {
              button.run(
                () => actions.cancelReminder(reminder.id),
                ({ gone }) => {
                  store
                    .getState()
                    .mark({ reminder: reminder.id, status: gone === true ? 'gone' : 'cancelled' });
                },
              );
            }}
          >
            <Text style={styles.pillText}>Annuler</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Voir les rappels"
          style={styles.pill}
          onPress={actions.openReminders}
        >
          <Text style={styles.pillText}>Voir les rappels</Text>
        </Pressable>
      </View>
    </View>
  );
}

function TimerCard({ testID, card, actions, store }: CardProps<TimerToolResult>) {
  const { timer } = card;
  const [now, setNow] = useState(() => Date.now());
  const status = store((state) => timerCardStatus(state, timer, now));
  const button = useCardButton();
  const running = card.action === 'launched' && status === 'running';

  // Le compte à rebours avance chaque seconde tant que le minuteur tourne.
  useEffect(() => {
    if (!running) return undefined;
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      clearInterval(interval);
    };
  }, [running]);

  if (card.action === 'cancelled') {
    return (
      <View testID={testID} style={styles.card}>
        <Text style={styles.key}>Minuteur arrêté</Text>
        {timer.label !== null && <Text style={styles.value}>{timer.label}</Text>}
      </View>
    );
  }
  return (
    <View testID={testID} style={styles.card}>
      <Text style={styles.key}>Minuteur</Text>
      <Text style={styles.value}>
        {timerCardValue(timer.label, status, Date.parse(timer.endsAt) - now)}
      </Text>
      {button.message !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.muted}>
          {button.message}
        </Text>
      )}
      {running && (
        <View style={styles.buttons}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              timer.label === null ? 'Arrêter le minuteur' : `Arrêter le minuteur ${timer.label}`
            }
            accessibilityState={{ busy: button.busy }}
            style={styles.pill}
            onPress={() => {
              button.run(
                () => actions.stopTimer(timer.id),
                () => {
                  store.getState().mark({ timer: timer.id, status: 'cancelled' });
                },
              );
            }}
          >
            <Text style={styles.pillText}>Arrêter</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** The cards sit under the reply, out of its cell, like the cards of the lists. */
const styles = StyleSheet.create({
  card: {
    gap: 2,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    paddingHorizontal: spacing[3] + 2,
    paddingVertical: spacing[2] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  key: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  value: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  when: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 2 },
  muted: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  status: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2], marginTop: spacing[1] },
  pill: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3] + 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  pillText: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
