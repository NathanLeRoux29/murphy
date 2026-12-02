import { Marked, type MarkedToken, type Token } from 'marked';
import { describe, expect, it } from 'vitest';

import { findCitations, renumberCitations } from './citations';
import type { Source } from './streamEvents';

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
        for (const { numbers } of findCitations(token.text)) found.push(...numbers);
      } else if (token.type === 'link') {
        if (token.raw.startsWith('[')) {
          for (const { numbers } of findCitations(token.text)) found.push(...numbers);
        }
      } else if (token.type === 'list') {
        visit(token.items);
      } else if (token.type === 'table') {
        visit([...token.header, ...token.rows.flat()].flatMap((cell) => cell.tokens));
      } else if (token.type !== 'image' && 'tokens' in token) {
        visit(token.tokens ?? []);
      }
    }
  };
  visit(new Marked({ gfm: true }).lexer(text));
  return [...new Set(found)];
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
    ['[n](address) without a source', 'Voir [9](https://evil.example).', 'Voir \\[9].'],
  ])(
    'keeps only the citations of a link that holds some, never its address: %s',
    (_n, text, out) => {
      const result = renumberCitations(text, sources(2));
      expect(result.text).toBe(out);
      expect(renderedCitations(result.text)).toEqual(result.sources.map(({ number }) => number));
    },
  );

  it('neutralizes every number when it cannot tell where a definition stands', () => {
    // After `>`, the lexer reads a tab as spaces: the definition is no longer found as written.
    const text = 'Voir [1].\n\n>\t[x]: https://evil.example';
    expect(renumberCitations(text, sources(1))).toEqual({
      text: 'Voir \\[1].\n\n>\t[x]: https://evil.example',
      sources: [],
    });
  });

  it('neutralizes every number when it cannot tell where a link with a citation stands', () => {
    // In a table, `\|` reaches the link as `|`: its place in the text is lost.
    const text = '| a |\n|---|\n| [x\\|[2]](https://evil.example) |\n\nVoir [1].';
    expect(renumberCitations(text, sources(2))).toEqual({
      text: '| a |\n|---|\n| [x\\|\\[2]](https://evil.example) |\n\nVoir \\[1].',
      sources: [],
    });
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

  it('still neutralizes every number of a text that holds every private-use character', () => {
    let privateUse = '';
    for (let code = 0xe000; code <= 0xf8ff; code += 1) privateUse += String.fromCharCode(code);
    const text = `${privateUse}\n\nVoir [2] et [5], \`[1]\`.`;
    // The text cannot be read like the renderer then: no number stays a citation.
    expect(renumberCitations(text, sources(2))).toEqual({
      text: `${privateUse}\n\nVoir \\[2] et \\[5], \`\\[1]\`.`,
      sources: [],
    });
  });
});
