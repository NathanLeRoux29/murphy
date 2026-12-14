import type { Action, CalendarCard } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { actionContent, issueForm, LISTS_DELETE, type ActionContent } from '../format/actionCard';
import {
  calendarCard,
  calendarForm,
  calendarStruck,
  doneText,
  REVIEW_NOTE,
} from '../format/calendarCard';
import { openWebLink } from '../format/links';
import { trainingCard } from '../format/trainingCard';
import type { ActionCardHandlers, ActionOutcome } from '../state/actionCard';
import type { ActionDecision } from '../state/messages';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { ArrowUpRight, Check } from './icons';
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
import { Icon } from './Icon';
import { CalendarCardBody } from './CalendarCardBody';
import { CalendarEditPanel } from './CalendarEditPanel';
import { IssueEditPanel } from './IssueEditPanel';
import { TrainingCardBody } from './TrainingCardBody';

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
  const calendar = calendarCard(action);
  const training = calendar === null ? trainingCard(action) : null;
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
  /** A choice of scope being sent: one at a time, the card waits for the server. */
  const [changing, setChanging] = useState(false);
  // Set at once: a second press in the same frame sends nothing, before the state says so.
  const changingRef = useRef(false);
  /** The card was reviewed (« Revoir »): the note of the rereading, until it changes again. */
  const [reviewed, setReviewed] = useState(false);
  // A confirmation being sent shows as running, before the server says so.
  const shown = sending === 'confirm' ? 'running' : action.state;
  useResultAnnouncement(shown, shown === action.state ? content.announcement : null);

  async function send(decision: ActionDecision): Promise<void> {
    setFailure(null);
    const outcome = await (decision === 'confirm'
      ? handlers.confirm(action.id)
      : decision === 'cancel'
        ? handlers.cancel(action.id)
        : handlers.review(action.id));
    keep(outcome);
    if (decision === 'review' && outcome.ok) {
      setReviewed(true);
      announcePolitely('Proposition revue avec la version actuelle');
    }
  }

  /** « Seulement celui-ci » / « Tous les suivants »: sent as an edit of the arguments. */
  async function chooseScope(scope: 'one' | 'following'): Promise<void> {
    if (changingRef.current) return;
    changingRef.current = true;
    setChanging(true);
    setFailure(null);
    // The card is about to change: the note of a rereading it may carry has no sense any more.
    setReviewed(false);
    keep(await handlers.edit(action.id, { ...action.args, scope }));
    changingRef.current = false;
    setChanging(false);
  }

  // Closed by the owner: the failure the panel showed goes with it.
  const closePanel = () => {
    setPanel(null);
    setFailure(null);
  };

  // Kept for the card: a panel closed because the action was decided meanwhile (409, read again
  // running) leaves its reason on the card, until the action changes again.
  const saveEdit = async (args: Action['args']): Promise<ActionOutcome> => {
    // The card is about to change: the note of a rereading it may carry has no sense any more.
    setReviewed(false);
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
          title={content.lineTitle ?? action.proposal.title}
          cancelled={action.state === 'cancelled'}
          struck={content.lineStruck}
          grey={content.lineGrey === true}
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
  // A deletion: a discreet red, on the card and on its main button. The lists' deletion deletes
  // for good: it reads like the agenda's.
  const deletion = calendar?.operation === 'delete' || action.tool === LISTS_DELETE;
  const status: CardStatus | null = running
    ? { text: content.runningText, tone: 'busy' }
    : action.state === 'failed'
      ? { text: content.failedText, tone: 'failed' }
      : null;
  // Only a pending action is edited: a failed one's result is not confirmed (the server answers
  // 409), and its retry keeps « Réessayer ».
  const calendarFormOrNull =
    action.state === 'pending' && calendar !== null ? calendarForm(calendar) : null;
  const issueFormOrNull =
    action.state === 'pending' && calendar === null ? issueForm(action) : null;
  const editing =
    panel === 'edit' &&
    (calendarFormOrNull !== null || issueFormOrNull !== null) &&
    sending === undefined;
  // « L'événement a changé depuis la proposition. » is not retried: « Revoir » rereads the
  // service, and the card comes back to wait, with what Google holds now as the « before ».
  const changed = action.state === 'failed' && action.failure === 'changed';
  const buttons: CardButton[] = [
    changed
      ? {
          label: 'Revoir',
          kind: 'primary',
          testID: 'action-card-review',
          onPress: () => void send('review'),
        }
      : {
          label: action.state === 'failed' ? 'Réessayer' : content.confirmLabel,
          kind: deletion ? 'danger' : 'primary',
          testID: 'action-card-confirm',
          onPress: () => void send('confirm'),
        },
    ...((calendarFormOrNull !== null || issueFormOrNull !== null) && content.editable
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
        {...(calendar === null
          ? training === null
            ? {
                title: action.proposal.title,
                labels: content.labels,
                detail: action.proposal.detail,
              }
            : { body: <TrainingCardBody testID="action-card" card={training} titleHidden /> }
          : {
              body: (
                <CalendarCardBody
                  testID="action-card"
                  card={calendar}
                  title={cardTitle(action, calendar)}
                  struck={calendarStruck(action, calendar)}
                  titleHidden
                />
              ),
              extra:
                calendar.scope !== undefined && action.state === 'pending' ? (
                  <ScopeChoice
                    testID="action-card"
                    current={action.args['scope'] === 'following' ? 'following' : 'one'}
                    disabled={running || sending !== undefined || changing}
                    onChoose={(next) => void chooseScope(next)}
                  />
                ) : null,
            })}
        notice={
          running
            ? null
            : reviewed && shown === 'pending'
              ? (content.reviewNote ?? REVIEW_NOTE)
              : content.notice
        }
        status={status}
        // While the panel is open, it shows the failure itself: said once.
        error={editing ? null : error}
        buttons={buttons}
        disabled={running || sending !== undefined || changing}
        danger={deletion}
      />
      {editing && calendarFormOrNull !== null && calendar !== null && (
        <CalendarEditPanel
          card={calendar}
          form={calendarFormOrNull}
          args={action.args}
          onSave={saveEdit}
          onClose={closePanel}
        />
      )}
      {editing && issueFormOrNull !== null && (
        <IssueEditPanel
          form={issueFormOrNull}
          args={action.args}
          onSave={saveEdit}
          onClose={closePanel}
        />
      )}
    </>
  );
}

/** The title a card of the agenda shows: the event's, or the question a deletion asks. */
function cardTitle(action: Action, card: CalendarCard): string {
  if (card.operation !== 'delete') return card.event.title ?? '(sans titre)';
  // « Tous les suivants » : le serveur renvoie le titre de la suppression simple ; le titre suit
  // le choix de portée que la carte affiche (maquette, partie 4).
  if (card.scope === 'following') {
    return `Supprimer « ${card.event.title ?? '(sans titre)'} » et les suivants ?`;
  }
  return action.proposal.title;
}

/** What an event that repeats adds to its card: the choice of what the action acts on. */
function ScopeChoice({
  testID,
  current,
  disabled,
  onChoose,
}: {
  testID: string;
  current: 'one' | 'following';
  disabled: boolean;
  onChoose: (scope: 'one' | 'following') => void;
}) {
  const SCOPES = [
    { scope: 'one', label: 'Seulement celui-ci' },
    { scope: 'following', label: 'Tous les suivants' },
  ] as const;
  return (
    <View>
      <Text style={styles.scopeLabel}>Quels événements</Text>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Quels événements"
        style={styles.scopeRow}
      >
        {SCOPES.map(({ scope, label }) => {
          const checked = current === scope;
          return (
            <Pressable
              key={scope}
              testID={`${testID}-scope-${scope}`}
              accessibilityRole="radio"
              accessibilityLabel={label}
              accessibilityState={{ checked, disabled }}
              disabled={disabled}
              style={[styles.scope, checked && styles.scopeChecked]}
              onPress={() => {
                // Already the choice on the card: nothing to send, the server holds it.
                if (checked) return;
                onChoose(scope);
              }}
            >
              <Text style={[styles.scopeText, checked && styles.scopeTextChecked]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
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
  const card = calendarCard(action);
  const training = card === null ? trainingCard(action) : null;
  const gone = action.state === 'failed' && action.failure === 'gone';
  const url = action.result?.url;
  return (
    <BottomSheet testID="action-detail" title={content.heading} onClose={onClose}>
      {training !== null ? (
        <TrainingCardBody testID="action-detail" card={training} struck={cancelled || gone} />
      ) : card === null ? (
        <ActionBody
          testID="action-detail"
          title={action.proposal.title}
          struck={cancelled}
          labels={content.labels}
          detail={action.proposal.detail}
        />
      ) : (
        <CalendarCardBody
          testID="action-detail"
          card={card}
          title={cardTitle(action, card)}
          struck={calendarStruck(action, card)}
        />
      )}
      {cancelled ? (
        <Text style={styles.cancelled}>{content.cancelledText}</Text>
      ) : gone ? (
        <Text style={styles.cancelled}>{content.failedText}</Text>
      ) : (
        <View style={styles.doneRow}>
          <Icon icon={Check} size={iconSize.step} color={colors.success} />
          <Text testID="action-detail-done" style={styles.done}>
            {card === null ? (content.line?.lead ?? '') : doneText(card)}
          </Text>
        </View>
      )}
      {url?.startsWith('https://') === true && (
        <Pressable
          testID="action-detail-link"
          accessibilityRole="link"
          accessibilityLabel={content.linkLabel}
          style={styles.link}
          onPress={() => {
            openWebLink(url);
          }}
        >
          <View style={styles.linkRow}>
            <Text style={styles.linkText}>{content.linkLabel}</Text>
            <Icon icon={ArrowUpRight} size={iconSize.small} color={colors.onPrimaryButton} />
          </View>
        </Pressable>
      )}
      <SheetAction testID="action-detail-close" label="Fermer" onPress={onClose} />
    </BottomSheet>
  );
}

/** The styles of the detail panel: what became of the action, and the link to its result. */
const styles = StyleSheet.create({
  done: {
    flexShrink: 1,
    color: colors.success,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** The check and its text, on one line. */
  doneRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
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
  linkText: {
    flexShrink: 1,
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  /** The label and its external-link icon, on one line. */
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  scopeLabel: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  scopeRow: { flexDirection: 'row', gap: spacing[1] + 2 },
  scope: {
    flex: 1,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    paddingHorizontal: spacing[2],
  },
  scopeChecked: { borderColor: colors.accentDim, backgroundColor: colors.accentDim },
  scopeText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  scopeTextChecked: { color: colors.accent },
});
