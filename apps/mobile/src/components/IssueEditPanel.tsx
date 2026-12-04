import type { Action, ActionArgs } from '@murphy/shared';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { issueEdit, issueForm, MAX_ISSUE_TITLE_LENGTH, type IssueForm } from '../format/actionCard';
import { countedLength } from '../format/textLength';
import type { ActionOutcome } from '../state/actionCard';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { announcePolitely } from './announcePolitely';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { useSender } from './MemoryPanel';

const KINDS = [
  { kind: 'bug', label: 'Bug' },
  { kind: 'feature', label: 'Idée' },
] as const;

export interface IssueEditPanelProps {
  /** A `pending` issue. */
  action: Action;
  /** Sends the new arguments: the card shows what the server gives back. */
  onSave: (args: ActionArgs) => Promise<ActionOutcome>;
  onClose: () => void;
}

/**
 * The panel « Modifier » of an issue (mockup A): bug or idea, the title with its counter, the
 * text. « Enregistrer » waits for the server, which checks them again (a secret is refused with
 * its message); the card then still waits for « Créer ». Modal, at the top for the keyboard: the
 * system's back closes it without changing anything, except while the server is answering.
 */
export function IssueEditPanel({ action, onSave, onClose }: IssueEditPanelProps) {
  const [form, setForm] = useState<IssueForm | null>(() => issueForm(action));
  const { busy, error, setError, send, close } = useSender(onClose);
  if (form === null) return null;
  const edit = issueEdit(action, form);
  const length = countedLength(form.title);

  function change(next: Partial<IssueForm>) {
    setForm((current) => (current === null ? current : { ...current, ...next }));
    setError(null);
  }

  function save() {
    if (!edit.changed || !edit.valid) return;
    void send(async () => {
      const outcome = await onSave(edit.args);
      if (outcome.ok) {
        onClose();
        announcePolitely('Proposition modifiée');
      }
      return outcome;
    });
  }

  return (
    <BottomSheet testID="action-edit" title="Modifier l’issue" atTop onClose={close}>
      <Text style={styles.label}>Type</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Type" style={styles.kinds}>
        {KINDS.map(({ kind, label }) => {
          const checked = form.kind === kind;
          return (
            <Pressable
              key={kind}
              testID={`action-edit-kind-${kind}`}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked, disabled: busy }}
              disabled={busy}
              style={[styles.kind, checked && styles.kindChecked]}
              onPress={() => {
                change({ kind });
              }}
            >
              <Text style={[styles.kindText, checked && styles.kindTextChecked]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.label}>Titre</Text>
      <TextInput
        testID="action-edit-title"
        accessibilityLabel="Titre"
        style={sheetStyles.input}
        value={form.title}
        onChangeText={(title) => {
          change({ title });
        }}
        editable={!busy}
        autoFocus
        returnKeyType="next"
      />
      <Text
        testID="action-edit-count"
        accessibilityLabel={`${String(length)} caractères sur ${String(MAX_ISSUE_TITLE_LENGTH)}`}
        style={[styles.counter, length > MAX_ISSUE_TITLE_LENGTH && styles.counterOver]}
      >{`${String(length)} / ${String(MAX_ISSUE_TITLE_LENGTH)}`}</Text>
      <Text style={styles.label}>Texte</Text>
      <TextInput
        testID="action-edit-body"
        accessibilityLabel="Texte"
        style={[sheetStyles.input, styles.body]}
        value={form.body}
        onChangeText={(body) => {
          change({ body });
        }}
        editable={!busy}
        multiline
        textAlignVertical="top"
      />
      <SheetError testID="action-edit-error" message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction testID="action-edit-cancel" label="Annuler" disabled={busy} onPress={close} />
        <SheetAction
          testID="action-edit-save"
          label="Enregistrer"
          busy={busy}
          disabled={!edit.changed || !edit.valid}
          onPress={save}
        />
      </View>
    </BottomSheet>
  );
}

const BODY_MIN_HEIGHT = 120;

const styles = StyleSheet.create({
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  kinds: { flexDirection: 'row', gap: spacing[1] + 2 },
  kind: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  kindChecked: { borderColor: colors.accentDim, backgroundColor: colors.accentDim },
  kindText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  kindTextChecked: { color: colors.accent },
  counter: {
    alignSelf: 'flex-end',
    marginTop: -spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  counterOver: { color: colors.danger },
  body: { minHeight: BODY_MIN_HEIGHT, paddingVertical: spacing[2] },
});
