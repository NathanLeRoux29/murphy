import { findCitations, isWebSource, looksLikeCitation, type ReplySource } from '@murphy/shared';
import { cloneElement, createContext, isValidElement, type ReactNode, use } from 'react';
import {
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { Renderer, type MarkedStyles } from 'react-native-marked';

import { openableUrl, openLink } from '../format/links';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

const LINE_HEIGHT = 24;

/** The margin on each side of a reply, in px: its text takes the width of the screen less two. */
export const REPLY_PADDING = spacing[4];

/** The narrowest column of a table, in px: a wider table scrolls instead. */
export const MIN_COLUMN_WIDTH = 96;

/**
 * The width of each column of a table of `columns` columns, in a reply `replyWidth` px wide: they
 * share the reply when each gets at least `MIN_COLUMN_WIDTH`; otherwise each gets that much and
 * the table scrolls sideways.
 */
function columnWidth(columns: number, replyWidth: number): number {
  return Math.max(MIN_COLUMN_WIDTH, Math.floor(replyWidth / Math.max(1, columns)));
}

const textStyle: TextStyle = {
  color: colors.text,
  fontFamily: fontFamily.regular,
  fontSize: fontSize.body,
  lineHeight: LINE_HEIGHT,
};

/** A secondary text, for what stands in place of an image. */
const placeholderStyle: TextStyle = { ...textStyle, color: colors.textSecondary };

function heading(size: number): TextStyle {
  return {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    // The weight is in the font's name: Android would embolden it again.
    fontWeight: 'normal',
    fontSize: size,
    lineHeight: size + spacing[2],
    borderBottomWidth: 0,
    paddingBottom: 0,
  };
}

/** The Markdown styles of Murphy's replies, made of the theme's tokens. */
const styles: MarkedStyles = {
  text: textStyle,
  paragraph: { paddingVertical: spacing[1] },
  strong: { fontFamily: fontFamily.bold, fontWeight: 'normal' },
  em: { fontStyle: 'italic' },
  strikethrough: { color: colors.textSecondary },
  link: { color: colors.accent, fontStyle: 'normal', textDecorationLine: 'underline' },
  codespan: {
    fontFamily: fontFamily.mono,
    fontStyle: 'normal',
    fontWeight: 'normal',
    backgroundColor: colors.surface,
  },
  code: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.control,
    padding: spacing[3],
    marginVertical: spacing[1],
  },
  codeText: {
    color: colors.text,
    fontFamily: fontFamily.mono,
    fontStyle: 'normal',
    fontWeight: 'normal',
    fontSize: fontSize.caption,
    lineHeight: fontSize.caption + spacing[2],
  },
  h1: heading(fontSize.title),
  h2: heading(fontSize.title - 2),
  h3: heading(fontSize.body + 2),
  h4: heading(fontSize.body),
  h5: heading(fontSize.body),
  h6: heading(fontSize.caption),
  blockquote: { borderLeftColor: colors.borderStrong, opacity: 1 },
  li: textStyle,
  hr: { borderBottomColor: colors.borderStrong },
  table: { borderColor: colors.borderStrong },
};

/** The bullet of an unordered list, drawn (issue #273): no « • » in text, set on the first line. */
const BULLET_SIZE = 4;

/** The styles of the drawn bullet, next to the styles of the Markdown. */
const dotStyles = StyleSheet.create({
  line: { flexDirection: 'row' },
  item: { flex: 1, flexShrink: 1 },
  bulletBox: { alignItems: 'flex-end' },
  bullet: {
    width: BULLET_SIZE,
    height: BULLET_SIZE,
    borderRadius: BULLET_SIZE / 2,
    backgroundColor: colors.textSecondary,
    // À droite de la boîte, la puce ne touche pas la première lettre du texte.
    marginRight: spacing[1],
  },
});

/** The space above and below a table, as around a block of code. */
const tableScrollerStyle: ViewStyle = { marginVertical: spacing[1] };

