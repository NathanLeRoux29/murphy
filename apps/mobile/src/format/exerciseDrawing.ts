/**
 * The drawings of the catalog (Everkinetic, CC BY-SA 4.0) made for the dark theme: each one is a
 * white sheet with the figure cut out of it, and the figure's lines in dark grey. The sheet is
 * dropped and the lines take a light ink, so the figure stands on the frame's own background; the
 * frame is then cropped to the figure, which the drawings leave in a wide margin.
 */

/** A box in the drawing's own units. */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A drawing ready for `SvgXml`: recoloured, with the box of its figure and its own frame. */
export interface PreparedDrawing {
  xml: string;
  /** The box of every line drawn in ink, `undefined` when none could be read. */
  bounds: Bounds | undefined;
  /** The drawing's `viewBox`, `undefined` when it has none that can be read. */
  viewBox: Bounds | undefined;
}

/** The margin left around the figure, as a share of its larger side. */
const CROP_MARGIN = 0.04;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/u;
const SEPARATORS = /^[\s,]+/u;

/** Reads the numbers and commands of a path, one at a time. */
class PathReader {
  private rest: string;

  constructor(d: string) {
    this.rest = d;
  }

  private skip(): void {
    this.rest = this.rest.replace(SEPARATORS, '');
  }

  done(): boolean {
    this.skip();
    return this.rest === '';
  }

  /** The next command letter, if a command comes next. */
  command(): string | undefined {
    this.skip();
    const letter = this.rest[0];
    if (letter === undefined || !/^[MmLlHhVvCcSsQqTtAaZz]$/u.test(letter)) return undefined;
    this.rest = this.rest.slice(1);
    return letter;
  }

  /** Whether a number comes next: the command repeats. */
  hasNumber(): boolean {
    this.skip();
    return NUMBER.test(this.rest);
  }

  number(): number {
    this.skip();
    const match = NUMBER.exec(this.rest);
    if (match === null) throw new Error('nombre attendu');
    this.rest = this.rest.slice(match[0].length);
    return Number(match[0]);
  }

  /** An arc's flag: one `0` or `1`, which minified paths glue to what follows. */
  flag(): number {
    this.skip();
    const flag = this.rest[0];
    if (flag !== '0' && flag !== '1') throw new Error('drapeau attendu');
    this.rest = this.rest.slice(1);
    return Number(flag);
  }
}

/**
 * The box of a path: every point it passes through, with the control points of its curves (a box
 * slightly too large, never one that cuts a curve) and the ends of its arcs. `undefined` for a
 * path that cannot be read or draws nothing.
 */
export function pathBounds(d: string): Bounds | undefined {
  const reader = new PathReader(d);
  let box: Bounds | undefined;
  const add = (x: number, y: number) => {
    box =
      box === undefined
        ? { minX: x, minY: y, maxX: x, maxY: y }
        : {
            minX: Math.min(box.minX, x),
            minY: Math.min(box.minY, y),
            maxX: Math.max(box.maxX, x),
            maxY: Math.max(box.maxY, y),
          };
  };
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  // The last control point, reflected by `S` and `T`.
  let controlX = 0;
  let controlY = 0;
  let previous = '';
  try {
    while (!reader.done()) {
      let letter = reader.command();
      if (letter === undefined) {
        // Numbers without a command repeat the previous one; a path cannot start that way.
        if (previous === '' || previous.toLowerCase() === 'z' || !reader.hasNumber()) {
          return undefined;
        }
        // After a move, the repeated pairs are lines.
        letter = previous === 'M' ? 'L' : previous === 'm' ? 'l' : previous;
      }
      const kind = letter.toLowerCase();
      const relative = letter !== letter.toUpperCase();
      const dx = relative ? x : 0;
      const dy = relative ? y : 0;
      if (previous === '' && kind !== 'm') return undefined;
      const reflects =
        (kind === 's' && /[cs]/iu.test(previous)) || (kind === 't' && /[qt]/iu.test(previous));
      switch (kind) {
        case 'm':
          x = reader.number() + dx;
          y = reader.number() + dy;
          startX = x;
          startY = y;
          break;
        case 'l':
        case 't': {
          if (kind === 't') {
            controlX = reflects ? 2 * x - controlX : x;
            controlY = reflects ? 2 * y - controlY : y;
            add(controlX, controlY);
          }
          x = reader.number() + dx;
          y = reader.number() + dy;
          break;
        }
        case 'h':
          x = reader.number() + dx;
          break;
        case 'v':
          y = reader.number() + dy;
          break;
        case 'c':
        case 's':
        case 'q': {
          if (kind === 's') add(reflects ? 2 * x - controlX : x, reflects ? 2 * y - controlY : y);
          if (kind === 'c') add(reader.number() + dx, reader.number() + dy);
          controlX = reader.number() + dx;
          controlY = reader.number() + dy;
          add(controlX, controlY);
          x = reader.number() + dx;
          y = reader.number() + dy;
          break;
        }
        case 'a':
          reader.number();
          reader.number();
          reader.number();
          reader.flag();
          reader.flag();
          x = reader.number() + dx;
          y = reader.number() + dy;
          break;
        default:
          x = startX;
          y = startY;
      }
      add(x, y);
      previous = letter;
    }
  } catch {
    return undefined;
  }
  return box;
}

