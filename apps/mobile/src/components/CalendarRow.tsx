import type { CalendarStatusResponse } from '@murphy/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

/** One of the three states of the connection, as the maquette words and paints it. */
export interface CalendarStateStyle {
  /** The state written beside « Agenda Google ». */
  text: string;
  /** How the row's label says the state to screen readers, without « Agenda Google » nor the detail. */
  a11y: string;
  /** The color of the state text; the dot of a working connection takes it too. */
  color: string;
  /** The word after « Agenda Google · » in the detail panel's title. */
  title: string;
}

const STATES: Readonly<Record<CalendarStatusResponse['state'], CalendarStateStyle>> = Object.freeze(
  {
    connected: {
      text: 'Connecté',
      a11y: 'connecté',
      color: colors.success,
      title: 'Connecté',
    },
    disconnected: {
      text: 'Non connecté · voir le guide',
      a11y: 'non connecté, voir le guide',
      color: colors.textSecondary,
      title: 'Non connecté',
    },
    expired: {
      text: 'Accès expiré',
      a11y: 'accès expiré',
      color: colors.warning,
      title: 'Accès expiré',
    },
  },
);

export function calendarStateOf(status: CalendarStatusResponse): CalendarStateStyle {
  return STATES[status.state];
}

export interface CalendarRowProps {
  /** The state last read from the server; `null` when there is nothing to show. */
  status: CalendarStatusResponse | null;
  /** Opens the detail panel; given only when a state is shown. */
  onPress?: (() => void) | undefined;
}

/**
 * The line « Agenda Google » of the Réglages, under « Mémoire » (maquette de l'agenda, partie 6).
 * With a state, a button that opens the detail: its label says the state, so the green dot (only
 * for a working connection) and the state text beside it are not read separately. Without a state
 * (not read yet, unknown, unreadable, unreachable) the line alone stays, not touchable and without
 * the link color.
 */
export function CalendarRow({ status, onPress }: CalendarRowProps) {
  if (status === null) {
    return (
      <View testID="calendar-row" style={styles.row}>
        <Text style={[styles.name, styles.nameIdle]}>Agenda Google</Text>
      </View>
    );
  }
  const state = calendarStateOf(status);
  return (
    <Pressable
      testID="calendar-row"
      accessibilityRole="button"
      accessibilityLabel={`Agenda Google, ${state.a11y}. Voir le détail`}
      style={styles.row}
      onPress={onPress}
    >
      <Text style={styles.name}>Agenda Google</Text>
      <View style={styles.state}>
        {status.state === 'connected' && <View testID="calendar-state-dot" style={styles.dot} />}
        <Text testID="calendar-state-text" style={[styles.stateText, { color: state.color }]}>
          {state.text}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing[3],
  },
  name: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  /** A line without state is not touchable: it is not painted like a link. */
  nameIdle: { color: colors.textSecondary },
  state: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  /** The green disc of a working connection, decorative: the state is written beside it. */
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.success },
  stateText: { fontFamily: fontFamily.medium, fontSize: fontSize.caption },
});
