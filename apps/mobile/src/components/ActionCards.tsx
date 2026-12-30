import {
  GMAIL_LINK_PREFIX,
  type Action,
  type ActionState,
  type CalendarCard,
  type MailCard,
  type MealPlanLine,
} from '@murphy/shared';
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
import { mailActionCard } from '../format/mailCard';
import { mcpActionCard } from '../format/mcpCard';
import { mealPlanArgs, mealPlanCard, mealPlanCheckedCount } from '../format/mealCards';
import { recipeActionCard } from '../format/recipeCards';
import { trainingCard } from '../format/trainingCard';
import type { ActionCardHandlers, ActionOutcome } from '../state/actionCard';
import type { ActionDecision } from '../state/messages';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { ArrowUpRight, Bookmark, CalendarDays, Check, ExternalLink, Plug, Trash2 } from './icons';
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
import { MailCardBody } from './MailCardBody';
import { McpCardBody } from './McpCardBody';
import { MealPlanCardBody, MealPlanRecipeSheet, MealPlanSheet } from './MealPlanCard';
import { RecipeCardBody, RecipeWholeSheet } from './RecipeCardBody';
import { openRecipeScreen } from './RecipeParts';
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
  /** Opens a recipe of the notebook (#587); injected by the tests. */
  onOpenRecipe?: ((id: string) => void) | undefined;
}

/** How the card of an action saves what its panel « Modifier » sends, and closes it. */
interface CardEditor {
  save: (args: Action['args']) => Promise<ActionOutcome>;
  close: () => void;
}

/**
 * What the cards of a reply share, whatever the layout they are in: what each one last showed
 * (`shown`), so that a card mounted again, once the carousel folds into lines, still says what
 * its action became; how each card confirms itself (`confirmers`), for « Tout créer »; and how
 * each one saves an edit (`editors`), for the panel « Modifier » drawn out of the cards.
 */
interface CardsMemory {
  shown: Map<string, ActionState>;
  confirmers: Map<string, () => Promise<void>>;
  editors: Map<string, CardEditor>;
}

/** The panel « Modifier » an action may show now: only a pending one, no decision on its way. */
type EditTarget =
  | { calendar: CalendarCard; form: NonNullable<ReturnType<typeof calendarForm>> }
  | { calendar: null; form: NonNullable<ReturnType<typeof issueForm>> };

function editTarget(action: Action, sending: ActionDecision | undefined): EditTarget | null {
  if (action.state !== 'pending' || sending !== undefined) return null;
  const calendar = calendarCard(action);
  if (calendar !== null) {
    const form = calendarForm(calendar);
    return form === null ? null : { calendar, form };
  }
  const form = issueForm(action);
  return form === null ? null : { calendar: null, form };
}

/**
 * The cards of the actions a reply proposed, under it, after the line « Murphy a retenu »: each
 * one waits for the owner's decision, then folds into a line. One card, or cards all decided:
 * one under the other. Several cards of which one at least still waits (#314): a carousel. The
 * panel « Modifier » is drawn here, at the same place whatever the layout: a second card coming
 * while it is open, the first one moving into the carousel, keeps it open with what it holds
 * (#364).
 */
export function ActionCards({
  actions,
  handlers,
  sending = NOT_SENDING,
  onOpenRecipe = openRecipeScreen,
}: ActionCardsProps) {
  // One per reply's cards, kept across renders and layouts.
  const [memory] = useState<CardsMemory>(() => ({
    shown: new Map(),
    confirmers: new Map(),
    editors: new Map(),
  }));
  /** The action whose panel « Modifier » the owner opened. */
  const [editing, setEditing] = useState<string | null>(null);
  const edited = actions.find((action) => action.id === editing);
  const target = edited === undefined ? null : editTarget(edited, sending[edited.id]);
  // A card that stays whole once done (a draft saved in Gmail) no longer waits.
  const open = actions.some(
    (action) => actionContent(action).line === null && action.state !== 'done',
  );
  const cards =
    actions.length > 1 && open ? (
      <ActionCarousel
        actions={actions}
        handlers={handlers}
        sending={sending}
        memory={memory}
        editing={target === null ? null : editing}
        onEdit={setEditing}
        onOpenRecipe={onOpenRecipe}
      />
    ) : (
      actions.map((action) => (
        <ProposedAction
          key={action.id}
          action={action}
          handlers={handlers}
          sending={sending[action.id]}
          memory={memory}
          editing={target !== null && editing === action.id}
          onEdit={setEditing}
          onOpenRecipe={onOpenRecipe}
        />
      ))
    );
  return (
    <>
      {cards}
      {edited !== undefined && target !== null && (
        <EditPanel
          key={edited.id}
          action={edited}
          target={target}
          handlers={handlers}
          memory={memory}
          onEdit={setEditing}
        />
      )}
    </>
  );
}

