import { MAX_MEMORY_FACT_LENGTH, memoryFactTextSchema, type MemoryFact } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import type { MemoryOutcome } from '../api/memory';
import { factDate, factSource, originLabel } from '../format/memory';
import { countedLength } from '../format/textLength';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';

/** What the Mémoire screen opens a panel for. */
export type MemoryPanelRequest =
  | { kind: 'fact'; fact: MemoryFact; step: FactStep }
  | { kind: 'add' }
  | { kind: 'clear'; count: number };

/** The steps of a fact's panel: its actions, the correction field, the delete confirmation. */
export type FactStep = 'actions' | 'correct' | 'delete';

export interface MemoryPanelProps {
  /** The panel to show; `null` while none is open. */
  request: MemoryPanelRequest | null;
  /** When the dates are counted from. */
  now: Date;
  correct: (id: string, text: string) => Promise<MemoryOutcome>;
  remove: (id: string) => Promise<MemoryOutcome>;
  add: (text: string) => Promise<MemoryOutcome>;
  clear: () => Promise<MemoryOutcome>;
  /** The fact's conversation, touched in its panel; the panel is closed first. */
  onOpenConversation: (id: string) => void;
  onClose: () => void;
}

const TEST_ID = 'memory-panel';

/**
 * The panels of the Mémoire screen, sliding up from the bottom like a conversation's: a fact (its
 * origin, its date, its conversation; « Corriger », « Supprimer »), « Ajouter un fait » and « Tout
 * effacer ». Every change waits for the server; the panel stays open meanwhile and shows the
 * failure, if any. Android's back button and a press beside the panel close it, except while the
 * server is answering. With a text field, the panel is at the top: the keyboard cannot cover it.
 */
export function MemoryPanel({ request, ...props }: MemoryPanelProps) {
  if (request === null) return null;
  if (request.kind === 'add') return <AddPanel {...props} />;
  if (request.kind === 'clear') return <ClearPanel count={request.count} {...props} />;
  // Opened again, for this fact or another one: from the step asked for.
  return (
    <FactPanel
      key={`${request.fact.id}-${request.step}`}
      fact={request.fact}
      initialStep={request.step}
      {...props}
    />
  );
}

type PanelProps = Omit<MemoryPanelProps, 'request'>;

/**
 * Sends one change at a time and keeps its failure. `close` does nothing while the server is
 * answering. The panel of the line « Murphy a retenu » and the panel « Modifier » of an issue use
 * it too.
 */
export function useSender(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set at once: a second press in the same frame, before the panel shows it is busy, does nothing.
  const sending = useRef(false);

  async function send(action: () => Promise<MemoryOutcome>): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    const outcome = await action();
    sending.current = false;
    setBusy(false);
    if (!outcome.ok) setError(outcome.message);
  }

  function close() {
    if (!sending.current) onClose();
  }

  return { busy, error, setError, send, close };
}

