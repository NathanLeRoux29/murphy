import type {
  Action,
  ConversationSource,
  ListToolResult,
  MailCardResult,
  ReplySource,
} from '@murphy/shared';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from 'react-native';
import { useMarkdown } from 'react-native-marked';

import {
  currentStep,
  pickAccessory,
  shownMealCard,
  shownRecipeCard,
  workingStep,
} from '../format/activity';
import { withoutRepeatedSources } from '../format/repeatedSources';
import { streamedBlocks } from '../format/streamedBlocks';
import type { ActionCardHandlers } from '../state/actionCard';
import type { MemoryLineActions } from '../state/memoryLine';
import {
  isLive,
  type ActionDecision,
  type ActivityStep,
  type ChatMemoryEvent,
  type ChatMessageStatus,
} from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing, voiceColors } from '../theme';
import { Icon } from './Icon';
import { Square, Volume2 } from './icons';
import { ActionCards } from './ActionCards';
import { announcePolitely } from './announcePolitely';
import { CitedSources } from './CitedSources';
import { ListCards } from './ListCards';
import { MailCards } from './MailCards';
import { MealCards, type MealCardItem } from './MealCards';
import {
  markdownStyles,
  markdownTheme,
  REPLY_PADDING,
  ReplyLongPress,
  replyMarkdown,
} from './markdown';
import { MemoryLines } from './MemoryLines';
import { RecipeCards, type RecipeCardItem } from './RecipeCards';
import { ReminderCards, type ReminderCardItem } from './ReminderCards';
import { Murphy, MURPHY_LABELS, type MurphyMood } from './Murphy';
import { StepList, StepsButton } from './ToolSteps';
import { useReducedMotion } from './useReducedMotion';

export interface AssistantMessageProps {
  /** The text, its citations numbered as `sources` numbers them. */
  content: string;
  status: ChatMessageStatus;
  /**
   * The sources the text cites, numbered 1, 2, 3…: web pages and messages of earlier
   * conversations, all shown by the pill under the reply.
   */
  sources?: readonly ReplySource[] | undefined;
  /** Called when a cited conversation is touched in the list of the sources. */
  onOpenConversation?: ((source: ConversationSource) => void) | undefined;
  /** The cited conversations the server no longer has: their row says « Discussion supprimée ». */
  deletedConversations?: ReadonlySet<string> | undefined;
  /** Whether the cited conversations cannot open now: a reply is coming in the conversation. */
  conversationsDisabled?: boolean | undefined;
  /**
   * Whether the list of the sources shows. Held by the list's cell (`useRecyclingState`), so that
   * a recycled cell does not keep the list of another message open.
   */
  sourcesExpanded?: boolean | undefined;
  /** Called when the pill is touched: shows or hides the list of the sources. */
  onToggleSources?: (() => void) | undefined;
  /**
   * The source whose number was touched in the text, highlighted in the list for a moment. Held by
   * the list's cell, like `sourcesExpanded`.
   */
  highlightedSource?: number | undefined;
  /** Called with the number of a source touched in the text: shows it in the list. */
  onShowSource?: ((number: number) => void) | undefined;
  /** Called with the raw text on a long press. */
  onCopy: (content: string) => void;
  /** Given for the reply the server can generate again: « Réessayer » shows under it. */
  onRetry?: (() => void) | undefined;
  /** The tools Murphy used, in order: the status line while one works, then « N étapes ». */
  activity?: readonly ActivityStep[] | undefined;
  /** Whether « Ce que Murphy a fait » shows. Held by the list's cell, like `sourcesExpanded`. */
  stepsExpanded?: boolean | undefined;
  /** Called when « N étapes » is touched: shows or hides what Murphy did. */
  onToggleSteps?: (() => void) | undefined;
  /**
   * The draw in [0, 1[ that picks the accessory of the mascot (`pickAccessory`). Held by the
   * list's cell (`useRecyclingState`): one per message, drawn again when the cell is recycled.
   */
  draw?: number | undefined;
  /**
   * The message the cell shows. When it changes (a recycled cell), what the new message shows is
   * not announced, as if the cell had just mounted.
   */
  messageKey?: string | undefined;
  /** What Murphy did to the memory card during the reply: the line « Murphy a retenu ». */
  memory?: readonly ChatMemoryEvent[] | undefined;
  /** What the panel of the line does. The line shows only with them (the list gives the app's). */
  memoryActions?: MemoryLineActions | undefined;
  /** The action the reply proposed (one at most), as it stands now: the card under the reply. */
  actions?: readonly Action[] | undefined;
  /** What the card does. The card shows only with them (the list gives the app's). */
  actionHandlers?: ActionCardHandlers | undefined;
  /** The decisions being sent, by action id, as the store holds them (`sendingActions`). */
  sendingActions?: Readonly<Record<string, ActionDecision>> | undefined;
  /**
   * How many photos the message of the owner it answers carries: while Murphy waits for the
   * first text, the status line reads « Murphy regarde ta photo… » (or « tes photos… »).
   */
  photoCount?: number | undefined;
  /**
   * The speaker of a finished reply (#414), when the server's voice is ready: whether this reply
   * is being read, and what a touch does (read it, or stop).
   */
  speech?: { reading: boolean; onToggle: () => void } | undefined;
  /**
   * How many documents that message carries: the status line reads « Murphy lit ton document… »
   * (or « tes documents… ») instead, even beside photos.
   */
  documentCount?: number | undefined;
}

