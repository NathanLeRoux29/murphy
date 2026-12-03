import type { Source } from '@murphy/shared';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from 'react-native';
import { useMarkdown } from 'react-native-marked';

import { currentStep, pickAccessory, toolKindOf } from '../format/activity';
import type { ActivityStep, ChatMessageStatus } from '../state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';
import { CitedSources } from './CitedSources';
import { markdownStyles, markdownTheme, replyMarkdown } from './markdown';
import { Murphy, MURPHY_LABELS, type MurphyMood } from './Murphy';
import { StepList, StepsButton } from './ToolSteps';

export interface AssistantMessageProps {
  /** The text, its citations numbered as `sources` numbers them. */
  content: string;
  status: ChatMessageStatus;
  /** The sources the text cites, numbered 1, 2, 3…: the pill under the reply shows them. */
  sources?: readonly Source[] | undefined;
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
  /** The random source of the accessory of the mascot, `Math.random` by default (tests). */
  random?: (() => number) | undefined;
}

/** What a reply that did not end well says after its text, or instead of it. */
function noteOf(content: string, status: ChatMessageStatus): string | null {
  if (status === 'error' && content === '') return "Murphy n'a pas pu répondre.";
  // An error after some text (`internal`) cut the reply too.
  if (status === 'error' || status === 'interrupted') return 'Réponse interrompue.';
  return null;
}

const AVATAR_SIZE = 24;

/** Whether Murphy is waiting for the first text: of a reply, or of a retry (old text shown). */
function isWaiting(content: string, status: ChatMessageStatus): boolean {
  return status === 'retrying' || (status === 'streaming' && content === '');
}

/** Whether the reply is coming: a send or a retry. Only then can a tool be at work. */
function isLive(status: ChatMessageStatus): boolean {
  return status === 'streaming' || status === 'retrying';
}

/**
 * Murphy works while a tool runs, thinks until the first text of the reply (and between two
 * tools), then is happy; a reply in error (the model failed or timed out) makes him `oups`.
 */
function moodOf(content: string, status: ChatMessageStatus, working: boolean): MurphyMood {
  if (status === 'error') return 'oups';
  if (working) return 'travaille';
  return isWaiting(content, status) ? 'reflechit' : 'content';
}

const NO_SOURCES: readonly Source[] = [];
const NO_STEPS: readonly ActivityStep[] = [];

/** Said politely, after what is being said: an announcement never cuts another one. */
function announce(text: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
}

/**
 * While the reply is coming, says the start of each tool and each failure, once: the cell itself
 * says the tool at work only when a screen reader reaches it. What the cell shows when it mounts
 * (a cell recycled, a reply read again) is not said.
 */
function useStepAnnouncements(
  steps: readonly ActivityStep[],
  live: boolean,
  current: ReturnType<typeof currentStep>,
): void {
  /** The number of the step whose start was said last, `null` once no step runs. */
  const started = useRef<number | null>(null);
  /**
   * The failed steps already said, or shown at the first effect. The store keeps the object of a
   * step that did not change: a failure is said once, and a retry's own failures are new.
   */
  const failures = useRef<WeakSet<ActivityStep> | null>(null);
  const number = current?.number;
  const label = current?.step.label;
  useEffect(() => {
    const failed = steps.filter((step) => step.state === 'failed');
    if (failures.current === null) {
      failures.current = new WeakSet(failed);
      started.current = number ?? null;
      return;
    }
    if (!live) return;
    if (number !== undefined && label !== undefined && started.current !== number) {
      announce(`Murphy ${label}`);
    }
    started.current = number ?? null;
    for (const step of failed) {
      if (failures.current.has(step)) continue;
      failures.current.add(step);
      announce(`Murphy ${step.label}`);
    }
  }, [steps, live, number, label]);
}

function ignore(): void {
  // No list to show or hide: the pill and the numbers do nothing.
}

/** The accessibility action that shows source n: the name it goes by, and what it says. */
function sourceAction({ number }: Source): AccessibilityActionInfo {
  return { name: `source-${String(number)}`, label: `Afficher la source ${String(number)}` };
}

