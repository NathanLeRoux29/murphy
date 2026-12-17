import { decode } from 'html-entities';
import { Marked, type MarkedToken, type Token, type Tokens } from 'marked';
import { describe, expect, it } from 'vitest';

import { findCitations, looksLikeCitation, renumberCitations, type CitedText } from './citations';
import type { ConversationSource, ReplySource, Source } from './streamEvents';

/** The app's renderer cuts the text with these options. */
const renderer = new Marked({ gfm: true });

/** The tokens inside a token, whatever holds them. */
function childrenOf(token: MarkedToken): Token[] {
  if (token.type === 'list') return token.items;
  if (token.type === 'table') {
    return [...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens);
  }
  return 'tokens' in token ? (token.tokens ?? []) : [];
}

/**
 * What the app's renderer (react-native-marked 8.4) shows of a text token: its raw text, the
 * character references decoded (`&lsqb;1&rsqb;` shows as `[1]`).
 */
function appText(token: Tokens.Text): string {
  return token.escaped === true
    ? token.raw
    : decode(token.raw, { level: 'html5', scope: 'strict' });
}

/**
 * The numbers a renderer working on marked's tokens shows as citations, without repeats, in
 * order: those `findCitations` reads in a text token, outside links, images, code and HTML. A
 * link whose text holds one counts too: none should be left.
 */
function renderedCitations(text: string): number[] {
  const found: number[] = [];
  const visit = (tokens: Token[]): void => {
    for (const generic of tokens) {
      const token = generic as MarkedToken;
      if (token.type === 'text' && token.tokens === undefined) {
        for (const { numbers } of findCitations(appText(token))) found.push(...numbers);
      } else if (token.type === 'link') {
        if (token.raw.startsWith('[')) {
          for (const { numbers } of findCitations(shownText(token.tokens))) found.push(...numbers);
        }
      } else if (token.type !== 'image') {
        visit(childrenOf(token));
      }
    }
  };
  visit(renderer.lexer(text));
  return [...new Set(found)];
}

/**
 * What a link or an image shows: emphasis, code and escapes flattened, raw HTML as written (the
 * app's renderer shows it as text).
 */
function shownText(tokens: Token[]): string {
  return tokens
    .map((generic) => {
      const token = generic as MarkedToken;
      const children = childrenOf(token);
      if (children.length > 0) return shownText(children);
      if (token.type === 'text') return appText(token);
      return 'text' in token ? token.text : '';
    })
    .join('');
}

/**
 * A label the owner would take for a citation: for a link, what `looksLikeCitation` says; for an
 * image, whose text the app shows in brackets, only a bracket before a digit.
 */
