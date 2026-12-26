import type { GoogleStatusResponse } from '@murphy/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

/** One of the four states of the line, as the maquette words and paints it. */
interface GoogleRowState {
  /** The state written beside « Google ». */
  text: string;
  /** How the row's label says the state to screen readers, after « Google, ». */
  a11y: string;
  /** The color of the state text; the dot of a working connection takes it too. */
  color: string;
  /** Only a connection that works for the calendar and Gmail shows the green dot. */
  dot: boolean;
}

/**
 * The state of the line (maquette de Gmail, partie 1): « Connecté » in green, « Gmail non
 * connecté » for a connection that holds the calendar alone, « Accès expiré », both in yellow,
 * and « Non connecté » in grey (never connected, or Google not configured on the server: the
 * route says `disconnected` for both), with « · voir le guide » while the server is not prepared
 * for the connection from the app (#503).
 */
function rowStateOf(status: GoogleStatusResponse): GoogleRowState {
  switch (status.state) {
    case 'connected':
      return status.gmail
        ? { text: 'Connecté', a11y: 'connecté', color: colors.success, dot: true }
        : {
            text: 'Gmail non connecté',
            a11y: 'Gmail non connecté',
            color: colors.warning,
            dot: false,
          };
    case 'expired':
      return { text: 'Accès expiré', a11y: 'accès expiré', color: colors.warning, dot: false };
    case 'disconnected':
      return status.appConnect
        ? { text: 'Non connecté', a11y: 'non connecté', color: colors.textSecondary, dot: false }
        : {
            text: 'Non connecté · voir le guide',
            a11y: 'non connecté, voir le guide',
            color: colors.textSecondary,
            dot: false,
          };
  }
}

export interface GoogleRowProps {
  /** The state last read from the server; `null` when there is nothing to show. */
  status: GoogleStatusResponse | null;
  /** Opens the screen Réglages › Google; given only when a state is shown. */
  onPress?: (() => void) | undefined;
}

/**
 * The line « Google » of the Réglages, under « Mémoire » (#442): one connection for the calendar
 * and Gmail. With a state, a button that opens the screen Réglages › Google: its label says the
 * state, so the green dot and the state text beside it are not read separately. Without a state
 * (not read yet, unknown, unreadable, unreachable) the line alone stays, not touchable and without
 * the link color.
 */
export function GoogleRow({ status, onPress }: GoogleRowProps) {
  if (status === null) {
    return (
      <View testID="google-row" style={styles.row}>
        <Text style={[styles.name, styles.nameIdle]}>Google</Text>
      </View>
    );
  }
  const state = rowStateOf(status);
  return (
    <Pressable
      testID="google-row"
      accessibilityRole="button"
      accessibilityLabel={`Google, ${state.a11y}`}
      style={styles.row}
      onPress={onPress}
    >
      <Text style={styles.name}>Google</Text>
      <View style={styles.state}>
        {state.dot && <View testID="google-state-dot" style={styles.dot} />}
        <Text testID="google-state-text" style={[styles.stateText, { color: state.color }]}>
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
