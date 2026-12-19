import mammoth from 'mammoth';

import { DocumentError } from './errors.js';
import { scanXml } from './xml.js';
import type { ZipArchive } from './zip.js';

/** Pictures are never read: an empty `img`, which the Markdown leaves out. */
const NO_IMAGE = mammoth.images.imgElement(() => Promise.resolve({ src: '' }));

/** A line of the Markdown, and how it joins the previous one. */
interface Line {
  text: string;
  /**
   * A block comes after a blank line; the items of a list but the first, and the rows of a table
   * but the first, follow the previous line.
   */
  kind: 'block' | 'item' | 'row';
}

const HEADING = /^h([1-6])$/u;

/**
 * The HTML of mammoth as simple Markdown: headings (`#`), lists (`-`, `1.`, indented two spaces
 * a level), tables row by row (their first row as the header), paragraphs apart; links, emphasis
 * and pictures give their text only. mammoth writes well-formed HTML, its text escaped.
 */
export function htmlToMarkdown(html: string): string {
  const lines: Line[] = [];
  let current: string[] | undefined;
  let prefix = '';
  let kind: Line['kind'] = 'block';
  const lists: { ordered: boolean; count: number }[] = [];
  let row: string[] | undefined;
  let cell: string[] | undefined;
  let rowsInTable = 0;

  const flush = (): void => {
    if (current === undefined) return;
    const text = current.join('').trim();
    if (text !== '') lines.push({ text: `${prefix}${text}`, kind });
    current = undefined;
  };
  const start = (linePrefix: string, lineKind: Line['kind']): void => {
    flush();
    current = [];
    prefix = linePrefix;
    kind = lineKind;
  };

  scanXml(html, {
    open(name, _attributes, selfClosing) {
      const heading = HEADING.exec(name);
      if (cell !== undefined) {
        if (name === 'br' || (name === 'p' && cell.length > 0)) cell.push(' ');
        return;
      }
      if (heading !== null) {
        start(`${'#'.repeat(Number(heading[1]))} `, 'block');
      } else if (name === 'p') {
        // A paragraph of an item goes on with its line.
        if (current === undefined || lists.length === 0) start('', 'block');
      } else if (name === 'ul' || name === 'ol') {
        flush();
        lists.push({ ordered: name === 'ol', count: 0 });
      } else if (name === 'li') {
        const list = lists.at(-1);
        if (list === undefined) return;
        list.count += 1;
        const indent = '  '.repeat(lists.length - 1);
        // A list starts apart from what comes before it; a list within a list does not.
        const first = list.count === 1 && lists.length === 1;
        start(
          `${indent}${list.ordered ? `${String(list.count)}.` : '-'} `,
          first ? 'block' : 'item',
        );
      } else if (name === 'table') {
        flush();
        rowsInTable = 0;
      } else if (name === 'tr') {
        row = [];
      } else if ((name === 'td' || name === 'th') && !selfClosing) {
        cell = [];
      } else if (name === 'br') {
        current?.push('\n');
      }
    },
    close(name) {
      if (name === 'td' || name === 'th') {
        row?.push((cell ?? []).join('').replace(/\s+/gu, ' ').trim().replaceAll('|', '\\|'));
        cell = undefined;
      } else if (cell !== undefined) {
        return;
      } else if (name === 'tr' && row !== undefined) {
        lines.push({ text: `| ${row.join(' | ')} |`, kind: rowsInTable === 0 ? 'block' : 'row' });
        if (rowsInTable === 0) {
          lines.push({ text: `| ${row.map(() => '---').join(' | ')} |`, kind: 'row' });
        }
        rowsInTable += 1;
        row = undefined;
      } else if (name === 'ul' || name === 'ol') {
        flush();
        lists.pop();
      } else if (HEADING.test(name) || name === 'p' || name === 'li') {
        // An item's paragraph ends with the item.
        if (name !== 'p' || lists.length === 0) flush();
      }
    },
    text(text) {
      if (cell !== undefined) cell.push(text);
      else current?.push(text);
    },
  });
  flush();
  return lines
    .map(({ text, kind: lineKind }, i) => (i === 0 || lineKind !== 'block' ? text : `\n${text}`))
    .join('\n');
}

/** The pages Word counted at its last save (`docProps/app.xml`), when it did. */
function savedPages(zip: ZipArchive): number | undefined {
  const xml = zip.text('docProps/app.xml');
  if (xml === undefined) return undefined;
  let pages: number | undefined;
  let reading = false;
  scanXml(xml, {
    open(name, _attributes, selfClosing) {
      reading = name === 'Pages' && !selfClosing;
    },
    close() {
      reading = false;
    },
    text(text) {
      if (!reading) return;
      const count = Number(text.trim());
      if (Number.isInteger(count) && count >= 1) pages = count;
    },
  });
  return pages;
}

/**
 * The text of a Word document (.docx) in simple Markdown, read by mammoth: headings and lists
 * from the styles and numbering, tables row by row. Pictures are never read, nor any file outside
 * the archive. `pages` is what Word wrote at its last save, if it did. A document mammoth cannot
 * read is `unreadable`. mammoth reads the entries `zip` measured, rebuilt in an archive of their
 * own, never the bytes sent.
 */
export async function extractWord(
  zip: ZipArchive,
): Promise<{ text: string; pages: number | undefined }> {
  let html: string;
  try {
    // mammoth (JSZip) walks the archive its own way: it is given the measured entries only.
    const result = await mammoth.convertToHtml(
      { buffer: zip.rebuild() },
      { convertImage: NO_IMAGE, externalFileAccess: false },
    );
    html = result.value;
  } catch {
    throw new DocumentError('unreadable');
  }
  return { text: htmlToMarkdown(html), pages: savedPages(zip) };
}
