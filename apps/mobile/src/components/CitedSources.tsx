import {
  isWebSource,
  type ConversationSource,
  type ReplySource,
  type Source,
} from '@murphy/shared';
import { memo, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import {
  conversationSourceLabel,
  conversationSourceOrigin,
  conversationSourceTitle,
} from '../format/conversationSources';
import { openWebLink } from '../format/links';
import { siteInitial } from '../format/sites';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, sourceColors, spacing } from '../theme';
import { Chevron } from './Chevron';
import { useFade } from './useFade';
import { useReducedMotion } from './useReducedMotion';

export interface CitedSourcesProps {
  /**
   * The sources the reply cites, numbered 1, 2, 3… as its text shows them: web pages and messages
   * of earlier conversations, in one series.
   */
  sources: readonly ReplySource[];
  /** Whether the list shows under the pill. */
  expanded: boolean;
  /** Called when the pill is touched: shows or hides the list. */
  onToggle: () => void;
  /**
   * The number of the source to show out in the list (a number touched in the text). Its
   * background fades in and out, at once when the system asks for fewer animations.
   */
  highlighted?: number | undefined;
  /** Shown next to the pill, on its line (the button of the steps), even without sources. */
  beside?: ReactNode;
  /** Called when a cited conversation is touched in the list: opens it at the message cited. */
  onOpenConversation?: ((source: ConversationSource) => void) | undefined;
  /**
   * Whether the cited conversations cannot open now: a reply is coming, which opening another
   * conversation would stop. Their rows stay as they are, but are not touchable.
   */
  conversationsDisabled?: boolean | undefined;
  /**
   * The cited conversations the server no longer has (deleted since): their row is grey, says
   * « Discussion supprimée », and is not touchable.
   */
  deletedConversations?: ReadonlySet<string> | undefined;
}

// Sizes of mockup C (step 3), validated by the owner.
/** How many sites the pill shows by their initial. */
const INITIALS_SHOWN = 3;
const PILL_INITIAL_SIZE = 22;
/** How much each initial of the pill covers the one before it. */
const PILL_INITIAL_OVERLAP = 6;
/** The ring that parts the overlapping initials, in the colour of the pill. */
const PILL_INITIAL_RING = 2;
const PILL_INITIAL_TEXT = 10;
const ROW_INITIAL_SIZE = 26;
const ROW_INITIAL_RADIUS = 7;
const ROW_TEXT = 12;
const ROW_TITLE = 14;
const NUMBER_WIDTH = 14;
/** The speech bubble of a cited conversation, in its disc (step 4 mockup, option B). */
const PILL_ICON_SIZE = 11;
const ROW_ICON_SIZE = 13;

/** « 1 source », « 2 sources ». */
function countLabel(count: number): string {
  return `${String(count)} ${count > 1 ? 'sources' : 'source'}`;
}

/** The colour of a source's initial: one per number, so the pill and the list agree. */
function discColor(number: number): string {
  const { discs } = sourceColors;
  return discs[(number - 1) % discs.length] ?? colors.accent;
}

/** How long the highlight of a source takes to show or to fade, in ms (mockup C). */
const HIGHLIGHT_FADE_MS = 250;

/** The speech bubble that stands for a conversation, in place of a site's initial. */
function ConversationIcon({
  size,
  color,
  testID,
}: {
  size: number;
  color: string;
  testID: string;
}) {
  return (
    <Svg testID={testID} width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="M4 5h16v11H9l-5 4z"
        fill="none"
        stroke={color}
        strokeWidth={2.4}
        strokeLinejoin="round"
      />
    </Svg>
  );
}

/** The background behind a row whose number was touched in the text, for the eye only. */
function RowHighlight({
  number,
  selected,
  reduceMotion,
}: {
  number: number;
  selected: boolean;
  reduceMotion: boolean;
}) {
  const opacity = useFade(selected, reduceMotion, HIGHLIGHT_FADE_MS);
  return (
    <Animated.View
      testID={`source-${String(number)}-highlight`}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.highlight, { opacity }]}
    />
  );
}

interface SourceRowProps<T> {
  source: T;
  /** Whether its number was touched in the text: a background shows it out. */
  selected: boolean;
  /** Whether the background changes at once, the system asking for fewer animations. */
  reduceMotion: boolean;
}

