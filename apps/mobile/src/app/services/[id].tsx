import {
  type McpServer,
  type McpServerDetailResponse,
  type McpTool,
  mcpHeaderNameSchema,
  mcpKeySchema,
} from '@murphy/shared';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import { Alert, AppState, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { mcpApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { RefreshCw, Trash2 } from '../../components/icons';
import { INVALID_HEADER, INVALID_KEY, KeyFields } from '../../components/McpForm';
import {
  MCP_STATE_COLORS,
  McpBox,
  McpButton,
  McpCrash,
  McpSwitch,
  McpTrying,
} from '../../components/McpParts';
import { McpToolRow } from '../../components/McpToolRow';
import { useFocusLoad } from '../../components/useFocusLoad';
import { RefreshFailed } from '../../components/RefreshFailed';
import { serverStateLabel, sinceLabel } from '../../format/mcp';
import { listenForeground } from '../../state/conversations';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** The height of the state's line, as in the maquette. */
const STATE_HEIGHT = 52;

const KEEP_CONFIRM = 'La validation reste demandée : à toi de la couper si tu veux.';

/** A read of the server, with the number of the writes finished when it started. */
interface ServerRead {
  detail: McpServerDetailResponse;
  writesBefore: number;
}

/** A tool as the last write of a switch left it, and that write's number. */
interface Written {
  tool: McpTool;
  writes: number;
}

/** The record without the entry of `name`. */
function without<T>(record: Readonly<Record<string, T>>, name: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([other]) => other !== name));
}

/** What « J'ai lu » leaves under the validation of a tool, by what had changed. */
function readNoteOf(tool: McpTool): string {
  return tool.changes.includes('description')
    ? `Nouvelle description gardée. ${KEEP_CONFIRM}`
    : `Changement lu. ${KEEP_CONFIRM}`;
}

/**
 * Why a server is in error, said by the screen: never the text of the server, but the last line
 * of a local one that stopped, as it wrote it.
 */
function errorTextOf(server: McpServer): ReactNode {
  switch (server.error) {
    case 'refused_key':
      return `${server.name} a refusé la clé : remplace-la pour le reconnecter.`;
    case 'oauth_required':
      return 'Ce serveur demande une connexion par compte (OAuth), que Murphy ne sait pas encore faire.';
    case 'crashed':
      return <McpCrash exitCode={server.exitCode} lastLine={server.lastLine} />;
    case 'local_unavailable':
      return 'Les serveurs locaux ne sont pas installés sur le serveur de Murphy : voir le guide d’installation, sur le PC.';
    case undefined:
      return `${server.name} est en erreur : Murphy ne propose plus ses outils.`;
  }
}

/** What the confirmation of a removal says is erased (maquette MCP, partie 3). */
function removalMessage(server: McpServer): string {
  const cards = 'les cartes de ce serveur qui attendent encore sont annulées.';
  if (server.kind === 'local') {
    return `Murphy n’aura plus ses outils. Ses variables sont effacées, le serveur local est arrêté, et ${cards}`;
  }
  return server.hasKey
    ? `Murphy n’aura plus ses outils. La clé enregistrée est effacée, et ${cards}`
    : `Murphy n’aura plus ses outils, et ${cards}`;
}

/**
 * The screen of an MCP server (#479, maquette MCP, parties 3 and 6): its state, its address or
 * command, its key (never shown: « •••• enregistrée · Remplacer ») or the names of its variables,
 * then its tools with their switches. Each switch is written as it is touched, and goes back with
 * the server's message when refused. Unreachable or in error, its tools are set aside, greyed, with
 * « Réessayer » (and « Modifier » for a local one). « Retirer ce serveur » asks first. Read again
 * on each focus and back to the foreground.
 */