/** What a reply that did not end well says after its text, or instead of it. */
function noteOf(content: string, status: ChatMessageStatus): string | null {
  if (status === 'error' && content === '') return "Murphy n'a pas pu répondre.";
  // An error after some text (`internal`) cut the reply too.
  if (status === 'error' || status === 'interrupted') return 'Réponse interrompue.';
  return null;
}

const AVATAR_SIZE = 24;

/** The speaker of a reply (mockup « Voix », section 2): 44 × 36 px, 44 px tall to the touch. */
const SPEAKER_WIDTH = MIN_TOUCH;
const SPEAKER_HEIGHT = 36;
const SPEAKER_ICON = 18;
const SPEAKER_SLOP = {
  top: (MIN_TOUCH - SPEAKER_HEIGHT) / 2,
  bottom: (MIN_TOUCH - SPEAKER_HEIGHT) / 2,
};

/** Whether Murphy is waiting for the first text: of a reply, or of a retry (old text shown). */
function isWaiting(content: string, status: ChatMessageStatus): boolean {
  return status === 'retrying' || (status === 'streaming' && content === '');
}

/**
 * Murphy works while a tool runs, thinks until the first text of the reply (and between two
 * tools), writes while the rest of the reply comes in (#261), then is happy; a reply in error
 * (the model failed or timed out) makes him `oups`.
 */
function moodOf(content: string, status: ChatMessageStatus, working: boolean): MurphyMood {
  if (status === 'error') return 'oups';
  if (working) return 'travaille';
  if (isWaiting(content, status)) return 'reflechit';
  if (status === 'streaming' && content !== '') return 'ecrit';
  return 'content';
}

const NO_SOURCES: readonly ReplySource[] = [];
const NO_STEPS: readonly ActivityStep[] = [];
const NO_MEMORY: readonly ChatMemoryEvent[] = [];
const NO_ACTIONS: readonly Action[] = [];

/**
 * A name for a step that holds when the reply is read again: its tool call, or else its place and
 * its label (a step read from the server has no call). A retry's own steps have calls of their own.
 */
function stepKey(step: ActivityStep, index: number): string {
  return step.toolCallId ?? `${String(index)}:${step.label}`;
}

/** What a cell has said, or shown without saying it, of the steps of its message. */
interface Announced {
  messageKey: string | undefined;
  /** The step whose start was said last, `null` once no step runs or the reply stopped. */
  started: string | null;
  /** The failed steps said, or already shown. */
  failures: Set<string>;
}

/**
 * While the reply is coming, says the start of each tool and each failure, once: the cell itself
 * says the tool at work only when a screen reader reaches it. What the cell shows when it mounts,
 * or when it is recycled for another message, is not said; nor what a reply read again shows.
 */
function useStepAnnouncements(
  steps: readonly ActivityStep[],
  live: boolean,
  current: ReturnType<typeof currentStep>,
  messageKey: string | undefined,
): void {
  const announced = useRef<Announced | null>(null);
  const startedKey = current === undefined ? null : stepKey(current.step, current.number - 1);
  const label = current?.step.label;
  useEffect(() => {
    const failed = steps.flatMap((step, index) =>
      step.state === 'failed' ? [{ key: stepKey(step, index), label: step.label }] : [],
    );
    const memory = announced.current;
    if (memory === null || memory.messageKey !== messageKey) {
      announced.current = {
        messageKey,
        started: startedKey,
        failures: new Set(failed.map(({ key }) => key)),
      };
      return;
    }
    if (live && startedKey !== null && label !== undefined && memory.started !== startedKey) {
      announcePolitely(`Murphy ${label}`);
    }
    // Once the reply stops, the first tool of a retry is said, whatever its place.
    memory.started = live ? startedKey : null;
    for (const failure of failed) {
      if (memory.failures.has(failure.key)) continue;
      memory.failures.add(failure.key);
      // A failure shown while the reply is not coming (read again) is only kept, not said.
      if (live) announcePolitely(`Murphy ${failure.label}`);
    }
  }, [steps, live, startedKey, label, messageKey]);
}