/** The number of the source an action shows, if it is one of them. */
function actionSource(actionName: string): number | undefined {
  const match = /^source-(\d+)$/.exec(actionName);
  return match === null ? undefined : Number(match[1]);
}

/**
 * A reply of Murphy: no bubble, the name above, next to the mascot in its mood. The text is
 * Markdown, rendered in the cell itself (`useMarkdown`), each citation as a purple source number.
 * Under it, the pill of the sources it cites, which shows or hides their list: touching a number
 * shows the list and highlights its source. While a tool works, the name reads « Murphy cherche
 * « … » sur internet… · étape 2 » (mockup B of #103); once none runs and the text has come,
 * « N étapes » next to the pill shows or hides what Murphy did.
 */
export const AssistantMessage = memo(function AssistantMessage({
  content,
  status,
  sources = NO_SOURCES,
  sourcesExpanded = false,
  onToggleSources = ignore,
  highlightedSource,
  onShowSource = ignore,
  onCopy,
  onRetry,
  activity = NO_STEPS,
  stepsExpanded = false,
  onToggleSteps = ignore,
  random = Math.random,
}: AssistantMessageProps) {
  // Drawn once per cell: the accessory of the mascot varies from a reply to the next, not at each
  // render.
  const [draw] = useState(random);
  const live = isLive(status);
  const current = live ? currentStep(activity) : undefined;
  useStepAnnouncements(activity, live, current);
  const copy = useCallback(() => {
    if (content !== '') onCopy(content);
  }, [content, onCopy]);
  // One renderer per text: see `replyMarkdown`.
  const markdown = useMemo(
    () => replyMarkdown(content, sources, onShowSource, copy),
    [content, sources, onShowSource, copy],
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
  const elements = useMarkdown(markdown.text, {
    renderer: markdown.renderer,
    styles: markdownStyles,
    theme: markdownTheme,
    colorScheme: 'dark',
  });
  const note = noteOf(content, status);
  const mood = moodOf(content, status, current !== undefined);
  const waiting = isWaiting(content, status);
  const accessory =
    current === undefined
      ? undefined
      : pickAccessory(toolKindOf(current.step), draw, current.number);
  // While there is no new text to read: the tool at work, or the mood while Murphy thinks. Once
  // the text has come, the cell reads what it holds: the header, tool at work included, then the
  // text, which a label would hide.
  const cellLabel = !waiting
    ? undefined
    : current !== undefined
      ? `Murphy ${current.step.label}`
      : MURPHY_LABELS.reflechit;
  // « N étapes » once no tool runs any more and the text has come (or the reply ended).
  const busy = live && activity.some((step) => step.state === 'running');
  const showSteps = activity.length > 0 && !busy && !waiting;

  return (
    <>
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
        <View style={styles.header}>
          <Murphy mood={mood} accessory={accessory} size={AVATAR_SIZE} accessible={false} />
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
          </Text>
        </View>
        {content !== '' && elements}
        {waiting && current === undefined && (
          // The cell already says that Murphy thinks: the dots are for the eye only.
          <Text
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.secondary}
          >
            …
          </Text>
        )}
        {note !== null && <Text style={styles.secondary}>{note}</Text>}
      </Pressable>
      {/* Outside the cell, like « Réessayer »: a screen reader reaches the pill and each source. */}
      <CitedSources
        sources={sources}
        expanded={sourcesExpanded}
        highlighted={highlightedSource}
        onToggle={onToggleSources}
        beside={
          showSteps ? (
            <StepsButton steps={activity} expanded={stepsExpanded} onToggle={onToggleSteps} />
          ) : undefined
        }
      />
      {showSteps && stepsExpanded && <StepList steps={activity} />}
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
  message: { paddingHorizontal: spacing[4], paddingVertical: spacing[2] },
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginBottom: spacing[1] },
  name: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** The tool at work, after « Murphy » (mockup B). */
  status: { color: colors.textSecondary, fontFamily: fontFamily.medium },
  /** « · étape 2 »: quieter still. */
  count: { color: colors.textSecondary, fontFamily: fontFamily.regular },
  secondary: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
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
