import type { Action } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { actionContent, issueForm, type ActionContent } from '../format/actionCard';
import { openWebLink } from '../format/links';
import type { ActionCardHandlers, ActionOutcome } from '../state/actionCard';
import type { ActionDecision } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii } from '../theme';
import {
  ActionBody,
  ActionCard,
  ActionError,
  FoldedActionLine,
  type CardButton,
  type CardStatus,
} from './ActionCard';
import { announcePolitely } from './announcePolitely';
import { BottomSheet, SheetAction } from './BottomSheet';
import { IssueEditPanel } from './IssueEditPanel';

const NOT_SENDING: Readonly<Record<string, ActionDecision>> = {};

export interface ActionCardsProps {
  /** The action the reply proposed (one at most), as it stands now. */
  actions: readonly Action[];
  handlers: ActionCardHandlers;
  /**
   * The decisions being sent, by action id, as the store holds them (`sendingActions`): they
   * outlive the cell, recycled or given the server's id meanwhile.
   */
  sending?: Readonly<Record<string, ActionDecision>> | undefined;
}

/**
 * The cards of the actions a reply proposed, under it, after the line « Murphy a retenu »: each
 * one waits for the owner's decision, then folds into a line.
 */
export function ActionCards({ actions, handlers, sending = NOT_SENDING }: ActionCardsProps) {
  return actions.map((action) => (
    <ProposedAction
      key={action.id}
      action={action}
      handlers={handlers}
      sending={sending[action.id]}
    />
  ));
}

/**
 * Says what the action becomes while its card is on screen (created, not confirmed, cancelled),
 * once per change of what the card shows: a retry that fails again is said again. Not what the
 * card showed when it mounted. The only voice of the card's state: its status line is no live
 * region.
 */
function useResultAnnouncement(shown: Action['state'], announcement: string | null): void {
  const said = useRef(shown);
  useEffect(() => {
    if (said.current === shown) return;
    said.current = shown;
    if (announcement !== null) announcePolitely(announcement);
  }, [shown, announcement]);
}

interface ProposedActionProps {
  action: Action;
  handlers: ActionCardHandlers;
  /** The decision being sent, or `undefined`. */
  sending: ActionDecision | undefined;
}

/**
 * Why the last change failed, and the state of the action it is about: it goes once that changes.
 * `readLater`: the action is read again at the end of the reply under way, and the failure is about
 * the state that read gives, unless done or cancelled (it ended there).
 */
interface CardFailure {
  message: string;
  state: Action['state'];
  readLater?: true;
}

const ended = (state: Action['state']) => state === 'done' || state === 'cancelled';

