import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_APP_VERSION_CODE } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { LATEST_FILE } from '../src/appUpdates/release.js';

/**
 * The address of the test route that announces a version of the app (`POST { versionCode }`):
 * a fake APK of a few bytes, `murphy-0.1.<versionCode>.apk`, then its `latest.json`, as
 * `deploy/murphy-apk` leaves them. `DELETE` takes the version back: the app is up to date again.
 */
export const E2E_APP_UPDATE_ROUTE = '/e2e/app/update';

/** The fake APK of every version announced: Android's installer is never played. */
export const E2E_APK = Buffer.from('Faux APK de Murphy, pour les parcours de bout en bout.\n');

const announceSchema = z.object({ versionCode: z.int().min(1).max(MAX_APP_VERSION_CODE) });

/** The test routes of the versions of the app, in `dir`, the folder of `APP_UPDATES_DIR`. */
export function e2eAppUpdateRoutes(dir: string): FastifyPluginCallback {
  mkdirSync(dir, { recursive: true });
  const latest = join(dir, LATEST_FILE);
  return (app, _options, done) => {
    app.post(E2E_APP_UPDATE_ROUTE, (request, reply) => {
      const parsed = announceSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: { message: 'versionCode invalide.' } });
      }
      const { versionCode } = parsed.data;
      const version = `0.1.${String(versionCode)}`;
      writeFileSync(join(dir, `murphy-${version}.apk`), E2E_APK);
      const release = {
        version,
        versionCode,
        size: E2E_APK.length,
        sha256: createHash('sha256').update(E2E_APK).digest('hex'),
      };
      // Written last, by renaming, as the script does: never read half written.
      writeFileSync(`${latest}.tmp`, JSON.stringify(release));
      renameSync(`${latest}.tmp`, latest);
      return { ok: true };
    });
    app.delete(E2E_APP_UPDATE_ROUTE, () => {
      rmSync(latest, { force: true });
      return { ok: true };
    });
    done();
  };
}