/**
 * What Murphy does while he waits for the first text of a reply to attachments, after « Murphy »:
 * a document wins over photos (mockup of the documents, section 3). `undefined` without any.
 */
function lookingLabel(photoCount: number, documentCount: number): string | undefined {
  if (documentCount > 0) return documentCount > 1 ? 'lit tes documents' : 'lit ton document';
  if (photoCount > 0) return photoCount > 1 ? 'regarde tes photos' : 'regarde ta photo';
  return undefined;
}

/**
 * Says « Murphy regarde ta photo » (or « lit ton document ») once per reply coming, like the start
 * of a tool: when the cell of a reply just sent shows the line, be it a new cell or one recycled
 * from another message (as FlashList often does for the last one), or when « Réessayer » starts;
 * not again when the line comes back after a tool.
 */
function useLookingAnnouncement(
  label: string | undefined,
  live: boolean,
  messageKey: string | undefined,
): void {
  const said = useRef<{ messageKey: string | undefined; done: boolean } | null>(null);
  useEffect(() => {
    if (said.current === null || said.current.messageKey !== messageKey) {
      said.current = { messageKey, done: false };
    }
    if (!live) {
      said.current.done = false;
    } else if (label !== undefined && !said.current.done) {
      said.current.done = true;
      announcePolitely(`Murphy ${label}`);
    }
  }, [label, live, messageKey]);
}

function ignore(): void {
  // No list to show or hide: the pill and the numbers do nothing.
}

/** How long one breath of « réfléchit… », and half of one blink of the caret, take (#261). */
const BREATHE_MS = 1100;
const BLINK_MS = 500;

/**
 * « réfléchit… » after the name, instead of the three dots of before (#261): its opacity breathes
 * gently, in a loop, native driver. The animated element is a view of its own, beside the name —
 * a text nested in another has no native view for the driver to run on. Hidden from screen
 * readers: the cell already says that Murphy thinks. Still when the system asks for fewer
 * animations. No props, so that it does not redraw while the text grows.
 */
const ThinkingStatus = memo(function ThinkingStatus() {
  const reduceMotion = useReducedMotion();
  const [breath] = useState(() => new Animated.Value(1));
  useEffect(() => {
    breath.setValue(1);
    if (reduceMotion) return undefined;
    const breathe = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 0.45, duration: BREATHE_MS, useNativeDriver: true }),
        Animated.timing(breath, { toValue: 1, duration: BREATHE_MS, useNativeDriver: true }),
      ]),
    );
    breathe.start();
    return () => {
      breathe.stop();
    };
  }, [breath, reduceMotion]);
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.afterName, { opacity: breath }]}
    >
      <Text style={[styles.status, styles.nameLike]}>réfléchit…</Text>
    </Animated.View>
  );
});

/**
 * The caret that waits for the rest of the text, at the end of the reply (#261): a purple block,
 * of the height of a line, blinking in steps (shown, then gone, sharp cuts) while the reply comes
 * in, gone at the end, at the stop and at the error. For the eyes only: hidden from screen
 * readers, which read the text as it comes. Shown, without blinking, when the system asks for
 * fewer animations.
 */
