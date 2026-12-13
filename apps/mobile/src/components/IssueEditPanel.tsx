import type { ActionArgs } from '@murphy/shared';
import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { issueEdit, MAX_ISSUE_TITLE_LENGTH, type IssueForm } from '../format/actionCard';
import type { ActionOutcome } from '../state/actionCard';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';
import { announcePolitely } from './announcePolitely';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { useSender } from './useSender';

const KINDS = [
  { kind: 'bug', label: 'Bug' },
  { kind: 'feature', label: 'Idée' },
] as const;

export interface IssueEditPanelProps {
  /** What a `pending` issue says now (`issueForm`): where the panel starts. */
  form: IssueForm;
  /** All its arguments: the ones the panel does not edit (its part) are sent back as they are. */
  args: ActionArgs;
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
export function IssueEditPanel({ form: before, args, onSave, onClose }: IssueEditPanelProps) {
  const [form, setForm] = useState(before);
  const { busy, error, setError, send, close } = useSender<ActionOutcome>(onClose);
  const body = useRef<ComponentRef<typeof TextInput>>(null);
  const edit = issueEdit(args, before, form);

  function change(next: Partial<IssueForm>) {
    setForm((current) => ({ ...current, ...next }));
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
      <CountedField
        testID="action-edit-title"
        counterTestID="action-edit-count"
        label="Titre"
        value={form.title}
        max={MAX_ISSUE_TITLE_LENGTH}
        editable={!busy}
        returnKeyType="next"
        onChange={(title) => {
          change({ title });
        }}
        // « Suivant » goes on to the text, keyboard open.
        onSubmit={() => {
          body.current?.focus();
        }}
      />
      <Text style={styles.label}>Texte</Text>
      <TextInput
        ref={body}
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
  body: { flexShrink: 1, minHeight: BODY_MIN_HEIGHT, paddingVertical: spacing[2] },
});