/** The named colours a drawing may use, by their lightness: from black (0) to white (1). */
const NAMED_LIGHTNESS: Readonly<Record<string, number>> = { white: 1, black: 0 };

/** The paints that draw nothing: they stay as they are. */
const NO_PAINT = /^(?:none|transparent)$/u;

/** The lightness of a colour that can be read (`#rgb`, `#rrggbb`, a few names), from 0 to 1. */
function lightness(color: string): number | undefined {
  const named = NAMED_LIGHTNESS[color];
  if (named !== undefined) return named;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/u.exec(color)?.[1];
  if (hex === undefined) return undefined;
  const full = hex.length === 3 ? hex.replace(/./gu, (digit) => digit + digit) : hex;
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map(
    (start) => parseInt(full.slice(start, start + 2), 16) / 255,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Whether a paint of the original drawing is drawn in ink once repainted: the dark lines and any
 * colour that cannot be read, not the white sheet (nor anything light) nor a paint that draws
 * nothing. `undefined`, a paint that is not set, is black.
 */
function inked(color: string | undefined): boolean {
  if (color === undefined) return true;
  const value = color.trim().toLowerCase();
  if (NO_PAINT.test(value)) return false;
  const light = lightness(value);
  return light === undefined || light <= 0.5;
}

/** The paint a colour of the original drawing takes: the ink, or `none`; see `inked`. */
function repaint(color: string, ink: string): string {
  const value = color.trim().toLowerCase();
  if (NO_PAINT.test(value)) return value;
  return inked(value) ? ink : 'none';
}

const TAG = /<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/gu;

/** Each attribute of a tag: its name, then its value between double quotes. */
const ATTRIBUTE = /\s([\w:-]+)\s*=\s*"([^"]*)"/gu;

/** The value of one attribute of a tag, by its whole name. */
function attribute(attributes: string, name: string): string | undefined {
  for (const [, key, value] of attributes.matchAll(ATTRIBUTE)) {
    if (key === name) return value;
  }
  return undefined;
}

