import type { CalendarStatusResponse } from '@murphy/shared';
import { StyleSheet, Text } from 'react-native';

import { colors, fontFamily, fontSize } from '../theme';
import { BottomSheet, SheetAction, sheetStyles } from './BottomSheet';

export interface CalendarPanelProps {
  /** The state last read from the server; the panel mirrors it, nothing is sent from here. */
  status: CalendarStatusResponse;
  /** Android's back button, the screen readers' escape gesture, a press beside the panel, « Fermer ». */
  onClose: () => void;
}

const TEST_ID = 'calendar-detail';

/** The word after « Agenda Google · » in the panel's title: the state, without its hint. */
function stateTitle(status: CalendarStatusResponse): string {
  switch (status.state) {
    case 'connected':
      return 'Connecté';
    case 'disconnected':
      return 'Non connecté';
    case 'expired':
      return 'Accès expiré';
  }
}

/** The day of a connection, said as the maquette does (« 6 déc. 2026 »). */
function connectedDay(connectedAt: string): string {
  return new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(connectedAt));
}

/** One line of « Agendas lus », as the maquette writes it: the creation target, then the others. */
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
  return `${name}, partagé avec toi`;
}

/**
 * The detail of the Google Calendar, in a panel sliding up from the bottom (maquette de l'agenda,
 * partie 6) : where the connection was made (the PC, never here), the calendars read, the time
 * zone. The panel mirrors the state the line read; it sends nothing.
 */
export function CalendarPanel({ status, onClose }: CalendarPanelProps) {
  return (
    <BottomSheet testID={TEST_ID} title={`Agenda Google · ${stateTitle(status)}`} onClose={onClose}>
      {status.state === 'connected' ? (
        <ConnectedBody status={status} />
      ) : status.state === 'disconnected' ? (
        <DisconnectedBody />
      ) : (
        <ExpiredBody />
      )}
      <SheetAction label="Fermer" onPress={onClose} testID={`${TEST_ID}-close`} />
    </BottomSheet>
  );
}

function ConnectedBody({
  status,
}: {
  status: Extract<CalendarStatusResponse, { state: 'connected' }>;
}) {
  return (
    <>
      <Text style={sheetStyles.body}>Connecté depuis le {connectedDay(status.connectedAt)}.</Text>
      {status.calendars === undefined ? (
        // Google could not be asked in time: the state is sure, the detail is not, yet.
        <Text style={sheetStyles.body}>
          Google Agenda ne répond pas : les agendas et le fuseau horaire n’ont pas pu être lus.
        </Text>
      ) : (
        <>
          {/* An empty account shows no heading: a title with no line under it would look broken. */}
          {status.calendars.length > 0 && <Text style={styles.heading}>Agendas lus</Text>}
          {status.calendars.map((calendar) => (
            <Text key={calendar.name} style={sheetStyles.body}>
              {calendarLine(calendar)}
            </Text>
          ))}
          {status.timeZone !== undefined && (
            <Text style={sheetStyles.body}>
              Fuseau horaire : {status.timeZone}, celui de ton agenda Google.
            </Text>
          )}
        </>
      )}
      <Text style={styles.meta}>
        Pour changer de compte ou déconnecter : depuis le PC, avec le guide d’installation.
      </Text>
    </>
  );
}

function DisconnectedBody() {
  return (
    <>
      <Text style={sheetStyles.body}>Murphy n’a pas encore accès à ton agenda Google.</Text>
      <Text style={sheetStyles.body}>
        La connexion se fait une seule fois, depuis le PC : le guide d’installation explique les
        étapes. Rien à faire dans l’appli : cette ligne passera à « Connecté » toute seule.
      </Text>
    </>
  );
}

function ExpiredBody() {
  return (
    <>
      <Text style={sheetStyles.body}>
        Google a retiré l’accès de Murphy à ton agenda (mot de passe changé, accès retiré depuis ton
        compte Google, ou accès trop ancien).
      </Text>
      <Text style={sheetStyles.body}>
        Reconnecte l’agenda depuis le PC, avec le guide d’installation. Les propositions en attente
        sont gardées : tu pourras les réessayer ensuite.
      </Text>
    </>
  );
}

const styles = StyleSheet.create({
  heading: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  meta: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
