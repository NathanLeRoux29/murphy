import { memoryFactTextSchema } from '@murphy/shared';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { factDate, originLabel } from '../format/memory';
import { groupedMemoryLine, memoryLine, memoryUndoLabel } from '../format/memoryLine';
import { openMemory } from '../navigation/openMemory';
import type { FactLookup, MemoryLineActions } from '../state/memoryLine';
import type { ChatMemoryEvent } from '../state/messages';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { commonStyles } from './common';
import { Icon } from './Icon';
import { MemoryLineButton } from './MemoryLineButton';
import { deleteQuestion, FactField, useAnnounce } from './MemoryPanel';
import { ChevronRight } from './icons';
import { useSender } from './useSender';

const TEST_ID = 'memory-line-panel';

export interface MemoryLinePanelProps {
  /** The events of the reply: the lines, and the other half of a replacement. */
  events: readonly ChatMemoryEvent[];
  /** The line touched; `null`: the list of a grouped line. */
  eventId: string | null;
  actions: MemoryLineActions;
  onClose: () => void;
}

/**
 * The panel of the line « Murphy a retenu », sliding up like a conversation's: the fact as it is
 * on the card now, and what can be done with it (correct, delete, undo), or the list of a grouped
 * line. Every change waits for the server; the panel stays open meanwhile and shows the failure,
 * a refused undo (409) included. Modal: Android's back button, the screen readers' escape gesture
 * and a press beside the panel close it, except while the server is answering.
 */
export function MemoryLinePanel({ events, eventId, actions, onClose }: MemoryLinePanelProps) {
  const [selected, setSelected] = useState(eventId);
  const event = selected === null ? undefined : events.find((known) => known.id === selected);
  if (event === undefined) {
    return <ListPanel events={events} onSelect={setSelected} onClose={onClose} />;
  }
  return (
    <EventPanel
      key={event.id}
      event={event}
      siblings={events}
      actions={actions}
      onClose={onClose}
      onBack={
        eventId === null
          ? () => {
              setSelected(null);
            }
          : undefined
      }
    />
  );
}

/** « Voir toute la mémoire », its chevron at the end: closes the panel, opens the Mémoire screen. */
function SeeAllLink({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Voir toute la mémoire"
      style={styles.link}
      onPress={onPress}
    >
      <View style={styles.linkRow}>
        <Text style={styles.linkText}>Voir toute la mémoire</Text>
        <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />
      </View>
    </Pressable>
  );
}

interface ListPanelProps {
  events: readonly ChatMemoryEvent[];
  onSelect: (eventId: string) => void;
  onClose: () => void;
}

/** The list of a grouped line: each line, which opens its own panel. */
function ListPanel({ events, onSelect, onClose }: ListPanelProps) {
  return (
    <BottomSheet testID={TEST_ID} title={groupedMemoryLine(events)} onClose={onClose}>
      {events.map((event) => (
        <MemoryLineButton
          key={event.id}
          event={event}
          onPress={() => {
            onSelect(event.id);
          }}
        />
      ))}
      <SeeAllLink
        onPress={() => {
          onClose();
          openMemory();
        }}
      />
    </BottomSheet>
  );
}

/** The steps of a line's panel: its actions, the correction field, the delete confirmation. */
type Step = 'actions' | 'correct' | 'delete';

interface EventPanelProps {
  event: ChatMemoryEvent;
  siblings: readonly ChatMemoryEvent[];
  actions: MemoryLineActions;
  onClose: () => void;
  /** Given when the panel was opened from the list of a grouped line. */
  onBack: (() => void) | undefined;
}

/** What the panel says of the fact on the card, under it. */
function lookupText(lookup: FactLookup | 'loading', now: Date): string {
  if (lookup === 'loading') return 'Chargement…';
  switch (lookup.status) {
    case 'found':
      return `${originLabel(lookup.fact.origin)}, le ${factDate(lookup.fact.updatedAt, 'long', now)}`;
    case 'absent':
      return 'N’est plus dans ta mémoire.';
    case 'failed':
      return lookup.message;
  }
}

