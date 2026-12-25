import { trainingExerciseSchema, type TrainingExercise } from '@murphy/shared';

import { createRawRequester, createRequester, validate, type ApiClientDeps } from './client';
import { ApiError, mediaTypeOf } from './errors';

/**
 * The client of the catalog of exercises (`/exercises`, #326): the exercise sheet reads an entry
 * and its two drawings. Same rules as the API client (access code, no redirect, timeout).
 */
export interface ExercisesClient {
  /** An entry of the catalog: its name, steps, mistakes, muscles and the paths of its drawings. */
  getExercise(id: string): Promise<TrainingExercise>;
  /** The drawing of the start (`0`) or of the end (`1`) of an entry, as SVG text. */
  getDrawing(id: string, position: 0 | 1): Promise<string>;
  /**
   * The photo of the start (`0`) or of the end (`1`) of a stretch of free-exercise-db, as JPEG
   * bytes: kept on the phone for the sheet without the network (#463). On screen, the image loads
   * it itself (`exercisePhotoSource`).
   */
  getPhoto(id: string, position: 0 | 1): Promise<Uint8Array>;
}

/** The drawings the client keeps, the most recently used last: a session holds 20 exercises. */
export const MAX_CACHED_DRAWINGS = 40;

/** The largest drawing the server serves (`MAX_DRAWING_BYTES`); a larger one is refused. */
const MAX_DRAWING_LENGTH = 256 * 1024;

/** The largest photo the server serves (`MAX_PHOTO_BYTES`); a larger one is refused. */
const MAX_PHOTO_LENGTH = 512 * 1024;

/** An SVG document: its root `<svg>`, after an XML declaration if any. */
const SVG_ROOT = /^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/u;

/**
 * What a drawing never holds, though the server already checked it at the import: anything that
 * would fetch from elsewhere (an image, a link out of the drawing, `url(…)`), a script.
 */
const UNSAFE_DRAWING =
  /<image|<foreignobject|<script|url\(|@import|javascript:|(?:^|[\s:])href\s*=\s*["'](?!#)/iu;

function exercisePath(id: string): string {
  return `/exercises/${encodeURIComponent(id)}`;
}

/**
 * The SVG text of a drawing the app shows, or `undefined`: too large, not an SVG document, or
 * holding what a drawing never holds. A drawing kept on the phone (#463) is checked the same way
 * as it is read again.
 */
export function safeDrawing(text: string): string | undefined {
  if (text.length > MAX_DRAWING_LENGTH || !SVG_ROOT.test(text)) return undefined;
  return UNSAFE_DRAWING.test(text) ? undefined : text;
}

/** The SVG text of a drawing, or `undefined` when the answer is not one the app shows. */
function drawingOf(response: Response, text: string): string | undefined {
  if (mediaTypeOf(response) !== 'image/svg+xml') return undefined;
  return safeDrawing(text);
}

/** Whether `bytes`, served as `response`, are a JPEG photo the app keeps. */
function isPhoto(response: Response, bytes: Uint8Array): boolean {
  return (
    mediaTypeOf(response) === 'image/jpeg' &&
    bytes.length <= MAX_PHOTO_LENGTH &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

export function createExercisesClient(deps: ApiClientDeps): ExercisesClient {
  const request = createRequester(deps);
  const send = createRawRequester(deps);
  // The drawings already read, with their tag: asked again with `If-None-Match`, a drawing that
  // did not change comes back as a `304`, without its body.
  const cache = new Map<string, { etag: string; text: string }>();

  function keep(path: string, etag: string, text: string): void {
    cache.delete(path);
    cache.set(path, { etag, text });
    if (cache.size > MAX_CACHED_DRAWINGS) {
      const [oldest] = cache.keys();
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  return {
    async getExercise(id) {
      const data = await request({
        method: 'GET',
        path: exercisePath(id),
        status: 200,
        conversationRoute: false,
      });
      return validate(trainingExerciseSchema, data);
    },
    async getDrawing(id, position) {
      const path = `${exercisePath(id)}/images/${String(position)}`;
      const kept = cache.get(path);
      const { response, text } = await send({
        method: 'GET',
        path,
        statuses: [200, 304],
        conversationRoute: false,
        ...(kept !== undefined && { headers: { 'if-none-match': kept.etag } }),
      });
      if (response.status === 304) {
        if (kept === undefined) throw new ApiError({ kind: 'invalid-response' });
        keep(path, kept.etag, kept.text);
        return kept.text;
      }
      const svg = drawingOf(response, text);
      if (svg === undefined) throw new ApiError({ kind: 'invalid-response' });
      const etag = response.headers.get('etag');
      if (etag === null) cache.delete(path);
      else keep(path, etag, svg);
      return svg;
    },
    async getPhoto(id, position) {
      const { response, bytes } = await send({
        method: 'GET',
        path: `${exercisePath(id)}/images/${String(position)}`,
        statuses: [200],
        conversationRoute: false,
        binary: true,
      });
      if (bytes === undefined || !isPhoto(response, bytes)) {
        throw new ApiError({ kind: 'invalid-response' });
      }
      return bytes;
    },
  };
}