/** A source of the list: number, initial, site and title. Touching it opens it. */
function SourceRow({ source, selected, reduceMotion }: SourceRowProps<Source>) {
  return (
    <Pressable
      testID={`source-${String(source.number)}`}
      accessibilityRole="link"
      accessibilityLabel={`Source ${String(source.number)} : ${source.site}, ${source.title}`}
      accessibilityHint="Ouvre la source dans le navigateur"
      accessibilityState={{ selected }}
      style={styles.row}
      onPress={() => {
        openWebLink(source.url);
      }}
    >
      <RowHighlight number={source.number} selected={selected} reduceMotion={reduceMotion} />
      <Text style={styles.number}>{source.number}</Text>
      <View
        testID={`source-${String(source.number)}-initial`}
        style={[styles.rowInitial, { backgroundColor: discColor(source.number) }]}
      >
        <Text style={[styles.initialText, styles.rowInitialText]}>{siteInitial(source.site)}</Text>
      </View>
      <View style={styles.rowText}>
        <Text style={styles.site} numberOfLines={1}>
          {source.site}
        </Text>
        <Text style={styles.title} numberOfLines={1}>
          {source.title}
        </Text>
      </View>
    </Pressable>
  );
}

interface ConversationRowProps extends SourceRowProps<ConversationSource> {
  /** Whether the server no longer has the conversation: grey, and not touchable. */
  deleted: boolean;
  /** Whether it cannot open now (a reply is coming): shown as it is, but not touchable. */
  disabled: boolean;
  onOpen: (source: ConversationSource) => void;
}

/**
 * A cited conversation in the list: number, speech bubble, « Tes discussions · 12 nov. » and its
 * title. Touching it opens the conversation at the message cited, except while a reply is coming
 * (`disabled`). Deleted since, it is grey, says « Discussion supprimée » and does nothing.
 */
