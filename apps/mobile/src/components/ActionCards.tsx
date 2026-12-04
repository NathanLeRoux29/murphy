import type { Action } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, Text } from 'react-native';

import { actionContent, type ActionContent } from '../format/actionCard';
import { openWebLink } from '../format/links';
import type { ActionCardHandlers, ActionOutcome } from '../state/actionCard';
import {
  ActionBody,
  ActionCard,
  actionCardStyles,
  FoldedActionLine,
  type CardButton,
  type CardStatus,
} from './ActionCard';
import { announcePolitely } from './announcePolitely';
import { BottomSheet, SheetAction } from './BottomSheet';
import { IssueEditPanel } from './IssueEditPanel';

export interface ActionCardsProps {
  /** The action the reply proposed (one at most), as it stands now. */
  actions: readonly Action[];
  handlers: ActionCardHandlers;
}

/**
 * The cards of the actions a reply proposed, under it, after the line « Murphy a retenu »: each
 * one waits for the owner's decision, then folds into a line.
 */
export function ActionCards({ actions, handlers }: ActionCardsProps) {
  return actions.map((action) => (
    <ProposedAction key={action.id} action={action} handlers={handlers} />
  ));
}

/**
 * Says the state an action reaches while its card is on screen (created, not confirmed,
 * cancelled), once; not what the card showed when it mounted.
 */
function useResultAnnouncement(action: Action, content: ActionContent): void {
  const shown = useRef(action.state);
  const { announcement } = content;
  useEffect(() => {
    if (shown.current === action.state) return;
    shown.current = action.state;
    if (announcement !== null) announcePolitely(announcement);
  }, [action.state, announcement]);
}

/** What the card is sending: one decision at a time. */
type Sending = 'confirm' | 'cancel' | null;

interface ProposedActionProps {
  action: Action;
  handlers: ActionCardHandlers;
}

function ProposedAction({ action, handlers }: ProposedActionProps) {
  const content = actionContent(action);
  const [sending, setSending] = useState<Sending>(null);
  // Set at once: a second press in the same frame, before the card shows it is busy, does nothing.
  const busy = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'detail' | 'edit' | null>(null);
  useResultAnnouncement(action, content);

  async function send(decision: Exclude<Sending, null>): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setSending(decision);
    setError(null);
    const outcome = await (decision === 'confirm'
      ? handlers.confirm(action.id)
      : handlers.cancel(action.id));
    busy.current = false;
    setSending(null);
    if (!outcome.ok) setError(outcome.message);
  }

  const closePanel = () => {
    setPanel(null);
  };

  const saveEdit = (args: Action['args']): Promise<ActionOutcome> => handlers.edit(action.id, args);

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
        {panel === 'detail' && (
          <ActionDetailPanel action={action} content={content} onClose={closePanel} />
        )}
      </>
    );
  }

  const running = action.state === 'running' || sending === 'confirm';
  const failed = action.state === 'failed' && !running;
  const status: CardStatus | null = running
    ? { text: content.runningText, tone: 'busy' }
    : failed
      ? { text: content.failedText, tone: 'failed' }
      : null;
  // Only a pending action is edited: a failed one's result is not confirmed (the server answers
  // 409), and its retry keeps « Réessayer ».
  const editable = content.editable && action.state === 'pending';
  const buttons: CardButton[] = [
    {
      label: action.state === 'failed' ? 'Réessayer' : content.confirmLabel,
      kind: 'primary',
      testID: 'action-card-confirm',
      onPress: () => void send('confirm'),
    },
    ...(editable
      ? [
          {
            label: 'Modifier',
            kind: 'secondary',
            testID: 'action-card-edit',
            onPress: () => {
              setError(null);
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
        regionLabel={content.regionLabel}
        heading={content.heading}
        title={action.proposal.title}
        labels={content.labels}
        detail={action.proposal.detail}
        notice={running ? null : content.notice}
        status={status}
        error={error}
        buttons={buttons}
        disabled={running || sending !== null}
      />
      {panel === 'edit' && action.state === 'pending' && sending === null && (
        <IssueEditPanel action={action} onSave={saveEdit} onClose={closePanel} />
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
        <Text style={actionCardStyles.quiet}>{content.cancelledText}</Text>
      ) : (
        <Text style={actionCardStyles.done}>{`✓ ${content.line?.lead ?? ''}`}</Text>
      )}
      {url?.startsWith('https://') === true && (
        <Pressable
          testID="action-detail-link"
          accessibilityRole="link"
          accessibilityLabel={content.linkLabel}
          style={actionCardStyles.link}
          onPress={() => {
            openWebLink(url);
          }}
        >
          <Text style={actionCardStyles.linkText}>{content.linkLabel}</Text>
        </Pressable>
      )}
      <SheetAction testID="action-detail-close" label="Fermer" onPress={onClose} />
    </BottomSheet>
  );
}
