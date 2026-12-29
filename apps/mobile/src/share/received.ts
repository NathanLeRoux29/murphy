import { MAX_RECIPE_URL_LENGTH } from '@murphy/shared';

import type { PickedFile } from '../documents/accepted';

/** The extensions of the images a phone shares, for a file shared without a media type. */
const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'heic',
  'heif',
  'gif',
  'bmp',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A text field, `null` when missing or empty. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** A weight the module gives as a string of digits; `null` when it is not one. */
function bytes(value: unknown): number | null {
  const size = typeof value === 'string' && value !== '' ? Number(value) : NaN;
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}

/**
 * The files of a share to Murphy, as the Android module of expo-share-intent sends them (its
 * `onChange` event), in order. Each one is read through its `content://` address, given by the
 * app that shares, for the time of the share: the path in the phone's storage that comes with it
 * cannot be read by Murphy. A shared text, or anything unexpected, gives no file.
 */
export function readSharedFiles(value: unknown): PickedFile[] {
  if (!isRecord(value) || !Array.isArray(value['files'])) return [];
  return value['files'].flatMap((file: unknown) => {
    // With one file, the module slips its `"type" to "file"` pair into the list.
    if (!isRecord(file)) return [];
    const uri = text(file['contentUri']);
    if (uri === null) return [];
    return [
      {
        uri,
        name: text(file['fileName']) ?? 'document',
        mimeType: text(file['mimeType']),
        size: bytes(file['fileSize']),
      },
    ];
  });
}

/** The first web address of a text: up to a space, or a mark that cannot be part of it. */
const WEB_ADDRESS = /https?:\/\/[^\s<>"'«»]+/iu;

/** What often follows an address in a sentence, and is not part of it. */
const TRAILING: ReadonlySet<string> = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  '…',
  '’',
  '—',
  ')',
  ']',
  '}',
]);

/** The opening bracket of each closing one. */
const OPENING: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** How many times a character comes in a text. */
function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * The address without the punctuation that follows it in a sentence. A closing bracket stays
 * when it answers an opening one of the address (« …/wiki/Tarte_(dessert) »).
 */
function withoutTrailing(address: string): string {
  let end = address;
  for (;;) {
    const last = end.at(-1);
    if (last === undefined || !TRAILING.has(last)) return end;
    const opening = OPENING[last];
    if (opening !== undefined && countOf(end, opening) >= countOf(end, last)) return end;
    end = end.slice(0, -1);
  }
}

/**
 * The web address of a text shared to Murphy (#587), as the Android module of expo-share-intent
 * sends it: a page shared from the browser gives its address, alone or after its title. `null`
 * for files, a text without an address, or one longer than the notebook keeps.
 */
export function readSharedAddress(value: unknown): string | null {
  if (!isRecord(value) || value['type'] !== 'text') return null;
  const shared = text(value['text']);
  if (shared === null) return null;
  const match = WEB_ADDRESS.exec(shared)?.[0];
  const found = match === undefined ? undefined : withoutTrailing(match);
  if (found === undefined || found.length > MAX_RECIPE_URL_LENGTH) return null;
  return found;
}

/** A shared image becomes a photo of the message, the other files its documents. */
export function isSharedImage({ name, mimeType }: PickedFile): boolean {
  if (mimeType !== null) return mimeType.toLowerCase().startsWith('image/');
  const dot = name.lastIndexOf('.');
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}