/** The height of a source number's badge, in px. */
const BADGE_HEIGHT = 18;
/** The space between two badges side by side (`[1][2]`), in px. */
const BADGE_GAP = 2;

/**
 * A source number in the text, as in the validated mockup: a small badge of the dimmed accent,
 * slightly raised, in a view laid inline in the paragraph.
 */
const badgeStyle: ViewStyle = {
  minWidth: BADGE_HEIGHT,
  height: BADGE_HEIGHT,
  paddingHorizontal: spacing[1],
  marginLeft: BADGE_GAP,
  borderRadius: 5,
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: colors.accentDim,
  transform: [{ translateY: -2 }],
};

const badgeTextStyle: TextStyle = {
  color: colors.accent,
  fontFamily: fontFamily.bold,
  // The weight is in the font's name: Android would embolden it again.
  fontWeight: 'normal',
  fontStyle: 'normal',
  fontSize: 11,
  lineHeight: 14,
};

/**
 * The badge stays small in the line; its touch area grows up to the lines above and below, never
 * into them (a badge right under it would take its touches), and by half the gap on each side,
 * so that two badges side by side never take each other's touches either.
 */
const BADGE_HIT_SLOP = {
  top: (LINE_HEIGHT - BADGE_HEIGHT) / 2,
  bottom: (LINE_HEIGHT - BADGE_HEIGHT) / 2,
  left: BADGE_GAP / 2,
  right: BADGE_GAP / 2,
};

/** Who a source number names for screen readers: its site, or « tes discussions ». */
function citedName(source: ReplySource): string {
  return isWebSource(source) ? source.site : 'tes discussions';
}

interface CitationNumberProps {
  number: number;
  source: ReplySource;
  onPress: (number: number) => void;
}

/**
 * What a long press on a source number does: what it does on the rest of the reply. Given by the
 * cell rather than by the renderer, so that the elements of the blocks already finished stay the
 * same while the text grows (#525).
 */
export const ReplyLongPress = createContext<() => void>(() => undefined);

/**
 * A citation `[n]` of the text, drawn as a purple badge with its number only: touching it shows
 * source n in the list of the reply.
 */
function CitationNumber({ number, source, onPress }: CitationNumberProps) {
  // Release then opens nothing.
  const onLongPress = use(ReplyLongPress);
  return (
    <Pressable
      testID={`citation-${String(number)}`}
      accessibilityRole="button"
      accessibilityLabel={`Source ${String(number)} : ${citedName(source)}`}
      accessibilityHint="Affiche la source dans la liste des sources"
      hitSlop={BADGE_HIT_SLOP}
      onPress={() => {
        onPress(number);
      }}
      onLongPress={onLongPress}
      style={badgeStyle}
    >
      <Text selectable={false} style={badgeTextStyle}>
        {number}
      </Text>
    </Pressable>
  );
}

/**
 * The text rendered nodes show, a source number as its citation `[n]`: what a link shows, to
 * tell whether it looks like a citation.
 */
function shownText(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(shownText).join('');
  if (isValidElement<CitationNumberProps>(node) && node.type === CitationNumber) {
    return `[${String(node.props.number)}]`;
  }
  if (isValidElement<{ children?: ReactNode }>(node)) return shownText(node.props.children);
  return '';
}

/** What a reply's renderer draws its source numbers with. */
interface ReplyCitations {
  /** The sources the text cites, numbered 1, 2, 3… as its citations number them. */
  sources: readonly ReplySource[];
  /** Called with the number of the source whose number is touched. */
  onCite: (number: number) => void;
}

/**
 * What a link shown as plain text takes from the text around it. The renderer gives a link the
 * style around it (bold, heading) with the colour and the slant of a link instead of its own.
 */
type Surroundings = Pick<TextStyle, 'color' | 'fontStyle' | 'textDecorationLine'>;

