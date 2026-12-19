import { createHash } from 'node:crypto';
import { cleanLine, trainingExerciseSchema } from '@murphy/shared';
import { z } from 'zod';
import type { ExerciseEntry } from '../db/exercises.js';

/*
 * The catalog of Everkinetic (github.com/everkinetic/data, CC BY-SA 4.0), as `exercises:import`
 * reads it: its `dist/exercises.json`, the French of `data/exercises.fr.json` over it, and the two
 * drawings of each exercise, `dist/svg/<id>-relaxation.svg` and `dist/svg/<id>-tension.svg`.
 *
 * Relaxation and tension are not the start and the end: they draw the worked muscle relaxed and
 * contracted. A curl or a row starts relaxed; a squat, a bench press or some push-ups start with
 * the bar or the body up, contracted, and go down first. The French file says, entry by entry, which drawing is
 * the start (`startDrawing`, relaxation by default); the other one is the end.
 */

/** The license of every entry of Everkinetic, and of its French adaptation. */
export const EVERKINETIC_LICENSE = 'CC BY-SA 4.0';

/** A refusal of the import, nothing written: its message is French, for the owner's terminal. */
export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

/** The namespace of the ids of the catalog: an id is the UUID version 5 of the slug in it. */
const EXERCISE_ID_NAMESPACE = Buffer.from('6f0c8a523d5e4b8e9a512c7e4d9b1f30', 'hex');

