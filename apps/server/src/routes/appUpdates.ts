import { APK_CONTENT_TYPE, type AppRelease } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { openReleaseApk, readLatestRelease } from '../appUpdates/release.js';
import { notFound } from '../errors.js';

interface AppUpdateRoutesOptions {
  /** The folder of the APKs and of their `latest.json`; `null`: no version is ever offered. */
  dir: string | null;
}

const NO_VERSION = 'Aucune version de l’appli à proposer.';

/** A `versionCode` as the app writes it: digits, without a leading zero. */
const VERSION_CODE = /^[1-9]\d{0,9}$/;

/**
 * The last version of the app built on the PC (`deploy/murphy-apk`): what it is, then its APK.
 * Only the version of `latest.json` is ever served, under the name it gives.
 */
export const appUpdateRoutes: FastifyPluginCallback<AppUpdateRoutesOptions> = (
  app,
  { dir },
  done,
) => {
  async function latest(): Promise<AppRelease> {
    const release = dir === null ? undefined : await readLatestRelease(dir, app.log);
    if (release === undefined) throw notFound(NO_VERSION);
    return release;
  }

  app.get('/app/latest', async (_request, reply): Promise<AppRelease> => {
    const release = await latest();
    void reply.header('cache-control', 'no-store');
    return release;
  });

  app.get('/app/apk/:versionCode', async (request, reply) => {
    const { versionCode } = request.params as { versionCode?: unknown };
    if (typeof versionCode !== 'string' || !VERSION_CODE.test(versionCode)) {
      throw notFound(NO_VERSION);
    }
    const release = await latest();
    if (String(release.versionCode) !== versionCode || dir === null) throw notFound(NO_VERSION);
    const apk = await openReleaseApk(dir, release);
    if (apk === undefined) throw notFound(NO_VERSION);
    request.log.info({ version: release.version, size: apk.size }, 'app apk served');
    return reply
      .type(APK_CONTENT_TYPE)
      .header('content-length', apk.size)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(apk.stream);
  });

  done();
};
