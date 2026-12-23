import { MAX_MCP_ENV_VARS } from '@murphy/shared';
import type { ReactNode } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
} from 'react-native';

import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { Icon } from './Icon';
import { Plus, X } from './icons';

/**
 * The fields of Réglages › Services (#479, maquette MCP, partie 2): a labelled field, the key and
 * its « Autre en-tête », the variables in pairs name / masked value. A key and a value are typed
 * masked (`secureTextEntry`) and never shown again: the screens forget them once sent.
 */

export interface McpFieldProps {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  /** Masked: a key, the value of a variable. */
  secure?: boolean;
  mono?: boolean;
  /** The refusal of this field, in red under it, its border red too. */
  error?: string | null;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  editable?: boolean;
  /** Without the label above it: a field of a pair, its label said to screen readers alone. */
  bare?: boolean;
  /** Typed in capitals: the name of a variable. */
  capitals?: boolean;
  /** The field's test id, for the Maestro flows. */
  testID?: string;
}

export function McpField({
  label,
  value,
  onChangeText,
  secure = false,
  mono = false,
  error = null,
  placeholder,
  keyboardType,
  editable = true,
  bare = false,
  capitals = false,
  testID,
}: McpFieldProps) {
  const input = (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      value={value}
      onChangeText={onChangeText}
      secureTextEntry={secure}
      editable={editable}
      placeholder={placeholder}
      placeholderTextColor={colors.textSecondary}
      keyboardType={keyboardType}
      autoCapitalize={capitals ? 'characters' : 'none'}
      autoCorrect={false}
      // A key or a value is never offered to the keyboard's suggestions nor to a password manager.
      autoComplete="off"
      importantForAutofill="no"
      style={[
        styles.input,
        mono && styles.mono,
        bare && styles.bare,
        error !== null && styles.inputBad,
        !editable && styles.inputOff,
      ]}
    />
  );
  if (bare) return input;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {input}
      {error !== null && <FieldError text={error} />}
    </View>
  );
}

/** A refusal under a field, said politely by screen readers. */
function FieldError({ text }: { text: string }) {
  return (
    <Text accessibilityLiveRegion="polite" style={styles.error}>
      {text}
    </Text>
  );
}

/** A help line under a field, small and grey. */
export function FieldHelp({ children }: { children: ReactNode }) {
  return <Text style={styles.help}>{children}</Text>;
}

/** A key the server would refuse: not printable, or with a line break. */
export const INVALID_KEY = 'Clé invalide.';

/** A header that cannot carry the key (`Host`, `Content-*`…), as the server says it. */
export const INVALID_HEADER = 'Cet en-tête ne peut pas porter la clé.';

export interface KeyFieldsProps {
  keyLabel: string;
  keyValue: string;
  onKey: (value: string) => void;
  keyError?: string | null;
  headerOpen: boolean;
  onToggleHeader: () => void;
  header: string;
  onHeader: (value: string) => void;
  headerError?: string | null;
  /** While the server is tried: nothing changes. */
  disabled?: boolean;
}

/**
 * The key of an online server, masked, sent in `Authorization: Bearer …`; « Autre en-tête » opens
 * the name of a header that receives the key alone (`X-API-Key`), « Bearer par défaut » closes it.
 */
export function KeyFields({
  keyLabel,
  keyValue,
  onKey,
  keyError = null,
  headerOpen,
  onToggleHeader,
  header,
  onHeader,
  headerError = null,
  disabled = false,
}: KeyFieldsProps) {
  return (
    <>
      <McpField
        label={keyLabel}
        value={keyValue}
        onChangeText={onKey}
        secure
        error={keyError}
        editable={!disabled}
      />
      <View style={styles.helpRow}>
        <Text style={styles.help}>
          Envoyée dans l’en-tête <Text style={styles.code}>Authorization: Bearer …</Text> ·
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={headerOpen ? 'Bearer par défaut' : 'Autre en-tête'}
          accessibilityState={{ expanded: headerOpen, disabled }}
          disabled={disabled}
          style={styles.link}
          onPress={onToggleHeader}
        >
          <Text style={styles.linkText}>{headerOpen ? 'Bearer par défaut' : 'Autre en-tête'}</Text>
        </Pressable>
      </View>
      {headerOpen && (
        <>
          <McpField
            label="Nom de l’en-tête"
            value={header}
            onChangeText={onHeader}
            mono
            placeholder="X-API-Key"
            error={headerError}
            editable={!disabled}
          />
          <FieldHelp>La clé est alors envoyée seule, sans « Bearer ».</FieldHelp>
        </>
      )}
    </>
  );
}

