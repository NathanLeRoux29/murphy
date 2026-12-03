import type { Conversation } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Text, TextInput, View } from 'react-native';

import { displayTitle, type ActionResult } from '../state/conversations';
import { colors } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';

/** An action a screen reader may ask for directly, from the menu row: the panel opens on it. */
export type ConversationAction = 'rename' | 'delete';

export interface ConversationActionsProps {
  /** The conversation pressed long in the menu; `null` while the panel is closed. */
  conversation: Conversation | null;
  /** The step the panel opens on: the choice by default. */
  initialStep?: ConversationAction | null;
  /** Renames once the server answers; refuses an empty or too long title (conversation store). */
  rename: (id: string, title: string) => Promise<ActionResult<Conversation>>;
  /** Deletes once the server answers (conversation store). */
  remove: (id: string) => Promise<ActionResult<null>>;
  onClose: () => void;
  /** After a deletion confirmed by the server, once `onClose` was called. */
  onDeleted: (id: string) => void;
}

/** The panel's steps: the two actions, the rename field, the delete confirmation. */
type Step = 'actions' | ConversationAction;

/**
 * The panel that slides up from the bottom when a conversation of the menu is pressed long
 * (spec §3.3): its title, « Renommer », and « Supprimer », in red, which asks for a confirmation.
 * Both wait for the server: the panel stays open meanwhile, and shows the failure, if any, until
 * the next try. Android's back button and a press beside the panel close it, except while the
 * server is answering.
 *
 * To rename, the panel moves to the top of the screen: the keyboard cannot cover it, whether or
 * not the window makes room for the keyboard (an edge-to-edge modal on Android does not).
 */
export function ConversationActions({ conversation, ...props }: ConversationActionsProps) {
  if (conversation === null) return null;
  // Opened again, for this conversation or another one: from the first step.
  return <Panel key={conversation.id} conversation={conversation} {...props} />;
}

interface PanelProps extends Omit<ConversationActionsProps, 'conversation'> {
  conversation: Conversation;
}

function Panel({
  conversation,
  initialStep = null,
  rename,
  remove,
  onClose,
  onDeleted,
}: PanelProps) {
  const [step, setStep] = useState<Step>(initialStep ?? 'actions');
  const [title, setTitle] = useState(conversation.title ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at once: a second press in the same frame, before the panel shows it is busy, does nothing.
  const sending = useRef(false);

  function close() {
    if (!sending.current) onClose();
  }

  /**
   * Sends one change and waits for the server. A refused access code closes the panel, as
   * Réglages open; any other failure stays shown in the panel.
   */
  async function send<T>(action: () => Promise<ActionResult<T>>, onDone: () => void) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const result = await action();
    sending.current = false;
    setBusy(false);
    if (result.ok) onDone();
    else if (result.failure?.kind === 'unauthorized') onClose();
    else setError(result.message);
  }

  function saveTitle() {
    void send(() => rename(conversation.id, title), onClose);
  }

  function confirmDelete() {
    void send(
      () => remove(conversation.id),
      () => {
        onClose();
        onDeleted(conversation.id);
      },
    );
  }

  const name = displayTitle(conversation);
  const question = `Supprimer « ${name} » ? Cette discussion sera effacée.`;
  const atTop = step === 'rename';

  // The button pressed is gone: screen readers are told the question instead.
  useEffect(() => {
    if (step === 'delete') AccessibilityInfo.announceForAccessibility(question);
  }, [step, question]);

  return (
    <BottomSheet testID="conversation-actions" title={name} atTop={atTop} onClose={close}>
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
          <TextInput
            accessibilityLabel="Nouveau titre"
            style={sheetStyles.input}
            value={title}
            onChangeText={(text) => {
              setTitle(text);
              setError(null);
            }}
            onSubmitEditing={saveTitle}
            editable={!busy}
            autoFocus
            selectTextOnFocus
            returnKeyType="done"
            placeholder="Titre de la discussion"
            placeholderTextColor={colors.textSecondary}
          />
          <SheetError message={error} />
          <View style={sheetStyles.choices}>
            <SheetAction label="Annuler" disabled={busy} onPress={close} />
            <SheetAction label="Enregistrer" busy={busy} onPress={saveTitle} />
          </View>
        </>
      )}

      {step === 'delete' && (
        <>
          <Text style={sheetStyles.body}>{question}</Text>
          <SheetError message={error} />
          <View style={sheetStyles.choices}>
            <SheetAction label="Annuler" disabled={busy} onPress={close} />
            <SheetAction label="Supprimer" danger busy={busy} onPress={confirmDelete} />
          </View>
        </>
      )}
    </BottomSheet>
  );
}
