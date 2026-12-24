import {
  MAX_MCP_SERVER_NAME_LENGTH,
  type McpServerDetailResponse,
  mcpHeaderNameSchema,
  mcpKeySchema,
  parseMcpUrl,
} from '@murphy/shared';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { mcpApi } from '../../api';
import { failureMessage, failureOf, type ApiFailure } from '../../api/errors';
import { Icon } from '../../components/Icon';
import { Globe, Terminal } from '../../components/icons';
import {
  EnvFields,
  FieldHelp,
  INVALID_HEADER,
  INVALID_KEY,
  KeyFields,
  McpField,
  newEnvDraft,
  type EnvDraft,
} from '../../components/McpForm';
import { McpBox, McpButton, McpCrash, McpTrying } from '../../components/McpParts';
import { useFocusRead } from '../../components/useFocusRead';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../../theme';

type Kind = 'remote' | 'local';

/** The refusals of the form, field by field; `box` is said in the red box under the fields. */
interface Errors {
  name?: string;
  url?: string;
  key?: string;
  header?: string;
  command?: string;
  env?: string;
  box?: string;
  /** A local server that stopped as it started: its exit code and last line, said in the box. */
  crash?: { exitCode?: number | undefined; lastLine?: string | undefined };
}

const NO_NAME = 'Donne un nom au serveur.';
const INVALID_URL = 'L’adresse doit commencer par https://.';
const INVALID_COMMAND = 'La commande doit commencer par npx ou uvx.';
const INVALID_ENV_NAME = 'Nom de variable invalide : majuscules, chiffres et _ (DICO_CLE).';
const NO_ENV_VALUE = 'Donne une valeur à chaque nouvelle variable.';
const NOT_INSTALLED =
  'Les serveurs locaux ne sont pas installés sur le serveur de Murphy : voir le guide d’installation, sur le PC.';

const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;

/** A command Murphy may start: `npx` or `uvx` first. The server checks it all again. */
function commandOk(command: string): boolean {
  const first = command.trim().split(/\s+/)[0];
  return first === 'npx' || first === 'uvx';
}

/** The field under which a refusal of the server is said, by its `reason`. */
const FIELD_OF_REASON: ReadonlyMap<string, keyof Errors> = new Map([
  ['duplicate_name', 'name'],
  ['invalid_url', 'url'],
  ['private_address', 'url'],
  ['invalid_header', 'header'],
  ['invalid_command', 'command'],
  ['invalid_env', 'env'],
]);

/** Where a refusal of the server is said, by its `reason`: under a field, or in the red box. */
function errorsOf(failure: ApiFailure): Errors {
  const reason = failure.kind === 'server' ? failure.reason : undefined;
  const field = reason === undefined ? undefined : FIELD_OF_REASON.get(reason);
  if (failure.kind === 'server' && reason === 'crashed') {
    return {
      box: failureMessage(failure),
      crash: { exitCode: failure.exitCode, lastLine: failure.lastLine },
    };
  }
  return { [field ?? 'box']: failureMessage(failure) };
}

/** The variables that go: those with a name; a line left wholly empty is dropped. */
function filledVars(vars: readonly EnvDraft[]): EnvDraft[] {
  return vars.filter((draft) => draft.name.trim() !== '' || draft.value !== '');
}

/**
 * « Ajouter un serveur » (#479, maquette MCP, partie 2): « En ligne » (name, address, optional key
 * masked, « Autre en-tête ») or « Local » (name, command, variables in pairs name / masked value).
 * The form checks the shape at once; « Ajouter » tries the server and reads its tools, « Connexion
 * à … » meanwhile (up to 2 min 30 for a local one). Refused, nothing is saved and every field keeps
 * what was typed, the key too (masked); added, the server's screen opens and the secrets typed are
 * forgotten. Local servers not installed on the server: a grey box instead of the local fields.
 *
 * With `?edit=<id>`, « Modifier » of a local server: its command and the names of its variables,
 * their values empty: left empty, a value keeps the saved one.
 */