/** The id of an entry of the catalog, the same at every import: derived from its slug. */
export function exerciseIdFor(slug: string): string {
  const bytes = createHash('sha1').update(EXERCISE_ID_NAMESPACE).update(slug, 'utf8').digest();
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** An entry of `dist/exercises.json`, the fields the import reads; the others are left. */
const everkineticEntrySchema = z.object({
  id: z.string().regex(/^\d{4}$/),
  name: z.string().max(80).regex(SLUG),
  title: z.string(),
  primary: z.array(z.string()),
  secondary: z.array(z.string()),
  equipment: z.array(z.string()),
  steps: z.array(z.string()),
  svg: z.array(z.string()),
});

/** A text of the French file: one line, already clean, never empty. */
export const lineSchema = z.string().refine((text) => text !== '' && cleanLine(text) === text, {
  error: 'Not one clean line.',
});

/** The French of one exercise; `startDrawing` tells which drawing is its start. */
const exerciseTranslationSchema = z.strictObject({
  name: lineSchema,
  steps: z.array(lineSchema),
  mistakes: z.array(lineSchema),
  startDrawing: z.enum(['relaxation', 'tension']).optional(),
});

/**
 * `data/exercises.fr.json`: the French of the muscles and of the equipment, by their English
 * name lowercased, and of the exercises, by their slug. A slug missing stays English.
 */
export const exerciseTranslationsSchema = z.object({
  license: z.literal(EVERKINETIC_LICENSE),
  muscles: z.record(z.string(), lineSchema),
  equipment: z.record(z.string(), lineSchema),
  exercises: z.record(z.string().regex(SLUG), exerciseTranslationSchema),
});

export type ExerciseTranslations = z.infer<typeof exerciseTranslationsSchema>;

/**
 * The lock of a source of the catalog (`data/everkinetic.lock.json`,
 * `data/free-exercise-db.lock.json`): the repository, the commit the import is pinned to, and the
 * SHA-256 of every file it fetches, by path. A file without its sum is never imported.
 */
export const catalogLockSchema = z.strictObject({
  repository: z.string(),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  files: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
});

export type CatalogLock = z.infer<typeof catalogLockSchema>;

/** `data/everkinetic.lock.json`. */
export const everkineticLockSchema = catalogLockSchema;

export type EverkineticLock = CatalogLock;

/**
 * An image to fetch (`source`, in the repository) and where it goes (`target`, in the data): a
 * drawing of Everkinetic, or a photo of free-exercise-db.
 */
export interface CatalogDrawing {
  source: string;
  target: string;
}

const DRAWING = /^svg\/(\d{4})-(relaxation|tension)\.svg$/;

type DrawingKind = 'relaxation' | 'tension';

/**
 * The two drawings of an entry, by kind; `null` when it has fewer. Anything but two paths of its
 * own id, one of each kind, under `svg/`, is refused: the data are pinned, so this is no
 * Everkinetic.
 */
function drawingsOf(
  entry: z.infer<typeof everkineticEntrySchema>,
): Record<DrawingKind, string> | null {
  if (entry.svg.length < 2 && entry.svg.every((path) => DRAWING.test(path))) return null;
  const kinds = entry.svg.map((path) => {
    const match = DRAWING.exec(path);
    return match?.[1] === entry.id ? (match[2] as DrawingKind) : undefined;
  });
  if (entry.svg.length !== 2 || !kinds.includes('relaxation') || !kinds.includes('tension')) {
    throw new ImportError(`Everkinetic : chemin de dessin inattendu pour ${entry.name}.`);
  }
  return {
    relaxation: `dist/svg/${entry.id}-relaxation.svg`,
    tension: `dist/svg/${entry.id}-tension.svg`,
  };
}

/** An English text of Everkinetic as one line: its markup and entities removed. */
function englishLine(text: string): string {
  return cleanLine(
    text
      .replace(/<[^>]*>/gu, ' ')
      .replace(/&nbsp;/gu, ' ')
      .replace(/&amp;/gu, '&'),
  );
}

/** Terms (muscles, equipment) in French when the file has them, each one once. */
function terms(english: readonly string[], french: Record<string, string>): string[] {
  const keys = english.map((term) => englishLine(term).toLowerCase()).filter((term) => term !== '');
  return [...new Set(keys.map((term) => french[term] ?? term))];
}

/**
 * The entries of the catalog, from `dist/exercises.json` (`upstream`) and the French file, and
 * the drawings to fetch. A slug given twice keeps its first entry. Every entry passes the shared
 * schema, or the whole catalog is refused.
 */
export function buildCatalog(
  upstream: unknown,
  translations: ExerciseTranslations,
): { entries: ExerciseEntry[]; drawings: CatalogDrawing[] } {
  const parsed = z.array(everkineticEntrySchema).safeParse(upstream);
  if (!parsed.success) {
    throw new ImportError("Everkinetic : le fichier des exercices n'a pas la forme attendue.");
  }
  const entries: ExerciseEntry[] = [];
  const drawings: CatalogDrawing[] = [];
  const seen = new Set<string>();
  for (const source of parsed.data) {
    if (seen.has(source.name)) continue;
    seen.add(source.name);
    const slug = source.name;
    const french = translations.exercises[slug];
    const pair = drawingsOf(source);
    const images =
      pair === null
        ? null
        : { start: `exercises/${slug}-start.svg`, end: `exercises/${slug}-end.svg` };
    const english = {
      name: englishLine(source.title),
      primaryMuscles: terms(source.primary, {}),
      secondaryMuscles: terms(source.secondary, {}),
      equipment: terms(source.equipment, {}),
    };
    const exercise = trainingExerciseSchema.safeParse({
      id: exerciseIdFor(slug),
      slug,
      name: french?.name ?? english.name,
      translated: french !== undefined,
      primaryMuscles: terms(source.primary, translations.muscles),
      secondaryMuscles: terms(source.secondary, translations.muscles),
      equipment: terms(source.equipment, translations.equipment),
      level: null,
      source: 'everkinetic',
      steps: french?.steps ?? source.steps.map(englishLine).filter((step) => step !== ''),
      mistakes: french?.mistakes ?? [],
      images,
      license: EVERKINETIC_LICENSE,
    });
    if (!exercise.success) {
      throw new ImportError(`Everkinetic : l'exercice ${slug} est invalide.`);
    }
    entries.push({ exercise: exercise.data, english });
    if (pair !== null && images !== null) {
      const start = french?.startDrawing ?? 'relaxation';
      const end = start === 'relaxation' ? 'tension' : 'relaxation';
      drawings.push(
        { source: pair[start], target: images.start },
        { source: pair[end], target: images.end },
      );
    }
  }
  return { entries, drawings };
}

/**
 * The elements a drawing may hold: shapes, groups, gradients, clips, a title, a style, and `use`
 * pointing inside the drawing. A name with a prefix (`s:script`) is none of them: an allow list,
 * not a deny list, so that no spelling of a forbidden element gets through.
 */
const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'title',
  'desc',
  'style',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'use',
]);

