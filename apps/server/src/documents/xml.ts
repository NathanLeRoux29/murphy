/**
 * A small XML reader for the parts of Office and OpenDocument files: one pass over the text,
 * element by element, without building a tree. Names lose their prefix (`w:t` is `t`): the
 * prefixes are the writer's choice. Only the five entities of XML and the numeric ones are
 * decoded; a DOCTYPE is skipped, its entities never expanded (no « billion laughs »). A document
 * cut in the middle of a tag ends there, quietly: the head of a large part is read that way.
 */
export interface XmlHandlers {
  /** An element opens (`selfClosing`: and closes at once). `false` stops the reading. */
  open?(name: string, attributes: Record<string, string>, selfClosing: boolean): unknown;
  /** An element closes. `false` stops the reading; anything else goes on. */
  close?(name: string): unknown;
  /** Text between two tags, decoded, or a CDATA section. `false` stops the reading. */
  text?(text: string): unknown;
}

const ENTITY = /&(#x[0-9a-f]+|#[0-9]+|lt|gt|amp|quot|apos);/giu;

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** The text with its entities decoded; an unknown one, or a code point out of range, kept. */
function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (whole, entity: string) => {
    const named = NAMED[entity];
    if (named !== undefined) return named;
    const code =
      entity[1] === 'x' || entity[1] === 'X'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The name without its prefix: `w:t` is `t`. */
function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/** Where a name ends: a space, `/`, `>` or `=`. */
function nameEnd(xml: string, from: number): number {
  let at = from;
  while (at < xml.length) {
    const code = xml.charCodeAt(at);
    if (isSpace(code) || code === 0x2f || code === 0x3e || code === 0x3d) break;
    at += 1;
  }
  return at;
}

function skipSpaces(xml: string, from: number): number {
  let at = from;
  while (at < xml.length && isSpace(xml.charCodeAt(at))) at += 1;
  return at;
}

/**
 * An opening tag from just after its `<`: its name, attributes, and where it ends; `undefined`
 * when the document stops inside it.
 */
function readTag(
  xml: string,
  from: number,
):
  | { name: string; attributes: Record<string, string>; selfClosing: boolean; end: number }
  | undefined {
  let at = nameEnd(xml, from);
  const name = localName(xml.slice(from, at));
  const attributes: Record<string, string> = {};
  for (;;) {
    at = skipSpaces(xml, at);
    if (at >= xml.length) return undefined;
    if (xml.startsWith('/>', at)) return { name, attributes, selfClosing: true, end: at + 2 };
    if (xml[at] === '>') return { name, attributes, selfClosing: false, end: at + 1 };
    const attributeEnd = nameEnd(xml, at);
    // A character that starts no name (a lone `=`, say): the tag is malformed.
    if (attributeEnd === at) return undefined;
    const attribute = localName(xml.slice(at, attributeEnd));
    at = skipSpaces(xml, attributeEnd);
    if (xml[at] !== '=') return undefined;
    at = skipSpaces(xml, at + 1);
    const quote = xml[at];
    if (quote !== '"' && quote !== "'") return undefined;
    const close = xml.indexOf(quote, at + 1);
    if (close === -1) return undefined;
    attributes[attribute] = decodeEntities(xml.slice(at + 1, close));
    at = close + 1;
  }
}

/** Reads the document, element by element, until its end or a handler's `false`. */
export function scanXml(xml: string, handlers: XmlHandlers): void {
  let at = 0;
  while (at < xml.length) {
    const lt = xml.indexOf('<', at);
    const textEnd = lt === -1 ? xml.length : lt;
    if (textEnd > at && handlers.text?.(decodeEntities(xml.slice(at, textEnd))) === false) return;
    if (lt === -1) return;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) return;
      at = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) return;
      if (handlers.text?.(xml.slice(lt + 9, end)) === false) return;
      at = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) return;
      at = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      // A DOCTYPE: its internal subset, if any, opens before its first `>` and ends with `]>`.
      // The `[` is looked for up to that `>` only, never in the rest of the document.
      const close = xml.indexOf('>', lt);
      if (close === -1) return;
      const subset = xml.slice(lt, close).indexOf('[');
      const end = subset === -1 ? close - 1 : xml.indexOf(']>', lt + subset);
      if (end === -1) return;
      at = end + 2;
    } else if (xml[lt + 1] === '/') {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) return;
      if (handlers.close?.(localName(xml.slice(lt + 2, end).trim())) === false) return;
      at = end + 1;
    } else {
      const tag = readTag(xml, lt + 1);
      if (tag === undefined) return;
      if (handlers.open?.(tag.name, tag.attributes, tag.selfClosing) === false) return;
      at = tag.end;
    }
  }
}