/** The look of the text whose style is `style`: a paragraph's when there is none. */
function surroundingsOf(style: TextStyle | undefined): Surroundings {
  return {
    color: style?.color ?? colors.text,
    fontStyle: style?.fontStyle ?? 'normal',
    textDecorationLine: style?.textDecorationLine ?? 'none',
  };
}

/**
 * The texts of `node` and those inside them with the look of the text around them: the parts of
 * a link (`[la **recette**](…)`) were drawn with the colour and the underline of a link.
 */
function restyled(node: ReactNode, look: Surroundings): ReactNode {
  if (Array.isArray(node)) return node.map((child: ReactNode) => restyled(child, look));
  if (!isValidElement<{ style?: StyleProp<TextStyle>; children?: ReactNode }>(node)) return node;
  if (node.type !== Text) return node;
  return cloneElement(node, {
    style: { ...StyleSheet.flatten(node.props.style), ...look },
    children: restyled(node.props.children, look),
  });
}

/**
 * The items of an unordered list, each with its drawn bullet (issue #273) instead of the « • »
 * the library puts in text. The bullet sits in a box as wide as the library's marker of a
 * numbered list (three codepoints at 0.6 em: « 1. »), so both kinds of lists line their text up;
 * the dot is centred on the first line, from the line height of the item's text. A nested list
 * lives inside its item, its own box adds to the indentation. The drawn box carries the same
 * testIDs as the library's lines, for the tests.
 */
function DotList({
  li,
  listStyle,
  textStyle,
}: {
  li: ReactNode[];
  listStyle?: ViewStyle | undefined;
  textStyle?: TextStyle | undefined;
}) {
  const size = textStyle?.fontSize ?? fontSize.body;
  const lineHeight = textStyle?.lineHeight ?? size + spacing[2];
  return (
    <View style={listStyle}>
      {li.map((node, index) => (
        <View key={index} style={dotStyles.line} testID="marked-list-item">
          <View
            testID="marker-box"
            style={[
              dotStyles.bulletBox,
              { width: 3 * size * 0.6, marginTop: (lineHeight - BULLET_SIZE) / 2 },
            ]}
          >
            <View style={dotStyles.bullet} />
          </View>
          <View style={dotStyles.item}>{node}</View>
        </View>
      ))}
    </View>
  );
}

/** The prefix of the keys of react-native-marked's elements (`Renderer.getKey`). */
const KEY_PREFIX = 'react-native-marked-ele';

/**
 * The renderer of Murphy's replies. A reply is written by a model, so:
 * - only web and e-mail links open (`openableUrl`); any other link stays plain text; a link to
 *   the phone or the home network asks first (`openLink`);
 * - a link whose text looks like a citation (`looksLikeCitation`: `[1]`, `1`, `**1**`…) is
 *   plain text, without its address nor the accent colour: only a source number opens a source;
 * - images are never downloaded: their alternative text is shown instead.
 * Texts are not selectable, so that a long press copies the whole message.
 *
 * Source numbers are drawn from the Markdown tokens, never from the raw reply: react-native-marked
 * calls `text` with the decoded text of each text token, its character references decoded
 * (`&lsqb;1&rsqb;` arrives as `[1]`; code, raw HTML and escapes such as `\[3]` are other tokens),
 * and `strong`, `em`, `del` and `heading` with their own decoded text when a single text token
 * makes it. In those texts only, `findCitations` finds the citations, the one reading
 * `renumberCitations` makes of them, since it decodes the text the same way: a citation whose
 * numbers all have a source becomes a source number, any other stays text. A link never draws
 * one: what it shows is a string, or rendered text whose source numbers make it look like a
 * citation, and so plain text.
 */
class ReplyRenderer extends Renderer {
  private readonly citations: ReplyCitations;

  /** The links drawn as plain text, which take the look of the bold, italic… around them. */
  private readonly plainLinks = new WeakSet<object>();

