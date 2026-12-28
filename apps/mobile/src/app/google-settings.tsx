import type {
  CalendarStatusResponse,
  GoogleConnectOutcome,
  GoogleDisconnectResponse,
  GoogleStatusResponse,
} from '@murphy/shared';
import { useFocusEffect } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { calendarApi, googleApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from '../components/BottomSheet';
import { CalendarPanel } from '../components/CalendarPanel';
import { Icon } from '../components/Icon';
import {
  Ban,
  Check,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  RefreshCw,
  TriangleAlert,
} from '../components/icons';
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

/** The height of the white button « Connecter Google », as in the maquette. */
const PRIMARY_HEIGHT = 48;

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

/** Where Google's page sends the browser back once the server has its answer: the app. */
const GOOGLE_RETURN = 'murphy://google';

/** The message under the button for each outcome that connected nothing (maquette, partie 3). */
function outcomeMessage(outcome: GoogleConnectOutcome): string {
  switch (outcome) {
    case 'pending':
      return 'Connexion non terminée : rien n’a changé.';
    case 'denied':
      return 'Accès refusé sur la page de Google : rien n’a changé.';
    case 'expired':
      return 'La page de Google a expiré : recommence.';
    case 'unavailable':
      return 'Google ne répond pas : réessaie dans un instant.';
    case 'noCalendarRight':
      return 'L’accès à l’agenda n’a pas été accordé : reconnecte-toi en laissant la case de l’agenda cochée.';
    case 'connected':
    case 'connectedWithoutGmail':
    case 'noRefreshToken':
    case 'codeRefused':
    case 'refusedByGoogle':
    case 'notStored':
      return 'La connexion a échoué : recommence.';
  }
}

/** A line of result at the top of the screen, green or yellow, until the screen is left. */
interface ResultLine {
  text: string;
  tone: 'success' | 'warning';
}

/** The line once disconnected: Google may not have been told (`failed`). */
function disconnectLine(result: GoogleDisconnectResponse['result']): ResultLine {
  return result === 'failed'
    ? {
        text: 'Google n’a pas pu être prévenu : retire aussi Murphy depuis ton compte Google (Sécurité › Applications tierces).',
        tone: 'warning',
      }
    : { text: 'Google déconnecté.', tone: 'success' };
}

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
 * detail of today, and the switch « Notifications des mails importants ». Once the server is
 * prepared (`appConnect`, #503), the connection is made here: « Connecter Google » opens Google's
 * page in the browser, and the app reads how it went once back; « Changer de compte » does the
 * same, and « Déconnecter Google » asks for a confirmation first. Otherwise the connection is made
 * on the PC, and the screen goes to « Connecté » on its own at its next read: each time it comes
 * on focus, and back to the foreground.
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
  // One connection at a time: a second press does nothing while Google's page is open.
  const connecting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [result, setResult] = useState<ResultLine | null>(null);
  const [confirming, setConfirming] = useState(false);
  const disconnecting = useRef(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  // Back to the foreground (the owner reconnected Google on the PC, say), the screen reads again.
  // A new focus or foreground drops the message of a refused switch: the state may have changed.
  // The lines of result stay until the screen is left.
  useFocusEffect(
    useCallback(() => {
      setError(null);
      const stopListening = listenForeground(AppState, () => {
        setError(null);
        reread();
      });
      return () => {
        stopListening();
        setResult(null);
        setConnectError(null);
      };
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
  const primary = primaryLabel(status);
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

  /**
   * Connects Google from the app: the server starts an attempt, its consent page opens in the
   * browser, and once back, however (done, tab closed, back to the app), the outcome is read,
   * then the state. The server holds the tokens: the app only sees the attempt and its outcome.
   */
  async function connect() {
    if (connecting.current) return;
    connecting.current = true;
    setBusy(true);
    setConnectError(null);
    setResult(null);
    try {
      const { id, address } = await googleApi.connect();
      try {
        await WebBrowser.openAuthSessionAsync(address, GOOGLE_RETURN);
      } catch {
        // No browser could open: the outcome says the attempt was not finished.
      }
      const outcome = await googleApi.attempt(id);
      if (outcome === 'connected') {
        setResult({ text: 'Google connecté : agenda et Gmail.', tone: 'success' });
      } else if (outcome !== 'connectedWithoutGmail') {
        setConnectError(outcomeMessage(outcome));
      }
    } catch (failure) {
      setConnectError(failureMessage(failureOf(failure)));
    } finally {
      connecting.current = false;
      setBusy(false);
      reread();
    }
  }

  /**
   * Disconnects once confirmed: the server withdraws the access at Google and forgets it, even
   * when Google does not answer. Then the state is read again, and the background task follows.
   */
  async function disconnect() {
    if (disconnecting.current) return;
    disconnecting.current = true;
    setDisconnectBusy(true);
    setDisconnectError(null);
    try {
      const answer = await googleApi.disconnect();
      setConfirming(false);
      setConnectError(null);
      setResult(disconnectLine(answer));
      reread();
      void syncMailAlerts();
    } catch (failure) {
      setDisconnectError(failureMessage(failureOf(failure)));
    } finally {
      disconnecting.current = false;
      setDisconnectBusy(false);
    }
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
      {result !== null && <ResultBanner line={result} />}
      <View style={styles.card}>
        <StateLine status={status} />
        <Text style={styles.section}>
          {status.state === 'disconnected'
            ? 'Ce que Murphy pourra faire'
            : 'Ce que Murphy peut faire'}
        </Text>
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
      {primary !== null && (
        <PrimaryButton label={primary} busy={busy} onPress={() => void connect()} />
      )}
      {primary === CONNECT_LABEL && <Text style={styles.small}>{CONNECT_HELP}</Text>}
      {primary !== null && <ConnectError message={connectError} />}
      {status.appConnect && status.state === 'expired' && (
        <DangerButton
          onPress={() => {
            setConfirming(true);
          }}
        />
      )}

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
      {!status.appConnect && status.state !== 'disconnected' && (
        <Text style={styles.small}>
          Pour changer de compte ou te déconnecter : depuis le PC, avec le guide d’installation.
        </Text>
      )}
      {status.appConnect && status.state === 'connected' && (
        <View style={styles.foot}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Changer de compte"
            accessibilityState={{ busy, disabled: busy }}
            disabled={busy}
            style={[styles.secondaryButton, busy && styles.busy]}
            onPress={() => void connect()}
          >
            <Icon icon={RefreshCw} size={iconSize.small} color={colors.textStrong} />
            <Text style={styles.secondaryButtonText}>Changer de compte</Text>
          </Pressable>
          {primary === null && <ConnectError message={connectError} />}
          <DangerButton
            onPress={() => {
              setConfirming(true);
            }}
          />
        </View>
      )}
      {confirming && (
        <DisconnectSheet
          busy={disconnectBusy}
          error={disconnectError}
          onCancel={() => {
            setConfirming(false);
            setDisconnectError(null);
          }}
          onConfirm={() => void disconnect()}
        />
      )}
      {calendar !== null && (
        <CalendarPanel
          status={calendar}
          appConnect={status.appConnect}
          onClose={() => {
            setCalendar(null);
          }}
        />
      )}
    </ScrollView>
  );
}

/**
 * The first line of the card: a dot and the state, then on the right the address of the account,
 * else the day of the connection, or « Gmail non connecté » for a connection that holds the
 * calendar alone.
 */
function StateLine({ status }: { status: GoogleStatusResponse }) {
  let title: string;
  let color: string;
  let detail: { text: string; color: string } | null = null;
  if (status.state === 'connected') {
    title = 'Connecté';
    color = colors.success;
    if (!status.gmail) detail = { text: 'Gmail non connecté', color: colors.warning };
    else if (status.email !== null) detail = { text: status.email, color: colors.textSecondary };
    else detail = { text: `depuis le ${connectedDay(status.connectedAt)}`, color: colors.success };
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
        <Text
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[styles.stateDetail, { color: detail.color }]}
        >
          {detail.text}
        </Text>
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

/** The label of the white button that opens Google's page, or `null` when there is none. */
function primaryLabel(status: GoogleStatusResponse): string | null {
  if (!status.appConnect) return null;
  if (status.state === 'disconnected') return CONNECT_LABEL;
  return status.state === 'expired' || !status.gmail ? 'Reconnecter Google' : null;
}

const CONNECT_LABEL = 'Connecter Google';

const CONNECT_HELP =
  'La page de Google s’ouvre dans ton navigateur. Choisis ton compte, puis accepte en laissant cochés l’agenda et Gmail.';

/** The texts of the yellow box, with the connection from the app (#503) or from the PC. */
const BOX_TEXTS = {
  app: {
    expired:
      'Google a retiré l’accès de Murphy (mot de passe changé, accès retiré depuis ton compte Google, ou accès trop ancien). Reconnecte-toi pour le rendre.',
    gmail:
      'Gmail n’a pas été autorisé. Pour l’ouvrir à Murphy, reconnecte-toi et laisse la case de Gmail cochée. L’agenda marche d’ici là.',
  },
  pc: {
    expired:
      'Google a retiré l’accès de Murphy (mot de passe changé, accès retiré depuis ton compte Google, ou accès trop ancien). Refais la connexion Google depuis le PC, avec le guide d’installation : cet écran passera à « Connecté » tout seul.',
    gmail:
      'Pour ouvrir Gmail à Murphy, refais la connexion Google depuis le PC, comme pour l’agenda : le guide d’installation explique comment. Google te demandera d’accepter les nouveaux accès. L’agenda marche toujours d’ici là.',
  },
} as const;

/**
 * What to do when something is missing: the yellow box of the maquette when Gmail is not connected
 * or the access expired (to reconnect from the app, or from the PC when the server is not
 * prepared), a grey one when Google is not connected and the server not prepared for the
 * connection from the app (or Google not configured at all). Nothing when all works, nor when the
 * button « Connecter Google » takes its place.
 */
function StateBox({ status }: { status: GoogleStatusResponse }) {
  if (status.state === 'connected' && status.gmail) return null;
  if (status.state === 'disconnected') {
    if (status.appConnect) return null;
    return (
      <View testID="google-box" style={[styles.box, styles.boxOff]}>
        <Text style={styles.boxOffText}>
          La connexion depuis l’appli n’est pas encore préparée sur le serveur. Le guide
          d’installation explique comment, une seule fois sur le PC (environ 10 minutes). En
          attendant, la commande du PC marche toujours.
        </Text>
      </View>
    );
  }
  const texts = status.appConnect ? BOX_TEXTS.app : BOX_TEXTS.pc;
  return (
    <View testID="google-box" style={[styles.box, styles.boxWarning]}>
      <View style={styles.boxIcon}>
        <Icon icon={TriangleAlert} size={iconSize.small} color={colors.warning} />
      </View>
      <Text style={styles.boxWarningText}>
        {status.state === 'expired' ? texts.expired : texts.gmail}
      </Text>
    </View>
  );
}

/** The white button that opens Google's page; busy, an indicator, and a press does nothing. */
function PrimaryButton({
  label,
  busy,
  onPress,
}: {
  label: string;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: busy }}
      disabled={busy}
      style={[styles.primaryButton, busy && styles.busy]}
      onPress={onPress}
    >
      {busy ? (
        <ActivityIndicator testID="google-connect-busy" color={colors.onPrimaryButton} />
      ) : (
        <Icon icon={ExternalLink} size={iconSize.small} color={colors.onPrimaryButton} />
      )}
      <Text style={styles.primaryButtonText}>{label}</Text>
    </Pressable>
  );
}

/** « Déconnecter Google », in red: it opens the confirmation. */
function DangerButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Déconnecter Google"
      style={styles.dangerButton}
      onPress={onPress}
    >
      <Text style={styles.dangerButtonText}>Déconnecter Google</Text>
    </Pressable>
  );
}

/** Why the connection did not go through, in red under its button, read out as it appears. */
function ConnectError({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <Text testID="google-connect-error" accessibilityLiveRegion="polite" style={styles.errorText}>
      {message}
    </Text>
  );
}

/** The green or yellow line of a result, at the top of the screen. */
function ResultBanner({ line }: { line: ResultLine }) {
  const success = line.tone === 'success';
  const color = success ? colors.success : colors.warning;
  return (
    <View
      testID="google-result"
      accessibilityLiveRegion="polite"
      style={[styles.result, success ? styles.resultSuccess : styles.resultWarning]}
    >
      <Icon icon={success ? CircleCheck : TriangleAlert} size={iconSize.small} color={color} />
      <Text style={[styles.resultText, { color }]}>{line.text}</Text>
    </View>
  );
}

/** What a disconnection does, said before it is confirmed. */
const DISCONNECT_CONSEQUENCES: readonly string[] = Object.freeze([
  'l’accès est retiré chez Google et effacé du serveur ;',
  'les notifications des mails s’arrêtent ;',
  'les cartes d’agenda ou de mail encore en attente ne pourront plus être faites.',
]);

/** The confirmation of « Déconnecter Google » (maquette, partie 2), in the panel of the app. */
function DisconnectSheet({
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <BottomSheet testID="google-disconnect" title="Déconnecter Google ?" onClose={onCancel}>
      <Text style={sheetStyles.body}>Murphy n’aura plus accès à ton agenda ni à tes mails.</Text>
      <View style={styles.consequences}>
        {DISCONNECT_CONSEQUENCES.map((line) => (
          <View key={line} style={styles.consequence}>
            <View style={styles.consequenceDot} />
            <Text style={styles.consequenceText}>{line}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.sheetSmall}>Tu pourras te reconnecter quand tu veux.</Text>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" onPress={onCancel} />
        <SheetAction label="Déconnecter" danger busy={busy} onPress={onConfirm} />
      </View>
    </BottomSheet>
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
    flexShrink: 1,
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
  /** The white button of the maquette, 48 px high. */
  primaryButton: {
    minHeight: PRIMARY_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radii.control,
    backgroundColor: colors.primaryButton,
  },
  primaryButtonText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  /** A button while Google's page is open: dimmed, like the maquette. */
  busy: { opacity: 0.6 },
  foot: { gap: spacing[2] },
  secondaryButton: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  secondaryButtonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  dangerButton: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  dangerButtonText: {
    color: colors.danger,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  result: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderRadius: radii.control,
  },
  resultSuccess: { backgroundColor: colors.successBackground },
  resultWarning: { backgroundColor: colors.warningBackground },
  resultText: { flex: 1, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  consequences: { gap: spacing[1] },
  consequence: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing[2] },
  consequenceDot: {
    width: 4,
    height: 4,
    marginTop: 8,
    borderRadius: 2,
    backgroundColor: colors.textSecondary,
  },
  consequenceText: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  sheetSmall: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  retry: {
    minHeight: MIN_TOUCH,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
