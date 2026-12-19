import { describe, expect, it } from 'vitest';

import { scanXml } from './xml.js';

/** Every event of the scan, in order, as short strings. */
function events(xml: string, stopAt?: string): string[] {
  const seen: string[] = [];
  scanXml(xml, {
    open(name, attributes, selfClosing) {
      seen.push(`<${name}${JSON.stringify(attributes)}${selfClosing ? '/' : ''}>`);
      return name !== stopAt;
    },
    close(name) {
      seen.push(`</${name}>`);
    },
    text(text) {
      seen.push(text);
    },
  });
  return seen;
}

describe('scanXml', () => {
  it('gives the elements by their local name, their attributes and their text', () => {
    expect(
      events(
        '<?xml version="1.0"?><x:row r="1"><x:c t=\'s\' r:id="a > b"><v>3</v></x:c><br/></x:row>',
      ),
    ).toEqual([
      '<row{"r":"1"}>',
      '<c{"t":"s","id":"a > b"}>',
      '<v{}>',
      '3',
      '</v>',
      '</c>',
      '<br{}/>',
      '</row>',
    ]);
  });

  it('decodes the five entities of XML and the numeric ones, nothing else', () => {
    expect(
      events('<t a="&quot;&#233;&#x1F600;">&lt;a&gt; &amp; &apos;b&apos; &nbsp; &bogus</t>'),
    ).toEqual(['<t{"a":"\\"é😀"}>', "<a> & 'b' &nbsp; &bogus", '</t>']);
  });

  it('reads a CDATA section as text, and skips comments, instructions and a DOCTYPE', () => {
    expect(
      events(
        '<!DOCTYPE t [<!ENTITY e "boom">]><!-- <x> --><t><![CDATA[a <b> &e;]]><?pi x?>&e;</t>',
      ),
    ).toEqual(['<t{}>', 'a <b> &e;', '&e;', '</t>']);
  });

  it('stops when a handler says so', () => {
    expect(events('<a><b/><c/></a>', 'b')).toEqual(['<a{}>', '<b{}/>']);
  });

  it('stops quietly at a document cut in the middle of a tag', () => {
    expect(events('<a><b x="1')).toEqual(['<a{}>']);
    expect(events('<a>text<')).toEqual(['<a{}>', 'text']);
  });

  it('goes through a large document in one pass', () => {
    const xml = `<r>${'<c a="1"><v>2</v></c>'.repeat(200_000)}</r>`;
    let count = 0;
    const start = performance.now();
    scanXml(xml, {
      open() {
        count += 1;
      },
    });
    expect(count).toBe(400_001);
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('goes through many declarations without a subset in one pass', () => {
    // 2 MB of `<!a>`: a search for `[` beyond each `>` would read the rest of the document each time.
    const xml = `${'<!a>'.repeat(500_000)}<r>fin</r>`;
    const seen: string[] = [];
    const start = performance.now();
    scanXml(xml, {
      text(text) {
        seen.push(text);
      },
    });
    expect(seen).toEqual(['fin']);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('skips a DOCTYPE whose internal subset holds a `>`', () => {
    const doctype = '<!DOCTYPE r [ <!ENTITY e "a>b"> ]>';
    expect(events(`${doctype}<r>x</r>`)).toEqual(['<r{}>', 'x', '</r>']);
  });
});