function ConversationRow({
  source,
  selected,
  reduceMotion,
  deleted,
  disabled,
  onOpen,
}: ConversationRowProps) {
  const now = new Date();
  const number = String(source.number);
  const content = (
    <>
      <RowHighlight number={source.number} selected={selected} reduceMotion={reduceMotion} />
      <Text style={[styles.number, deleted && styles.gone]}>{source.number}</Text>
      <View
        testID={`source-${number}-initial`}
        style={[
          styles.rowInitial,
          { backgroundColor: deleted ? colors.borderStrong : discColor(source.number) },
        ]}
      >
        <ConversationIcon
          testID={`source-${number}-conversation-icon`}
          size={ROW_ICON_SIZE}
          color={deleted ? colors.textSecondary : sourceColors.letter}
        />
      </View>
      <View style={styles.rowText}>
        <Text style={styles.site} numberOfLines={1}>
          {conversationSourceOrigin(source, now)}
        </Text>
        <Text style={[styles.title, deleted && styles.gone]} numberOfLines={1}>
          {deleted ? 'Discussion supprimée' : conversationSourceTitle(source)}
        </Text>
      </View>
    </>
  );
  const label = conversationSourceLabel(source, now, deleted);
  if (deleted) {
    return (
      <View
        testID={`source-${number}`}
        accessible
        accessibilityLabel={label}
        accessibilityState={{ selected, disabled: true }}
        style={styles.row}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID={`source-${number}`}
      accessibilityRole="link"
      accessibilityLabel={label}
      // While a reply is coming, the link is there but off: the screen reader says so.
      {...(!disabled && { accessibilityHint: 'Ouvre la discussion' })}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      style={styles.row}
      onPress={() => {
        onOpen(source);
      }}
    >
      {content}
    </Pressable>
  );
}

function ignore(): void {
  // No screen to open a cited conversation on: its row does nothing.
}

const NO_DELETED: ReadonlySet<string> = new Set();

/** The list under the pill, the source whose number was touched shown out. */
function SourceList({
  sources,
  highlighted,
  reduceMotion,
  onOpenConversation,
  deletedConversations,
  conversationsDisabled,
}: {
  sources: readonly ReplySource[];
  highlighted: number | undefined;
  reduceMotion: boolean;
  onOpenConversation: (source: ConversationSource) => void;
  deletedConversations: ReadonlySet<string>;
  conversationsDisabled: boolean;
}) {
  return (
    <View testID="sources-list" style={styles.list}>
      {sources.map((item) =>
        isWebSource(item) ? (
          <SourceRow
            key={item.number}
            source={item}
            selected={item.number === highlighted}
            reduceMotion={reduceMotion}
          />
        ) : (
          <ConversationRow
            key={item.number}
            source={item}
            selected={item.number === highlighted}
            reduceMotion={reduceMotion}
            deleted={deletedConversations.has(item.conversationId)}
            disabled={conversationsDisabled}
            onOpen={onOpenConversation}
          />
        ),
      )}
    </View>
  );
}

/** The pill: the initials of the first sites (a bubble for a conversation) and « N sources ». */
function SourcesPill({
  sources,
  expanded,
  onToggle,
}: Pick<CitedSourcesProps, 'sources' | 'expanded' | 'onToggle'>) {
  const label = countLabel(sources.length);
  return (
    <Pressable
      testID="sources-pill"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={expanded ? 'Masque la liste des sources' : 'Affiche la liste des sources'}
      accessibilityState={{ expanded }}
      style={styles.pill}
      onPress={onToggle}
    >
      {/* The pill already says how many: the initials and the chevron are for the eye only. */}
      <View
        style={styles.initials}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {sources.slice(0, INITIALS_SHOWN).map((item, index) => (
          <View
            key={item.number}
            testID="source-initial-circle"
            style={[
              styles.pillInitial,
              index > 0 && styles.overlap,
              { backgroundColor: discColor(item.number) },
            ]}
          >
            {isWebSource(item) ? (
              <Text testID="source-initial" style={[styles.initialText, styles.pillInitialText]}>
                {siteInitial(item.site)}
              </Text>
            ) : (
              <ConversationIcon
                testID="source-initial-conversation"
                size={PILL_ICON_SIZE}
                color={sourceColors.letter}
              />
            )}
          </View>
        ))}
      </View>
      <Text style={styles.pillText}>{label}</Text>
      <Chevron testID="sources-chevron" expanded={expanded} />
    </Pressable>
  );
}

/**
 * Under a reply of Murphy that cites sources: a pill with the initials of the first sites and
 * « N sources », which shows or hides the list (number, initial, site, title), and `beside` next
 * to it. Nothing without sources but `beside`. The server writes a site whose name mixes scripts
 * in punycode: it is shown as it comes. A cited conversation shows a speech bubble in place of an
 * initial, « Tes discussions · 12 nov. » and its title, and opens through `onOpenConversation`.
 */
export const CitedSources = memo(function CitedSources({
  sources,
  expanded,
  onToggle,
  highlighted,
  beside,
  onOpenConversation = ignore,
  deletedConversations = NO_DELETED,
  conversationsDisabled = false,
}: CitedSourcesProps) {
  // Read while the list is folded: the first highlight after a number unfolds it knows already.
  const reduceMotion = useReducedMotion();
  if (sources.length === 0 && beside === undefined) return null;
  return (
    <View style={styles.container}>
      {/* On a line, even alone: `beside` keeps its own width. */}
      <View testID="sources-row" style={styles.pillRow}>
        {sources.length > 0 && (
          <SourcesPill sources={sources} expanded={expanded} onToggle={onToggle} />
        )}
        {beside}
      </View>
      {expanded && sources.length > 0 && (
        <SourceList
          sources={sources}
          highlighted={highlighted}
          reduceMotion={reduceMotion}
          onOpenConversation={onOpenConversation}
          deletedConversations={deletedConversations}
          conversationsDisabled={conversationsDisabled}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { paddingHorizontal: spacing[4], paddingBottom: spacing[2] },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    minHeight: MIN_TOUCH,
    paddingLeft: spacing[1] + PILL_INITIAL_RING,
    paddingRight: spacing[3],
    borderRadius: MIN_TOUCH / 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  initials: { flexDirection: 'row' },
  pillInitial: {
    width: PILL_INITIAL_SIZE,
    height: PILL_INITIAL_SIZE,
    borderRadius: PILL_INITIAL_SIZE / 2,
    borderWidth: PILL_INITIAL_RING,
    borderColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlap: { marginLeft: -PILL_INITIAL_OVERLAP },
  initialText: { color: sourceColors.letter, fontFamily: fontFamily.extraBold },
  pillInitialText: { fontSize: PILL_INITIAL_TEXT },
  pillText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  list: {
    marginTop: spacing[2],
    paddingTop: spacing[2],
    gap: 2,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2] + 2,
    minHeight: MIN_TOUCH,
    paddingVertical: spacing[1] + 2,
    paddingHorizontal: spacing[2],
    borderRadius: radii.control,
  },
  /** Behind the row, with its shape: the background of a source shown out. */
  highlight: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    borderRadius: radii.control,
    backgroundColor: colors.accentDim,
  },
  number: {
    width: NUMBER_WIDTH,
    color: colors.accent,
    fontFamily: fontFamily.bold,
    fontSize: ROW_TEXT,
    textAlign: 'center',
  },
  rowInitial: {
    width: ROW_INITIAL_SIZE,
    height: ROW_INITIAL_SIZE,
    borderRadius: ROW_INITIAL_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowInitialText: { fontSize: ROW_TEXT },
  rowText: { flex: 1 },
  site: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: ROW_TEXT },
  title: { color: colors.text, fontFamily: fontFamily.regular, fontSize: ROW_TITLE },
  /** A cited conversation deleted since: its number and its line are grey. */
  gone: { color: colors.textSecondary },
});