/** Screen readers are told a confirmation's question: the button pressed is gone. */
export function useAnnounce(text: string | null) {
  useEffect(() => {
    if (text !== null) AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
}

/** What « Supprimer ce fait ? » asks to confirm, here and in the panel of a line. */
export function deleteQuestion(text: string): string {
  return `« ${text} » sera effacé. Murphy ne s'en souviendra plus.`;
}

function FactPanel({
  fact,
  initialStep,
  now,
  correct,
  remove,
  onOpenConversation,
  onClose,
}: PanelProps & { fact: MemoryFact; initialStep: FactStep }) {
  const [step, setStep] = useState<FactStep>(initialStep);
  const [text, setText] = useState(fact.text);
  const { busy, error, setError, send, close } = useSender(onClose);
  const source = factSource(fact);
  const question = deleteQuestion(fact.text);
  useAnnounce(step === 'delete' ? `Supprimer ce fait ? ${question}` : null);

  function goTo(next: FactStep) {
    setError(null);
    setStep(next);
  }

  function save() {
    const parsed = memoryFactTextSchema.safeParse(text);
    if (!parsed.success || parsed.data === fact.text) return;
    void send(() => correct(fact.id, parsed.data));
  }

  if (step === 'correct') {
    const parsed = memoryFactTextSchema.safeParse(text);
    const savable = parsed.success && parsed.data !== fact.text;
    return (
      <BottomSheet testID={TEST_ID} title="Corriger le fait" atTop onClose={close}>
        <FactField
          label="Le fait"
          value={text}
          editable={!busy}
          onChange={(value) => {
            setText(value);
            setError(null);
          }}
          onSubmit={save}
        />
        <SheetError message={error} />
        <View style={sheetStyles.choices}>
          <SheetAction
            label="Annuler"
            disabled={busy}
            onPress={() => {
              setText(fact.text);
              goTo('actions');
            }}
          />
          <SheetAction label="Enregistrer" busy={busy} disabled={!savable} onPress={save} />
        </View>
      </BottomSheet>
    );
  }

  if (step === 'delete') {
    return (
      <BottomSheet testID={TEST_ID} title="Supprimer ce fait ?" onClose={close}>
        <Text style={sheetStyles.body}>{question}</Text>
        <SheetError message={error} />
        <View style={sheetStyles.choices}>
          <SheetAction
            label="Annuler"
            disabled={busy}
            onPress={() => {
              goTo('actions');
            }}
          />
          <SheetAction
            label="Supprimer"
            danger
            busy={busy}
            onPress={() => void send(() => remove(fact.id))}
          />
        </View>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet testID={TEST_ID} title={fact.text} titleLines={4} onClose={close}>
      <Text style={styles.meta}>
        {`${originLabel(fact.origin)}, le ${factDate(fact.updatedAt, 'long', now)}`}
      </Text>
      {source.kind === 'conversation' ? (
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Appris dans « ${source.title} »`}
          accessibilityHint="Ouvre la discussion"
          style={styles.link}
          onPress={() => {
            onClose();
            onOpenConversation(source.conversationId);
          }}
        >
          <Text style={styles.meta}>
            Appris dans <Text style={styles.linkText}>« {source.title} »</Text>
          </Text>
        </Pressable>
      ) : (
        <Text style={styles.meta}>
          {source.kind === 'manual' ? 'Ajouté à la main' : 'Appris dans une discussion supprimée'}
        </Text>
      )}
      <SheetAction
        label="Corriger"
        onPress={() => {
          goTo('correct');
        }}
      />
      <SheetAction
        label="Supprimer"
        danger
        onPress={() => {
          goTo('delete');
        }}
      />
    </BottomSheet>
  );
}

function AddPanel({ add, onClose }: PanelProps) {
  const [text, setText] = useState('');
  const { busy, error, setError, send, close } = useSender(onClose);
  const parsed = memoryFactTextSchema.safeParse(text);

  function save() {
    if (!parsed.success) return;
    const value = parsed.data;
    void send(() => add(value));
  }

  return (
    <BottomSheet testID={TEST_ID} title="Ajouter un fait" atTop onClose={close}>
      <FactField
        label="Ce que Murphy doit savoir"
        placeholder="Ex. : Préfère les réponses courtes"
        value={text}
        editable={!busy}
        onChange={(value) => {
          setText(value);
          setError(null);
        }}
        onSubmit={save}
      />
      <Text style={styles.meta}>Une phrase courte. Murphy le lira dès le prochain message.</Text>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction label="Ajouter" busy={busy} disabled={!parsed.success} onPress={save} />
      </View>
    </BottomSheet>
  );
}

function ClearPanel({ count, clear, onClose }: PanelProps & { count: number }) {
  const { busy, error, send, close } = useSender(onClose);
  const what = count === 1 ? 'Le fait sera effacé.' : `Les ${String(count)} faits seront effacés.`;
  const body = `${what} Murphy ne se souviendra plus de rien sur toi.`;
  useAnnounce(`Tout effacer ? ${body}`);

  return (
    <BottomSheet testID={TEST_ID} title="Tout effacer ?" onClose={close}>
      <Text style={sheetStyles.body}>{body}</Text>
      <Text style={styles.meta}>
        Tes discussions ne sont pas touchées : Murphy pourra toujours y chercher.
      </Text>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction label="Tout effacer" danger busy={busy} onPress={() => void send(clear)} />
      </View>
    </BottomSheet>
  );
}

interface FactFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  editable: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}

/**
 * The text of a fact, with its counter: 120 characters at most, counted like the server. The
 * panel of the line « Murphy a retenu » uses it too.
 */
export function FactField({
  label,
  value,
  placeholder,
  editable,
  onChange,
  onSubmit,
}: FactFieldProps) {
  // Counted like the server's schema (`countedLength`).
  const length = countedLength(value);
  return (
    <>
      <Text style={styles.label}>{label}</Text>
      {/* The label above carries the same words: the end-to-end flows find the field by its id. */}
      <TextInput
        testID="memory-fact-input"
        accessibilityLabel={label}
        style={sheetStyles.input}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        editable={editable}
        autoFocus
        returnKeyType="done"
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
      />
      <Text
        style={[styles.counter, length > MAX_MEMORY_FACT_LENGTH && styles.counterOver]}
      >{`${String(length)} / ${String(MAX_MEMORY_FACT_LENGTH)}`}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  meta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  linkText: { color: colors.accent, fontFamily: fontFamily.semiBold },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  counter: {
    alignSelf: 'flex-end',
    marginTop: -spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  counterOver: { color: colors.danger },
});