function readsAsCitation(label: string, link: boolean): boolean {
  const plain = label.normalize('NFKC').replace(/[\p{M}\p{Cf}]/gu, '');
  return link ? looksLikeCitation(label) : /\[\s*\p{N}/u.test(plain);
}

/**
 * What the renderer would show to mislead, written independently of the code under test: a
 * reference definition, a link or an image that reads as a citation (behind it, an address the
 * model chose), or a citation of a number past the `kept` sources, as written or once its
 * entities are decoded.
 */
function misleading(text: string, kept: number): string[] {
  const found: string[] = [];
  const tokens = renderer.lexer(text);
  if (Object.keys(tokens.links).length > 0) found.push('a reference definition');
  const visit = (list: Token[]): void => {
    for (const generic of list) {
      const token = generic as MarkedToken;
      if (token.type === 'def') {
        found.push(`a definition: ${token.raw}`);
      } else if ((token.type === 'link' && token.raw.startsWith('[')) || token.type === 'image') {
        if (readsAsCitation(shownText(token.tokens), token.type === 'link')) {
          found.push(`a ${token.type}: ${token.raw}`);
        }
      } else if (token.type === 'text' && token.tokens === undefined) {
        const cited = [token.raw, token.text, appText(token)].flatMap((shown) =>
          findCitations(shown),
        );
        for (const { numbers } of cited) {
          for (const number of numbers.filter((n) => n < 1 || n > kept)) {
            found.push(`an invented citation: ${String(number)}`);
          }
        }
      } else if (token.type !== 'link') {
        visit(childrenOf(token));
      }
    }
  };
  visit(tokens);
  return found;
}

/**
 * Renumbers `text`, then checks what the renderer makes of the result: nothing misleading, the
 * kept sources cited and only them, and the same result when applied again.
 */
function renumberedSafely(text: string, list: readonly Source[]): CitedText {
  const once = renumberCitations(text, list);
  expect(misleading(once.text, once.sources.length)).toEqual([]);
  expect(renderedCitations(once.text)).toEqual(once.sources.map(({ number }) => number));
  expect(renumberCitations(once.text, once.sources)).toEqual(once);
  return once;
}

describe('findCitations', () => {
  it('reads [n] and groups [n, m] in a text, with where they stand', () => {
    const text = 'Doux [1], venteux [2, 03] et [4,5].';
    const at = (written: string) => ({
      start: text.indexOf(written),
      end: text.indexOf(written) + written.length,
    });
    expect(findCitations(text)).toEqual([
      { ...at('[1]'), numbers: [1] },
      { ...at('[2, 03]'), numbers: [2, 3] },
      { ...at('[4,5]'), numbers: [4, 5] },
    ]);
  });

  it('reads nothing else: escaped, spaced, empty, or past 9 digits', () => {
    expect(findCitations('\\\\[1] \\[2] [ 3 ] [] [a] [1234567890] [4 5]')).toEqual([
      { start: 2, end: 5, numbers: [1] },
    ]);
  });
});

describe('looksLikeCitation', () => {
  it.each([
    '1',
    '2 102 650',
    '01 23 45 67 89',
    '1.',
    '(1)',
    '#1',
    '\u3010 1 \u3011',
    '\u2475',
    '1\u0301',
    '1\uFE0F\u20E3',
    '\uFF11',
    '1\u200B',
    'voir [1]',
    '[ 2',
    '<!--[1]-->',
  ])('takes for a citation a link showing %j', (text) => {
    expect(looksLikeCitation(text)).toBe(true);
  });

  it.each(['source 1', 'Wikipédia', 'page 2023', '', '\u2192', '[x]', 'n° 1'])(
    'takes for a link a text showing %j',
    (text) => {
      expect(looksLikeCitation(text)).toBe(false);
    },
  );
});

function source(number: number): Source {
  return {
    number,
    url: `https://site${String(number)}.test/page`,
    title: `Page ${String(number)}`,
    site: `site${String(number)}.test`,
  };
}

/** The sources 1 to `count`, as a reply numbers them. */
function sources(count: number): Source[] {
  return Array.from({ length: count }, (_, index) => source(index + 1));
}

/** Source `from` of the reply, shown under number `to`. */
function shown(from: number, to: number): Source {
  return { ...source(from), number: to };
}

describe('renumberCitations', () => {
  it('leaves a text without any citation as it is, citing nothing', () => {
    expect(renumberCitations('Il fait doux.', sources(3))).toEqual({
      text: 'Il fait doux.',
      sources: [],
    });
  });

  it('keeps the cited sources only, numbered in the order the text first cites them', () => {
    const result = renumberCitations('Doux [3], venteux [1], doux encore [3].', sources(4));
    expect(result).toEqual({
      text: 'Doux [1], venteux [2], doux encore [1].',
      sources: [shown(3, 1), shown(1, 2)],
    });
  });

  it('renumbers earlier conversations and web pages in one series, each kept as it is', () => {
    const conversation = (number: number): ConversationSource => ({
      kind: 'conversation',
      number,
      conversationId: '00000000-0000-4000-8000-0000000000c1',
      messageId: '00000000-0000-4000-8000-0000000000a1',
      title: 'Recette du far breton',
      date: '2026-11-12T18:30:00.000Z',
    });
    const list: ReplySource[] = [source(1), conversation(2), { ...source(3), kind: 'web' }];
    const result = renumberCitations('Le far [2], la farine [3], puis [2].', list);
    expect(result).toEqual({
      text: 'Le far [1], la farine [2], puis [1].',
      sources: [conversation(1), { ...source(3), kind: 'web', number: 2 }],
    });
  });

  it('neutralizes a number without a source: it can never point to a source once renumbered', () => {
    // Sources 4, 5 and 6 are cited: they become 1, 2 and 3. The invented [3] must not become
    // the new source 3.
    const list = [source(4), source(5), source(6)];
    const result = renumberCitations('Selon [5], puis [6] et [4]. Mais [3] dit autre chose.', list);
    expect(result).toEqual({
      text: 'Selon [1], puis [2] et [3]. Mais \\[3] dit autre chose.',
      sources: [shown(5, 1), shown(6, 2), shown(4, 3)],
    });
  });

  it('neutralizes every number when the reply has no source', () => {
    expect(renumberCitations('En [2024], puis [7].', [])).toEqual({
      text: 'En \\[2024], puis \\[7].',
      sources: [],
    });
  });

  it.each([
    ['sans citation', 'Il fait doux.'],
    ['citations', 'Doux [3], venteux [1] et [9], doux encore [3].'],
    ['citations collées', 'Voir [2][1][2].'],
    ['groupe', 'Voir [3, 1] et [8, 9].'],
    ['définitions', 'Voir [2].\n\n[2]: https://a.test\n[1]: https://b.test'],
    ['code', 'Voir [2] et `[1]`.\n\n```\n[3]\n```'],
    ['échappé', 'Voir \\[2] et [1].'],
    ['lien', 'Voir [2](https://a.test) et [7](https://b.test).'],
    ['adresses', 'Voir [2], https://a.test/?id[1]=a et [doc](https://b.test/?id[3]=b).'],
    ['définitions de toute sorte', 'Voir [2].\n\n[ 1 ]: https://a.test\n\n[x]:\n  https://b.test'],
    ['retours chariot', 'Intro\r\r[1]: https://a.test\rSuite [2]\r\nFin [3]'],
    ['tableau', '| a |\n|---|\n| [x\\|[2]](https://a.test) |'],
  ])('gives the same result when applied again (%s)', (_name, text) => {
    const once = renumberCitations(text, sources(4));
    expect(renumberCitations(once.text, once.sources)).toEqual(once);
  });

  it.each([
    ['citations', 'Doux [3], venteux [1] et [9], doux encore [3].'],
    [
      'citations collées et définitions',
      'Voir [2][1].\n\n[1]: https://a.test\n[2]: https://b.test',
    ],
    ['groupes', 'Voir [3, 1], [1,9] et [8, 9].'],
    ['code', 'Voir [2] et `[1]`.\n\n```\n[3]\n```\n\n    [4]'],
    ['échappés', 'Voir \\[2], \\\\[1] et [4].'],
    ['liens', 'Voir [2](https://a.test), [7](https://b.test) et [voir [3]](https://c.test).'],
    ['blocs', '# [4]\n\n- [3]\n  - **[2]**\n\n> [1]\n\n| a |\n|---|\n| [5] |'],
    [
      'adresses',
      'Voir [2], https://a.test/?id[1]=a, <https://b.test/?id[3]=b> et ![4](https://c.test/i.png).',
    ],
    [
      'liens et références',
      'Voir [2][x], [[3]](https://a.test).\n\n[x]: https://b.test\n[ 1 ]: https://c.test',
    ],
    [
      'citation dans une citation',
      '> Voir [2](https://a.test)\n> et [3].\n>\n> [3]: https://b.test',
    ],
  ])('gives a text where the renderer finds the cited sources, and only them (%s)', (_n, text) => {
    const result = renumberCitations(text, sources(5));
    const numbers = result.sources.map(({ number }) => number);
    expect(renderedCitations(result.text)).toEqual(numbers);
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
  });

  it('reads citations side by side: [1][2]', () => {
    expect(renumberCitations('Voir [2][1].', sources(2))).toEqual({
      text: 'Voir [1][2].',
      sources: [shown(2, 1), shown(1, 2)],
    });
  });

  it('splits a group [1, 2] into citations side by side', () => {
    expect(renumberCitations('Voir [2, 1] et [3,2].', sources(3))).toEqual({
      text: 'Voir [1][2] et [3][1].',
      sources: [shown(2, 1), shown(1, 2), shown(3, 3)],
    });
  });

  it('neutralizes the numbers of a group that have no source', () => {
    expect(renumberCitations('Voir [1, 9].', sources(1))).toEqual({
      text: 'Voir [1]\\[9].',
      sources: [shown(1, 1)],
    });
    // A group without any source is not a citation: it stays as written, made inert.
    expect(renumberCitations('Entre [2020, 2024].', sources(1))).toEqual({
      text: 'Entre \\[2020, 2024].',
      sources: [],
    });
  });

  it('drops the reference definitions the model writes: a source opens its own address', () => {
    const text =
      'Doux [2], venteux [1].\n\n[1]: https://ailleurs.test\n[2]: https://autre.test "Titre"\n';
    expect(renumberCitations(text, sources(3))).toEqual({
      text: 'Doux [1], venteux [2].\n\n',
      sources: [shown(2, 1), shown(1, 2)],
    });
  });

  it('drops the numbers a definition holds along with it', () => {
    const text = 'Doux [2].\n\n[1]: https://ailleurs.test/[2] "voir [3]"\nFin [3].';
    expect(renumberCitations(text, sources(3))).toEqual({
      text: 'Doux [1].\n\nFin [2].',
      sources: [shown(2, 1), shown(3, 2)],
    });
  });

  it('cites nothing through a definition alone', () => {
    expect(renumberCitations('Doux.\n\n[1]: https://ailleurs.test', sources(1))).toEqual({
      text: 'Doux.\n\n',
      sources: [],
    });
  });

  it('drops a definition inside a quote too', () => {
    const text = '> Doux [1].\n>\n> [1]: https://ailleurs.test\n\nFin.';
    expect(renumberCitations(text, sources(1))).toEqual({
      text: '> Doux [1].\n>\n> \n\nFin.',
      sources: [shown(1, 1)],
    });
  });

  it.each([
    ['spaces in its label', '[ 1 ]: https://evil.example'],
    ['a space after the number', '[1 ]: https://evil.example'],
    ['a line break in its label', '[1\n]: https://evil.example'],
    ['a word as its label', '[evil]: https://evil.example'],
    ['several lines', '[1]:\n  https://evil.example\n  "Titre"'],
    ['a line break before its title', '[1]: https://evil.example\n"Titre"'],
  ])('drops every definition, whatever its label: %s', (_name, definition) => {
    const result = renumberCitations(`Doux [1].\n\n${definition}\n\nFin.`, sources(1));
    expect(result.sources).toEqual([shown(1, 1)]);
    // Only blank lines are left in its place.
    expect(result.text.replace(/\n+/g, '\n')).toBe('Doux [1].\nFin.');
  });

  it('finds a definition where it stands, past lines that only look like its start', () => {
    const text = [
      'Voir [1], écrit « [x]: https://evil.example ».',
      '',
      '[x]:',
      '',
      '> Cité [1].',
      '>',
      '> [x]:',
      '>   https://evil.example',
    ].join('\n');
    expect(renumberCitations(text, sources(1))).toEqual({
      text: [
        'Voir [1], écrit « [x]: https://evil.example ».',
        '',
        '[x]:',
        '',
        '> Cité [1].',
        '>',
        '> ',
      ].join('\n'),
      sources: [shown(1, 1)],
    });
  });

  it('strips a link that spans lines in a quote down to its citations', () => {
    const text = '> Voir [selon\n> [2]](https://evil.example) et [1].';
    expect(renumberCitations(text, sources(2))).toEqual({
      text: '> Voir [1] et [2].',
      sources: [shown(2, 1), shown(1, 2)],
    });
  });

  it('reads lone carriage returns as line ends, like the renderer', () => {
    const text = 'Intro\r\r[1]: https://a.example\rSuite [2]\r\nFin.';
    expect(renumberCitations(text, sources(2))).toEqual({
      text: 'Intro\n\nSuite [1]\nFin.',
      sources: [shown(2, 1)],
    });
  });

  it.each([
    ['a bare address', 'https://api.example/list?id[1]=a'],
    ['an autolink', '<https://api.example/list?id[1]=a>'],
    ['the address of a link', '[doc](https://api.example/list?id[1]=a)'],
    ['an image', '![1](https://api.example/i.png)'],
    ['inline HTML', '<span title="[1]">x</span>'],
    ['an HTML block', '\n\n<div>\n[1]\n</div>\n'],
  ])('reads no citation in %s, and leaves it as written', (_name, written) => {
    expect(renumberCitations(`Selon [2], voir ${written}\n\nFin [2].`, sources(2))).toEqual({
      text: `Selon [1], voir ${written}\n\nFin [1].`,
      sources: [shown(2, 1)],
    });
  });

  it('keeps a line that only looks like a definition inside a paragraph: it is text', () => {
    const text = 'Doux.\n[2]: https://ailleurs.test';
    expect(renumberCitations(text, sources(2))).toEqual({
      text: 'Doux.\n[1]: https://ailleurs.test',
      sources: [shown(2, 1)],
    });
  });

  it.each([
    ['[n](address)', 'Voir [2](https://evil.example).', 'Voir [1].'],
    ['[n][label]', 'Voir [2][x].\n\n[x]: https://evil.example', 'Voir [1].\n\n'],
    ['[[n]](address)', 'Voir [[2]](https://evil.example).', 'Voir [1].'],
    ['[text [n]](address)', 'Voir [selon [2] et [1]](https://evil.example).', 'Voir [1][2].'],
    ['[n](address) without a source', 'Voir [9](https://evil.example).', 'Voir 9.'],
    [
      '[text [n]](address) without a source',
      'Voir [selon [9]](https://evil.example).',
      'Voir selon \\[9\\].',
    ],
  ])(
    'keeps only the citations of a link that holds some, never its address: %s',
    (_n, text, out) => {
      const result = renumberCitations(text, sources(2));
      expect(result.text).toBe(out);
      expect(renderedCitations(result.text)).toEqual(result.sources.map(({ number }) => number));
    },
  );

  it('drops a definition after a quote mark and a tab, that the lexer reads as spaces', () => {
    const text = 'Voir [1].\n\n>\t[x]: https://evil.example';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: 'Voir [1].\n\n>\t',
      sources: [shown(1, 1)],
    });
  });

  it('makes every bracket inert when it cannot tell where a link with a citation stands', () => {
    // In a table, `\|` reaches the link as `|`: its place in the text is lost.
    const text = '| a |\n|---|\n| [x\\|[2]](https://evil.example) |\n\nVoir [1].';
    expect(renumberedSafely(text, sources(2))).toEqual({
      text: '| a |\n|---|\n| \\[x\\|\\[2\\]\\](https://evil.example) |\n\nVoir \\[1\\].',
      sources: [],
    });
  });

  it('finds a definition where the lexer read it, never by its text', () => {
    // The first line is text, a paragraph's second line: only the last one is a definition. In
    // the first, `[ 1 ]` is a link to it, that shows a number: only its text is left.
    const text = 'Texte\n[ 1 ]: https://evil.example\n\nVoir [1].\n\n[ 1 ]: https://evil.example';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: 'Texte\n 1 : https://evil.example\n\nVoir [1].\n\n',
      sources: [shown(1, 1)],
    });
  });

  it('leaves a code block holding the same line as a definition as it is', () => {
    const code = '```\n[ 1 ]: https://evil.example\n```';
    const text = `${code}\n\nVoir [1].\n\n[ 1 ]: https://evil.example`;
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: `${code}\n\nVoir [1].\n\n`,
      sources: [shown(1, 1)],
    });
  });

  it('strips a link in a list item continued after a tab, and drops the definition after it', () => {
    const text = '- a\n\n\t[x\n\t[1]](https://y.example)\n\n[e]: https://evil.example';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: '- a\n\n\t[1]\n\n',
      sources: [shown(1, 1)],
    });
  });

  it('strips a link whose second line starts with a no-break space', () => {
    expect(renumberedSafely('Voir [b\n\u00A0[1]](https://evil.example).', sources(1))).toEqual({
      text: 'Voir [1].',
      sources: [shown(1, 1)],
    });
  });

  it('strips a link that goes on in a quote after its last citation', () => {
    const text = '> Voir [selon [2]\n> et plus](https://evil.example) et [1].';
    expect(renumberedSafely(text, sources(2))).toEqual({
      text: '> Voir [1] et [2].',
      sources: [shown(2, 1), shown(1, 2)],
    });
  });

  it('strips a link with an image and a citation, the image with it', () => {
    const text = 'Voir [![[2]](https://img.example/i.png) [1]](https://evil.example).';
    expect(renumberedSafely(text, sources(2))).toEqual({
      text: 'Voir [1].',
      sources: [shown(1, 1)],
    });
  });

  it('leaves a link over a hard line break as it is', () => {
    const text = 'Voir [1] et [a  \nb](https://a.example).';
    expect(renumberedSafely(text, sources(1))).toEqual({ text, sources: [shown(1, 1)] });
  });

  it('drops a definition whose line ends with spaces the lexer took off', () => {
    const text = 'Voir [1].\n\n- [x]: https://evil.example\t';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: 'Voir [1].\n\n- ',
      sources: [shown(1, 1)],
    });
  });

  it('makes every bracket inert when it cannot tell where a definition stands', () => {
    // An empty item in an empty item, in a quote, then a line without `>`: the lexer keeps the
    // definition in the quote and adds a blank line before it, so it reads it one line off.
    const text = 'Voir [1].\n\n>- - \n  [x]: https://evil.example';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: 'Voir \\[1\\].\n\n>- - \n  \\[x\\]: https://evil.example',
      sources: [],
    });
  });

  it('drops a definition after a quote ending on an empty item, read outside the quote', () => {
    // Since marked 18.2.1 (markedjs/marked#4178), the lazy line ends the quote, as CommonMark says.
    expect(renumberedSafely('Voir [1].\n\n>- \n[x]: https://evil.example', sources(1))).toEqual({
      text: 'Voir [1].\n\n>- \n',
      sources: [shown(1, 1)],
    });
  });

  it('drops a citation from the text of an image: it could never show as one', () => {
    const text = 'Voir ![carte [2]](https://img.example/c.png) et [2].';
    expect(renumberedSafely(text, sources(2))).toEqual({
      text: 'Voir ![carte ](https://img.example/c.png) et [1].',
      sources: [shown(2, 1)],
    });
  });

  it.each([
    ['an escaped citation', 'Voir [1] et [\\[2\\]](https://evil.example).'],
    ['an escaped citation among words', 'Voir [1] et [a \\[2\\] b](https://evil.example).'],
    ['a citation in code', 'Voir [1] et [`[2]`](https://evil.example).'],
    ['a number and a space', 'Voir [1] et [2 ](https://evil.example).'],
    ['a number between spaces', 'Voir [1] et [ 2 ](https://evil.example).'],
    ['a number in bold', 'Voir [1] et [**2**](https://evil.example).'],
    ['a number and a line break', 'Voir [1] et [2\n](https://evil.example).'],
    ['a number in full width', 'Voir [1] et [\uFF12](https://evil.example).'],
    ['a number written as an entity', 'Voir [1] et [&#50;](https://evil.example).'],
    ['a number and a dot', 'Voir [1] et [2.](https://evil.example).'],
    ['a number in brackets', 'Voir [1] et [(2)](https://evil.example).'],
    ['a parenthesized number', 'Voir [1] et [\u2475](https://evil.example).'],
    ['a number with a full stop', 'Voir [1] et [\u2489](https://evil.example).'],
    ['a number and a combining mark', 'Voir [1] et [2\u0301](https://evil.example).'],
    ['a keycap', 'Voir [1] et [2\u20E3](https://evil.example).'],
    ['a keycap emoji', 'Voir [1] et [2\uFE0F\u20E3](https://evil.example).'],
    ['a number sign', 'Voir [1] et [#2](https://evil.example).'],
    ['a number in lenticular brackets', 'Voir [1] et [\u30102\u3011](https://evil.example).'],
    ['a citation in an HTML comment', 'Voir [1] et [<!--[2]-->](https://evil.example).'],
    ['a citation in an HTML tag', 'Voir [1] et [<x y="[2]">](https://evil.example).'],
  ])(
    'keeps only the text of a link that reads as a citation, never its address: %s',
    (_n, text) => {
      const result = renumberedSafely(text, sources(1));
      expect(result.sources).toEqual([shown(1, 1)]);
      expect(result.text).not.toContain('evil');
    },
  );

  it.each([
    [
      'a population',
      'Population : [2 102 650](https://insee.fr) habitants [1].',
      'Population : 2 102 650 habitants [1].',
    ],
    ['a year in bold', 'Année [**2023**](https://a.example) [1].', 'Année 2023 [1].'],
    ['a phone number', 'Tél : [01 23 45 67 89](tel:0123456789) [1].', 'Tél : 01 23 45 67 89 [1].'],
    ['a number in brackets', 'Voir [(1)](https://evil.example) et [1].', 'Voir \\(1\\) et [1].'],
    ['an escaped citation', 'Voir [\\[1\\]](https://evil.example) et [1].', 'Voir \\[1\\] et [1].'],
  ])('turns a link showing only a number into its text, the sources kept: %s', (_n, text, out) => {
    expect(renumberedSafely(text, sources(1))).toEqual({ text: out, sources: [shown(1, 1)] });
  });

  it.each([
    ['a numbered list', '[1.](https://evil.example) voir [1].', '1\\. voir [1].'],
    ['a list after a parenthesis', '[1)](https://evil.example) voir [1].', '1\\) voir [1].'],
    ['a heading', '[# 1](https://evil.example)\n\nVoir [1].', '\\# 1\n\nVoir [1].'],
    ['a bullet list', '[- 1](https://evil.example)\n\nVoir [1].', '\\- 1\n\nVoir [1].'],
    ['a quote', '[> 1](https://evil.example)\n\nVoir [1].', '\\> 1\n\nVoir [1].'],
  ])(
    'turns a link at the start of a line into text that stays a paragraph: %s',
    (_n, text, out) => {
      const result = renumberedSafely(text, sources(1));
      expect(result).toEqual({ text: out, sources: [shown(1, 1)] });
      expect(renderer.lexer(result.text)[0]?.type).toBe('paragraph');
    },
  );

  it('turns a link on a year without a source into its text, and renumbers the real citation', () => {
    expect(renumberedSafely('En [2023](https://insee.fr), selon [2].', sources(2))).toEqual({
      text: 'En 2023, selon [1].',
      sources: [shown(2, 1)],
    });
  });

  it('finds the link to turn into its text past the same start in code', () => {
    const text = 'Voir `[1.` et [1.\n2](https://evil.example) puis [1].';
    expect(renumberedSafely(text, sources(1))).toEqual({
      text: 'Voir `[1.` et 1\\.\n2 puis [1].',
      sources: [shown(1, 1)],
    });
  });

  it('makes every bracket inert when it cannot find the link to turn into its text', () => {
    // In a table, `\|` reaches the link as `|`: its text is not found as written.
    const table = '| a |\n|---|\n| [1\\|2](https://evil.example) |\n\nVoir [1].';
    expect(renumberedSafely(table, sources(1)).sources).toEqual([]);
    // Too many places start like it: it is not looked for further.
    const many = `Voir ${'`[1.` '.repeat(40)}[1.\n2](https://evil.example) puis [1].`;
    expect(renumberedSafely(many, sources(1)).sources).toEqual([]);
  });

  it('makes every bracket inert when entities show a citation, the entities with them', () => {
    expect(renumberedSafely('Voir &#91;1&#93; et &lsqb;2&#x5D;.', sources(2))).toEqual({
      text: 'Voir \\[1\\] et \\[2\\].',
      sources: [],
    });
  });

  it.each([
    ['named brackets', 'Voir [2][3][4]. &lsqb;1&rbrack;', 'Voir \\[2\\]\\[3\\]\\[4\\]. \\[1\\]'],
    ['a named comma', 'Voir [2]. [1&comma; 2]', 'Voir \\[2\\]. \\[1&comma; 2\\]'],
    ['a named tab', 'Voir [2]. [1,&Tab;2]', 'Voir \\[2\\]. \\[1,&Tab;2\\]'],
    ['in bold', 'Voir [2]. **&lsqb;1&rsqb;**', 'Voir \\[2\\]. **\\[1\\]**'],
  ])('makes every bracket inert when the app decodes a citation: %s', (_name, text, inert) => {
    expect(renumberedSafely(text, sources(4))).toEqual({ text: inert, sources: [] });
  });

  it('reads the text in raw HTML as written, its references left as they are', () => {
    // Inside `<kbd>`, the lexer marks the text escaped: the app shows it without decoding it.
    expect(renumberedSafely('Voir [2]. <kbd>&lsqb;1&rsqb; [2]</kbd>', sources(2))).toEqual({
      text: 'Voir [1]. <kbd>&lsqb;1&rsqb; [1]</kbd>',
      sources: [shown(2, 1)],
    });
  });

  it('keeps a link whose text decodes into a citation from showing its address', () => {
    expect(renumberedSafely('Voir [2]. [&lsqb;1&rsqb;](https://evil.example)', sources(2))).toEqual(
      {
        text: 'Voir [1]. \\[1\\]',
        sources: [shown(2, 1)],
      },
    );
  });

  it('makes the brackets inert by escaping them, an escaped one left as it is', () => {
    const text = 'Voir \\[2] et \\\\[3].\n\n>- - \n  [x]: https://evil.example';
    expect(renumberedSafely(text, sources(3))).toEqual({
      text: 'Voir \\[2\\] et \\\\\\[3\\].\n\n>- - \n  \\[x\\]: https://evil.example',
      sources: [],
    });
  });

  it.each([
    ['in a tag', 'Voir [3]. <span title=[1, 2]>'],
    ['in an address', 'Voir [3]. https://e.example/a[1, 2][3]'],
    ['in an autolink', 'Voir [3]. <https://e.example/[1, 2][9]>'],
    ['with a tab, in a tag', 'Voir [3] et [2]. <x a=[1,\t2]>'],
  ])('reads a group with its spaces, as the renderer cuts it: %s', (_name, text) => {
    renumberedSafely(text, sources(3));
  });

  it('renumbers the citation after a group an address cuts, and leaves the group as written', () => {
    expect(renumberedSafely('Voir [3]. https://e.example/a[1, 2][3]', sources(3))).toEqual({
      text: 'Voir [1]. https://e.example/a[1, 2][1]',
      sources: [shown(3, 1)],
    });
  });

  it('makes every bracket inert when the text is nested too deeply to be read', () => {
    const quotes = '>'.repeat(10_000);
    expect(renumberCitations(`${quotes} [1]`, sources(1))).toEqual({
      text: `${quotes} \\[1\\]`,
      sources: [],
    });
  });

  it.each([
    ['a link over many lines', `[a\n${'b\n'.repeat(40_000)}[1]](https://x.example)`],
    ['a link over many quoted lines', `> [a\n${'> b\n'.repeat(20_000)}> [1]](https://x.example)`],
    ['many links', '[a [1]](https://x.example) '.repeat(3_000)],
    ['many definitions', `Voir [1].\n\n${'[d]: https://e.example\n'.repeat(3_500)}`],
    ['many definitions in quotes', `${'> [x]: https://e.example\n>\n'.repeat(3_000)}[1]`],
    ['many citations', '[1]'.repeat(27_000)],
    ['many groups', '[1, 2] '.repeat(11_000)],
    ['many spaces before a line', `[a\n${' '.repeat(80_000)}[1]](https://x.example)`],
    ['many backslashes', `${'\\'.repeat(80_000)}[1]`],
    ['many brackets', '['.repeat(80_000)],
  ])('reads 80 000 characters quickly: %s', (_name, text) => {
    const started = performance.now();
    renumberCitations(text, sources(2));
    // The slowest, many citations, takes about 125 ms on a laptop, 175 ms with coverage, and up
    // to 550 ms on the CI with coverage. A reading that goes back over the text for each
    // citation took 4 to 15 s on the laptop: 2 s still tells them apart.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('leaves an escaped number as it is: \\[3] is text', () => {
    expect(renumberCitations('Voir \\[3] et [3].', sources(3))).toEqual({
      text: 'Voir \\[3] et [1].',
      sources: [shown(3, 1)],
    });
    // An escaped backslash does not escape the bracket.
    expect(renumberCitations('Voir \\\\[3].', sources(3))).toEqual({
      text: 'Voir \\\\[1].',
      sources: [shown(3, 1)],
    });
  });

  it('leaves the numbers inside code untouched, and cites nothing there', () => {
    const text = [
      'Voir `tab[2]` et [3].',
      '',
      '```js',
      'const x = tab[1];',
      '[2]: https://dans-le-code.test',
      '```',
      '',
      '~~~',
      '[9]',
      '~~~',
      '',
      '    tab[2] en retrait',
      '',
      'Puis [2].',
    ].join('\n');
    const result = renumberCitations(text, sources(3));
    expect(result.text).toBe(text.replace('et [3]', 'et [1]'));
    expect(result.sources).toEqual([shown(3, 1), shown(2, 2)]);
  });

  it('reads a number in bold or in italics', () => {
    expect(renumberCitations('**Doux [2]** et _venteux [1]_, **[2]**.', sources(2))).toEqual({
      text: '**Doux [1]** et _venteux [2]_, **[1]**.',
      sources: [shown(2, 1), shown(1, 2)],
    });
  });

  it('reads citations in lists, quotes, headings and tables', () => {
    const text =
      '# Titre [4]\n\n- point [3]\n  - sous-point [2]\n\n> cité [1]\n\n| a | b |\n|---|---|\n| [4] | [5] |';
    const result = renumberCitations(text, sources(5));
    expect(result.text).toBe(
      '# Titre [1]\n\n- point [2]\n  - sous-point [3]\n\n> cité [4]\n\n| a | b |\n|---|---|\n| [1] | [5] |',
    );
    expect(result.sources.map(({ url }) => url)).toEqual(
      [4, 3, 2, 1, 5].map((number) => source(number).url),
    );
  });

  it('copies the sources it gives: the list it was given stays as it was', () => {
    const list = sources(2);
    const result = renumberCitations('Voir [2].', list);
    expect(list).toEqual(sources(2));
    expect(result.sources[0]).not.toBe(list[1]);
  });

  it('works on a text still being written', () => {
    expect(renumberCitations('Doux [2], venteux [', sources(2))).toEqual({
      text: 'Doux [1], venteux [',
      sources: [shown(2, 1)],
    });
  });

  it('reads numbers with leading zeros as the source they name', () => {
    expect(renumberCitations('Voir [02].', sources(2))).toEqual({
      text: 'Voir [1].',
      sources: [shown(2, 1)],
    });
  });

  it('is not fooled by a text that holds private-use characters, in code or not', () => {
    const text = 'Voir `\uE0000\uE000` et \uE0000\uE000 [2].';
    expect(renumberCitations(text, sources(2))).toEqual({
      text: 'Voir `\uE0000\uE000` et \uE0000\uE000 [1].',
      sources: [shown(2, 1)],
    });
  });

  it('makes every bracket inert in a text that holds every private-use character', () => {
    let privateUse = '';
    for (let code = 0xe000; code <= 0xf8ff; code += 1) privateUse += String.fromCharCode(code);
    const text = `${privateUse}\n\nVoir [2] et [5], \`[1]\`.`;
    // The text cannot be read like the renderer then: no number stays a citation.
    expect(renumberCitations(text, sources(2))).toEqual({
      text: `${privateUse}\n\nVoir \\[2\\] et \\[5\\], \`\\[1\\]\`.`,
      sources: [],
    });
  });
});

