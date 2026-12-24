import { constants as fsConstants, type ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { appReleaseSchema, type AppRelease } from '@murphy/shared';

/** The file `deploy/murphy-apk` writes last, by renaming, once the APK is in place. */
export const LATEST_FILE = 'latest.json';

/** A `latest.json` is a few lines: anything larger is not one, and is never read whole. */
const MAX_LATEST_BYTES = 4 * 1024;

/**
 * Read only, never through a link put in the place of the file, and without waiting: a pipe put
 * there would hold the opening, and a thread of the server, until something writes to it. On a
 * plain file `O_NONBLOCK` changes nothing; anything else is refused once opened (`isFile`).
 */
const READ_FLAGS = fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;

/** The name of the APK of a version: `murphy-0.1.N.apk`, digits only, never a path. */
const APK_NAME = /^murphy-\d+\.\d+\.\d+\.apk$/;

/** Why a `latest.json` that is there is not read: for the log, never its content. */
type UnreadableReason = 'not_a_file' | 'too_large' | 'invalid';

export interface ReleaseLog {
  warn(details: { reason: UnreadableReason }, message: string): void;
}

/** Opens `name` in `dir` as a plain file, never through a link; `undefined` when it cannot be. */
async function openPlainFile(dir: string, name: string): Promise<fs.FileHandle | undefined> {
  try {
    return await fs.open(path.join(dir, name), READ_FLAGS);
  } catch {
    // Absent, a link (ELOOP), unreadable: no file to give.
    return undefined;
  }
}

/**
 * The last version built on the PC, read and checked from `latest.json` in `dir` at each call;
 * `undefined` when there is none: no file, a link, a file too large or not a valid release (the
 * last cases are logged, without the content).
 */
export async function readLatestRelease(
  dir: string,
  log: ReleaseLog,
): Promise<AppRelease | undefined> {
  const handle = await openPlainFile(dir, LATEST_FILE);
  if (handle === undefined) return undefined;
  let reason: UnreadableReason;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      reason = 'not_a_file';
    } else if (stat.size > MAX_LATEST_BYTES) {
      reason = 'too_large';
    } else {
      const release = appReleaseSchema.safeParse(parseJson(await handle.readFile('utf8')));
      if (release.success) return release.data;
      reason = 'invalid';
    }
  } catch {
    // A folder in its place fails at the reading.
    reason = 'not_a_file';
  } finally {
    await handle.close();
  }
  log.warn({ reason }, 'latest.json unreadable: no version of the app offered');
  return undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The APK of a release, opened for reading: its content in a stream, and its size. */
export interface OpenedApk {
  stream: ReadStream;
  size: number;
}

/**
 * Opens the APK of `release` in `dir`: its name comes from the release alone
 * (`murphy-<version>.apk`), and must be a plain file of the announced size, never a link.
 * `undefined` otherwise. The stream closes the file once read, or destroyed.
 */
export async function openReleaseApk(
  dir: string,
  release: AppRelease,
): Promise<OpenedApk | undefined> {
  const name = `murphy-${release.version}.apk`;
  if (!APK_NAME.test(name)) return undefined;
  const handle = await openPlainFile(dir, name);
  if (handle === undefined) return undefined;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== release.size) {
      await handle.close();
      return undefined;
    }
    return { stream: handle.createReadStream(), size: stat.size };
  } catch {
    await handle.close();
    return undefined;
  }
}
