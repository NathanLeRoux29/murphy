import type { CalendarStatusResponse, GoogleStatusResponse } from '@murphy/shared';
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { calendarApi, googleApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { CalendarPanel } from '../components/CalendarPanel';
import { Icon } from '../components/Icon';
import { Ban, Check, ChevronRight, TriangleAlert } from '../components/icons';
import { useFocusLoad } from '../components/useFocusLoad';
import { RefreshFailed } from '../components/RefreshFailed';
import { syncMailAlerts } from '../mail/app';
import { listenForeground } from '../state/conversations';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  mascotColors,
  MIN_TOUCH,
  radii,
  spacing,
} from '../theme';

/** The height of the switch's line, as in the maquette: above the app's minimal touch area. */
const ROW_HEIGHT = 56;

/** The height of the state's line, as in the maquette. */
const STATE_HEIGHT = 52;

/** What a line of « Ce que Murphy peut faire » says when its right is missing. */
const UNAVAILABLE = 'non disponible';

/** The day of a connection, said as the maquette does (« 20 déc. »). */
function connectedDay(connectedAt: string): string {
  return new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' }).format(
    new Date(connectedAt),
  );
}

/** The lines of Gmail under « Ce que Murphy peut faire », with their detail (maquette, partie 1). */
const GMAIL_LINES: readonly { name: string; detail: string }[] = Object.freeze([
  { name: 'Gmail : lire et chercher', detail: 'avec les pièces jointes PDF et Word' },
  { name: 'Brouillons', detail: 'enregistrés dans Gmail, après ta confirmation' },
  { name: 'Envoi', detail: 'mail par mail, après ta confirmation' },
  { name: 'Rangement', detail: 'lu, archiver, libellés, corbeille, après ta confirmation' },
]);

const AGENDA_DETAIL = 'lire, et écrire après ta confirmation';

/** A read of the state, with the number of the switch's writes finished when it started. */
interface StatusRead {
  status: GoogleStatusResponse;
  writesBefore: number;
}

/** The switch as the last write left it, and that write's number. */
interface Written {
  alerts: boolean;
  writes: number;
}

/**
 * The screen Réglages › Google (#442, maquette de Gmail, partie 1): the state of the one Google
 * connection (calendar and Gmail), what Murphy can do with it, « Agenda › » for the calendar's
 * detail of today, and the switch « Notifications des mails importants ». The connection is made
 * on the PC: when Gmail is missing, a box says so, and the screen goes to « Connecté » on its own
 * at its next read: each time it comes on focus, and back to the foreground.
 */
