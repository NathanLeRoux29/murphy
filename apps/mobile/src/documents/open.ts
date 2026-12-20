import type { DocumentFile } from '@murphy/shared';
import { Directory, File, Paths } from 'expo-file-system';

import type { Settings } from '../api/client';
import { documentMediaType } from '../format/documents';

/**
 * What became of a touch on a document card: `failed` when the download did not end,
 * `open-failed` when the app chosen could not be started.
 */
export type OpenOutcome = 'opened' | 'no-app' | 'failed' | 'open-failed';

/** No app of the phone opens this type of file: said under the card. */
export const NO_APP_MESSAGE = 'Aucune appli du téléphone ne sait ouvrir ce document.';

/** The server did not give the file (offline, deleted): said under the card. */
export const DOWNLOAD_FAILED_MESSAGE = 'Ce document n’a pas pu être téléchargé.';

/** The app that opens the document failed to start: said under the card. */
export const OPEN_FAILED_MESSAGE = 'Ce document n’a pas pu être ouvert.';

/** The longest wait for a download, as for any call to the server (`api/client.ts`). */
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** The copies kept in the cache, the one being opened included: the most recent ones. */
const MAX_COPIES = 5;

/** The code expo-file-system gives when Android has no app for the file after all. */
const NO_APP_CODE = 'ERR_FILE_PREVIEW_UNSUPPORTED';

/** The most bytes of the name of a copy: well under the 255 bytes of a name on Android. */
const MAX_NAME_BYTES = 120;

/** The most bytes of an extension kept whole, dot included. */
const MAX_EXTENSION_BYTES = 16;

/** The bytes of a character in UTF-8. */
function utf8Bytes(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

/** The bytes of `text` in UTF-8. */
function byteLength(text: string): number {
  let bytes = 0;
  for (const character of text) bytes += utf8Bytes(character);
  return bytes;
}

/** The start of `text` that fits in `bytes` bytes of UTF-8, whole characters only. */
function fitting(text: string, bytes: number): string {
  let kept = '';
  let used = 0;
  for (const character of text) {
    used += utf8Bytes(character);
    if (used > bytes) break;
    kept += character;
  }
  return kept;
}

/**
 * The name of the copy of a document in the cache: the name the app that opens it shows. What
 * would make a path or break an address is replaced, a name that starts with a dot (hidden, or `..`)
 * gets `_` instead, and a name too long for the system is cut before its extension.
 */
export function cachedFileName(name: string): string {
  // eslint-disable-next-line no-control-regex -- the control characters are what is replaced
  const safe = name.replace(/[/\\:*?"<>|#%\u0000-\u001f\u007f]/gu, '_').replace(/^\./u, '_');
  if (safe === '') return 'document';
  const dot = safe.lastIndexOf('.');
  // An extension is short: a long « extension » is a part of the name, cut with it.
  const extension =
    dot > 0 && byteLength(safe.slice(dot)) <= MAX_EXTENSION_BYTES ? safe.slice(dot) : '';
  const base = extension === '' ? safe : safe.slice(0, dot);
  return fitting(base, MAX_NAME_BYTES - byteLength(extension)) + extension;
}

/** Deletes a copy that is not whole. One already gone is left as is. */
function discard(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Out of reach: the system clears the cache of an app anyway.
  }
}

/** When the copies of a folder were written, the latest one: 0 when unknown. */
function writtenAt(directory: Directory): number {
  let latest = 0;
  for (const entry of directory.list()) {
    if (entry instanceof File) latest = Math.max(latest, entry.lastModified ?? 0);
  }
  return latest;
}

/**
 * Keeps the most recent copies of documents in the cache (`MAX_COPIES`), the one of `kept`
 * included, and deletes the others: up to 20 Mo each.
 */
function pruneCopies(kept: string): void {
  try {
    const root = new Directory(Paths.cache, 'documents');
    if (!root.exists) return;
    const others = root
      .list()
      .flatMap((entry) =>
        entry instanceof Directory && entry.name !== kept
          ? [{ entry, time: writtenAt(entry) }]
          : [],
      )
      .sort((a, b) => b.time - a.time);
    for (const { entry } of others.slice(MAX_COPIES - 1)) entry.delete();
  } catch {
    // Out of reach: the system clears the cache of an app anyway.
  }
}

/**
 * The copy of a document in the cache, downloaded from the server (`GET /documents/:id`) with the
 * access code unless a whole copy is already there (a document never changes). `null` when the
 * server does not give it whole: no copy is left.
 */
async function cachedCopy(settings: Settings, document: DocumentFile): Promise<File | null> {
  const directory = new Directory(Paths.cache, 'documents', document.id);
  const file = new File(directory, cachedFileName(document.name));
  if (file.exists && file.size === document.bytes) return file;
  // A download that does not end stops, as any call to the server.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, DOWNLOAD_TIMEOUT_MS);
  try {
    directory.create({ intermediates: true, idempotent: true });
    await File.downloadFileAsync(
      `${settings.serverUrl}/documents/${encodeURIComponent(document.id)}`,
      file,
      {
        headers: { Authorization: `Bearer ${settings.accessToken}` },
        idempotent: true,
        signal: controller.signal,
      },
    );
  } catch {
    discard(file);
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (file.size === document.bytes) return file;
  discard(file);
  return null;
}

/**
 * Opens a document of a message with an app of the phone: downloaded first, then given to Android,
 * which shows its « Ouvrir avec » when several apps can (mockup of the documents, section 5).
 */
export async function openDocument(
  settings: Settings,
  document: DocumentFile,
): Promise<OpenOutcome> {
  pruneCopies(document.id);
  const file = await cachedCopy(settings, document);
  if (file === null) return 'failed';
  const options = { mimeType: documentMediaType(document) };
  try {
    if (!(await file.canPreview(options))) return 'no-app';
    await file.preview(options);
    return 'opened';
  } catch (error: unknown) {
    // Android found no app after all, or the app could not be started.
    const code = (error as { code?: unknown } | null)?.code;
    return code === NO_APP_CODE ? 'no-app' : 'open-failed';
  }
}