export default function AddServiceScreen() {
  const insets = useSafeAreaInsets();
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  const editing = typeof edit === 'string' && edit !== '' ? edit : null;
  const readList = useCallback(() => mcpApi.list(), []);
  const list = useFocusRead(readList);
  const [kind, setKind] = useState<Kind>(editing === null ? 'remote' : 'local');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [headerOpen, setHeaderOpen] = useState(false);
  const [header, setHeader] = useState('');
  const [command, setCommand] = useState('');
  const [vars, setVars] = useState<EnvDraft[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [trying, setTrying] = useState(false);
  // A 409 `local_unavailable` says it even when the list could not be read.
  const [localRefused, setLocalRefused] = useState(false);
  // « Modifier »: the names of the saved variables, whose value left empty is kept.
  const [savedNames, setSavedNames] = useState<ReadonlySet<string>>(() => new Set());
  // The answer of a try navigates only while the form is shown: left, it stays where it is.
  const focused = useRef(false);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );
  // « Modifier »: the server is read first; `null` once read (or when adding), else its state.
  const [editLoad, setEditLoad] = useState<{ failed: string | null } | null>(
    editing === null ? null : { failed: null },
  );

  // « Modifier »: the server's command and the names of its variables, values left empty.
  useEffect(() => {
    if (editing === null) return undefined;
    let current = true;
    mcpApi.server(editing).then(
      ({ server }: McpServerDetailResponse) => {
        if (!current) return;
        setName(server.name);
        setCommand(server.command ?? '');
        setVars(server.env.map((envName) => newEnvDraft(envName)));
        setSavedNames(new Set(server.env));
        setEditLoad(null);
      },
      (error: unknown) => {
        if (current) setEditLoad({ failed: failureMessage(failureOf(error)) });
      },
    );
    return () => {
      current = false;
    };
  }, [editing]);

  const localUnavailable = localRefused || list?.localAvailable === false;
  const blocked = trying || (kind === 'local' && localUnavailable && editing === null);

  function clearSecrets() {
    setKey('');
    setVars((current) => current.map((draft) => ({ ...draft, value: '' })));
  }

  /** The refusals the form sees itself, before anything is sent. */
  function check(): Errors {
    const found: Errors = {};
    if (name.trim() === '') found.name = NO_NAME;
    if (kind === 'remote') {
      if (parseMcpUrl(url.trim()) === null) found.url = INVALID_URL;
      if (key !== '' && !mcpKeySchema.safeParse(key).success) found.key = INVALID_KEY;
      const sentHeader = header.trim();
      if (headerOpen && key !== '' && sentHeader !== '') {
        if (!mcpHeaderNameSchema.safeParse(sentHeader).success) found.header = INVALID_HEADER;
      }
    } else {
      if (!commandOk(command)) found.command = INVALID_COMMAND;
      const filled = filledVars(vars);
      if (filled.some((draft) => !ENV_NAME.test(draft.name.trim()))) {
        found.env = INVALID_ENV_NAME;
      } else if (
        // A variable without a value: refused at the adding; when editing, kept if it has one.
        filled.some(
          (draft) => draft.value === '' && (editing === null || !savedNames.has(draft.name.trim())),
        )
      ) {
        found.env = NO_ENV_VALUE;
      }
    }
    return found;
  }

  async function submit() {
    if (blocked) return;
    const found = check();
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setTrying(true);
    try {
      if (editing !== null) {
        await mcpApi.updateLocal(editing, {
          command: command.trim(),
          env: filledVars(vars).map((draft) => ({
            name: draft.name.trim(),
            ...(draft.value === '' ? {} : { value: draft.value }),
          })),
        });
        clearSecrets();
        if (!focused.current) return;
        if (router.canGoBack()) router.back();
        else router.replace(`/services/${encodeURIComponent(editing)}`);
        return;
      }
      const sentHeader = headerOpen && key !== '' && header.trim() !== '' ? header.trim() : null;
      const added =
        kind === 'remote'
          ? await mcpApi.add({
              kind: 'remote',
              name: name.trim(),
              url: url.trim(),
              ...(key === '' ? {} : { key }),
              ...(sentHeader === null ? {} : { header: sentHeader }),
            })
          : await mcpApi.add({
              kind: 'local',
              name: name.trim(),
              command: command.trim(),
              env: filledVars(vars).map((draft) => ({
                name: draft.name.trim(),
                value: draft.value,
              })),
            });
      clearSecrets();
      if (focused.current) router.replace(`/services/${encodeURIComponent(added.server.id)}`);
    } catch (error) {
      const failure = failureOf(error);
      // Adding, « Local » shows the grey box; editing, the refusal goes in the red box.
      if (failure.kind === 'server' && failure.reason === 'local_unavailable' && editing === null) {
        setLocalRefused(true);
      } else {
        setErrors(errorsOf(failure));
      }
    } finally {
      setTrying(false);
    }
  }

  const title = editing === null ? 'Ajouter un serveur' : 'Modifier le serveur';

  if (editLoad !== null) {
    return (
      <View testID="services-add-screen" style={[styles.screen, styles.content]}>
        <Stack.Screen options={{ title }} />
        <Text
          accessibilityLiveRegion="polite"
          style={editLoad.failed === null ? styles.help : styles.errorText}
        >
          {editLoad.failed ?? 'Chargement…'}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView
      testID="services-add-screen"
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        styles.grow,
        { paddingBottom: insets.bottom + spacing[4] },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen options={{ title }} />
      {editing === null ? (
        <View style={styles.seg}>
          <Segment
            label="En ligne"
            icon={Globe}
            selected={kind === 'remote'}
            disabled={trying}
            onPress={() => {
              setKind('remote');
              setErrors({});
            }}
          />
          <Segment
            label="Local"
            icon={Terminal}
            selected={kind === 'local'}
            disabled={trying}
            onPress={() => {
              setKind('local');
              setErrors({});
            }}
          />
        </View>
      ) : (
        <Text style={styles.editName}>{name}</Text>
      )}

      {kind === 'local' && localUnavailable && editing === null ? (
        <McpBox tone="off" testID="local-unavailable">
          {NOT_INSTALLED}
        </McpBox>
      ) : (
        <View style={styles.fields}>
          {editing === null && (
            <McpField
              label="Nom"
              testID="service-name"
              value={name}
              onChangeText={(value) => {
                // Counted in characters, as the server does: an emoji is never cut in two.
                setName(Array.from(value).slice(0, MAX_MCP_SERVER_NAME_LENGTH).join(''));
              }}
              error={errors.name ?? null}
              editable={!trying}
            />
          )}
          {kind === 'remote' ? (
            <>
              <McpField
                label="Adresse"
                testID="service-url"
                value={url}
                onChangeText={setUrl}
                mono
                keyboardType="url"
                placeholder="https://"
                error={errors.url ?? null}
                editable={!trying}
              />
              <KeyFields
                keyLabel="Clé (facultative)"
                keyValue={key}
                onKey={setKey}
                keyError={errors.key ?? null}
                headerOpen={headerOpen}
                onToggleHeader={() => {
                  setHeaderOpen((open) => !open);
                }}
                header={header}
                onHeader={setHeader}
                headerError={errors.header ?? null}
                disabled={trying}
              />
            </>
          ) : (
            <>
              <McpField
                label="Commande"
                testID="service-command"
                value={command}
                onChangeText={setCommand}
                mono
                placeholder="npx -y paquet@1.2.3"
                error={errors.command ?? null}
                editable={!trying}
              />
              <FieldHelp>
                Seulement <Text style={styles.code}>npx</Text> ou{' '}
                <Text style={styles.code}>uvx</Text>. Lancée dans un conteneur à part, sans accès
                aux données de Murphy. Mets les secrets dans les variables, jamais dans la commande
                : les autres serveurs locaux la voient.
              </FieldHelp>
              <EnvFields
                vars={vars}
                onChange={setVars}
                error={errors.env ?? null}
                {...(editing === null ? {} : { savedNames })}
                disabled={trying}
              />
            </>
          )}
        </View>
      )}

      {trying && (
        <View style={styles.card}>
          <McpTrying name={name.trim()} />
          {kind === 'local' && (
            <Text style={styles.tryingHelp}>
              Un serveur local télécharge son paquet au premier lancement : jusqu’à 2 minutes.
            </Text>
          )}
        </View>
      )}
      {errors.box !== undefined && (
        <McpBox tone="danger" testID="add-error">
          {errors.crash === undefined ? errors.box : <McpCrash {...errors.crash} />}
        </McpBox>
      )}

      <View style={styles.bottom}>
        <McpButton
          label={editing === null ? 'Ajouter' : 'Enregistrer'}
          testID="service-submit"
          kind="primary"
          disabled={blocked}
          busy={trying}
          onPress={() => void submit()}
        />
      </View>
    </ScrollView>
  );
}

/** One half of « En ligne » / « Local ». */
function Segment({
  label,
  icon,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  icon: typeof Globe;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      style={[styles.segment, selected && styles.segmentOn]}
      onPress={onPress}
    >
      <Icon icon={icon} size={16} color={selected ? colors.textStrong : colors.textSecondary} />
      <Text style={[styles.segmentText, selected && styles.segmentTextOn]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  grow: { flexGrow: 1 },
  fields: { gap: spacing[2] },
  seg: {
    flexDirection: 'row',
    padding: 3,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  segment: {
    flex: 1,
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 7,
  },
  segmentOn: {
    backgroundColor: colors.userBubble,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  segmentText: { color: colors.textSecondary, fontFamily: fontFamily.semiBold, fontSize: 15 },
  segmentTextOn: { color: colors.textStrong },
  editName: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  code: { fontFamily: fontFamily.mono, fontSize: 12, color: colors.text },
  help: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
  },
  tryingHelp: {
    paddingBottom: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  bottom: { marginTop: 'auto' },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