export default function GoogleSettingsScreen() {
  const insets = useSafeAreaInsets();
  // The writes of the switch finished so far: a read that started before the last one may hold
  // the value from before it, and does not replace it.
  const writesDone = useRef(0);
  const read = useCallback(async (): Promise<StatusRead> => {
    const writesBefore = writesDone.current;
    return { status: await googleApi.status(), writesBefore };
  }, []);
  const { load, retry, reread } = useFocusLoad(read);
  const [written, setWritten] = useState<Written | null>(null);
  // The value pressed, shown while it is stored; `null` when nothing is being stored.
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<CalendarStatusResponse | null>(null);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  // One read of the calendar's detail at a time: a second press waits for the first.
  const readingCalendar = useRef(false);

  // Back to the foreground (the owner reconnected Google on the PC, say), the screen reads again.
  // A new focus or foreground drops the message of a refused switch: the state may have changed.
  useFocusEffect(
    useCallback(() => {
      setError(null);
      return listenForeground(AppState, () => {
        setError(null);
        reread();
      });
    }, [reread]),
  );

  if (load.stage === 'loading') {
    return (
      <View testID="google-settings-screen" style={styles.screen}>
        <Text style={[styles.explanation, styles.content]}>Chargement…</Text>
      </View>
    );
  }
  if (load.stage === 'failed') {
    return (
      <View testID="google-settings-screen" style={[styles.screen, styles.content]}>
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {load.message}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Réessayer"
          style={styles.retry}
          onPress={retry}
        >
          <Text style={styles.retryText}>Réessayer</Text>
        </Pressable>
      </View>
    );
  }

  const { status, writesBefore } = load.value;
  const gmail = status.state === 'connected' && status.gmail;
  const saving = pending !== null;
  const checked =
    pending ??
    (written !== null && writesBefore < written.writes ? written.alerts : status.mailAlerts);
  // Turning on needs Gmail; turning off is always possible (the switch left on before an expiry).
  const switchOff = saving || (!gmail && !checked);

  /**
   * Shows the change at once and stores it; refused, the switch goes back and the screen says
   * why. Stored, the background task follows (#443). Either way, the state is read again: a 409
   * means Gmail is not connected any more.
   */
  async function toggle() {
    const next = !checked;
    let alerts = checked;
    setError(null);
    setPending(next);
    try {
      alerts = (await googleApi.putGmailSettings({ alerts: next })).alerts;
      // Allumé : la permission des notifications au besoin, puis la tâche de fond et une
      // première relève ; coupé, la tâche est retirée (#443).
      void syncMailAlerts({ alerts });
    } catch (failure) {
      setError(`Réglage non enregistré. ${failureMessage(failureOf(failure))}`);
    }
    writesDone.current += 1;
    setWritten({ alerts, writes: writesDone.current });
    setPending(null);
    reread();
  }

  async function openCalendar() {
    if (readingCalendar.current) return;
    readingCalendar.current = true;
    setCalendarError(null);
    try {
      setCalendar(await calendarApi.status());
    } catch (failure) {
      setCalendarError(failureMessage(failureOf(failure)));
    } finally {
      readingCalendar.current = false;
    }
  }

  return (
    <ScrollView
      testID="google-settings-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      {load.refreshFailed === true && <RefreshFailed onRetry={retry} />}
      <View style={styles.card}>
        <StateLine status={status} />
        <Text style={styles.section}>Ce que Murphy peut faire</Text>
        <View style={styles.caps}>
          <Pressable
            testID="google-calendar-row"
            accessibilityRole="button"
            accessibilityLabel={`Agenda, ${status.calendar ? AGENDA_DETAIL : UNAVAILABLE}. Voir le détail`}
            style={styles.capability}
            onPress={() => void openCalendar()}
          >
            <CapabilityMark on={status.calendar} />
            <View style={styles.capabilityText}>
              <Text style={[styles.capabilityName, !status.calendar && styles.capabilityOff]}>
                Agenda
              </Text>
              {status.calendar && <Text style={styles.capabilityDetail}>{AGENDA_DETAIL}</Text>}
            </View>
            <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
          </Pressable>
          {GMAIL_LINES.map(({ name, detail }) => (
            <View
              key={name}
              accessible
              accessibilityLabel={`${name}, ${gmail ? detail : UNAVAILABLE}`}
              style={[styles.capability, styles.capabilityDivided]}
            >
              <CapabilityMark on={gmail} />
              <View style={styles.capabilityText}>
                <Text style={[styles.capabilityName, !gmail && styles.capabilityOff]}>{name}</Text>
                {gmail && <Text style={styles.capabilityDetail}>{detail}</Text>}
              </View>
            </View>
          ))}
        </View>
      </View>
      {calendarError !== null && (
        <Text
          testID="google-calendar-error"
          accessibilityLiveRegion="polite"
          style={styles.errorText}
        >
          {calendarError}
        </Text>
      )}

      <StateBox status={status} />

      <View testID="google-alerts-card" style={[styles.card, !gmail && !checked && styles.cardOff]}>
        <Pressable
          testID="google-alerts-switch"
          accessibilityRole="switch"
          accessibilityLabel="Notifications des mails importants"
          accessibilityState={{ checked, disabled: switchOff, busy: saving }}
          disabled={switchOff}
          style={styles.row}
          onPress={() => void toggle()}
        >
          <Text style={styles.name}>Notifications des mails importants</Text>
          <View style={[styles.track, checked && styles.trackOn]}>
            <View style={[styles.thumb, checked && styles.thumbOn]} />
          </View>
        </Pressable>
      </View>
      {gmail && (
        <Text style={styles.explanation}>
          Murphy relève ta boîte toutes les 5 minutes environ et te prévient de ce qui compte,
          d’après ce qu’il sait de toi. Dis-lui dans une discussion ce qui compte ou non.
        </Text>
      )}
      {error !== null && (
        <Text
          testID="google-alerts-error"
          accessibilityLiveRegion="polite"
          style={styles.errorText}
        >
          {error}
        </Text>
      )}
      {status.state !== 'disconnected' && (
        <Text style={styles.small}>
          Pour changer de compte ou te déconnecter : depuis le PC, avec le guide d’installation.
        </Text>
      )}
      {calendar !== null && (
        <CalendarPanel
          status={calendar}
          onClose={() => {
            setCalendar(null);
          }}
        />
      )}
    </ScrollView>
  );
}

/**
 * The first line of the card: a dot and the state, then on the right the day of the connection,
 * or « Gmail non connecté » for a connection that holds the calendar alone.
 */
