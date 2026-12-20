/**
 * Tiny documents built by code for the tests of the documents: PDF, Word, spreadsheets, archives.
 * Their structure is that of real files, as small as they can be; no real document is used, and
 * none holds anything personal.
 */
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

import { encode } from 'jpeg-js';

/** A literal string of PDF: its parentheses and backslashes escaped. */
function pdfString(text: string): string {
  return `(${text.replace(/[\\()]/g, '\\$&')})`;
}

export interface PdfOptions {
  /** A password asked to open it: an `/Encrypt` dictionary whose key the empty password misses. */
  encrypted?: boolean;
  /** The pages the page tree claims (`/Count`): as many as it holds by default. */
  claimedPages?: number;
  /** Its pages point at objects that do not exist: no page can be opened. */
  missingPages?: boolean;
  /** A page without lines draws a grey rectangle (a drawing), instead of a grey picture. */
  vectorScans?: boolean;
}

/**
 * A PDF of one page per entry, each line of the page drawn with Helvetica (WinAnsi encoding: the
 * accents of French are one byte each); a page without lines draws a grey picture of 2 x 3
 * pixels over the page, as a scan draws its own (a grey rectangle with `vectorScans`).
 */
export function buildPdf(pages: readonly (readonly string[])[], options: PdfOptions = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const catalog = add('');
  const pageTree = add('');
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const picture = add(
    '<< /Type /XObject /Subtype /Image /Width 2 /Height 3 /ColorSpace /DeviceGray ' +
      '/BitsPerComponent 8 /Length 6 >>\nstream\n\x80\x80\x80\x80\x80\x80\nendstream',
  );
  const kids = pages.map((lines) => {
    const scan =
      options.vectorScans === true
        ? '0.5 g 50 50 495 742 re f'
        : 'q 495 0 0 742 50 50 cm /Im1 Do Q';
    const content =
      lines.length === 0
        ? scan
        : `BT /F1 12 Tf 72 770 Td ${lines.map((line) => `${pdfString(line)} Tj 0 -16 Td`).join(' ')} ET`;
    const stream = add(
      `<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`,
    );
    return add(
      `<< /Type /Page /Parent ${String(pageTree)} 0 R /MediaBox [0 0 595 842] ` +
        `/Resources << /Font << /F1 ${String(font)} 0 R >> /XObject << /Im1 ${String(picture)} 0 R >> >> ` +
        `/Contents ${String(stream)} 0 R >>`,
    );
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${String(pageTree)} 0 R >>`;
  objects[pageTree - 1] =
    `<< /Type /Pages /Kids [${kids.map((kid) => `${String(options.missingPages === true ? kid + 1000 : kid)} 0 R`).join(' ')}] /Count ${String(options.claimedPages ?? kids.length)} >>`;
  const hex32 = (byte: string) => `<${byte.repeat(32)}>`;
  const encrypt = options.encrypted
    ? add(`<< /Filter /Standard /V 1 /R 2 /O ${hex32('ab')} /U ${hex32('cd')} /P -44 >>`)
    : undefined;

  let body = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets = objects.map((object, index) => {
    const offset = Buffer.byteLength(body, 'latin1');
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  const id = `<${'0123456789abcdef'.repeat(2)}>`;
  const encryption =
    encrypt === undefined ? '' : ` /Encrypt ${String(encrypt)} 0 R /ID [${id} ${id}]`;
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root ${String(catalog)} 0 R${encryption} >>\n`;
  body += `startxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

/**
 * A PDF of one page whose content is `size` blanks, compressed (FlateDecode): a few hundred
 * kilobytes that a reader unzips whole, the trap of a document small to send, huge to read.
 */
export function buildFlatePdf(size: number): Buffer {
  const content = deflateSync(Buffer.alloc(size, 0x20), { level: 9 });
  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Buffer): void => {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (body: string | (string | Buffer)[]): void => {
    offsets.push(length);
    push(`${String(offsets.length)} 0 obj\n`);
    for (const part of typeof body === 'string' ? [body] : body) push(part);
    push('\nendobj\n');
  };
  push('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << >> >>',
  );
  object([
    `<< /Length ${String(content.length)} /Filter /FlateDecode >>\nstream\n`,
    content,
    '\nendstream',
  ]);
  const xref = length;
  push(`xref\n0 ${String(offsets.length + 1)}\n0000000000 65535 f \n`);
  push(offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join(''));
  push(
    `trailer\n<< /Size ${String(offsets.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`,
  );
  return Buffer.concat(parts);
}

/** A picture a page of `buildPicturePdf` draws. */
export interface PdfPicture {
  /** Where the page draws it: the matrix of its `cm`, `[a b c d e f]`. */
  matrix: readonly number[];
  /** Its dictionary, without its type nor its length: `/Width 2 /Height 2 …`. */
  dictionary: string;
  /** Its stream, as it is written. */
  data: Uint8Array;
}

/** A page of `buildPicturePdf`: the pictures it draws, in order, and what it draws first. */
export interface PdfPicturePage {
  pictures: readonly PdfPicture[];
  /** Drawn before the pictures: a drawing (`0 0 1 rg 10 10 100 100 re f`), say. */
  before?: string;
  /** `[0 0 595 842]` by default. */
  mediaBox?: readonly number[];
  /** How the page is shown, turned clockwise (`/Rotate`): not turned by default. */
  rotate?: number;
}

/**
 * A PDF whose pages draw pictures, as a scanner writes them; any bytes in their streams. A picture
 * given twice on a page is written once, and drawn twice.
 */
export function buildPicturePdf(pages: readonly PdfPicturePage[]): Buffer {
  const objects: (string | Buffer)[] = [];
  const add = (body: string | Buffer): number => objects.push(body);
  const stream = (dictionary: string, data: Uint8Array): Buffer =>
    Buffer.concat([
      Buffer.from(`<< ${dictionary} /Length ${String(data.length)} >>\nstream\n`, 'latin1'),
      data,
      Buffer.from('\nendstream', 'latin1'),
    ]);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  const kids = pages.map((page) => {
    // A picture given more than once is written once, drawn as many times.
    const written = new Map<PdfPicture, string>();
    for (const picture of page.pictures) {
      if (written.has(picture)) continue;
      const id = add(stream(`/Type /XObject /Subtype /Image ${picture.dictionary}`, picture.data));
      written.set(picture, `Im${String(id)}`);
    }
    const names = [...written.values()].map((name) => `/${name} ${name.slice(2)} 0 R`);
    const draws = page.pictures.map(
      (picture) => `q ${picture.matrix.join(' ')} cm /${written.get(picture) ?? ''} Do Q`,
    );
    const content = Buffer.from([page.before ?? '', ...draws].join('\n'), 'latin1');
    const contents = add(stream('', content));
    return add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [${(page.mediaBox ?? [0, 0, 595, 842]).join(' ')}] ` +
        `/Rotate ${String(page.rotate ?? 0)} ` +
        `/Resources << /XObject << ${names.join(' ')} >> >> /Contents ${String(contents)} 0 R >>`,
    );
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${String(kid)} 0 R`).join(' ')}] /Count ${String(kids.length)} >>`;
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = parts[0]?.length ?? 0;
  const offsets = objects.map((object, index) => {
    const offset = length;
    const part = Buffer.concat([
      Buffer.from(`${String(index + 1)} 0 obj\n`, 'latin1'),
      typeof object === 'string' ? Buffer.from(object, 'latin1') : object,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    parts.push(part);
    length += part.length;
    return offset;
  });
  const xref =
    `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(length)}\n%%EOF\n`;
  parts.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(parts);
}

/** A JPEG picture of one colour, `width` x `height`, over the whole page, as a scanner writes it. */
export function jpegPicture(width: number, height: number, rgb: readonly number[]): PdfPicture {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < pixels.length; i += 4) pixels.set(rgb, i);
  return {
    matrix: [595, 0, 0, 842, 0, 0],
    dictionary: `/Width ${String(width)} /Height ${String(height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
    data: encode({ width, height, data: pixels }, 90).data,
  };
}

/** A picture of one colour, RGB, compressed (FlateDecode). */
export function flatePicture(
  width: number,
  height: number,
  rgb: readonly number[],
  matrix: readonly number[] = [595, 0, 0, 842, 0, 0],
): PdfPicture {
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < pixels.length; i += 3) pixels.set(rgb, i);
  return {
    matrix,
    dictionary: `/Width ${String(width)} /Height ${String(height)} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode`,
    data: deflateSync(pixels),
  };
}

/**
 * A black and white picture of 32 x 8 pixels as a fax or a scanner writes it (CCITT group 4): its
 * left half black, its right half white. Written once by Pillow (`compression='group4'`), from a
 * picture whose left half has its bits at 1: CCITT codes them as black runs.
 */
export const CCITT_PICTURE: PdfPicture = {
  matrix: [595, 0, 0, 842, 0, 0],
  dictionary:
    '/Width 32 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode ' +
    '/DecodeParms << /K -1 /Columns 32 /Rows 8 /BlackIs1 false >>',
  data: Buffer.from('26a0bfffffe0020020', 'hex'),
};

/**
 * The same picture in JBIG2, as scanners write it: a generic region coded in MMR (the group 4 of
 * CCITT, its black runs the bits at 1 of JBIG2), after the page's information; segments built
 * by hand, as no encoder of JBIG2 is at hand.
 */
export const JBIG2_PICTURE: PdfPicture = (() => {
  const segment = (number: number, type: number, data: Buffer): Buffer => {
    const header = Buffer.alloc(11);
    header.writeUInt32BE(number, 0);
    header.writeUInt8(type, 4);
    // No segment referred to; page 1.
    header.writeUInt8(0, 5);
    header.writeUInt8(1, 6);
    header.writeUInt32BE(data.length, 7);
    return Buffer.concat([header, data]);
  };
  const size = Buffer.alloc(8);
  size.writeUInt32BE(32, 0);
  size.writeUInt32BE(8, 4);
  // Width and height, resolutions unknown, no flag, no striping.
  const pageInformation = Buffer.concat([size, Buffer.alloc(11)]);
  // Width and height, at 0 x 0, replacing what is there; then its flags: MMR.
  const region = Buffer.concat([size, Buffer.alloc(9), Buffer.from([1]), CCITT_PICTURE.data]);
  return {
    matrix: [595, 0, 0, 842, 0, 0],
    dictionary:
      '/Width 32 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode',
    data: Buffer.concat([segment(0, 48, pageInformation), segment(1, 38, region)]),
  };
})();

/** An entry of a test archive, as `buildZip` writes it in both its headers. */
export interface ZipEntryOptions {
  /** The size the headers claim, uncompressed; the real one by default. */
  claimedSize?: number;
  /** Flag 0 of the headers: the entry is encrypted (its data is not, here). */
  encrypted?: boolean;
  /** The method of compression: 8 (deflate) by default, 0 for `mimetype`. */
  method?: number;
  /** Its local header and data written, but left out of the central directory: a hidden entry. */
  hidden?: boolean;
  /**
   * Flag 3: its sizes and CRC follow its data, in a data descriptor (with its signature, as most
   * writers put it, unless `false`), as a writer that streams its output writes them.
   */
  descriptor?: boolean | 'unsigned';
  /**
   * Its local header carries the ZIP64 extra field, as a writer that streams an entry whose size
   * it cannot know yet writes it (Python's `zipfile` with `force_zip64`): the sizes of its data
   * descriptor are then 8 bytes each.
   */
  zip64?: boolean;
  /** Bytes written after its data that no header announces. */
  trailing?: number;
}

/** An entry of `buildZipEntries`: its name, its content, and how it is written. */
export interface ZipEntry extends ZipEntryOptions {
  name: string;
  content: string | Uint8Array;
}

/** A 16-bit and a 32-bit little-endian number. */
function u16(value: number): Buffer {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value);
  return buffer;
}
function u32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value);
  return buffer;
}

/**
 * A ZIP archive of these entries, in this order (two may share a name), written byte by byte:
 * what the headers say can then be what a trap would say.
 */
export function buildZipEntries(entries: readonly ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const { name, content } = entry;
    const data = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const method = entry.method ?? (name === 'mimetype' ? 0 : 8);
    const stored = method === 0 ? data : deflateRawSync(data);
    const nameBytes = Buffer.from(name, 'utf8');
    const descriptor = entry.descriptor ?? false;
    // Bit 11: the name is UTF-8.
    const flags = (entry.encrypted === true ? 1 : 0) | (descriptor === false ? 0 : 0x8) | 0x800;
    const sizes = [u32(crc32(data)), u32(stored.length), u32(entry.claimedSize ?? data.length)];
    const zip64 = entry.zip64 === true;
    const u64 = (value: number) => Buffer.concat([u32(value), u32(0)]);
    const describedSizes = zip64
      ? [u32(crc32(data)), u64(stored.length), u64(entry.claimedSize ?? data.length)]
      : sizes;
    // ID 0x0001, 16 bytes: the two sizes, unknown yet (zero) in a local header written as a stream.
    const localExtra = zip64 ? Buffer.concat([u16(1), u16(16), Buffer.alloc(16)]) : Buffer.alloc(0);
    const common = (inLocal: boolean) =>
      Buffer.concat([
        u16(20),
        u16(flags),
        u16(method),
        u16(0),
        u16(0),
        ...(inLocal && descriptor !== false ? [u32(0), u32(0), u32(0)] : sizes),
        u16(nameBytes.length),
        u16(inLocal ? localExtra.length : 0),
      ]);
    const after =
      descriptor === false
        ? []
        : [...(descriptor === 'unsigned' ? [] : [u32(0x08074b50)]), ...describedSizes];
    const local = Buffer.concat([
      u32(0x04034b50),
      common(true),
      nameBytes,
      localExtra,
      stored,
      ...after,
      Buffer.alloc(entry.trailing ?? 0, 0x20),
    ]);
    if (entry.hidden !== true) {
      centrals.push(
        Buffer.concat([
          u32(0x02014b50),
          u16(20),
          common(false),
          u16(0),
          u16(0),
          u16(0),
          u32(0),
          u32(offset),
          nameBytes,
        ]),
      );
    }
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(centrals.length),
    u16(centrals.length),
    u32(central.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, central, end]);
}

/**
 * A ZIP archive of these files, text or bytes, compressed (the `mimetype` of ODF stored), each
 * written as its options say.
 */
export function buildZip(
  files: Record<string, string | Uint8Array>,
  options: Record<string, ZipEntryOptions> = {},
): Buffer {
  return buildZipEntries(
    Object.entries(files).map(([name, content]) => ({ name, content, ...options[name] })),
  );
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOCUMENT = `${R}/officeDocument`;

/** Characters that XML reads otherwise, escaped. */
function xmlEscape(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** A paragraph of a Word document: plain, a heading of a level, or an item of a list. */
export type WordParagraph =
  string | { heading: 1 | 2 | 3; text: string } | { bullet: string } | { numbered: string };

function wordParagraph(paragraph: WordParagraph): string {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`;
  if (typeof paragraph === 'string') return `<w:p>${run(paragraph)}</w:p>`;
  if ('heading' in paragraph) {
    return `<w:p><w:pPr><w:pStyle w:val="Titre${String(paragraph.heading)}"/></w:pPr>${run(paragraph.text)}</w:p>`;
  }
  const [numId, text] = 'bullet' in paragraph ? ['1', paragraph.bullet] : ['2', paragraph.numbered];
  return `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>${run(text)}</w:p>`;
}

/**
 * A Word document (.docx) of these paragraphs. Its headings use the style ids of a French Word
 * (`Titre1`), named `heading 1` as Word names them whatever its language. `pages`, when given, is
 * what Word wrote in `docProps/app.xml` at its last save.
 */
export function buildDocx(
  paragraphs: readonly WordParagraph[],
  options: {
    pages?: number;
    extra?: Record<string, string | Uint8Array>;
    /** Entries written after the others but left out of the central directory. */
    hidden?: Record<string, string | Uint8Array>;
  } = {},
): Buffer {
  const headingStyles = [1, 2, 3]
    .map(
      (level) =>
        `<w:style w:type="paragraph" w:styleId="Titre${String(level)}"><w:name w:val="heading ${String(level)}"/></w:style>`,
    )
    .join('');
  const level = (format: string) =>
    `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="%1."/></w:lvl>`;
  const files: Record<string, string | Uint8Array> = {
    '[Content_Types].xml':
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    '_rels/.rels':
      `${XML}<Relationships xmlns="${PACKAGE_RELS}">` +
      `<Relationship Id="rId1" Type="${OFFICE_DOCUMENT}" Target="word/document.xml"/>` +
      '</Relationships>',
    'word/_rels/document.xml.rels':
      `${XML}<Relationships xmlns="${PACKAGE_RELS}">` +
      `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/>` +
      '</Relationships>',
    'word/document.xml':
      `${XML}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
      paragraphs.map(wordParagraph).join('') +
      '</w:body></w:document>',
    'word/styles.xml': `${XML}<w:styles xmlns:w="${W}">${headingStyles}</w:styles>`,
    'word/numbering.xml':
      `${XML}<w:numbering xmlns:w="${W}">` +
      `<w:abstractNum w:abstractNumId="0">${level('bullet')}</w:abstractNum>` +
      `<w:abstractNum w:abstractNumId="1">${level('decimal')}</w:abstractNum>` +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
      '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
      '</w:numbering>',
    ...(options.pages === undefined
      ? {}
      : {
          'docProps/app.xml': `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>${String(options.pages)}</Pages></Properties>`,
        }),
    ...options.extra,
  };
  return buildZipEntries([
    ...Object.entries(files).map(([name, content]) => ({ name, content })),
    ...Object.entries(options.hidden ?? {}).map(([name, content]) => ({
      name,
      content,
      hidden: true,
    })),
  ]);
}

/** A cell of a test spreadsheet: a text, a number, a boolean, or a date (a number shown as one). */
type SheetCell = string | number | boolean | { date: number } | null;

export interface TestSheet {
  name: string;
  rows: readonly (readonly SheetCell[])[];
}

/** The letters of a column, from 0: A, B… Z, AA. */
function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/**
 * An Excel workbook (.xlsx) of these sheets. Texts go through the shared strings but those that
 * start with `inline:`, written in the cell itself; a date is its serial number, with the style of
 * a date (`numFmtId` 14).
 */
export function buildXlsx(sheets: readonly TestSheet[]): Buffer {
  const shared: string[] = [];
  const sheetXml = (sheet: TestSheet) => {
    const rows = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((cell, c) => {
            const ref = `${columnName(c)}${String(r + 1)}`;
            if (cell === null) return '';
            if (typeof cell === 'number') return `<c r="${ref}"><v>${String(cell)}</v></c>`;
            if (typeof cell === 'boolean')
              return `<c r="${ref}" t="b"><v>${cell ? '1' : '0'}</v></c>`;
            if (typeof cell === 'object')
              return `<c r="${ref}" s="1"><v>${String(cell.date)}</v></c>`;
            if (cell.startsWith('inline:')) {
              return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(cell.slice(7))}</t></is></c>`;
            }
            shared.push(cell);
            return `<c r="${ref}" t="s"><v>${String(shared.length - 1)}</v></c>`;
          })
          .join('');
        return `<row r="${String(r + 1)}">${cells}</row>`;
      })
      .join('');
    return `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  };
  const worksheets = Object.fromEntries(
    sheets.map((sheet, i) => [`xl/worksheets/sheet${String(i + 1)}.xml`, sheetXml(sheet)]),
  );
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  return buildZip({
    '[Content_Types].xml':
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '</Types>',
    '_rels/.rels': `${XML}<Relationships xmlns="${PACKAGE_RELS}"><Relationship Id="rId1" Type="${OFFICE_DOCUMENT}" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':
      `${XML}<workbook xmlns="${main}" xmlns:r="${R}"><sheets>` +
      sheets
        .map(
          (sheet, i) =>
            `<sheet name="${xmlEscape(sheet.name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`,
        )
        .join('') +
      '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      `${XML}<Relationships xmlns="${PACKAGE_RELS}">` +
      sheets
        .map(
          (_sheet, i) =>
            `<Relationship Id="rId${String(i + 1)}" Type="${R}/worksheet" Target="worksheets/sheet${String(i + 1)}.xml"/>`,
        )
        .join('') +
      `<Relationship Id="rIdS" Type="${R}/sharedStrings" Target="sharedStrings.xml"/>` +
      `<Relationship Id="rIdT" Type="${R}/styles" Target="styles.xml"/>` +
      '</Relationships>',
    ...worksheets,
    'xl/sharedStrings.xml':
      `${XML}<sst xmlns="${main}">` +
      shared.map((text) => `<si><t xml:space="preserve">${xmlEscape(text)}</t></si>`).join('') +
      '</sst>',
    'xl/styles.xml': `${XML}<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
  });
}

/** An OpenDocument spreadsheet (.ods) of these sheets; a date is an ISO day (`2026-12-19`). */
export function buildOds(
  sheets: readonly { name: string; rows: readonly (readonly (string | number | null)[])[] }[],
  options: { content?: string } = {},
): Buffer {
  const cell = (value: string | number | null) => {
    if (value === null) return '<table:table-cell/>';
    if (typeof value === 'number') {
      return `<table:table-cell office:value-type="float" office:value="${String(value)}"><text:p>${String(value)}</text:p></table:table-cell>`;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `<table:table-cell office:value-type="date" office:date-value="${value}"><text:p>${value.split('-').reverse().join('/')}</text:p></table:table-cell>`;
    }
    return `<table:table-cell office:value-type="string"><text:p>${xmlEscape(value)}</text:p></table:table-cell>`;
  };
  const tables = sheets
    .map(
      (sheet) =>
        `<table:table table:name="${xmlEscape(sheet.name)}">` +
        sheet.rows
          .map((row) => `<table:table-row>${row.map(cell).join('')}</table:table-row>`)
          .join('') +
        '</table:table>',
    )
    .join('');
  return buildZip({
    mimetype: 'application/vnd.oasis.opendocument.spreadsheet',
    'META-INF/manifest.xml': `${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/></manifest:manifest>`,
    'content.xml':
      options.content ??
      `${XML}<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`,
  });
}

/** The head of an OLE compound file, the container of old Office files and of encrypted ones. */
const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * A compound file as Office writes a document protected by a password: its stream
 * `EncryptedPackage`, named in UTF-16 in the directory. Only the parts the server looks at are
 * there; `encrypted: false` makes an old Word document (.doc) instead.
 */
export function buildCfb(options: { encrypted: boolean }): Buffer {
  const name = options.encrypted ? 'EncryptedPackage' : 'WordDocument';
  return Buffer.concat([
    Buffer.from(CFB_MAGIC),
    Buffer.alloc(504),
    Buffer.from(name, 'utf16le'),
    Buffer.alloc(64),
  ]);
}