function EventPanel({ event, siblings, actions, onClose, onBack }: EventPanelProps) {
  const deleted = event.trace?.kind === 'deleted';
  const [step, setStep] = useState<Step>('actions');
  // A fact deleted by the owner is gone: nothing to read.
  const [lookup, setLookup] = useState<FactLookup | 'loading' | null>(deleted ? null : 'loading');
  const [text, setText] = useState('');
  // The text of the fact the correction started from: Murphy may change the fact meanwhile.
  const [base, setBase] = useState('');
  const { busy, error, setError, send, close } = useSender(onClose);
  const fact =
    lookup !== null && lookup !== 'loading' && lookup.status === 'found' ? lookup.fact : null;
  useAnnounce(
    step === 'delete' && fact !== null ? `Supprimer ce fait ? ${deleteQuestion(fact.text)}` : null,
  );
  // Changes when Murphy changes the fact during the reply (a new event, or one undone): the fact
  // is read again.
  const revision = siblings
    .filter((other) => other.factId === event.factId)
    .map((other) => `${other.id}:${String(other.undone)}`)
    .join(',');

  useEffect(() => {
    if (deleted) return undefined;
    let current = true;
    void actions.findFact(event.factId).then((found) => {
      if (current) setLookup(found);
    });
    return () => {
      current = false;
    };
  }, [actions, event.factId, deleted, revision]);

  function goTo(next: Step) {
    setError(null);
    setStep(next);
  }

  /** The change went through: the panel closes, and screen readers hear what changed. */
  function done(announcement: string) {
    onClose();
    AccessibilityInfo.announceForAccessibility(announcement);
  }

  /** Starts the correction from this text of the fact. */
  function startFrom(current: string) {
    setText(current);
    setBase(current);
    setError(null);
  }

  const parsed = memoryFactTextSchema.safeParse(text);
  // The fact changed since the correction started: it is not sent over Murphy's change unseen.
  const stale = fact !== null && fact.text !== base;
  const savable = fact !== null && !stale && parsed.success && parsed.data !== fact.text;

  function save() {
    if (fact === null || !savable) return;
    const value = parsed.data;
    void send(async () => {
      // Read again just before: changed by another reply, the fact is not overwritten unseen.
      const fresh = await actions.findFact(fact.id);
      if (fresh.status === 'failed') return { ok: false, message: fresh.message };
      if (fresh.status === 'absent' || fresh.fact.text !== base) {
        // The panel shows it: « N'est plus dans ta mémoire. », or the change to take up.
        setLookup(fresh);
        return { ok: true };
      }
      const outcome = await actions.correct(fact.id, value);
      if (outcome.ok) done(`Corrigé : ${value}`);
      return outcome;
    });
  }

  if (step === 'correct' && fact !== null) {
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
        {stale && (
          <>
            <Text accessibilityLiveRegion="polite" style={styles.notice}>
              {`Murphy vient de changer ce fait : « ${fact.text} ». Reprends sa version avant de corriger.`}
            </Text>
            <SheetAction
              label="Reprendre sa version"
              disabled={busy}
              onPress={() => {
                startFrom(fact.text);
              }}
            />
          </>
        )}
        <SheetError message={error} />
        <View style={sheetStyles.choices}>
          <SheetAction
            label="Annuler"
            disabled={busy}
            onPress={() => {
              goTo('actions');
            }}
          />
          <SheetAction label="Enregistrer" busy={busy} disabled={!savable} onPress={save} />
        </View>
      </BottomSheet>
    );
  }

  if (step === 'delete' && fact !== null) {
    return (
      <BottomSheet testID={TEST_ID} title="Supprimer ce fait ?" onClose={close}>
        <Text style={sheetStyles.body}>{deleteQuestion(fact.text)}</Text>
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
            onPress={() =>
              void send(async () => {
                const outcome = await actions.remove(fact.id, fact.text);
                if (outcome.ok) done(`Supprimé : ${fact.text}`);
                return outcome;
              })
            }
          />
        </View>
      </BottomSheet>
    );
  }

  const parts = memoryLine(event);
  const undoLabel = memoryUndoLabel(event, siblings);
  const pending = !event.undone && event.trace === undefined;

  return (
    <BottomSheet testID={TEST_ID} title={parts.lead} onClose={close}>
      <Text style={[styles.fact, parts.struck && fact === null && commonStyles.struck]}>
        {fact?.text ?? parts.text}
      </Text>
      {pending && event.kind === 'updated' && (
        <Text style={styles.meta}>{`Avant : ${event.previous}`}</Text>
      )}
      {pending && event.kind === 'forgotten' && event.reason === 'make_room' && (
        <Text style={styles.meta}>Oublié pour faire de la place.</Text>
      )}
      {lookup !== null && <Text style={styles.meta}>{lookupText(lookup, new Date())}</Text>}
      <SheetError message={error} />
      {fact !== null && (
        <SheetAction
          label="Corriger"
          disabled={busy}
          onPress={() => {
            startFrom(fact.text);
            goTo('correct');
          }}
        />
      )}
      {undoLabel !== null && (
        <SheetAction
          label={undoLabel}
          busy={busy}
          onPress={() =>
            void send(async () => {
              const outcome = await actions.undo(event.id);
              if (outcome.ok) done(memoryLine({ ...event, undone: true }).label);
              return outcome;
            })
          }
        />
      )}
      {fact !== null && (
        <SheetAction
          label="Supprimer"
          danger
          disabled={busy}
          onPress={() => {
            goTo('delete');
          }}
        />
      )}
      {onBack !== undefined && (
        <SheetAction label="Retour à la liste" disabled={busy} onPress={onBack} />
      )}
      <SeeAllLink
        onPress={() => {
          if (busy) return;
          onClose();
          openMemory();
        }}
      />
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  fact: {
    padding: spacing[3],
    borderRadius: radii.bubble,
    backgroundColor: colors.userBubble,
    color: colors.textStrong,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  meta: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  notice: { color: colors.warning, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  link: { minHeight: MIN_TOUCH, justifyContent: 'center' },
  linkText: {
    flexShrink: 1,
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** The label and its chevron, on one line. */
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
});