  /** How many keys this renderer gave; the first one is `firstKey()`'s, read at the first. */
  private keys: number | undefined;

  private readonly firstKey: () => number;

  constructor(citations: ReplyCitations, firstKey: () => number = () => 0) {
    super({ selectable: false });
    this.citations = citations;
    this.firstKey = firstKey;
  }

  /**
   * The keys of the library (`react-native-marked-ele`, then `-1`, `-2`…), counted here: the
   * renderer of the last block of a reply coming in goes on from those of the blocks before it
   * (#525), so that each element keeps its key once the whole reply is read again in one go.
   */
  override getKey(): string {
    const index = this.keys ?? this.firstKey();
    this.keys = index + 1;
    return index === 0 ? KEY_PREFIX : `${KEY_PREFIX}-${String(index)}`;
  }

  /** The key the next element would take: where a renderer that goes on from this one starts. */
  nextKey(): number {
    return this.keys ?? this.firstKey();
  }

  /**
   * An unordered list draws its bullet (issue #273): a small disc, for the eye only, instead of
   * the « • » the library puts in text. An ordered list keeps the library's numbers.
   */
  override list(
    ordered: boolean,
    li: ReactNode[],
    listStyle?: ViewStyle,
    textStyle?: TextStyle,
    startIndex?: number,
  ): ReactNode {
    if (!ordered) {
      return <DotList key={this.getKey()} li={li} listStyle={listStyle} textStyle={textStyle} />;
    }
    return super.list(ordered, li, listStyle, textStyle, startIndex);
  }

  override text(content: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.text(this.cited(content), style);
  }

  override strong(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.strong(this.surrounded(this.cited(children), style), style);
  }

  override em(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.em(this.surrounded(this.cited(children), style), style);
  }

  override del(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.del(this.surrounded(this.cited(children), style), style);
  }

  override heading(content: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.heading(this.surrounded(this.cited(content), style), style);
  }

  override link(children: string | ReactNode[], href: string, linkStyle?: TextStyle): ReactNode {
    const shown = typeof children === 'string' ? children : shownText(children);
    if (looksLikeCitation(shown)) return this.plainLink(shown, linkStyle);
    const url = openableUrl(href);
    if (url === null) return this.plainLink(children, linkStyle);
    return (
      <Text
        key={this.getKey()}
        selectable={false}
        accessibilityRole="link"
        accessibilityHint="Ouvre le lien dans le navigateur"
        onPress={() => {
          openLink(url);
        }}
        style={linkStyle}
      >
        {children}
      </Text>
    );
  }

  /**
   * A table whose columns share the width of the reply (the library gives each 43 % of the
   * screen, cutting off the third: #206); a wider one scrolls sideways, its scroll bar shown
   * at rest. A cell sits at the top of its line, next to a taller one.
   */
  override table(
    header: ReactNode[][],
    rows: ReactNode[][][],
    tableStyle?: ViewStyle,
    rowStyle?: ViewStyle,
    cellStyle?: ViewStyle,
  ): ReactNode {
    const { borderColor, borderWidth } = tableStyle ?? {};
    // The table draws its left side: the columns share what remains of the reply.
    const width = columnWidth(
      header.length,
      Dimensions.get('window').width - 2 * REPLY_PADDING - (borderWidth ?? 0),
    );
    const line = (cells: ReactNode[][], key: string) => (
      <View key={key} style={rowStyle}>
        {cells.map((cell, index) => (
          <View
            key={String(index)}
            testID="reply-table-cell"
            // Each cell draws its right and bottom sides, the table its top and left: one line
            // between two cells.
            style={[
              cellStyle,
              { width, borderColor, borderRightWidth: borderWidth, borderBottomWidth: borderWidth },
            ]}
          >
            {cell}
          </View>
        ))}
      </View>
    );
    return (
      <ScrollView
        key={this.getKey()}
        testID="reply-table"
        horizontal
        // Android shows the scroll bar at rest only with it: a sign that the table goes on.
        persistentScrollbar
        style={tableScrollerStyle}
      >
        <View style={{ borderColor, borderTopWidth: borderWidth, borderLeftWidth: borderWidth }}>
          {line(header, 'header')}
          {rows.map((row, index) => line(row, String(index)))}
        </View>
      </ScrollView>
    );
  }

