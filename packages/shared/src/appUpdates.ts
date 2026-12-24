import { z } from 'zod';

/** The type of an APK, served by `GET /app/apk/:versionCode` and given to Android's installer. */
export const APK_CONTENT_TYPE = 'application/vnd.android.package-archive';

/** The highest `versionCode` Android accepts. */
export const MAX_APP_VERSION_CODE = 2_100_000_000;

/** The largest APK the server serves and the app downloads: Murphy weighs about 40 MB. */
export const MAX_APK_BYTES = 512 * 1024 * 1024;

/**
 * A version `X.Y.N` (`scripts/version.sh`): digits only, without a leading zero, so that it may
 * name a file (`murphy-0.1.N.apk`) and never a path.
 */
const VERSION = /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.([1-9]\d{0,9})$/;

/**
 * The last version of the app built on the PC, as `GET /app/latest` gives it: its version, its
 * Android `versionCode` (N of `0.1.N`), the size of its APK in bytes and the SHA-256 of the APK,
 * which the app checks once downloaded. Read from `latest.json`, whose other fields (`commit`,
 * `builtAt`) are dropped.
 */
export const appReleaseSchema = z
  .object({
    version: z.string().regex(VERSION),
    versionCode: z.int().min(1).max(MAX_APP_VERSION_CODE),
    size: z.int().min(1).max(MAX_APK_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .refine((release) => VERSION.exec(release.version)?.[1] === String(release.versionCode), {
    error: 'The patch of the version is not its versionCode.',
  });

export type AppRelease = z.infer<typeof appReleaseSchema>;
