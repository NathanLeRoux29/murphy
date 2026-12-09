import { listNameSchema, MAX_LIST_NAME_LENGTH } from '@murphy/shared';
import { useState } from 'react';
import { Text, View } from 'react-native';

import type { ListOutcome } from '../api/lists';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { useSender } from './useSender';

export interface ListNamePanelProps {
  /** The panel's and the field's ids: `<testID>-panel` and `<testID>-name`. */
  testID: string;
  /** « Nouvelle liste », or the list's name for a rename. */
  title: string;
  /** The name the field starts with: none for a creation, the list's for a rename. */
  initial: string;
  /** « Créer » or « Renommer ». */
  action: string;
  /** The hint under the field: what a list is for. */
  hint?: string;
  /** Saves the name the server cleaned; the panel stays open while it answers. */
  save: (name: string) => Promise<ListOutcome>;
  onClose: () => void;
}

/**
 * The panel that asks for a list's name: « Nouvelle liste », or the rename of a list. It waits
 * for the server: the panel stays open meanwhile, and shows the failure, if any, until the next
 * try. Android's back button and a press beside the panel close it, except while the server is
 * answering.
 */
export function ListNamePanel({
  testID,
  title,
  initial,
  action,
  hint,
  save,
  onClose,
}: ListNamePanelProps) {
  const [name, setName] = useState(initial);
  const { busy, error, setError, send, close } = useSender(onClose);
  // Cleaned like the server does, and refused when empty or too long, before any request.
  const parsed = listNameSchema.safeParse(name);

  function submit() {
    if (!parsed.success) return;
    const value = parsed.data;
    void send(() => save(value));
  }

  return (
    <BottomSheet testID={`${testID}-panel`} title={title} atTop onClose={close}>
      <CountedField
        testID={`${testID}-name`}
        label="Nom de la liste"
        placeholder="Ex. : Courses"
        value={name}
        max={MAX_LIST_NAME_LENGTH}
        editable={!busy}
        returnKeyType="done"
        onChange={(value) => {
          setName(value);
          setError(null);
        }}
        onSubmit={submit}
      />
      {hint !== undefined && <Text style={sheetStyles.body}>{hint}</Text>}
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction label={action} busy={busy} disabled={!parsed.success} onPress={submit} />
      </View>
    </BottomSheet>
  );
}