/** The fill a style attribute sets, if any. */
function styleFill(attributes: string): string | undefined {
  return /fill\s*:\s*([^;"]+)/u.exec(attribute(attributes, 'style') ?? '')?.[1];
}

function readViewBox(xml: string): Bounds | undefined {
  const root = /<svg\b([^>]*)>/u.exec(xml)?.[1] ?? '';
  const numbers = (attribute(root, 'viewBox') ?? '')
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (numbers.length !== 4 || numbers.some((n) => !Number.isFinite(n))) return undefined;
  const [minX = 0, minY = 0, width = 0, height = 0] = numbers;
  return { minX, minY, maxX: minX + width, maxY: minY + height };
}

function union(boxes: readonly Bounds[]): Bounds | undefined {
  return boxes.reduce<Bounds | undefined>(
    (all, box) =>
      all === undefined
        ? box
        : {
            minX: Math.min(all.minX, box.minX),
            minY: Math.min(all.minY, box.minY),
            maxX: Math.max(all.maxX, box.maxX),
            maxY: Math.max(all.maxY, box.maxY),
          },
    undefined,
  );
}

/** The box of the paths drawn in ink: each fill inherited from the groups around it. */
function inkBounds(xml: string): Bounds | undefined {
  // What sets no fill is painted black: `undefined`, inked.
  const fills: (string | undefined)[] = [undefined];
  const boxes: Bounds[] = [];
  for (const [, closing, name, attributes = '', selfClosing] of xml.matchAll(TAG)) {
    if (closing === '/') {
      if (fills.length > 1) fills.pop();
      continue;
    }
    const fill = styleFill(attributes) ?? attribute(attributes, 'fill') ?? fills.at(-1);
    if (name === 'path' && inked(fill)) {
      const box = pathBounds(attribute(attributes, 'd') ?? '');
      if (box !== undefined) boxes.push(box);
    }
    if (selfClosing !== '/') fills.push(fill);
  }
  return union(boxes);
}

/**
 * Repaints a drawing of the catalog for the dark theme (see the module) and finds its figure.
 * The root takes the ink as its own fill: what sets none is drawn in ink, not in black.
 */
export function prepareDrawing(xml: string, ink: string): PreparedDrawing {
  const repainted = xml
    .replace(
      /(\s(?:fill|stroke)\s*=\s*")([^"]*)(")/gu,
      (_match, start: string, color: string, end: string) => start + repaint(color, ink) + end,
    )
    .replace(
      /\bstyle\s*=\s*"([^"]*)"/gu,
      (_match, style: string) =>
        `style="${style.replace(
          /\b(fill|stroke)\s*:\s*([^;]+)/gu,
          (_rule, property: string, color: string) => `${property}:${repaint(color, ink)}`,
        )}"`,
    );
  const root = /<svg\b[^>]*>/u.exec(repainted)?.[0] ?? '';
  const withInk =
    root === '' || attribute(root, 'fill') !== undefined
      ? repainted
      : repainted.replace(/<svg\b/u, `<svg fill="${ink}"`);
  return { xml: withInk, bounds: inkBounds(xml), viewBox: readViewBox(xml) };
}

function rounded(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/**
 * The `viewBox` that frames every figure given — the two positions of an exercise together, so
 * the figure does not jump from one to the other — with a small margin; `undefined` without any.
 */
export function cropViewBox(boxes: readonly Bounds[]): string | undefined {
  const box = union(boxes);
  if (box === undefined) return undefined;
  const margin = Math.max(box.maxX - box.minX, box.maxY - box.minY) * CROP_MARGIN;
  return [
    box.minX - margin,
    box.minY - margin,
    box.maxX - box.minX + 2 * margin,
    box.maxY - box.minY + 2 * margin,
  ]
    .map(rounded)
    .join(' ');
}

/** The width over the height of a frame without a crop: a figure lying down fits, standing too. */
export const DEFAULT_FRAME_RATIO = 1.15;

/**
 * The narrowest and widest frames: a figure standing gets a frame taller than wide, one lying down
 * a wide one, without the frame ever filling the screen nor shrinking to a strip.
 */
const MIN_FRAME_RATIO = 0.8;
const MAX_FRAME_RATIO = 1.4;

/**
 * The width over the height of the frame of an exercise: the shape of its crop (`cropViewBox`), so
 * that the figure fills the frame, kept between `MIN_FRAME_RATIO` and `MAX_FRAME_RATIO`.
 */
export function frameRatio(viewBox: string | undefined): number {
  const [, , width = 0, height = 0] = (viewBox ?? '').split(' ').map(Number);
  if (!(width > 0 && height > 0)) return DEFAULT_FRAME_RATIO;
  return Math.min(MAX_FRAME_RATIO, Math.max(MIN_FRAME_RATIO, width / height));
}