/**
 * Every element name, opening or closing, whole: up to a blank of XML (space, tab, line break),
 * `/` or `>`. Any other character belongs to the name for XML (U+FEFF, U+1680…): the file is
 * ASCII anyway (`PLAIN_TEXT`). `<!…` and `<?…` are left to `UNSAFE_SVG`.
 */
const ELEMENT_NAME = /<\/?([^ \t\r\n/>!?]+)/gu;

/** Printable ASCII, tabs and line breaks: no other character, nor any other control. */
const PLAIN_TEXT = /^[\t\r\n\x20-\x7E]*$/u;

/**
 * The XML declaration, the only processing instruction a drawing may start with: `xml` then a
 * blank (`<?xml-stylesheet` is another one), and UTF-8 if it names an encoding.
 */
const XML_DECLARATION = /^<\?xml[ \t\r\n][^>]*\?>/u;
const DECLARED_ENCODING = /\bencoding[ \t\r\n]*=[ \t\r\n]*(["'])([^"']*)\1/u;

/** The XML declaration set apart, if any: `undefined` when the file starts with another one. */
function withoutDeclaration(text: string): string | undefined {
  if (!text.startsWith('<?')) return text;
  const declaration = XML_DECLARATION.exec(text)?.[0];
  if (declaration === undefined) return undefined;
  const encoding = DECLARED_ENCODING.exec(declaration)?.[2];
  if (encoding !== undefined && encoding.toLowerCase() !== 'utf-8') return undefined;
  return text.slice(declaration.length);
}

/** A `use` element, its start tag whole. */
const USE_TAG = /<use\b[^>]*>/gu;

/** A link to an element of the drawing itself (`#id`), the only one a drawing may hold. */
const INTERNAL_HREF = /\s(?:xlink:)?href\s*=\s*(["'])#[A-Za-z0-9_-]+\1/gu;

/**
 * What a drawing may not hold, once its internal links are set aside: a handler, a link or a
 * reference to anything outside it (`href`, `src`, `url(`, `image-set`, `@import`), a DTD, its
 * entities, a CDATA section or a processing instruction, and the escapes that would hide one of them from this list (`&#`
 * in XML, `\` in CSS).
 */
const UNSAFE_SVG =
  /<\?|<script|<foreignobject|<iframe|<image|<!doctype|<!entity|<!\[cdata|\son[a-z]+\s*=|href|src|url\(|image-set|javascript:|@import|&#|\\/iu;

/**
 * Whether a file is a plain SVG drawing: UTF-8 text in printable ASCII (`PLAIN_TEXT`), an `<svg>`
 * root (after an XML declaration in UTF-8, if any) closed at its end, every element among
 * `ALLOWED_ELEMENTS`, every `use` pointing inside the drawing, and nothing `UNSAFE_SVG` lists.
 */
export function isSafeSvg(data: Buffer): boolean {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return false;
  }
  // The decoder removed a byte order mark at the start, if any.
  if (!PLAIN_TEXT.test(text)) return false;
  const rest = withoutDeclaration(text.replace(/^[ \t\r\n]+/u, ''));
  if (rest === undefined) return false;
  const body = rest.replace(/^[ \t\r\n]+/u, '');
  if (!/^<svg[ \t\r\n>]/u.test(body) || !/<\/svg>[ \t\r\n]*$/u.test(body)) return false;
  for (const [, name] of body.matchAll(ELEMENT_NAME)) {
    if (name === undefined || !ALLOWED_ELEMENTS.has(name)) return false;
  }
  for (const [tag] of body.matchAll(USE_TAG)) {
    if (!new RegExp(INTERNAL_HREF.source, 'u').test(tag)) return false;
  }
  return !UNSAFE_SVG.test(body.replace(INTERNAL_HREF, ' '));
}