const Caret = memo(function Caret() {
  const reduceMotion = useReducedMotion();
  const [blink] = useState(() => new Animated.Value(1));
  useEffect(() => {
    blink.setValue(1);
    if (reduceMotion) return undefined;
    // A step of the mockup, not a fade: held shown, cut, held gone, cut back.
    const animation = Animated.loop(
      Animated.sequence([
        Animated.delay(BLINK_MS),
        Animated.timing(blink, { toValue: 0, duration: 1, useNativeDriver: true }),
        Animated.delay(BLINK_MS),
        Animated.timing(blink, { toValue: 1, duration: 1, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [blink, reduceMotion]);
  return (
    <Animated.View
      testID="reply-caret"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.caret, { opacity: blink }]}
    />
  );
});

/** The accessibility action that shows source n: the name it goes by, and what it says. */
function sourceAction({ number }: ReplySource): AccessibilityActionInfo {
  return { name: `source-${String(number)}`, label: `Afficher la source ${String(number)}` };
}

/** The number of the source an action shows, if it is one of them. */
function actionSource(actionName: string): number | undefined {
  const match = /^source-(\d+)$/.exec(actionName);
  return match === null ? undefined : Number(match[1]);
}

/**
 * A reply of Murphy: no bubble, the name above, next to the mascot in its mood. The text is
 * Markdown, rendered in the cell itself (`useMarkdown`), each citation as a purple source number;
 * a final « Sources » section that only repeats the pill is left out (`withoutRepeatedSources`).
 * Under it, the pill of the sources it cites, which shows or hides their list: touching a number
 * shows the list and highlights its source. While a tool works, the name reads « Murphy cherche
 * « … » sur internet… · étape 2 » (mockup B of #103); once none runs and the text has come,
 * « N étapes » next to the pill shows or hides what Murphy did. Then the line « Murphy a retenu »
 * says what he did to the memory card (`MemoryLines`), and last the card of the action he
 * proposed waits for the owner (`ActionCards`).
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  status,
  sources = NO_SOURCES,
  onOpenConversation,
  deletedConversations,
  conversationsDisabled,
  sourcesExpanded = false,
  onToggleSources = ignore,
  highlightedSource,
  onShowSource = ignore,
  onCopy,
  onRetry,
  activity = NO_STEPS,
  stepsExpanded = false,
  onToggleSteps = ignore,
  draw = 0,
  messageKey,
  memory = NO_MEMORY,
  memoryActions,
  actions = NO_ACTIONS,
  actionHandlers,
  sendingActions,
  photoCount = 0,
  speech,
  documentCount = 0,
}: AssistantMessageProps) {
  const live = isLive(status);
  // The step of the status line, and the step the mascot works for: the date and the time are
  // too quick for the line, not for the mascot.
  const current = live ? currentStep(activity) : undefined;
  const working = live ? workingStep(activity) : undefined;
  useStepAnnouncements(activity, live, current, messageKey);
  const copy = useCallback(() => {
    if (content !== '') onCopy(content);
  }, [content, onCopy]);
  // The final section of sources the model wrote, when it only repeats the pill (#229), is not
  // shown; a long press still copies it. Its last line waits while the reply comes in.
  const complete = status !== 'streaming';
  const shown = useMemo(
    () => withoutRepeatedSources(content, sources, complete),
    [content, sources, complete],
  );
  // While the reply comes in, the blocks already finished keep their elements: only the last one
  // is read again at each piece of the stream (#525). Once it is over, the whole text is, in one go.
  const { done, tail } = useMemo(
    () => (complete ? { done: shown, tail: '' } : streamedBlocks(shown)),
    [shown, complete],
  );
  // One renderer per text: see `replyMarkdown`. The last block's goes on from the keys of the
  // blocks before it.
  const markdown = useMemo(
    () => replyMarkdown(done, sources, onShowSource),
    [done, sources, onShowSource],
  );
  const lastBlock = useMemo(
    () => replyMarkdown(tail, sources, onShowSource, markdown.renderer),
    [tail, sources, onShowSource, markdown],
  );
  // The cell is one element for screen readers, which do not reach the numbers in it: it shows
  // each source through an action of its own.
  const sourceActions = useMemo(
    () => (sources.length > 0 ? sources.map(sourceAction) : undefined),
    [sources],
  );
  const onAccessibilityAction = useCallback(
    ({ nativeEvent }: AccessibilityActionEvent) => {
      const number = actionSource(nativeEvent.actionName);
      if (number !== undefined) onShowSource(number);
    },
    [onShowSource],
  );
  const doneElements = useMarkdown(markdown.text, {
    renderer: markdown.renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  // Rendered after the blocks before it: its keys follow theirs.
  const lastElements = useMarkdown(lastBlock.text, {
    renderer: lastBlock.renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  const note = noteOf(content, status);
  const mood = moodOf(content, status, working !== undefined);
  const waiting = isWaiting(content, status);
  // The caret waits for the rest of the text while the reply comes in: gone at the end, at the
  // stop and at the error (#261).
  const writing = status === 'streaming' && content !== '';
  // The cards of the lists Murphy acted on (maquette de l'étape 6, section 3): they come with
  // their tool result, and take the place of the bubble they ride on — the step no longer counts
  // in « N étapes » nor shows in the list of what Murphy did.
  // The cards of the reminders and the timers (section 6, #283) do the same, and those of the
  // mails Murphy shows (maquette de Gmail, section 2, #441), and those of the notebook of recipes
  // (#587): the recipes a search found, or a small change made directly; and those of the week of
  // meals (#602): a slot changed directly, or « Faire les courses ».
  const [bubbles, listCards, reminderCards, mailCards, recipeCards, mealCards] = useMemo(() => {
    const withoutCards: ActivityStep[] = [];
    const cards: ListToolResult[] = [];
    const reminders: ReminderCardItem[] = [];
    const mails: MailCardResult[] = [];
    const recipes: RecipeCardItem[] = [];
    const meals: MealCardItem[] = [];
    for (const step of activity) {
      const recipe = shownRecipeCard(step.recipe);
      const meal = shownMealCard(step.meal);
      if (step.list !== undefined) cards.push(step.list);
      else if (step.reminder !== undefined) reminders.push({ reminder: step.reminder });
      else if (step.timer !== undefined) reminders.push({ timer: step.timer });
      else if (step.mail !== undefined) mails.push(step.mail);
      else if (recipe !== null) recipes.push({ label: step.label, card: recipe });
      else if (meal !== null) meals.push({ label: step.label, card: meal });
      else withoutCards.push(step);
    }
    return [withoutCards, cards, reminders, mails, recipes, meals] as const;
  }, [activity]);
  const accessory =
    working === undefined ? undefined : pickAccessory(working.kind, draw, working.rank);
  // While Murphy thinks before the first text of a reply to photos or documents: no tool at work,
  // not even one too quick to name.
  const looking =
    waiting && working === undefined ? lookingLabel(photoCount, documentCount) : undefined;
  useLookingAnnouncement(looking, live, messageKey);
  // While there is no new text to read: the tool at work, the photos he looks at, or the mood of
  // Murphy (he thinks, or works for a tool too quick to name). Once the text has come, the cell
  // reads what it holds: the header, tool at work included, then the text, which a label would hide.
  const cellLabel = !waiting
    ? undefined
    : current !== undefined
      ? `Murphy ${current.step.label}`
      : looking !== undefined
        ? `Murphy ${looking}`
        : MURPHY_LABELS[mood];
  // « N étapes » once no tool runs any more and the text has come (or the reply ended).
  const showSteps = bubbles.length > 0 && working === undefined && !waiting;
  // The same element while nothing in it changes: the row of the sources (`memo`) is not drawn
  // again at each piece of text.
  const stepsButton = useMemo(
    () =>
      showSteps ? (
        <StepsButton steps={bubbles} expanded={stepsExpanded} onToggle={onToggleSteps} />
      ) : undefined,
    [showSteps, bubbles, stepsExpanded, onToggleSteps],
  );

  return (
    <>
      <View>
        <Pressable
          // Android never drops the accessibility description of an already mounted view: when the
          // wait or the tool ends, the cell is unmounted and remounted without its label.
          key={cellLabel === undefined ? 'reponse' : 'attente'}
          testID="assistant-message"
          style={styles.message}
          {...(cellLabel !== undefined && { accessibilityLabel: cellLabel })}
          accessibilityHint="Appui long pour copier le message"
          accessibilityActions={sourceActions}
          onAccessibilityAction={onAccessibilityAction}
          onLongPress={copy}
        >
          <View style={[styles.header, speech !== undefined && styles.headerWithSpeaker]}>
            <Murphy mood={mood} accessory={accessory} size={AVATAR_SIZE} accessible={false} />
            <View style={styles.nameLine}>
              <Text style={styles.name} numberOfLines={2}>
                Murphy
                {current !== undefined && (
                  <>
                    <Text style={styles.status}>{` ${current.step.label}…`}</Text>
                    {current.number > 1 && (
                      <Text style={styles.count}>{` · étape ${String(current.number)}`}</Text>
                    )}
                  </>
                )}
                {looking !== undefined && <Text style={styles.status}>{` ${looking}…`}</Text>}
              </Text>
              {/* What the mascot's mood already says, beside the name and hidden from screen
            readers — a nested text could be neither animated natively nor hidden (#261). While a
            quiet tool runs, the mascot works: no « réfléchit… » behind its back. */}
              {mood === 'ecrit' && (
                <Text
                  style={[styles.status, styles.nameLike, styles.afterName]}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                >
                  écrit…
                </Text>
              )}
              {mood === 'reflechit' && looking === undefined && <ThinkingStatus />}
            </View>
          </View>
          {content !== '' && (
            <ReplyLongPress value={copy}>{[...doneElements, ...lastElements]}</ReplyLongPress>
          )}
          {writing && <Caret />}
          {note !== null && <Text style={styles.secondary}>{note}</Text>}
        </Pressable>
        {speech !== undefined && (
          // Over the right of the header, outside the cell: a screen reader reaches it on its own.
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={speech.reading ? 'Arrêter la lecture' : 'Écouter la réponse'}
            hitSlop={SPEAKER_SLOP}
            style={[styles.speaker, speech.reading && styles.speakerOn]}
            onPress={speech.onToggle}
          >
            <Icon
              testID="speaker-icon"
              icon={speech.reading ? Square : Volume2}
              size={SPEAKER_ICON}
              color={speech.reading ? colors.accent : colors.textSecondary}
            />
          </Pressable>
        )}
      </View>
      {/* Outside the cell, like « Réessayer »: a screen reader reaches the pill and each source. */}
      <CitedSources
        sources={sources}
        expanded={sourcesExpanded}
        highlighted={highlightedSource}
        onToggle={onToggleSources}
        beside={stepsButton}
        onOpenConversation={onOpenConversation}
        deletedConversations={deletedConversations}
        conversationsDisabled={conversationsDisabled}
      />
      {showSteps && stepsExpanded && <StepList steps={bubbles} />}
      {listCards.length > 0 && (
        // The cards of the lists, out of the cell like the memory lines: a screen reader reaches
        // each of them, and their « Voir la liste », on its own.
        <ListCards cards={listCards} />
      )}
      {reminderCards.length > 0 && <ReminderCards cards={reminderCards} />}
      {mailCards.length > 0 && <MailCards cards={mailCards} />}
      {recipeCards.length > 0 && <RecipeCards cards={recipeCards} />}
      {mealCards.length > 0 && <MealCards cards={mealCards} />}
      {memoryActions !== undefined && (
        // Last under the reply, outside the cell. A recycled cell starts afresh: its panel closed,
        // and nothing of the new message said.
        <MemoryLines key={messageKey} events={memory} live={live} actions={memoryActions} />
      )}
      {actionHandlers !== undefined && (
        // After the line « Murphy a retenu », outside the cell. A recycled cell starts afresh: its
        // panels closed, and nothing of the new message said.
        <ActionCards
          key={messageKey === undefined ? undefined : `actions:${messageKey}`}
          actions={actions}
          handlers={actionHandlers}
          sending={sendingActions}
        />
      )}
      {onRetry !== undefined && (
        // Outside the cell: a screen reader reaches it on its own.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Réessayer la réponse"
          style={styles.retry}
          onPress={onRetry}
        >
          <Text style={styles.retryText}>Réessayer</Text>
        </Pressable>
      )}
    </>
  );
});

