import {
  AISLE_LABELS,
  AISLES,
  listItemTextSchema,
  MAX_LIST_ITEM_LENGTH,
  NO_AISLE_LABEL,
  type Aisle,
  type ListItem,
} from '@murphy/shared';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { ListOutcome } from '../api/lists';
import { colors, fontFamily, fontSize, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { FilterChip } from './FilterChip';
import { useSender } from './useSender';

/** The panel's steps: the two actions, then the text field. */
type ListItemStep = 'actions' | 'rename';

export interface ListItemPanelProps {
  /** The item pressed long. */
  item: ListItem;
  /** The step the panel opens on: the choice by default. */
  initialStep?: ListItemStep | null;
  /**
   * Whether « Modifier » offers the aisles too, under the text: the list « Courses » only (#601).
   */
  withAisles?: boolean;
  /** Changes the text, and the aisle chosen (the item's own without `withAisles`), once the
      server answered. */
  save: (text: string, aisle: Aisle | null) => Promise<ListOutcome>;
  /** Removes the item once the server answered. */
  remove: () => Promise<ListOutcome>;
  onClose: () => void;
}

/** The aisles a chip offers, in the order of a shop, then « Sans rayon ». */
const AISLE_CHOICES: readonly { aisle: Aisle | null; label: string }[] = [
  ...AISLES.map((aisle) => ({ aisle, label: AISLE_LABELS[aisle] })),
  { aisle: null, label: NO_AISLE_LABEL },
];

/**
 * The panel of an item pressed long in a list: « Modifier », and « Supprimer », in red, which
 * asks nothing more (the long press already stood in the way). In the list « Courses », « Modifier »
 * offers the aisles too, as chips (#601, mockup section 3). Both wait for the server: the
 * panel stays open meanwhile, and shows the failure, if any, until the next try. Android's back
 * button and a press beside the panel close it, except while the server is answering.
 */
export function ListItemPanel({ item, ...props }: ListItemPanelProps) {
  // Opened again, for this item or another one: from the first step.
  return <Panel key={item.id} item={item} {...props} />;
}

interface PanelProps extends Omit<ListItemPanelProps, 'item'> {
  item: ListItem;
}

function Panel({
  item,
  initialStep = null,
  withAisles = false,
  save,
  remove,
  onClose,
}: PanelProps) {
  const [step, setStep] = useState<ListItemStep>(initialStep ?? 'actions');
  const [text, setText] = useState(item.text);
  const [aisle, setAisle] = useState(item.aisle);
  const { busy, error, setError, send, close } = useSender(onClose);
  // Cleaned like the server does, and refused when empty or too long, before any request.
  const parsed = listItemTextSchema.safeParse(text);

  function saveText() {
    if (!parsed.success) return;
    const value = parsed.data;
    void send(() => save(value, aisle));
  }

  return (
    <BottomSheet
      testID="list-item-panel"
      title={item.text}
      atTop={step === 'rename'}
      onClose={close}
    >
      {step === 'actions' && (
        <>
          <SheetAction
            label="Modifier"
            // Une suppression en cours : plus de modification tant que le serveur répond.
            disabled={busy}
            onPress={() => {
              setStep('rename');
              setError(null);
            }}
          />
          <SheetAction
            label="Supprimer"
            danger
            busy={busy}
            onPress={() => {
              void send(remove);
            }}
          />
          <SheetError message={error} />
        </>
      )}
      {step === 'rename' && (
        <>
          <CountedField
            testID="list-item-text"
            label="Élément"
            value={text}
            max={MAX_LIST_ITEM_LENGTH}
            editable={!busy}
            returnKeyType="done"
            onChange={(value) => {
              setText(value);
              setError(null);
            }}
            onSubmit={saveText}
          />
          {withAisles && (
            <>
              <Text style={styles.section}>Rayon</Text>
              <View style={styles.chips}>
                {AISLE_CHOICES.map((choice) => (
                  <FilterChip
                    key={choice.label}
                    label={choice.label}
                    on={aisle === choice.aisle}
                    onPress={() => {
                      if (busy) return;
                      setAisle(choice.aisle);
                      setError(null);
                    }}
                  />
                ))}
              </View>
            </>
          )}
          <SheetError message={error} />
          <View style={sheetStyles.choices}>
            <SheetAction label="Annuler" disabled={busy} onPress={close} />
            <SheetAction
              label="Enregistrer"
              busy={busy}
              disabled={!parsed.success}
              onPress={saveText}
            />
          </View>
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: spacing[2],
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] },
});
