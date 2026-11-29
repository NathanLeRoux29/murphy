import type { ReactNode } from 'react';
import { Linking, Text, type TextStyle } from 'react-native';
import { Renderer, type MarkedStyles } from 'react-native-marked';

import { openableUrl } from '../format/links';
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

function openLink(url: string): void {
  // Nothing to report if no app opens it: the link simply does nothing.
  Linking.openURL(url).catch(() => undefined);
}

/**
 * The renderer of Murphy's replies. A reply is written by a model, so:
 * - only web and e-mail links open (`openableUrl`); any other link stays plain text;
 * - images are never downloaded: their alternative text is shown instead.
 * Texts are not selectable, so that a long press copies the whole message.
 */
class ReplyRenderer extends Renderer {
  constructor() {
    super({ selectable: false });
  }

  override link(children: string | ReactNode[], href: string, linkStyle?: TextStyle): ReactNode {
    const url = openableUrl(href);
    if (url === null) return this.text(children, textStyle);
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
    return this.text(alt ? `[image : ${alt}]` : '[image]', placeholderStyle);
  }

  override linkImage(href: string, imageUrl: string, alt?: string): ReactNode {
    return this.link([this.image(imageUrl, alt)], href, styles.link);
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
 * Compiler cannot keep the renderer across texts (it would, for a renderer made apart).
 */
export function replyMarkdown(text: string): { text: string; renderer: Renderer } {
  return { text, renderer: new ReplyRenderer() };
}