export default function ServiceScreen() {
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  // The writes of the switches finished so far: a read that started before one may hold the
  // value from before it, and does not replace it.
  const writesDone = useRef(0);
  const read = useCallback(async (): Promise<ServerRead> => {
    const writesBefore = writesDone.current;
    return { detail: await mcpApi.server(id), writesBefore };
  }, [id]);
  const { load, retry, reread } = useFocusLoad(read);
  const [written, setWritten] = useState<Readonly<Record<string, Written>>>({});
  // The switch pressed on each tool, shown while it is written.
  const [pending, setPending] = useState<Readonly<Record<string, Partial<McpTool>>>>({});
  const [toolErrors, setToolErrors] = useState<Readonly<Record<string, string>>>({});
  const [acking, setAcking] = useState<string | null>(null);
  const [readNotes, setReadNotes] = useState<Readonly<Record<string, string>>>({});
  const [retrying, setRetrying] = useState(false);
  const [retried, setRetried] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // One removal at a time; and the screen navigates only while it is shown.
  const removing = useRef(false);
  const focused = useRef(false);

  // The key being replaced: typed masked, forgotten once sent or closed.
  const [keyOpen, setKeyOpen] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [headerOpen, setHeaderOpen] = useState(false);
  const [header, setHeader] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [keyRefusal, setKeyRefusal] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState(false);

  // A new focus or foreground drops « dernier essai à l'instant »: the state is read again.
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      setRetried(false);
      const stop = listenForeground(AppState, () => {
        setRetried(false);
        reread();
      });
      return () => {
        focused.current = false;
        stop();
      };
    }, [reread]),
  );

  if (load.stage === 'loading') {
    return (
      <View testID="service-screen" style={styles.screen}>
        <Text style={[styles.explanation, styles.content]}>Chargement…</Text>
      </View>
    );
  }
  if (load.stage === 'failed') {
    return (
      <View testID="service-screen" style={[styles.screen, styles.content]}>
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

  const { detail, writesBefore } = load.value;
  const { server } = detail;
  const tools = detail.tools.map((tool) => {
    const last = written[tool.name];
    const current = last !== undefined && writesBefore < last.writes ? last.tool : tool;
    return { ...current, ...pending[tool.name] };
  });
  // As the maquette counts them: the tools paused by a change; a new tool waits, switched off.
  const toReview = tools.filter((tool) => tool.present && tool.review === 'changed').length;
  const connected = server.state === 'connected';

  function closeKey() {
    setKeyOpen(false);
    setNewKey('');
    setHeader('');
    setHeaderOpen(false);
    setKeyError(null);
    setHeaderError(null);
    setKeyRefusal(null);
  }

  function openKey() {
    closeKey();
    setKeyOpen(true);
    if (server.header !== undefined) {
      setHeaderOpen(true);
      setHeader(server.header);
    }
  }

  async function saveKey() {
    const sentHeader = headerOpen && header.trim() !== '' ? header.trim() : undefined;
    const keyOk = mcpKeySchema.safeParse(newKey).success;
    const headerOk = sentHeader === undefined || mcpHeaderNameSchema.safeParse(sentHeader).success;
    setKeyError(keyOk ? null : INVALID_KEY);
    setHeaderError(headerOk ? null : INVALID_HEADER);
    setKeyRefusal(null);
    if (!keyOk || !headerOk) return;
    setSavingKey(true);
    try {
      await mcpApi.replaceKey(id, {
        key: newKey,
        ...(sentHeader === undefined ? {} : { header: sentHeader }),
      });
      closeKey();
      reread();
    } catch (error) {
      const failure = failureOf(error);
      if (failure.kind === 'server' && failure.reason === 'invalid_header') {
        setHeaderError(failure.message);
      } else {
        setKeyRefusal(failureMessage(failure));
      }
    } finally {
      setSavingKey(false);
    }
  }

  /** Shows the change at once and writes it; refused, the switch goes back with the reason. */
  async function toggle(tool: McpTool, field: 'enabled' | 'confirm') {
    if (pending[tool.name] !== undefined) return;
    const next = !tool[field];
    setToolErrors((current) => without(current, tool.name));
    setPending((current) => ({ ...current, [tool.name]: { [field]: next } }));
    // What « J'ai lu » said is past once the tool is touched again.
    setReadNotes((current) => without(current, tool.name));
    try {
      const stored = await mcpApi.updateTool(id, tool.name, { [field]: next });
      writesDone.current += 1;
      const writes = writesDone.current;
      setWritten((current) => ({ ...current, [tool.name]: { tool: stored, writes } }));
    } catch (error) {
      writesDone.current += 1;
      setToolErrors((current) => ({
        ...current,
        [tool.name]: failureMessage(failureOf(error)),
      }));
    }
    setPending((current) => without(current, tool.name));
    reread();
  }

  async function ack(tool: McpTool) {
    if (acking !== null) return;
    setAcking(tool.name);
    setToolErrors((current) => without(current, tool.name));
    try {
      const stored = await mcpApi.ack(id, tool.name);
      writesDone.current += 1;
      const writes = writesDone.current;
      setWritten((current) => ({ ...current, [tool.name]: { tool: stored, writes } }));
      setReadNotes((current) => ({ ...current, [tool.name]: readNoteOf(tool) }));
    } catch (error) {
      setToolErrors((current) => ({
        ...current,
        [tool.name]: failureMessage(failureOf(error)),
      }));
    }
    setAcking(null);
    reread();
  }

  async function retryServer() {
    setRetrying(true);
    setActionError(null);
    try {
      const state = await mcpApi.retry(id, server.kind);
      setRetried(state.state !== 'connected');
    } catch (error) {
      setActionError(failureMessage(failureOf(error)));
    }
    setRetrying(false);
    reread();
  }

  /** Removes the server; one already removed (404) counts as removed. Then back to the list. */
  async function remove() {
    if (removing.current) return;
    removing.current = true;
    setActionError(null);
    try {
      await mcpApi.remove(id);
    } catch (error) {
      const failure = failureOf(error);
      if (failure.kind !== 'server' || failure.status !== 404) {
        removing.current = false;
        setActionError(failureMessage(failure));
        return;
      }
    }
    if (!focused.current) return;
    if (router.canGoBack()) router.back();
    else router.replace('/services');
  }

  function confirmRemoval() {
    Alert.alert(`Retirer « ${server.name} » ?`, removalMessage(server), [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Retirer',
        style: 'destructive',
        onPress: () => {
          void remove();
        },
      },
    ]);
  }

  // The right of the state's line: what to review, since when it is unreachable, or its kind.
  const kind = server.kind === 'remote' ? 'En ligne' : 'Local';
  let stateDetail: { text: string; color: string };
  if (connected && toReview > 0) {
    stateDetail = {
      text: `${String(toReview)} ${toReview > 1 ? 'outils' : 'outil'} à revoir`,
      color: colors.warning,
    };
  } else if (server.state === 'unreachable') {
    stateDetail = {
      text: retried ? 'dernier essai à l’instant' : sinceLabel(server.stateSince, Date.now()),
      color: colors.warning,
    };
  } else if (server.state === 'error') {
    stateDetail = { text: kind, color: colors.danger };
  } else {
    stateDetail = { text: kind, color: colors.success };
  }

  return (
    <ScrollView
      testID="service-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      <Stack.Screen options={{ title: server.name }} />
      {load.refreshFailed === true && <RefreshFailed onRetry={retry} />}
      <View style={styles.card}>
        <View testID="service-state" accessible style={styles.state}>
          <View style={[styles.dot, { backgroundColor: MCP_STATE_COLORS[server.state] }]} />
          <Text style={styles.stateTitle}>
            {retrying ? 'Connexion…' : serverStateLabel(server.state)}
          </Text>
          <Text style={[styles.stateDetail, { color: stateDetail.color }]}>{stateDetail.text}</Text>
        </View>
        {server.kind === 'remote' ? (
          <>
            <Line name="Adresse" value={server.address ?? ''} mono />
            {server.header !== undefined && <Line name="En-tête" value={server.header} mono />}
            <Line
              name="Clé"
              value={server.hasKey ? '•••• enregistrée' : 'Aucune'}
              last
              link={{
                text: server.hasKey ? 'Remplacer' : 'Ajouter',
                label: server.hasKey ? 'Remplacer la clé' : 'Ajouter une clé',
                onPress: openKey,
              }}
            />
          </>
        ) : (
          <>
            <Line name="Commande" value={server.command ?? ''} mono />
            <Line
              name="Variables"
              value={server.env.length === 0 ? 'Aucune' : server.env.join(', ')}
              mono={server.env.length > 0}
              last
            />
          </>
        )}
      </View>

      {keyOpen && (
        <View style={[styles.card, styles.keyCard]}>
          <KeyFields
            keyLabel="Nouvelle clé"
            keyValue={newKey}
            onKey={(value) => {
              setNewKey(value);
              setKeyError(null);
            }}
            keyError={keyError}
            headerOpen={headerOpen}
            onToggleHeader={() => {
              setHeaderOpen((open) => !open);
              setHeaderError(null);
            }}
            header={header}
            onHeader={(value) => {
              setHeader(value);
              setHeaderError(null);
            }}
            headerError={headerError}
          />
          {savingKey && <McpTrying name={server.name} />}
          {keyRefusal !== null && (
            <McpBox tone="danger" testID="key-error">
              {keyRefusal}
            </McpBox>
          )}
          <View style={styles.buttons}>
            <View style={styles.flex}>
              <McpButton label="Annuler" kind="secondary" onPress={closeKey} />
            </View>
            <View style={styles.flex}>
              <McpButton
                label="Enregistrer"
                accessibilityLabel="Enregistrer la clé"
                kind="primary"
                disabled={savingKey}
                busy={savingKey}
                onPress={() => void saveKey()}
              />
            </View>
          </View>
        </View>
      )}

      {server.state === 'unreachable' && (
        <>
          <McpBox tone="warning" testID="service-box">
            {server.name} ne répond pas. Murphy ne propose plus ses outils tant qu’il ne répond pas
            ; il réessaie tout seul toutes les 5 minutes.
          </McpBox>
          <McpButton
            label={retrying ? 'Essai en cours…' : 'Réessayer'}
            accessibilityLabel="Réessayer"
            kind="secondary"
            icon={RefreshCw}
            disabled={retrying}
            busy={retrying}
            onPress={() => void retryServer()}
          />
        </>
      )}
      {server.state === 'error' && (
        <>
          <McpBox tone="danger" testID="service-box">
            {errorTextOf(server)}
          </McpBox>
          <View style={styles.buttons}>
            <View style={styles.flex}>
              <McpButton
                label={retrying ? 'Essai en cours…' : 'Réessayer'}
                accessibilityLabel="Réessayer"
                kind="secondary"
                icon={RefreshCw}
                disabled={retrying}
                busy={retrying}
                onPress={() => void retryServer()}
              />
            </View>
            {server.kind === 'local' && (
              <View style={styles.flex}>
                <McpButton
                  label="Modifier"
                  kind="secondary"
                  onPress={() => {
                    router.push({ pathname: '/services/add', params: { edit: server.id } });
                  }}
                />
              </View>
            )}
          </View>
        </>
      )}

      {connected ? (
        <View style={styles.card}>
          <Text style={styles.section}>{`Outils (${String(tools.length)})`}</Text>
          {tools.length === 0 && <Text style={styles.noTool}>Aucun outil</Text>}
          {tools.map((tool) => (
            <McpToolRow
              key={tool.name}
              tool={tool}
              busy={pending[tool.name] !== undefined}
              acking={acking === tool.name}
              error={toolErrors[tool.name] ?? null}
              readNote={readNotes[tool.name] ?? null}
              onToggleEnabled={() => void toggle(tool, 'enabled')}
              onToggleConfirm={() => void toggle(tool, 'confirm')}
              onAck={() => void ack(tool)}
            />
          ))}
        </View>
      ) : (
        tools.length > 0 && (
          <View style={[styles.card, styles.aside]}>
            <Text style={styles.section}>{`Outils connus (${String(tools.length)})`}</Text>
            {tools.map((tool) => (
              <View key={tool.name} style={styles.asideTool}>
                <Text style={styles.asideName}>{tool.name}</Text>
                <McpSwitch label={tool.name} checked={tool.enabled} disabled onPress={noop} />
              </View>
            ))}
          </View>
        )
      )}

      {connected && (
        <Text style={styles.explanation}>
          Un outil coupé n’est pas proposé à Murphy. Avec validation, Murphy te montre une carte
          avant chaque appel.
        </Text>
      )}
      {actionError !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {actionError}
        </Text>
      )}
      <McpButton label="Retirer ce serveur" kind="danger" icon={Trash2} onPress={confirmRemoval} />
    </ScrollView>
  );
}