/**
 * The panel « Modifier » of a card, drawn by `ActionCards`: it saves and closes through the card
 * (`memory.editors`), mounted again or not in between.
 */
function EditPanel({
  action: { id, args },
  target,
  handlers,
  memory,
  onEdit,
}: {
  action: Action;
  target: EditTarget;
  handlers: ActionCardHandlers;
  memory: CardsMemory;
  onEdit: (id: string | null) => void;
}) {
  const save = (next: Action['args']) =>
    memory.editors.get(id)?.save(next) ?? handlers.edit(id, next);
  const close = () => {
    const editor = memory.editors.get(id);
    if (editor === undefined) onEdit(null);
    else editor.close();
  };
  return target.calendar !== null ? (
    <CalendarEditPanel
      card={target.calendar}
      form={target.form}
      args={args}
      onSave={save}
      onClose={close}
    />
  ) : (
    <IssueEditPanel form={target.form} args={args} onSave={save} onClose={close} />
  );
}

interface ActionCarouselProps {
  actions: readonly Action[];
  handlers: ActionCardHandlers;
  sending: Readonly<Record<string, ActionDecision>>;
  memory: CardsMemory;
  /** The action whose panel « Modifier » is open, if any. */
  editing: string | null;
  onEdit: (id: string | null) => void;
  onOpenRecipe: (id: string) => void;
}

/**
 * The cards of a reply that proposed several (#314): side by side, scrolled sideways, each one
 * stopped in the middle, the next one showing on the right; dots below say which one shows. A
 * screen reader reads them in order, each one named « Proposition N sur M ». « Tout créer (N) »
 * creates, one after the other, every creation still waiting, as its own « Créer » would: shown
 * while two of them wait at least, and only when every card waiting is a creation of the agenda.
 */