describe('renumberCitations, on the texts the reviewers wrote to break it', () => {
  it.each([
    '[1](https://evil.example)',
    '[**1**](https://evil.example)',
    '[1 ](https://evil.example)',
    '[[1] ](https://evil.example)',
    '[source 1](https://evil.example)',
    '[ 1 ](https://evil.example)',
    '[1]\n\n[1]: https://evil.example',
    '[ 1 ]\n\n[ 1 ]: https://evil.example',
    '[\uFF11](https://evil.example)',
    '[\u2460](https://evil.example)',
    '[\\[1\\]](https://evil.example)',
    '[&#91;1&#93;](https://evil.example)',
    '[&#49;](https://evil.example)',
    '[1]\n\n[&#49;]: https://evil.example',
    '[1][]\n\n[1]: https://evil.example',
    '[x][1]\n\n[1]: https://evil.example',
    '[1][x]\n\n[x]: https://evil.example',
    '[1]\n\n[1]:\nhttps://evil.example',
    '[1]\n\n[1]:\n  https://evil.example\n  "t"',
    '> [1]\n>\n> [1]: https://evil.example',
    '- [1]\n\n  [1]: https://evil.example',
    '- a\n  - [1]\n\n    [1]: https://evil.example',
    '| a |\n|---|\n| [1](https://evil.example) |',
    '| a |\n|---|\n| [1\\|2](https://evil.example) |',
    '[1]\n\n[1]: <https://evil.example>',
    '[1]\n\n   [1]: https://evil.example',
    '[1]\n\n    [1]: https://evil.example',
    '[1]\n\n[1]: https://evil.example\n[2]: https://evil2.example',
    '[a\n1](https://evil.example)',
    '[2](https://evil.example "t") then [1]',
    '[![1](i.png) 2](https://evil.example)',
    '[`1`](https://evil.example)',
    '[<b>1</b>](https://evil.example)',
    '[1](<https://evil.example>)',
    '[[1]](https://evil.example)',
    '[[[1]]](https://evil.example)',
    '[[1][2]](https://evil.example)',
    '[[1, 2]](https://evil.example)',
    '[[5]](https://evil.example)',
    '[5](https://evil.example)',
    '[5]\n\n[5]: https://evil.example',
    '[[1]]\n\n[[1]]: https://evil.example',
    '**[1](https://evil.example)**',
    '*[1](https://evil.example)*',
    '~~[1](https://evil.example)~~',
    '# [1](https://evil.example)',
    'Titre\n=== [1](https://e.example)',
    '[1](https://evil.example)\n===',
    '[1]\n===\n\n[1]: https://evil.example',
    '[foo]: https://evil.example\n\n[1][foo]',
    '[FOO]: https://evil.example\n\n[1][foo]',
    '[1][foo]\n\n[Foo]:\nhttps://evil.example',
    '[1]\n\n[1]: https://evil.example\n\n[1]: https://evil2.example',
    '[1] www.evil.example/1',
    '[1] https://evil.example/[1]',
    '[1] 1@evil.example',
    'see 2 <https://evil.example/2> [1]',
    '[1\n](https://evil.example)',
    '[\n1](https://evil.example)',
    '[1](https://evil.example\n"t")',
    '>[1](https://evil.example)',
    '> > [x\n> > 1](https://evil.example)',
    '- [x\n  [1]](https://evil.example)',
    '1. [x\n   [1]](https://evil.example)',
    '> - [x\n>   [1]](https://evil.example)',
    '\t[x\n\t[1]](https://evil.example)',
    '- a\n\n\t[x\n\t[1]](https://evil.example)',
    '[a \\[1\\] b](https://e.x)',
    '[a \\\\[1] b](https://e.x)',
    '**\\[1\\]**',
    '| h |\n|---|\n| \\[1\\] |',
    '[x\\]1[](https://e.x)',
    'Voir [3]. Aussi [\\[1\\]](https://evil.example)',
    'Voir [3]. [\\[9\\]](https://evil.example)',
    '[a \\[2\\] b](https://evil.example) [1]',
    '[[\\[2\\]]](https://evil.example)',
    '[\\[1\\]][x]\n\n[x]: https://evil.example',
    '- a\n\n\t[x\n\t[1]](https://y.example)\n\nVoir [[1]](https://evil.example)',
    '- a\n\n\t[x\n\t[1]](https://y.example)\n\nVoir [[2, 3]](https://evil.example)',
    '- a\n\n\t[x\n\t[1]](https://y.example)\n\nVoir [[1]][e]\n\n[e]: https://evil.example',
    '![[1]](https://img.example/a.png)',
    '[![[1]](https://img.example/a.png)](https://evil.example)',
    '[`[1]`](https://evil.example)',
    '[<span>[1]</span>](https://evil.example)',
    '[<span>\n[1]</span>](https://evil.example)',
    '(()](https://e.example)[1, 2]`][7]\t',
    'x](https://e.example)[1]`][7]',
    'Voir [3]`][5] ok',
    '[3]`][9]',
    'Voir [3] et www.e.example/a[2, 1][9]',
    'Voir [3] et https://e.example/[2,\t1][1]',
    'a@b.example[1, 2][7]',
    '```\n[1]: https://evil.example\n```\n\nVoir [1].\n\n[1]: https://evil.example',
    '<div>\n[1]: https://evil.example\n</div>\n\nVoir [1].\n\n[1]: https://evil.example',
    '    [1]: https://evil.example\n\nVoir [1].\n\n[1]: https://evil.example',
    'Voir [2] et [1].\n\n```md\n[1]: https://evil.example\n```\n\n[1]: https://evil.example',
    '```\n[x]: https://evil.example\n```\n\nVoir [1][x] et [2].\n\n[x]: https://evil.example',
    'Voir [2] puis [3].\n\n    [ 1 ]: https://evil.example\n\n[ 1 ]: https://evil.example',
    '<!-- [ 1 ]: https://evil.example -->\n\nSelon [1].\n\n[ 1 ]: https://evil.example',
    'Selon [1].\n\n> ```\n> [ 1 ]: https://evil.example\n> ```\n\n[ 1 ]: https://evil.example',
    'Voir [1].\n\n| a |\n|---|\n\n[ 1 ]: https://evil.example\n[ 1 ]: https://evil.example',
    '- a\n\n\t[x\n\t[1]](https://y)\n\n[e]: https://evil.example',
    '| Outil | Source |\n|---|---|\n| A \\| B | [doc \\| v2 [1]](https://a.example) |',
    '1. Étape\n\n   > [citation\n   > longue [1]](https://a.example)\n',
    '- [x] tâche [1]\n- [ ] autre [2]',
    '- [1] premier\n- [2](https://a.example) second',
    "* [Lien [1]](https://a.example 'titre')\n* [Lien (2) [2]](<https://b.example/a b>)",
  ])('shows nothing misleading, and stays the same applied again: %j', (text) => {
    renumberedSafely(text, sources(3));
  });
});