const styles = StyleSheet.create({
  message: { paddingHorizontal: REPLY_PADDING, paddingVertical: spacing[2] },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginBottom: spacing[1] },
  /** Room for the speaker, laid over the right of the header. */
  headerWithSpeaker: { paddingRight: SPEAKER_WIDTH },
  speaker: {
    position: 'absolute',
    // Centred on the line of the avatar.
    top: spacing[2] + (AVATAR_SIZE - SPEAKER_HEIGHT) / 2,
    right: REPLY_PADDING,
    minWidth: SPEAKER_WIDTH,
    height: SPEAKER_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
  },
  speakerOn: { backgroundColor: voiceColors.speakingBackground },
  /** The name and the status beside it: the animated or hidden statuses need a view of their
   * own, out of the name's text (#261). */
  nameLine: { flexDirection: 'row', flexShrink: 1, alignItems: 'baseline' },
  name: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** The tool at work, after « Murphy » (mockup B). */
  status: { color: colors.textSecondary, fontFamily: fontFamily.medium },
  /** A status shown beside the name, not nested in it (#261): it takes the look it had when it
   * inherited the name's, a space's width apart. */
  nameLike: { fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  afterName: { marginLeft: spacing[1] },
  /** « · étape 2 »: quieter still. */
  count: { color: colors.textSecondary, fontFamily: fontFamily.regular },
  secondary: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  /** The caret of a reply that keeps coming (#261): a purple block, of the height of a line. */
  caret: {
    width: 9,
    height: 17,
    borderRadius: 2,
    backgroundColor: colors.accent,
    alignSelf: 'flex-start',
    marginLeft: 2,
  },
  retry: {
    alignSelf: 'flex-start',
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginLeft: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
});
