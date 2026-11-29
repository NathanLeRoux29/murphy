import type { Conversation } from '@murphy/shared';
import { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { displayTitle, type ActionResult } from '../state/conversations';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

export interface ConversationActionsProps {
  /** The conversation pressed long in the menu; `null` while the panel is closed. */
  conversation: Conversation | null;
  /** Renames once the server answers; refuses an empty or too long title (conversation store). */
  rename: (id: string, title: string) => Promise<ActionResult<Conversation>>;
  /** Deletes once the server answers (conversation store). */
  remove: (id: string) => Promise<ActionResult<null>>;
  onClose: () => void;
  /** After a deletion confirmed by the server, once `onClose` was called. */
  onDeleted: (id: string) => void;
}

/** The panel's steps: the two actions, the rename field, the delete confirmation. */
type Step = 'actions' | 'rename' | 'delete';

/**
 * The panel that slides up from the bottom when a conversation of the menu is pressed long
 * (spec §3.3): its title, « Renommer », and « Supprimer », in red, which asks for a confirmation.
 * Both wait for the server: the panel stays open meanwhile, and shows the failure, if any, until
 * the next try. Android's back button and a press beside the panel close it, except while the
 * server is answering.
 */
export function ConversationActions({ conversation, ...props }: ConversationActionsProps) {
  if (conversation === null) return null;
  // Opened again, for this conversation or another one: from the first step.
  return <Panel key={conversation.id} conversation={conversation} {...props} />;
}

interface PanelProps extends Omit<ConversationActionsProps, 'conversation'> {
  conversation: Conversation;
}

function Panel({ conversation, rename, remove, onClose, onDeleted }: PanelProps) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>('actions');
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

  return (
    <Modal
      testID="conversation-actions"
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
    >
      {/* Dims the whole screen, the corners beside the rounded panel too. */}
      <KeyboardAvoidingView
        testID="conversation-actions-veil"
        behavior="padding"
        style={styles.veil}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer le panneau"
          style={styles.backdrop}
          onPress={close}
        />
        <View
          testID="conversation-actions-sheet"
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={[styles.sheet, { paddingBottom: insets.bottom + spacing[4] }]}
        >
          <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
            {name}
          </Text>

          {step === 'actions' && (
            <>
              <Action
                label="Renommer"
                onPress={() => {
                  setStep('rename');
                }}
              />
              <Action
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
                style={styles.input}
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
              <ErrorText message={error} />
              <View style={styles.choices}>
                <Action label="Annuler" disabled={busy} onPress={close} />
                <Action label="Enregistrer" busy={busy} onPress={saveTitle} />
              </View>
            </>
          )}

          {step === 'delete' && (
            <>
              <Text style={styles.body}>
                {`Supprimer « ${name} » ? Cette discussion sera effacée.`}
              </Text>
              <ErrorText message={error} />
              <View style={styles.choices}>
                <Action label="Annuler" disabled={busy} onPress={close} />
                <Action label="Supprimer" danger busy={busy} onPress={confirmDelete} />
              </View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

interface ActionProps {
  label: string;
  onPress: () => void;
  danger?: boolean;
  /** Waiting for the server: disabled, and said so to screen readers. */
  busy?: boolean;
  disabled?: boolean;
}

function Action({ label, onPress, danger = false, busy = false, disabled = false }: ActionProps) {
  const off = busy || disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: off }}
      disabled={off}
      style={[styles.action, off && styles.off]}
      onPress={onPress}
    >
      <Text style={[styles.actionText, danger && styles.danger]}>{label}</Text>
    </Pressable>
  );
}

/** The failure of the last try, read out by screen readers as it appears. */
function ErrorText({ message }: { message: string | null }) {
  if (message === null) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={styles.error}>
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  veil: { flex: 1, backgroundColor: colors.backdrop },
  backdrop: { flex: 1 },
  sheet: {
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    paddingTop: spacing[4],
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderColor: colors.borderStrong,
    borderTopLeftRadius: radii.sheet,
    borderTopRightRadius: radii.sheet,
  },
  title: {
    paddingBottom: spacing[2],
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  body: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  choices: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing[2] },
  action: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
  },
  off: { opacity: 0.4 },
  actionText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  danger: { color: colors.danger },
});