function noop() {
  // The switches of a server set aside wait for it: they do nothing.
}

/** A line of the server's card: « Adresse », « Clé »… with, on the right, a link. */
function Line({
  name,
  value,
  mono = false,
  last = false,
  link,
}: {
  name: string;
  value: string;
  mono?: boolean;
  last?: boolean;
  link?: { text: string; label: string; onPress: () => void };
}) {
  return (
    <View style={[styles.line, !last && styles.lineDivided]}>
      <Text style={styles.lineName}>{name}</Text>
      <Text numberOfLines={1} style={[styles.lineValue, mono && styles.mono]}>
        {value}
      </Text>
      {link !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={link.label}
          style={styles.lineLink}
          onPress={link.onPress}
        >
          <Text style={styles.lineLinkText}>{link.text}</Text>
        </Pressable>
      )}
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
  keyCard: { padding: spacing[3], gap: spacing[2] },
  aside: { opacity: 0.5 },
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
  stateDetail: { marginLeft: 'auto', fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  line: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingLeft: spacing[3],
  },
  lineDivided: { borderBottomWidth: 1, borderBottomColor: colors.border },
  lineName: {
    width: 72,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  lineValue: {
    flex: 1,
    paddingRight: spacing[3],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 14,
  },
  mono: { fontFamily: fontFamily.mono, fontSize: fontSize.caption },
  lineLink: { minHeight: MIN_TOUCH, justifyContent: 'center', paddingHorizontal: spacing[3] },
  lineLinkText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: 14 },
  section: {
    paddingHorizontal: spacing[3],
    paddingTop: spacing[3],
    paddingBottom: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  noTool: {
    paddingHorizontal: spacing[3],
    paddingBottom: spacing[3],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  asideTool: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  asideName: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.mono,
    fontSize: 14.5,
  },
  buttons: { flexDirection: 'row', gap: spacing[2] },
  flex: { flex: 1 },
  explanation: {
    marginHorizontal: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: 15,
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
