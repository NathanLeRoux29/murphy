import { listNameSchema, MAX_LIST_NAME_LENGTH, type List } from '@murphy/shared';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Text, View } from 'react-native';

import type { ListOutcome } from '../api/lists';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { CountedField } from './CountedField';
import { useSender } from './useSender';

/** The panel's steps: the two actions, the rename field, the delete confirmation. */
export type ListMenuStep = 'actions' | 'rename' | 'delete';

export interface ListMenuPanelProps {
  /** The list whose menu is open. */
  list: List;
  /** How many items the list holds, said in the confirmation. */
  itemCount: number;
  /** The step the panel opens on: the choice by default. */
  initialStep?: ListMenuStep | null;
  /** Renames once the server answered; a taken name keeps the panel open, with its message. */
  rename: (name: string) => Promise<ListOutcome>;
  /** Deletes the list and its items once the server answered. */
  remove: () => Promise<ListOutcome>;
  onClose: () => void;
}

/**
 * The menu of a list, from the « Menu de la liste » button of its screen: « Renommer », and
 * « Supprimer », in red, which asks for a confirmation (a deletion loses the list's items, it is
 * not to happen by a slip). Both wait for the server: the panel stays open meanwhile, and shows
 * the failure, if any, until the next try. Android's back button and a press beside the panel
 * close it, except while the server is answering.
 */
export function ListMenuPanel({ list, ...props }: ListMenuPanelProps) {
  return <Panel key={list.id} list={list} {...props} />;
}

interface PanelProps extends Omit<ListMenuPanelProps, 'list'> {
  list: List;
}

function Panel({ list, itemCount, initialStep = null, rename, remove, onClose }: PanelProps) {
  const [step, setStep] = useState<ListMenuStep>(initialStep ?? 'actions');
  const [name, setName] = useState(list.name);
  const { busy, error, setError, send, close } = useSender(onClose);
  // Cleaned like the server does, and refused when empty or too long, before any request.
  const parsed = listNameSchema.safeParse(name);
  const question =
    itemCount === 0
      ? `Supprimer « ${list.name} » ? La liste sera effacée.`
      : `Supprimer « ${list.name} » ? Cette liste et ses éléments seront effacés.`;

  // The button pressed is gone: screen readers are told the question instead.
  useEffect(() => {
    if (step === 'delete') AccessibilityInfo.announceForAccessibility(question);
  }, [step, question]);

  function saveName() {
    if (!parsed.success) return;
    const value = parsed.data;
    void send(() => rename(value));
  }

  return (
    <BottomSheet testID="list-menu-panel" title={list.name} atTop onClose={close}>
      {step === 'actions' && (
        <>
          <SheetAction
            label="Renommer"
            onPress={() => {
              setStep('rename');
            }}
          />
          <SheetAction
            label="Supprimer"
            danger
            onPress={() => {
              setStep('delete');
            }}
          />
        </>
      )}
      {step === 'rename' && (
        <>
          <CountedField
            testID="list-menu-name"
            label="Nom de la liste"
            value={name}
            max={MAX_LIST_NAME_LENGTH}
            editable={!busy}
            returnKeyType="done"
            onChange={(value) => {
              setName(value);
              setError(null);
            }}
            onSubmit={saveName}
          />
          <SheetError message={error} />
          <View style={sheetStyles.choices}>
            <SheetAction label="Annuler" disabled={busy} onPress={close} />
            <SheetAction
              label="Renommer"
              busy={busy}
              disabled={!parsed.success}
              onPress={saveName}
            />
          </View>
        </>
      )}
      {step === 'delete' && (
        <>
          <Text style={sheetStyles.body}>{question}</Text>
          <SheetError message={error} />
          <View style={sheetStyles.choices}>
            <SheetAction label="Annuler" disabled={busy} onPress={close} />
            <SheetAction
              label="Supprimer"
              danger
              busy={busy}
              onPress={() => {
                void send(remove);
              }}
            />
          </View>
        </>
      )}
    </BottomSheet>
  );
}
