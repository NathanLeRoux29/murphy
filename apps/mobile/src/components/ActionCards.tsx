import type { Action, ActionState, CalendarCard } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';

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
import { useReducedMotion } from './useReducedMotion';

const NOT_SENDING: Readonly<Record<string, ActionDecision>> = {};

/** The share of the width a card takes in the carousel: the next one shows on the right. */
const SLIDE_SHARE = 0.86;

export interface ActionCardsProps {
  /** The actions the reply proposed, in order, as they stand now. */
  actions: readonly Action[];
  handlers: ActionCardHandlers;
  /**
   * The decisions being sent, by action id, as the store holds them (`sendingActions`): they
   * outlive the cell, recycled or given the server's id meanwhile.
   */
  sending?: Readonly<Record<string, ActionDecision>> | undefined;
}

/**
 * What the cards of a reply share, whatever the layout they are in: what each one last showed
 * (`shown`), so that a card mounted again, once the carousel folds into lines, still says what
 * its action became; and how each card confirms itself (`confirmers`), for « Tout créer ».
 */
interface CardsMemory {
  shown: Map<string, ActionState>;
  confirmers: Map<string, () => Promise<void>>;
}

/**
 * The cards of the actions a reply proposed, under it, after the line « Murphy a retenu »: each
 * one waits for the owner's decision, then folds into a line. One card, or cards all decided:
 * one under the other. Several cards of which one at least still waits (#314): a carousel.
 */
export function ActionCards({ actions, handlers, sending = NOT_SENDING }: ActionCardsProps) {
  // One per reply's cards, kept across renders and layouts.
  const [memory] = useState<CardsMemory>(() => ({ shown: new Map(), confirmers: new Map() }));
  const open = actions.some((action) => actionContent(action).line === null);
  if (actions.length > 1 && open) {
    return (
      <ActionCarousel actions={actions} handlers={handlers} sending={sending} memory={memory} />
    );
  }
  return actions.map((action) => (
    <ProposedAction
      key={action.id}
      action={action}
      handlers={handlers}
      sending={sending[action.id]}
      memory={memory}
    />
  ));
}

interface ActionCarouselProps {
  actions: readonly Action[];
  handlers: ActionCardHandlers;
  sending: Readonly<Record<string, ActionDecision>>;
  memory: CardsMemory;
}

/**
 * The cards of a reply that proposed several (#314): side by side, scrolled sideways, each one
 * stopped in the middle, the next one showing on the right; dots below say which one shows. A
 * screen reader reads them in order, each one named « Proposition N sur M ». « Tout créer (N) »
 * creates, one after the other, every creation still waiting, as its own « Créer » would: shown
 * while two of them wait at least, and only when every card waiting is a creation of the agenda.
 */