function StateLine({ status }: { status: GoogleStatusResponse }) {
  let title: string;
  let color: string;
  let detail: { text: string; color: string } | null = null;
  if (status.state === 'connected') {
    title = 'Connecté';
    color = colors.success;
    detail = status.gmail
      ? { text: `depuis le ${connectedDay(status.connectedAt)}`, color: colors.success }
      : { text: 'Gmail non connecté', color: colors.warning };
  } else if (status.state === 'expired') {
    title = 'Accès expiré';
    color = colors.warning;
  } else {
    title = 'Non connecté';
    color = colors.textSecondary;
  }
  return (
    <View testID="google-state" accessible style={styles.state}>
      <View testID="google-state-dot" style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.stateTitle, status.state !== 'connected' && { color }]}>{title}</Text>
      {detail !== null && (
        <Text style={[styles.stateDetail, { color: detail.color }]}>{detail.text}</Text>
      )}
    </View>
  );
}

/** The check of a right Murphy holds, or the ban of a missing one, decorative. */
function CapabilityMark({ on }: { on: boolean }) {
  return (
    <View style={styles.mark}>
      <Icon
        icon={on ? Check : Ban}
        size={iconSize.small}
        color={on ? colors.success : colors.textSecondary}
      />
    </View>
  );
}

/**
 * What to do when something is missing, always on the PC: the yellow box of the maquette when
 * Gmail is not connected or the access expired, a grey one when Google was never connected (or is
 * not configured on the server). Nothing when all works.
 */
function StateBox({ status }: { status: GoogleStatusResponse }) {
  if (status.state === 'connected' && status.gmail) return null;
  if (status.state === 'disconnected') {
    return (
      <View testID="google-box" style={[styles.box, styles.boxOff]}>
        <Text style={styles.boxOffText}>
          Murphy n’a pas encore accès à Google. La connexion se fait une seule fois, depuis le PC :
          le guide d’installation explique les étapes. Rien à faire dans l’appli : cet écran passera
          à « Connecté » tout seul.
        </Text>
      </View>
    );
  }
  return (
    <View testID="google-box" style={[styles.box, styles.boxWarning]}>
      <View style={styles.boxIcon}>
        <Icon icon={TriangleAlert} size={iconSize.small} color={colors.warning} />
      </View>
      <Text style={styles.boxWarningText}>
        {status.state === 'expired'
          ? 'Google a retiré l’accès de Murphy (mot de passe changé, accès retiré depuis ton compte Google, ou accès trop ancien). Refais la connexion Google depuis le PC, avec le guide d’installation : cet écran passera à « Connecté » tout seul.'
          : 'Pour ouvrir Gmail à Murphy, refais la connexion Google depuis le PC, comme pour l’agenda : le guide d’installation explique comment. Google te demandera d’accepter les nouveaux accès. L’agenda marche toujours d’ici là.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  /** The switch's card while it can do nothing (off, Gmail missing): greyed, like the maquette. */
  cardOff: { opacity: 0.4 },
  state: {
    minHeight: STATE_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  stateTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  stateDetail: {
    marginLeft: 'auto',
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  section: {
    paddingHorizontal: spacing[3],
    paddingTop: spacing[3],
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  caps: { paddingHorizontal: spacing[3], paddingBottom: spacing[1] },
  capability: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingVertical: spacing[2],
  },
  capabilityDivided: { borderTopWidth: 1, borderTopColor: colors.border },
  mark: { alignSelf: 'flex-start', paddingTop: 3 },
  capabilityText: { flex: 1 },
  capabilityName: {
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  /** A right Murphy does not hold: greyed, like the maquette. */
  capabilityOff: { color: colors.textSecondary },
  capabilityDetail: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  box: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderRadius: radii.control,
  },
  boxWarning: { backgroundColor: colors.warningBackground },
  boxIcon: { paddingTop: 3 },
  boxWarningText: {
    flex: 1,
    color: colors.warning,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  boxOff: { backgroundColor: colors.userBubble },
  boxOffText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  row: {
    minHeight: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
  },
  name: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  /** The switch drawn like the briefing's: a violet track with a dark thumb on the right when on. */
  track: {
    marginLeft: 'auto',
    width: 52,
    height: 32,
    borderRadius: 16,
    padding: 4,
    justifyContent: 'center',
    alignItems: 'flex-start',
    backgroundColor: colors.borderStrong,
  },
  trackOn: { alignItems: 'flex-end', backgroundColor: colors.accent },
  thumb: { width: 24, height: 24, borderRadius: 12, backgroundColor: colors.textSecondary },
  thumbOn: { backgroundColor: mascotColors.face },
  explanation: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  small: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retry: {
    minHeight: MIN_TOUCH,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
