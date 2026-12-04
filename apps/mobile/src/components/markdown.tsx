import { findCitations, isWebSource, looksLikeCitation, type ReplySource } from '@murphy/shared';
import { isValidElement, type ReactNode } from 'react';
import { Pressable, Text, type TextStyle, type ViewStyle } from 'react-native';
import { Renderer, type MarkedStyles } from 'react-native-marked';

import { openableUrl, openLink } from '../format/links';
import { colors, fontFamily, fontSize, radii, spacing } from '../theme';

const LINE_HEIGHT = 24;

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
  /** A long press does what it does on the rest of the reply: release then opens nothing. */
  onLongPress: () => void;
}

/**
 * A citation `[n]` of the text, drawn as a purple badge with its number only: touching it shows
 * source n in the list of the reply.
 */
function CitationNumber({ number, source, onPress, onLongPress }: CitationNumberProps) {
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
  /** Called on a long press on a number, as on the rest of the reply. */
  onLongPress: () => void;
}

/**
 * A link that does not open, as plain text: the style around it (bold, heading) without the
 * colour and the underline of a link.
 */
function plainLinkStyle(linkStyle: TextStyle | undefined): TextStyle {
  return { ...textStyle, ...linkStyle, color: colors.text, textDecorationLine: 'none' };
}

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
 * calls `text` with the raw text of each text token (code, raw HTML and escapes such as `\[3]`
 * are other tokens), and `strong`, `em`, `del` and `heading` with their own text when a single
 * text token makes it. In those texts only, `findCitations` finds the citations, the one reading
 * `renumberCitations` makes of them: a citation whose numbers all have a source becomes a source
 * number, any other stays text. A link never draws one: what it shows is a string, or rendered
 * text whose source numbers make it look like a citation, and so plain text.
 */
class ReplyRenderer extends Renderer {
  private readonly citations: ReplyCitations;

  constructor(citations: ReplyCitations) {
    super({ selectable: false });
    this.citations = citations;
  }

  override text(content: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.text(this.cited(content), style);
  }

  override strong(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.strong(this.cited(children), style);
  }

  override em(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.em(this.cited(children), style);
  }

  override del(children: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.del(this.cited(children), style);
  }

  override heading(content: string | ReactNode[], style?: TextStyle): ReactNode {
    return super.heading(this.cited(content), style);
  }

  override link(children: string | ReactNode[], href: string, linkStyle?: TextStyle): ReactNode {
    const shown = typeof children === 'string' ? children : shownText(children);
    if (looksLikeCitation(shown)) return super.text(shown, plainLinkStyle(linkStyle));
    const url = openableUrl(href);
    if (url === null) return super.text(children, plainLinkStyle(linkStyle));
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

  override image(_uri: string, alt?: string): ReactNode {
    // Not `this.text`: the text of an image never draws a source number.
    return super.text(alt ? `[image : ${alt}]` : '[image]', placeholderStyle);
  }

  override linkImage(href: string, imageUrl: string, alt?: string): ReactNode {
    return this.link([this.image(imageUrl, alt)], href, styles.link);
  }

  /**
   * A text of a text token, its citations drawn as source numbers; rendered nodes as they are.
   * A citation stays text unless each of its numbers has a source.
   */
  private cited(content: string | ReactNode[]): string | ReactNode[] {
    if (typeof content !== 'string') return content;
    const { sources, onCite, onLongPress } = this.citations;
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
            onLongPress={onLongPress}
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
 * sources, `onCite` and `onLongPress` are memoised with it: the renderer draws the numbers with
 * them.
 */
export function replyMarkdown(
  text: string,
  sources: readonly ReplySource[],
  onCite: (number: number) => void,
  onLongPress: () => void,
): { text: string; renderer: Renderer } {
  return { text, renderer: new ReplyRenderer({ sources, onCite, onLongPress }) };
}