/** A variable of a local server as typed: `id` keeps its fields apart while others are removed. */
export interface EnvDraft {
  id: number;
  name: string;
  value: string;
}

export interface EnvFieldsProps {
  vars: readonly EnvDraft[];
  onChange: (vars: EnvDraft[]) => void;
  error?: string | null;
  /**
   * Editing a saved server: the names of its variables, whose value left empty keeps the saved
   * one. A new or renamed variable needs its value.
   */
  savedNames?: ReadonlySet<string>;
  /** While the server is tried: nothing changes. */
  disabled?: boolean;
}

let nextEnvId = 1;

/** A new empty variable, with an id no other has. */
export function newEnvDraft(name = ''): EnvDraft {
  nextEnvId += 1;
  return { id: nextEnvId, name, value: '' };
}

/**
 * The variables of a local server: one line per pair, a name and a masked value, « × » to remove
 * it, « Ajouter une variable » under them (20 at most).
 */
export function EnvFields({
  vars,
  onChange,
  error = null,
  savedNames,
  disabled = false,
}: EnvFieldsProps) {
  function update(id: number, change: Partial<EnvDraft>) {
    onChange(vars.map((draft) => (draft.id === id ? { ...draft, ...change } : draft)));
  }
  return (
    <View style={styles.field}>
      <Text style={styles.label}>Variables d’environnement (facultatives)</Text>
      {vars.map((draft, index) => {
        const number = String(index + 1);
        const valueLabel =
          draft.name.trim() === '' ? `Valeur de la variable ${number}` : `Valeur de ${draft.name}`;
        return (
          <View key={draft.id} style={styles.envRow}>
            <View style={styles.envCell}>
              <McpField
                bare
                mono
                capitals
                editable={!disabled}
                label={`Nom de la variable ${number}`}
                testID={`env-name-${number}`}
                value={draft.name}
                placeholder="NOM"
                onChangeText={(value) => {
                  update(draft.id, { name: value });
                }}
              />
            </View>
            <View style={styles.envCell}>
              <McpField
                bare
                mono
                secure
                editable={!disabled}
                label={valueLabel}
                testID={`env-value-${number}`}
                value={draft.value}
                placeholder={savedNames?.has(draft.name.trim()) === true ? 'Inchangée' : 'Valeur'}
                onChangeText={(value) => {
                  update(draft.id, { value });
                }}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Retirer la variable"
              accessibilityState={{ disabled }}
              disabled={disabled}
              style={styles.remove}
              onPress={() => {
                onChange(vars.filter((other) => other.id !== draft.id));
              }}
            >
              <Icon icon={X} size={iconSize.small} color={colors.textSecondary} />
            </Pressable>
          </View>
        );
      })}
      {savedNames !== undefined && savedNames.size > 0 && (
        <FieldHelp>Une valeur laissée vide garde celle qui est enregistrée.</FieldHelp>
      )}
      {error !== null && <FieldError text={error} />}
      {vars.length < MAX_MCP_ENV_VARS && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ajouter une variable"
          accessibilityState={{ disabled }}
          disabled={disabled}
          style={styles.addVar}
          onPress={() => {
            onChange([...vars, newEnvDraft()]);
          }}
        >
          <Icon icon={Plus} size={iconSize.small} color={colors.accent} />
          <Text style={styles.addVarText}>Ajouter une variable</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: spacing[2] },
  label: {
    marginTop: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  mono: { fontFamily: fontFamily.mono, fontSize: 14 },
  bare: { fontSize: fontSize.caption },
  inputBad: { borderColor: colors.danger },
  inputOff: { color: colors.textSecondary },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  help: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  helpRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing[1] },
  code: { fontFamily: fontFamily.mono, fontSize: 12, color: colors.text },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  linkText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  envRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  envCell: { flex: 1, minWidth: 0 },
  remove: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addVar: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing[1],
  },
  addVarText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: 14 },
});