function ProposedAction({ action, handlers, sending }: ProposedActionProps) {
  const content = actionContent(action);
  const [failure, setFailure] = useState<CardFailure | null>(null);
  const error =
    failure !== null &&
    (failure.state === action.state || (failure.readLater === true && !ended(action.state)))
      ? failure.message
      : null;
  /** Keeps the failure of `outcome`, about the state read with it, or else the state shown now. */
  function keep(outcome: ActionOutcome): void {
    if (outcome.ok) return;
    setFailure({
      message: outcome.message,
      state: outcome.state ?? action.state,
      ...(outcome.readLater === true && { readLater: true as const }),
    });
  }
  // The read at the end of the reply came: the failure is about the state it gave. Adjusted while
  // rendering, as React advises for a state that follows a prop.
  const [seenState, setSeenState] = useState(action.state);
  if (seenState !== action.state) {
    setSeenState(action.state);
    if (failure?.readLater === true && failure.state !== action.state) {
      setFailure(ended(action.state) ? null : { message: failure.message, state: action.state });
    }
  }
  const [panel, setPanel] = useState<'detail' | 'edit' | null>(null);
  // A confirmation being sent shows as running, before the server says so.
  const shown = sending === 'confirm' ? 'running' : action.state;
  useResultAnnouncement(shown, shown === action.state ? content.announcement : null);

  async function send(decision: ActionDecision): Promise<void> {
    setFailure(null);
    keep(await (decision === 'confirm' ? handlers.confirm(action.id) : handlers.cancel(action.id)));
  }

  // Closed by the owner: the failure the panel showed goes with it.
  const closePanel = () => {
    setPanel(null);
    setFailure(null);
  };

  // Kept for the card: a panel closed because the action was decided meanwhile (409, read again
  // running) leaves its reason on the card, until the action changes again.
  const saveEdit = async (args: Action['args']): Promise<ActionOutcome> => {
    const outcome = await handlers.edit(action.id, args);
    keep(outcome);
    return outcome;
  };

  if (content.line !== null) {
    const { line } = content;
    return (
      <>
        <FoldedActionLine
          testID="action-line"
          mark={line.mark}
          lead={line.lead}
          title={action.proposal.title}
          cancelled={action.state === 'cancelled'}
          label={line.label}
          onPress={() => {
            setPanel('detail');
          }}
        />
        <ActionError testID="action-card-error" message={error} inset />
        {panel === 'detail' && (
          <ActionDetailPanel action={action} content={content} onClose={closePanel} />
        )}
      </>
    );
  }

  const running = shown === 'running';
  const status: CardStatus | null = running
    ? { text: content.runningText, tone: 'busy' }
    : action.state === 'failed'
      ? { text: content.failedText, tone: 'failed' }
      : null;
  // Only a pending action is edited: a failed one's result is not confirmed (the server answers
  // 409), and its retry keeps « Réessayer ».
  const form = action.state === 'pending' ? issueForm(action) : null;
  const editing = panel === 'edit' && form !== null && sending === undefined;
  const buttons: CardButton[] = [
    {
      label: action.state === 'failed' ? 'Réessayer' : content.confirmLabel,
      kind: 'primary',
      testID: 'action-card-confirm',
      onPress: () => void send('confirm'),
    },
    ...(form !== null && content.editable
      ? [
          {
            label: 'Modifier',
            kind: 'secondary',
            testID: 'action-card-edit',
            onPress: () => {
              setFailure(null);
              setPanel('edit');
            },
          } as const,
        ]
      : []),
    {
      label: 'Annuler',
      kind: 'quiet',
      testID: 'action-card-cancel',
      onPress: () => void send('cancel'),
    },
  ];

  return (
    <>
      <ActionCard
        testID="action-card"
        heading={content.heading}
        headerLabel={content.headerLabel}
        title={action.proposal.title}
        labels={content.labels}
        detail={action.proposal.detail}
        notice={running ? null : content.notice}
        status={status}
        // While the panel is open, it shows the failure itself: said once.
        error={editing ? null : error}
        buttons={buttons}
        disabled={running || sending !== undefined}
      />
      {editing && (
        <IssueEditPanel form={form} args={action.args} onSave={saveEdit} onClose={closePanel} />
      )}
    </>
  );
}

interface ActionDetailPanelProps {
  action: Action;
  content: ActionContent;
  onClose: () => void;
}

/**
 * The detail of a decided action, opened from its line: what it was, and what became of it, with
 * the link to the result (`https` only). Modal: the system's back closes it.
 */
function ActionDetailPanel({ action, content, onClose }: ActionDetailPanelProps) {
  const cancelled = action.state === 'cancelled';
  const url = action.result?.url;
  return (
    <BottomSheet testID="action-detail" title={content.heading} onClose={onClose}>
      <ActionBody
        testID="action-detail"
        title={action.proposal.title}
        struck={cancelled}
        labels={content.labels}
        detail={action.proposal.detail}
      />
      {cancelled ? (
        <Text style={styles.cancelled}>{content.cancelledText}</Text>
      ) : (
        <Text style={styles.done}>{`✓ ${content.line?.lead ?? ''}`}</Text>
      )}
      {url?.startsWith('https://') === true && (
        <Pressable
          testID="action-detail-link"
          accessibilityRole="link"
          accessibilityLabel={content.linkSpokenLabel}
          style={styles.link}
          onPress={() => {
            openWebLink(url);
          }}
        >
          <Text style={styles.linkText}>{content.linkLabel}</Text>
        </Pressable>
      )}
      <SheetAction testID="action-detail-close" label="Fermer" onPress={onClose} />
    </BottomSheet>
  );
}

/** The styles of the detail panel: what became of the action, and the link to its result. */
const styles = StyleSheet.create({
  done: { color: colors.success, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  cancelled: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  link: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.primaryButton,
  },
  linkText: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: fontSize.body },
});
