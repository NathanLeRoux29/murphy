import type { McpServer } from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { mcpApi } from '../api';
import { Icon } from '../components/Icon';
import { ChevronRight, Globe, Plug, Plus, Terminal } from '../components/icons';
import { MCP_STATE_COLORS, McpBox, McpButton } from '../components/McpParts';
import { useFocusLoad } from '../components/useFocusLoad';
import { RefreshFailed } from '../components/RefreshFailed';
import { serverStateLabel, toolsCountLabel } from '../format/mcp';
import { listenForeground } from '../state/conversations';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';

/** The height of a server's line, as in the maquette. */
const SERVER_ROW_HEIGHT = 64;

const readServers = () => mcpApi.list();

function openAdd() {
  router.push('/services/add');
}

/**
 * Réglages › Services (#479, maquette MCP, partie 1): the MCP servers the owner plugged in, each
 * with its kind, its tools and its state; « Ajouter un serveur »; the box « pas d'OAuth ». Without
 * a server, the empty state of the maquette. Read again on each focus and back to the foreground.
 */
export default function ServicesScreen() {
  const insets = useSafeAreaInsets();
  const { load, retry, reread } = useFocusLoad(readServers);

  useFocusEffect(useCallback(() => listenForeground(AppState, reread), [reread]));

  if (load.stage === 'loading') {
    return (
      <View testID="services-screen" style={styles.screen}>
        <Text style={[styles.explanation, styles.content]}>Chargement…</Text>
      </View>
    );
  }
  if (load.stage === 'failed') {
    return (
      <View testID="services-screen" style={[styles.screen, styles.content]}>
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

  const { servers } = load.value;
  return (
    <ScrollView
      testID="services-screen"
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        styles.grow,
        { paddingBottom: insets.bottom + spacing[4] },
      ]}
    >
      <Text style={styles.explanation}>
        Branche des serveurs MCP : leurs outils deviennent des outils de Murphy.
      </Text>
      {load.refreshFailed === true && <RefreshFailed onRetry={retry} />}
      {servers.length === 0 ? (
        <View testID="services-empty" style={[styles.card, styles.empty]}>
          <Icon icon={Plug} size={28} color={colors.accent} />
          <Text style={styles.emptyTitle}>Aucun serveur branché</Text>
          <Text style={styles.emptyText}>
            Un serveur MCP en ligne (une adresse <Text style={styles.mono}>https://</Text>) ou local
            (une commande <Text style={styles.mono}>npx</Text> ou{' '}
            <Text style={styles.mono}>uvx</Text>).
          </Text>
        </View>
      ) : (
        <View style={styles.card}>
          {servers.map((server, index) => (
            <ServerLine key={server.id} server={server} first={index === 0} />
          ))}
        </View>
      )}
      <McpButton label="Ajouter un serveur" kind="primary" icon={Plus} onPress={openAdd} />
      {servers.length > 0 && (
        <>
          <Text style={styles.small}>
            « 2 outils sur 3 » : ceux que Murphy peut utiliser, sur ceux que le serveur propose.
          </Text>
          <View style={styles.bottom}>
            <McpBox tone="info" testID="services-oauth">
              <Text style={styles.strong}>Pas de connexion par compte (OAuth) pour l’instant.</Text>{' '}
              Un serveur qui demande de « se connecter avec » un compte ne peut pas être ajouté ;
              une clé suffit pour les autres.
            </McpBox>
          </View>
        </>
      )}
    </ScrollView>
  );
}

/**
 * The line of a server: its state's dot, its name (the owner's), « En ligne · 2 outils sur 3 »,
 * its state. Its label says it all at once, for screen readers.
 */
function ServerLine({ server, first }: { server: McpServer; first: boolean }) {
  const kind = server.kind === 'remote' ? 'En ligne' : 'Local';
  const tools = toolsCountLabel(server);
  const state = serverStateLabel(server.state);
  const color = MCP_STATE_COLORS[server.state];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${server.name}, ${kind.toLocaleLowerCase('fr')}, ${tools}, ${state.toLocaleLowerCase('fr')}`}
      style={[styles.serverRow, !first && styles.divided]}
      onPress={() => {
        router.push(`/services/${encodeURIComponent(server.id)}`);
      }}
    >
      <View style={[styles.dot, { backgroundColor: color }]} />
      <View style={styles.serverText}>
        <Text style={styles.serverName}>{server.name}</Text>
        <View style={styles.serverDetail}>
          <Icon
            icon={server.kind === 'remote' ? Globe : Terminal}
            size={13}
            color={colors.textSecondary}
          />
          <Text style={styles.serverDetailText}>{`${kind} · ${tools}`}</Text>
        </View>
      </View>
      <Text style={[styles.serverState, { color }]}>{state}</Text>
      <Icon icon={ChevronRight} size={iconSize.small} color={colors.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  grow: { flexGrow: 1 },
  explanation: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
  },
  empty: {
    alignItems: 'center',
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[5],
    gap: spacing[1],
  },
  emptyTitle: {
    marginTop: spacing[2],
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  mono: { fontFamily: fontFamily.mono },
  serverRow: {
    minHeight: SERVER_ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
  divided: { borderTopWidth: 1, borderTopColor: colors.border },
  dot: { width: 8, height: 8, borderRadius: 4 },
  serverText: { flex: 1, minWidth: 0 },
  serverName: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  serverDetail: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  serverDetailText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  serverState: { fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  small: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  bottom: { marginTop: 'auto' },
  strong: { color: colors.text, fontFamily: fontFamily.bold },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retry: {
    minHeight: MIN_TOUCH,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