function ActionCarousel({
  actions,
  handlers,
  sending,
  memory,
  editing,
  onEdit,
  onOpenRecipe,
}: ActionCarouselProps) {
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
              editing={editing === action.id}
              onEdit={onEdit}
              onOpenRecipe={onOpenRecipe}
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
  /** Its panel « Modifier » is open: drawn by `ActionCards`, out of the card. */
  editing: boolean;
  /** Opens (its id) or closes (`null`) the panel « Modifier ». */
  onEdit: (id: string | null) => void;
  /** Opens a recipe of the notebook: the one kept, or the one already there. */
  onOpenRecipe: (id: string) => void;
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

function ProposedAction({
  action,
  handlers,
  sending,
  memory,
  editing,
  onEdit,
  onOpenRecipe,
  position,
}: ProposedActionProps) {
  const content = actionContent(action);
  const place =
    position === undefined
      ? null
      : `Proposition ${String(position.number)} sur ${String(position.count)}`;
  const calendar = calendarCard(action);
  const training = calendar === null ? trainingCard(action) : null;
  const mail = calendar === null && training === null ? mailActionCard(action) : null;
  const mcp =
    calendar === null && training === null && mail === null ? mcpActionCard(action) : null;
  const recipe = recipeActionCard(action);
  const plan = mealPlanCard(action);
  /** « Voir tout » of a recipe to keep, or of a week to fill: the whole of it in a sheet. */
  const [whole, setWhole] = useState(false);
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
  const [detail, setDetail] = useState(false);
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

  /** A line of « Remplir la semaine » checked or unchecked: sent as an edit of the arguments. */
  async function toggleLine(line: Parameters<typeof mealPlanArgs>[2]): Promise<void> {
    if (plan === null || changingRef.current) return;
    changingRef.current = true;
    setChanging(true);
    setFailure(null);
    setReviewed(false);
    keep(await handlers.edit(action.id, mealPlanArgs(action, plan, line)));
    changingRef.current = false;
    setChanging(false);
  }

  // Closed by the owner: the failure the panel showed goes with it.
  const closeDetail = () => {
    setDetail(false);
    setFailure(null);
  };
  const closeEdit = () => {
    onEdit(null);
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

  // The panel « Modifier », drawn by `ActionCards`, saves and closes through the card.
  useEffect(() => {
    memory.editors.set(action.id, { save: saveEdit, close: closeEdit });
    return () => {
      memory.editors.delete(action.id);
    };
  });

  if (content.line !== null) {
    const { line } = content;
    // « Gardée dans le carnet › » opens the recipe kept, not the detail.
    const keptId = recipe?.kind === 'save' ? action.result?.recipeId : undefined;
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
            if (keptId === undefined) setDetail(true);
            else onOpenRecipe(keptId);
          }}
        />
        <ActionError testID="action-card-error" message={error} inset />
        {detail && <ActionDetailPanel action={action} content={content} onClose={closeDetail} />}
      </>
    );
  }

  const url = action.result?.url;
  if (action.state === 'done' && content.staysWhole === true && mail !== null) {
    // A draft saved in Gmail (maquette, « Brouillon enregistré »): the card stays whole, its
    // heading green, and « Ouvrir dans Gmail » takes the place of the buttons.
    return (
      <ActionCard
        testID="action-card"
        heading={place === null ? content.heading : `${place} · ${content.heading}`}
        headerLabel={place === null ? content.headerLabel : `${place}, ${content.headerLabel}`}
        flush={position !== undefined}
        done
        body={<MailCardBody testID="action-card" card={mail} title={action.proposal.title} saved />}
        notice={null}
        status={null}
        error={error}
        buttons={
          url !== undefined && opensResult(url, mail)
            ? [
                {
                  label: content.linkLabel,
                  kind: 'secondary',
                  testID: 'action-card-open',
                  link: { icon: ExternalLink },
                  onPress: () => {
                    openWebLink(url);
                  },
                },
              ]
            : []
        }
        disabled={false}
      />
    );
  }

  const running = shown === 'running';
  // A deletion: a discreet red, on the card and on its main button. The lists' deletion deletes
  // for good: it reads like the agenda's; the trash of Gmail takes the same red.
  const deletion =
    calendar?.operation === 'delete' || action.tool === LISTS_DELETE || content.danger === true;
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
  // « L'événement a changé depuis la proposition. » is not retried: « Revoir » rereads the
  // service, and the card comes back to wait, with what Google holds now as the « before ».
  const changed = action.state === 'failed' && action.failure === 'changed';
  // A failure a retry would meet again (Gmail refused, a mail gone): « Annuler » alone.
  const final = action.state === 'failed' && content.final === true;
  // « Déjà dans le carnet »: « Ouvrir » the recipe already there comes first.
  const duplicateId = recipe?.kind === 'save' ? (recipe.duplicate?.id ?? null) : null;
  const confirm: CardButton = changed
    ? {
        label: 'Revoir',
        kind: 'primary',
        testID: 'action-card-review',
        onPress: () => void send('review'),
      }
    : {
        label: action.state === 'failed' ? 'Réessayer' : content.confirmLabel,
        // « Garder une copie » sits beside « Ouvrir », of the same weight (maquette, partie 6).
        kind: deletion ? 'danger' : duplicateId !== null ? 'secondary' : 'primary',
        testID: 'action-card-confirm',
        onPress: () => void send('confirm'),
      };
  // A week whose lines are all unchecked has nothing to fill: no « Remplir ».
  const nothingToFill = plan !== null && !changed && mealPlanCheckedCount(plan) === 0;
  const buttons: CardButton[] = [
    ...(duplicateId === null
      ? []
      : [
          {
            label: 'Ouvrir',
            kind: 'secondary',
            testID: 'action-card-open-recipe',
            onPress: () => {
              onOpenRecipe(duplicateId);
            },
          } as const,
        ]),
    ...(final || nothingToFill ? [] : [confirm]),
    ...((recipe?.kind === 'save' && recipe.duplicate === null) || plan !== null
      ? [
          {
            label: 'Voir tout',
            kind: 'secondary',
            testID: 'action-card-whole',
            onPress: () => {
              setWhole(true);
            },
          } as const,
        ]
      : []),
    ...((calendarFormOrNull !== null || issueFormOrNull !== null) && content.editable
      ? [
          {
            label: 'Modifier',
            kind: 'secondary',
            testID: 'action-card-edit',
            onPress: () => {
              setFailure(null);
              onEdit(action.id);
            },
          } as const,
        ]
      : []),
    {
      label: content.cancelLabel ?? 'Annuler',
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
        {...(mcp !== null && {
          headingIcon: { icon: Plug, testID: 'action-card-plug' },
        })}
        {...(plan !== null && {
          headingIcon: { icon: CalendarDays, testID: 'action-card-calendar' },
        })}
        {...(recipe !== null && {
          headingIcon:
            recipe.kind === 'delete'
              ? { icon: Trash2, testID: 'action-card-trash' }
              : { icon: Bookmark, testID: 'action-card-bookmark' },
        })}
        {...(calendar === null
          ? training !== null
            ? { body: <TrainingCardBody testID="action-card" card={training} titleHidden /> }
            : recipe !== null
              ? { body: <RecipeCardBody testID="action-card" card={recipe} titleHidden /> }
              : plan !== null
                ? {
                    body: (
                      <MealPlanCardBody
                        testID="action-card"
                        card={plan}
                        disabled={running || sending !== undefined || changing}
                        {...(action.state === 'pending' && {
                          onToggle: (line) => void toggleLine(line),
                        })}
                      />
                    ),
                  }
                : mcp !== null
                  ? { body: <McpCardBody testID="action-card" card={mcp} toolHidden /> }
                  : mail !== null
                    ? {
                        body: (
                          <MailCardBody
                            testID="action-card"
                            card={mail}
                            title={action.proposal.title}
                          />
                        ),
                      }
                    : {
                        title: action.proposal.title,
                        labels: content.labels,
                        detail: action.proposal.detail,
                      }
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
      {whole && plan !== null && (
        <MealPlanSheet
          card={plan}
          disabled={running || sending !== undefined || changing}
          {...(action.state === 'pending' && { onToggle: (line) => void toggleLine(line) })}
          onClose={() => {
            setWhole(false);
          }}
        />
      )}
      {whole && recipe?.kind === 'save' && (
        <RecipeWholeSheet
          recipe={recipe.recipe}
          onClose={() => {
            setWhole(false);
          }}
        />
      )}
    </>
  );
}

/**
 * Whether the link of a result opens: `https` only, and for a write in Gmail, Gmail itself
 * (`GMAIL_LINK_PREFIX`), like the cards of the mails Murphy shows.
 */
function opensResult(url: string, mail: MailCard | null): boolean {
  return url.startsWith(mail === null ? 'https://' : GMAIL_LINK_PREFIX);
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
  // La recette entière d'une ligne nouvelle de la semaine, comme dans « Voir tout ».
  const [planRecipe, setPlanRecipe] = useState<MealPlanLine | null>(null);
  const mcp = mcpActionCard(action);
  if (mcp !== null) {
    return <McpDetailPanel action={action} card={mcp} content={content} onClose={onClose} />;
  }
  const cancelled = action.state === 'cancelled';
  const card = calendarCard(action);
  const training = card === null ? trainingCard(action) : null;
  const mail = card === null && training === null ? mailActionCard(action) : null;
  const recipe = recipeActionCard(action);
  const plan = mealPlanCard(action);
  const gone = action.state === 'failed' && action.failure === 'gone';
  const url = action.result?.url;
  return (
    <>
      <BottomSheet testID="action-detail" title={content.heading} onClose={onClose}>
        {training !== null ? (
          <TrainingCardBody testID="action-detail" card={training} struck={cancelled || gone} />
        ) : recipe !== null ? (
          <RecipeCardBody
            testID="action-detail"
            card={recipe}
            struck={content.lineStruck ?? cancelled}
          />
        ) : plan !== null ? (
          <MealPlanCardBody
            testID="action-detail"
            card={plan}
            whole
            struck={cancelled}
            onOpenRecipe={setPlanRecipe}
          />
        ) : mail !== null ? (
          <MailCardBody testID="action-detail" card={mail} title={action.proposal.title} />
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
              {card === null ? (content.doneText ?? content.line?.lead ?? '') : doneText(card)}
            </Text>
          </View>
        )}
        {url !== undefined && opensResult(url, mail) && (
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
      <MealPlanRecipeSheet
        line={planRecipe}
        onClose={() => {
          setPlanRecipe(null);
        }}
      />
    </>
  );
}

/**
 * The detail of a decided card of a tool of a service (maquette MCP, « L'échec, ouvert »): « Fait
 * · Notes de test », « Échec · … » or « Annulé · … », the tool and the arguments, then what came of
 * it — the service's error between quotes. Never « Réessayer »: a call is not run twice.
 */
function McpDetailPanel({
  action,
  card,
  content,
  onClose,
}: {
  action: Action;
  card: NonNullable<ReturnType<typeof mcpActionCard>>;
  content: ActionContent;
  onClose: () => void;
}) {
  return (
    <BottomSheet testID="action-detail" title={content.heading} onClose={onClose}>
      <McpCardBody testID="action-detail" card={card} withDescription={false} />
      {action.state === 'failed' ? (
        <Text testID="action-detail-failed" style={styles.failed}>
          {content.failedText}
        </Text>
      ) : action.state === 'cancelled' ? (
        <Text style={styles.cancelled}>{content.cancelledText}</Text>
      ) : (
        <View style={styles.doneRow}>
          <Icon icon={Check} size={iconSize.step} color={colors.success} />
          <Text testID="action-detail-done" style={styles.done}>
            {content.doneText}
          </Text>
        </View>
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
  /** Why a call to a service failed (maquette MCP, `.stt.bad`). */
  failed: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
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