function ActionCarousel({ actions, handlers, sending, memory }: ActionCarouselProps) {
  const [width, setWidth] = useState(0);
  const [current, setCurrent] = useState(0);
  const [creating, setCreating] = useState(false);
  // Set at once: a second press in the same frame starts nothing.
  const creatingRef = useRef(false);
  const scroller = useRef<ScrollViewInstance>(null);
  const reducedMotion = useReducedMotion();
  // What the cards are now, for « Tout créer » under way: a card decided by hand meanwhile is
  // left as it is.
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });

  const slide = width > 0 ? Math.round(width * SLIDE_SHARE) : undefined;
  const gap = spacing[2];
  const interval = slide === undefined ? undefined : slide + gap;
  const inset = slide === undefined ? spacing[4] : (width - slide) / 2;
  const waiting = actions.filter(
    (action) => action.state === 'pending' && sending[action.id] === undefined,
  );
  const allCreations =
    waiting.length >= 2 && waiting.every((action) => calendarCard(action)?.operation === 'create');

  async function createAll(): Promise<void> {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    for (const { id } of waiting) {
      // Decided by hand meanwhile, or already being sent: nothing more to do for it.
      const now = latest.current.find((action) => action.id === id);
      if (now?.state !== 'pending') continue;
      await memory.confirmers.get(id)?.();
    }
    creatingRef.current = false;
    setCreating(false);
  }

  function show(index: number): void {
    if (interval === undefined) return;
    scroller.current?.scrollTo({ x: index * interval, animated: !reducedMotion });
  }

  return (
    <View
      testID="action-carousel"
      onLayout={(event) => {
        setWidth(event.nativeEvent.layout.width);
      }}
    >
      <ScrollView
        ref={scroller}
        horizontal
        showsHorizontalScrollIndicator={false}
        decelerationRate="fast"
        disableIntervalMomentum
        {...(interval === undefined ? {} : { snapToInterval: interval })}
        contentContainerStyle={[styles.slides, { gap, paddingHorizontal: inset }]}
        scrollEventThrottle={32}
        onScroll={(event) => {
          if (interval === undefined) return;
          const index = Math.round(event.nativeEvent.contentOffset.x / interval);
          setCurrent(Math.min(Math.max(index, 0), actions.length - 1));
        }}
      >
        {actions.map((action, index) => (
          <View key={action.id} style={[styles.slide, slide !== undefined && { width: slide }]}>
            <ProposedAction
              action={action}
              handlers={handlers}
              sending={sending[action.id]}
              memory={memory}
              position={{ number: index + 1, count: actions.length }}
            />
          </View>
        ))}
      </ScrollView>
      <View style={styles.dots}>
        {actions.map((action, index) => {
          const on = index === current;
          return (
            <Pressable
              key={action.id}
              testID={`action-carousel-dot-${String(index + 1)}`}
              accessibilityRole="button"
              accessibilityLabel={`Aller à la proposition ${String(index + 1)}`}
              accessibilityState={{ selected: on }}
              hitSlop={spacing[2] + 2}
              style={styles.dot}
              onPress={() => {
                show(index);
              }}
            >
              <View style={[styles.dotMark, on && styles.dotOn]} />
            </Pressable>
          );
        })}
      </View>
      {allCreations && (
        <Pressable
          testID="action-cards-all"
          accessibilityRole="button"
          accessibilityLabel={`Tout créer (${String(waiting.length)})`}
          accessibilityState={{ disabled: creating }}
          disabled={creating}
          style={[styles.all, creating && styles.off]}
          onPress={() => void createAll()}
        >
          <Text style={styles.allText}>{`Tout créer (${String(waiting.length)})`}</Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * Says what the action becomes while its card is on screen (created, not confirmed, cancelled),
 * once per change of what the card shows: a retry that fails again is said again. Not what the
 * card showed when it mounted. The only voice of the card's state: its status line is no live
 * region.
 */
function useResultAnnouncement(
  id: string,
  shown: Action['state'],
  announcement: string | null,
  memory: CardsMemory,
): void {
  // A card mounted again (the carousel folded into lines) starts from what it last showed.
  const said = useRef(memory.shown.get(id) ?? shown);
  useEffect(() => {
    memory.shown.set(id, shown);
    if (said.current === shown) return;
    said.current = shown;
    if (announcement !== null) announcePolitely(announcement);
  }, [id, shown, announcement, memory]);
}

interface ProposedActionProps {
  action: Action;
  handlers: ActionCardHandlers;
  /** The decision being sent, or `undefined`. */
  sending: ActionDecision | undefined;
  memory: CardsMemory;
  /** Its place among the cards of a carousel: « Proposition N sur M ». */
  position?: { number: number; count: number };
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

function ProposedAction({ action, handlers, sending, memory, position }: ProposedActionProps) {
  const content = actionContent(action);
  const place =
    position === undefined
      ? null
      : `Proposition ${String(position.number)} sur ${String(position.count)}`;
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
  useResultAnnouncement(
    action.id,
    shown,
    shown === action.state ? content.announcement : null,
    memory,
  );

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

  // « Tout créer » confirms the card as its own « Créer » would: the same failure kept.
  useEffect(() => {
    memory.confirmers.set(action.id, () => send('confirm'));
    return () => {
      memory.confirmers.delete(action.id);
    };
  });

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
          flush={position !== undefined}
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
        heading={place === null ? content.heading : `${place} · ${content.heading}`}
        headerLabel={place === null ? content.headerLabel : `${place}, ${content.headerLabel}`}
        flush={position !== undefined}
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

/**
 * The styles of the carousel, and of the detail panel: what became of the action, and the link
 * to its result.
 */
const styles = StyleSheet.create({
  slides: { alignItems: 'stretch', paddingVertical: spacing[1] },
  /** A slide: its card fills it; a line stands in its middle. */
  slide: { justifyContent: 'center' },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: spacing[1] },
  dot: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  dotMark: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.borderStrong },
  dotOn: { backgroundColor: colors.accent },
  all: {
    minHeight: MIN_TOUCH,
    marginHorizontal: spacing[4],
    marginVertical: spacing[1],
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  allText: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  off: { opacity: 0.45 },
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
