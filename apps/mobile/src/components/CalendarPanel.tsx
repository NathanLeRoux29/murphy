import type { CalendarStatusResponse } from '@murphy/shared';
import { StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize } from '../theme';
import { BottomSheet, SheetAction, sheetStyles } from './BottomSheet';

/** The word after « Agenda Google · » in the panel's title, for each state of the connection. */
const TITLES: Readonly<Record<CalendarStatusResponse['state'], string>> = Object.freeze({
  connected: 'Connecté',
  disconnected: 'Non connecté',
  expired: 'Accès expiré',
});

export interface CalendarPanelProps {
  /** The state last read from the server; the panel mirrors it, nothing is sent from here. */
  status: CalendarStatusResponse;
  /**
   * The server is prepared for the connection from the app (`appConnect` of `/google/status`):
   * the connection is made with the buttons of the screen the panel opens on (Réglages › Google),
   * else from the PC (#570).
   */
  appConnect: boolean;
  /** Android's back button, the screen readers' escape gesture, a press beside the panel, « Fermer ». */
  onClose: () => void;
}

const TEST_ID = 'calendar-detail';

/** The day of a connection, said as the maquette does (« 6 déc. 2026 »). */
function connectedDay(connectedAt: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(connectedAt));
}

/**
 * One line of « Agendas lus », as the maquette writes it: the primary one is where the creations
 * go. No mention on the others: the route does not say who owns a writable calendar, a « shared
 * with you » would be wrong for one of the owner's own.
 */
function calendarLine({
  name,
  primary,
  readOnly,
}: {
  name: string;
  primary: boolean;
  readOnly: boolean;
}): string {
  if (primary)
    return `${name}, l’agenda principal : les créations vont ici, sauf si tu en nommes un autre`;
  if (readOnly) return `${name}, en lecture seule`;
  return name;
}

/**
 * The detail of the Google Calendar, in a panel sliding up from the bottom (maquette de l'agenda,
 * partie 6) : where the connection is made (Réglages › Google once the server is prepared for
 * it, else the PC), the calendars read, the time zone. « Agenda › » of Réglages › Google opens it
 * (#442). The panel mirrors the state read; it sends nothing.
 */
export function CalendarPanel({ status, appConnect, onClose }: CalendarPanelProps) {
  return (
    <BottomSheet
      testID={TEST_ID}
      title={`Agenda Google · ${TITLES[status.state]}`}
      onClose={onClose}
    >
      {status.state === 'connected' ? (
        <ConnectedBody status={status} appConnect={appConnect} />
      ) : status.state === 'disconnected' ? (
        <DisconnectedBody appConnect={appConnect} />
      ) : (
        <ExpiredBody appConnect={appConnect} />
      )}
      <SheetAction label="Fermer" onPress={onClose} testID={`${TEST_ID}-close`} />
    </BottomSheet>
  );
}

function ConnectedBody({
  status,
  appConnect,
}: {
  status: Extract<CalendarStatusResponse, { state: 'connected' }>;
  appConnect: boolean;
}) {
  return (
    <>
      <Text style={styles.meta}>Connecté depuis le {connectedDay(status.connectedAt)}.</Text>
      {status.calendars === undefined ? (
        // Google could not be asked in time: the state is sure, the detail is not, yet.
        <Text style={sheetStyles.body}>
          Google Agenda ne répond pas : les agendas et le fuseau horaire n’ont pas pu être lus.
        </Text>
      ) : (
        <>
          {/* An empty account shows no heading: a title with no line under it would look broken. */}
          {status.calendars.length > 0 && <Text style={styles.heading}>Agendas lus</Text>}
          {status.calendars.map((calendar, index) => (
            <Text key={index} style={sheetStyles.body}>
              {calendarLine(calendar)}
            </Text>
          ))}
          {status.timeZone !== undefined && (
            <Text style={sheetStyles.body}>
              <Text style={styles.strong}>Fuseau horaire</Text> : {status.timeZone}, celui de ton
              agenda Google.
            </Text>
          )}
        </>
      )}
      <Text style={styles.meta}>
        {appConnect
          ? 'Pour changer de compte ou déconnecter : en bas de l’écran Google.'
          : 'Pour changer de compte ou déconnecter : depuis le PC, avec le guide d’installation.'}
      </Text>
    </>
  );
}

function DisconnectedBody({ appConnect }: { appConnect: boolean }) {
  return (
    <>
      <Text style={sheetStyles.body}>Murphy n’a pas encore accès à ton agenda Google.</Text>
      {appConnect ? (
        <Text style={sheetStyles.body}>
          La connexion se fait{' '}
          <Text style={styles.strong}>une seule fois, avec « Connecter Google »</Text> sur cet écran
          : il ouvre la page de Google, puis cette ligne passe à « Connecté ».
        </Text>
      ) : (
        <Text style={sheetStyles.body}>
          La connexion se fait <Text style={styles.strong}>une seule fois, depuis le PC</Text> : le
          guide d’installation explique les étapes. Rien à faire dans l’appli : cette ligne passera
          à « Connecté » toute seule.
        </Text>
      )}
    </>
  );
}

function ExpiredBody({ appConnect }: { appConnect: boolean }) {
  return (
    <>
      <Text style={sheetStyles.body}>
        Google a retiré l’accès de Murphy à ton agenda (mot de passe changé, accès retiré depuis ton
        compte Google, ou accès trop ancien).
      </Text>
      {appConnect ? (
        <Text style={sheetStyles.body}>
          <Text style={styles.strong}>Reconnecte l’agenda avec « Reconnecter Google »</Text> sur cet
          écran. Les propositions en attente sont gardées : tu pourras les réessayer ensuite.
        </Text>
      ) : (
        <Text style={sheetStyles.body}>
          <Text style={styles.strong}>Reconnecte l’agenda depuis le PC</Text>, avec le guide
          d’installation. Les propositions en attente sont gardées : tu pourras les réessayer
          ensuite.
        </Text>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  heading: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  /** A word of a sentence said with emphasis, as the maquette's « strong ». */
  strong: { fontFamily: fontFamily.bold },
  /** A secondary note of the panel: the connection's day, the account's changes. */
  meta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
