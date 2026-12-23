import type { McpServer } from '@murphy/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { servicesRowState } from '../format/mcp';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

export interface ServicesRowProps {
  /** The servers last read; `null` when there is nothing to show. */
  servers: readonly McpServer[] | null;
  /** Opens Réglages › Services; given only when the servers were read. */
  onPress?: (() => void) | undefined;
}

/**
 * The line « Services » of the Réglages, under « Google » (#479, maquette MCP, partie 1): on its
 * right, « 3 serveurs » or « Aucun » in grey, or in yellow what asks for attention (« 1 à
 * revoir », « 1 injoignable »). Without servers read (an older server, unreachable), the line
 * alone stays, not touchable and without the link color, like « Google ».
 */
export function ServicesRow({ servers, onPress }: ServicesRowProps) {
  if (servers === null) {
    return (
      <View testID="services-row" style={styles.row}>
        <Text style={[styles.name, styles.nameIdle]}>Services</Text>
      </View>
    );
  }
  const state = servicesRowState(servers);
  return (
    <Pressable
      testID="services-row"
      accessibilityRole="button"
      accessibilityLabel={`Services, ${state.text.toLocaleLowerCase('fr')}`}
      style={styles.row}
      onPress={onPress}
    >
      <Text style={styles.name}>Services</Text>
      <Text
        style={[
          styles.stateText,
          { color: state.tone === 'warning' ? colors.warning : colors.textSecondary },
        ]}
      >
        {state.text}
      </Text>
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
  stateText: { fontFamily: fontFamily.medium, fontSize: fontSize.caption },
});