  override image(_uri: string, alt?: string): ReactNode {
    // Not `this.text`: the text of an image never draws a source number.
    return super.text(alt ? `[image : ${alt}]` : '[image]', placeholderStyle);
  }

  override linkImage(href: string, imageUrl: string, alt?: string): ReactNode {
    return this.link([this.image(imageUrl, alt)], href, styles.link);
  }

  /**
   * A link that does not open, as plain text, with the look of a paragraph: the bold, italic,
   * strikethrough or heading around it gives it its own (`surrounded`).
   */
  private plainLink(children: string | ReactNode[], linkStyle: TextStyle | undefined): ReactNode {
    const node = restyled(
      super.text(children, { ...textStyle, ...linkStyle }),
      surroundingsOf(undefined),
    );
    if (isValidElement(node)) this.plainLinks.add(node);
    return node;
  }

  /** Rendered nodes, the links among them drawn as plain text with the look of `style`. */
  private surrounded(content: string | ReactNode[], style: TextStyle | undefined) {
    if (typeof content === 'string') return content;
    return content.map((node) =>
      isValidElement(node) && this.plainLinks.has(node)
        ? restyled(node, surroundingsOf(style))
        : node,
    );
  }

  /**
   * A text of a text token, its citations drawn as source numbers; rendered nodes as they are.
   * A citation stays text unless each of its numbers has a source.
   */
  private cited(content: string | ReactNode[]): string | ReactNode[] {
    if (typeof content !== 'string') return content;
    const { sources, onCite } = this.citations;
    const nodes: ReactNode[] = [];
    let shownUpTo = 0;
    for (const mark of findCitations(content)) {
      const cited = mark.numbers.map((number) => sources.find((item) => item.number === number));
      if (!cited.every((item) => item !== undefined)) continue;
      nodes.push(content.slice(shownUpTo, mark.start));
      for (const item of cited) {
        nodes.push(
          <CitationNumber
            key={this.getKey()}
            number={item.number}
            source={item}
            onPress={onCite}
          />,
        );
      }
      shownUpTo = mark.end;
    }
    if (nodes.length === 0) return content;
    nodes.push(content.slice(shownUpTo));
    return nodes.filter((node) => node !== '');
  }
}

/** Colours of the parts the styles above leave to the library (borders, code background). */
export const markdownTheme = {
  colors: {
    text: colors.text,
    link: colors.accent,
    code: colors.surface,
    border: colors.borderStrong,
  },
};

export { styles as markdownStyles };

/**
 * A text with its own renderer, for `useMarkdown`. A new renderer for each text restarts its key
 * counter, so the keys stay the same from one delta to the next and React updates the text in
 * place instead of mounting it again.
 *
 * Both are made in this one call, which takes the text: memoised on the text, the React
 * Compiler cannot keep the renderer across texts (it would, for a renderer made apart). The
 * sources and `onCite` are memoised with it: the renderer draws the numbers with them.
 */
export function replyMarkdown(
  text: string,
  sources: readonly ReplySource[],
  onCite: (number: number) => void,
  /**
   * The renderer of the text just before, rendered first, when this text follows it in the same
   * cell: the keys go on from its own (#525).
   */
  after?: ReplyRenderer,
): { text: string; renderer: ReplyRenderer } {
  return {
    text,
    renderer: new ReplyRenderer(
      { sources, onCite },
      after === undefined ? undefined : () => after.nextKey(),
    ),
  };
}

export type { ReplyRenderer };
