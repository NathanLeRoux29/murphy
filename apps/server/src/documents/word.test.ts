import { describe, expect, it } from 'vitest';

import { buildDocx, buildZip } from '../../test/documents.js';
import { DocumentError } from './errors.js';
import { extractWord, htmlToMarkdown } from './word.js';
import { openZip } from './zip.js';

const LIMITS = { maxEntries: 100, maxTotalBytes: 16 * 1024 * 1024 };

async function word(...args: Parameters<typeof buildDocx>) {
  const bytes = buildDocx(...args);
  return extractWord(await openZip(bytes, LIMITS));
}

describe('extractWord', () => {
  it('writes the headings and the lists in simple Markdown', async () => {
    const { text } = await word([
      { heading: 1, text: 'Contrat de location' },
      'Entre les soussignés.',
      { bullet: 'le bailleur' },
      { bullet: 'le locataire' },
      { heading: 2, text: 'Article 4' },
      { numbered: 'Préavis de trois mois.' },
      { numbered: 'Lettre recommandée.' },
    ]);
    expect(text).toBe(
      [
        '# Contrat de location',
        '',
        'Entre les soussignés.',
        '',
        '- le bailleur',
        '- le locataire',
        '',
        '## Article 4',
        '',
        '1. Préavis de trois mois.',
        '2. Lettre recommandée.',
      ].join('\n'),
    );
  });

  it('gives the pages Word counted at its last save, when it did', async () => {
    expect((await word(['a'], { pages: 4 })).pages).toBe(4);
    expect((await word(['a'])).pages).toBeUndefined();
  });

  it('keeps the text around a picture, even one missing from the archive', async () => {
    const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const drawing =
      '<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
      '<wp:docPr id="1" name="Image" descr="photo"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      '<a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill>' +
      '<a:blip r:embed="rIdImage"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
    const bytes = buildDocx(['a'], {
      extra: {
        'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${r}"><w:body><w:p><w:r><w:t>avant</w:t></w:r><w:r>${drawing}</w:r><w:r><w:t> après</w:t></w:r></w:p></w:body></w:document>`,
        'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImage" Type="${r}/image" Target="media/absente.png"/></Relationships>`,
      },
    });
    expect((await extractWord(await openZip(bytes, LIMITS))).text).toBe('avant après');
  });

  it('gives mammoth the measured entries only, never the bytes sent', async () => {
    const zip = await openZip(buildDocx(['Bonjour']), LIMITS);
    let given: Buffer | undefined;
    const spy: typeof zip = {
      ...zip,
      rebuild: () => (given = zip.rebuild()),
    };
    expect((await extractWord(spy)).text).toBe('Bonjour');
    expect(given).toBeDefined();
  });

  it('finds a document Word cannot have written unreadable', async () => {
    const bytes = buildZip({ '[Content_Types].xml': '<Types/>' });
    const failure = await extractWord(await openZip(bytes, LIMITS)).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DocumentError);
    expect((failure as DocumentError).reason).toBe('unreadable');
  });
});

describe('htmlToMarkdown', () => {
  it('writes a table row by row, its header apart', () => {
    expect(
      htmlToMarkdown(
        '<table><tr><td><p>Nom</p></td><td><p>Loyer</p></td></tr><tr><td><p>A | B</p></td><td><p>750 €</p></td></tr></table><p>Fin</p>',
      ),
    ).toBe(['| Nom | Loyer |', '| --- | --- |', '| A \\| B | 750 € |', '', 'Fin'].join('\n'));
  });

  it('keeps the text of links, emphasis and line breaks, never their markup', () => {
    expect(
      htmlToMarkdown(
        '<p>Voir <a href="https://exemple.test">le site</a>, <strong>vite</strong><br />et <em>bien</em> &amp; &lt;b&gt;.</p>',
      ),
    ).toBe('Voir le site, vite\net bien & <b>.');
  });

  it('indents the items of a list within a list', () => {
    expect(
      htmlToMarkdown(
        '<ul><li>un<ul><li>un bis</li></ul></li><li>deux</li></ul><ol><li>a</li></ol>',
      ),
    ).toBe(['- un', '  - un bis', '- deux', '', '1. a'].join('\n'));
  });
});