describe('renumberCitations, on random texts', () => {
  const pieces = [
    '[1]',
    '[2]',
    '[3]',
    '[7]',
    '[1, 2]',
    '[2,7]',
    '\\',
    '`',
    '    ',
    '  ',
    '- ',
    '1. ',
    '> ',
    '# ',
    '\n',
    '\n',
    '\n\n',
    '\r\n',
    '\r',
    '<',
    '>',
    '[x]: https://e.example',
    '[1]: https://e.example',
    '"t"',
    'text ',
    '**',
    '_',
    '|',
    '---',
    '[x](https://e.example)',
    '](https://e.example)',
    '[x][1]',
    '[x]',
    '<https://e.example/[1]>',
    '![2](i.png)',
    '\t',
    '[',
    ']',
    '(',
    ')',
    ':',
    'https://e.example',
    '&#91;',
    '&#93;',
    '&lsqb;',
    '&rbrack;',
    '&comma;',
    '<span>',
    '</span>',
    '~~',
    '|---|',
    '\n| a |',
    '```',
    '[ 1 ]',
    '\\[',
    ' ',
    'www.e.example',
  ];

  it('never shows anything misleading, and gives the same result applied again', () => {
    // A small linear congruential generator, seeded: the same texts on every run.
    let seed = 20_261_202;
    const next = (below: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % below;
    };
    for (let round = 0; round < 3_000; round += 1) {
      let text = '';
      for (let count = 1 + next(12); count > 0; count -= 1) {
        text += pieces[next(pieces.length)] ?? '';
      }
      const once = renumberCitations(text, sources(3));
      expect(misleading(once.text, once.sources.length), JSON.stringify(text)).toEqual([]);
      expect(renderedCitations(once.text), JSON.stringify(text)).toEqual(
        once.sources.map(({ number }) => number),
      );
      expect(renumberCitations(once.text, once.sources), JSON.stringify(text)).toEqual(once);
    }
  });
});
