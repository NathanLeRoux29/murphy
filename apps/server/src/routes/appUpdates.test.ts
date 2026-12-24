import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apiErrorSchema, appReleaseSchema } from '@murphy/shared';
import { describe, expect, it, onTestFinished } from 'vitest';
import { buildTestApp, type TestApp, type TestAppOverrides } from '../../test/helpers.js';

const APK = Buffer.from('faux APK de Murphy, quelques octets seulement\n');
const SHA256 = createHash('sha256').update(APK).digest('hex');
const RELEASE = { version: '0.1.512', versionCode: 512, size: APK.length, sha256: SHA256 };
const NO_VERSION = 'Aucune version de l’appli à proposer.';

/** A folder of its own, removed after the test. */
function temporaryDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-apk-'));
  onTestFinished(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

/** The folder of the APKs as `deploy/murphy-apk` leaves it: the APK, then `latest.json`. */
function releaseDir(latest: unknown = { ...RELEASE, commit: 'f'.repeat(40), builtAt: 'x' }) {
  const dir = temporaryDir();
  fs.writeFileSync(path.join(dir, 'murphy-0.1.512.apk'), APK);
  fs.writeFileSync(
    path.join(dir, 'latest.json'),
    typeof latest === 'string' ? latest : JSON.stringify(latest),
  );
  return dir;
}

async function appWith(dir: string | undefined, overrides: TestAppOverrides = {}) {
  return buildTestApp({
    ...overrides,
    env: dir === undefined ? {} : { APP_UPDATES_DIR: dir },
  });
}

function get(test: TestApp, url: string) {
  return test.app.inject({ method: 'GET', url, headers: test.authHeaders });
}

async function expectNoVersion(test: TestApp, url: string): Promise<void> {
  const response = await get(test, url);
  expect(response.statusCode).toBe(404);
  expect(apiErrorSchema.parse(response.json()).error).toEqual({
    code: 'not_found',
    message: NO_VERSION,
  });
}

describe('GET /app/latest', () => {
  it('gives the version, its code, the size and the fingerprint of the last APK', async () => {
    const test = await appWith(releaseDir());
    const response = await get(test, '/app/latest');
    expect(response.statusCode).toBe(200);
    // The commit and the date of the build stay on the PC.
    expect(response.json()).toEqual(RELEASE);
    expect(appReleaseSchema.parse(response.json())).toEqual(RELEASE);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('reads latest.json at each call: a new build is offered at once', async () => {
    const dir = releaseDir();
    const test = await appWith(dir);
    expect((await get(test, '/app/latest')).json()).toEqual(RELEASE);
    const next = { ...RELEASE, version: '0.1.513', versionCode: 513 };
    fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(next));
    expect((await get(test, '/app/latest')).json()).toEqual(next);
  });

  it('has no version without APP_UPDATES_DIR', async () => {
    await expectNoVersion(await appWith(undefined), '/app/latest');
  });

  it('has no version when the folder or latest.json is not there', async () => {
    await expectNoVersion(await appWith(path.join(temporaryDir(), 'absent')), '/app/latest');
    await expectNoVersion(await appWith(temporaryDir()), '/app/latest');
  });

  it.each([
    ['not JSON', '{ "version": '],
    ['empty', ''],
    ['an array', '[]'],
    ['a version with a path', { ...RELEASE, version: '../0.1.512' }],
    ['a version that is not its code', { ...RELEASE, versionCode: 511 }],
    ['a fingerprint missing', { ...RELEASE, sha256: undefined }],
  ])('has no version when latest.json is %s', async (_label, latest) => {
    await expectNoVersion(await appWith(releaseDir(latest)), '/app/latest');
  });

  it('has no version when latest.json is too large to be one', async () => {
    const latest = JSON.stringify({ ...RELEASE, padding: 'x'.repeat(64 * 1024) });
    await expectNoVersion(await appWith(releaseDir(latest)), '/app/latest');
  });

  it('has no version when latest.json is a link, or a folder', async () => {
    const elsewhere = releaseDir();
    const linked = temporaryDir();
    fs.symlinkSync(path.join(elsewhere, 'latest.json'), path.join(linked, 'latest.json'));
    await expectNoVersion(await appWith(linked), '/app/latest');
    const folder = temporaryDir();
    fs.mkdirSync(path.join(folder, 'latest.json'));
    await expectNoVersion(await appWith(folder), '/app/latest');
  });

  it('logs why latest.json is not read, never what it holds', async () => {
    const lines: string[] = [];
    const test = await appWith(releaseDir('{ "secret": "zqxjkv"'), {
      logLevel: 'warn',
      loggerStream: { write: (line) => void lines.push(line) },
    });
    await expectNoVersion(test, '/app/latest');
    expect(lines.map((line) => JSON.parse(line) as unknown)).toContainEqual(
      expect.objectContaining({ reason: 'invalid' }),
    );
    expect(lines.join('\n')).not.toContain('zqxjkv');
  });

  it('needs the access code', async () => {
    const test = await appWith(releaseDir());
    const response = await test.app.inject({ method: 'GET', url: '/app/latest' });
    expect(response.statusCode).toBe(401);
  });
});

describe('GET /app/apk/:versionCode', () => {
  it('serves the APK of latest.json, with its type and its length', async () => {
    const test = await appWith(releaseDir());
    const response = await get(test, '/app/apk/512');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(response.headers['content-length']).toBe(String(APK.length));
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload.equals(APK)).toBe(true);
  });

  it.each(['511', '513', '0512', 'abc', '-512', '512.0', '1e3'])(
    'serves nothing for %j, which is not the version of latest.json',
    async (versionCode) => {
      await expectNoVersion(await appWith(releaseDir()), `/app/apk/${versionCode}`);
    },
  );

  it('serves nothing without APP_UPDATES_DIR or latest.json', async () => {
    await expectNoVersion(await appWith(undefined), '/app/apk/512');
    const dir = temporaryDir();
    fs.writeFileSync(path.join(dir, 'murphy-0.1.512.apk'), APK);
    await expectNoVersion(await appWith(dir), '/app/apk/512');
  });

  it('serves nothing when the APK is not there', async () => {
    const dir = releaseDir();
    fs.rmSync(path.join(dir, 'murphy-0.1.512.apk'));
    await expectNoVersion(await appWith(dir), '/app/apk/512');
  });

  it('serves nothing when the APK is not the size latest.json announces', async () => {
    const dir = releaseDir({ ...RELEASE, size: APK.length + 1 });
    await expectNoVersion(await appWith(dir), '/app/apk/512');
  });

  it('never follows a link put in the place of the APK, even to a file of the right size', async () => {
    const outside = temporaryDir();
    fs.writeFileSync(path.join(outside, 'secret'), APK);
    const dir = releaseDir();
    fs.rmSync(path.join(dir, 'murphy-0.1.512.apk'));
    fs.symlinkSync(path.join(outside, 'secret'), path.join(dir, 'murphy-0.1.512.apk'));
    await expectNoVersion(await appWith(dir), '/app/apk/512');
  });

  it('serves nothing when the APK is a folder', async () => {
    const dir = releaseDir();
    fs.rmSync(path.join(dir, 'murphy-0.1.512.apk'));
    fs.mkdirSync(path.join(dir, 'murphy-0.1.512.apk'));
    await expectNoVersion(await appWith(dir), '/app/apk/512');
  });

  it(
    'never waits on a pipe put in the place of latest.json or of the APK',
    { timeout: 3000 },
    async () => {
      const piped = temporaryDir();
      execFileSync('mkfifo', [path.join(piped, 'latest.json')]);
      await expectNoVersion(await appWith(piped), '/app/latest');
      const dir = releaseDir();
      fs.rmSync(path.join(dir, 'murphy-0.1.512.apk'));
      execFileSync('mkfifo', [path.join(dir, 'murphy-0.1.512.apk')]);
      await expectNoVersion(await appWith(dir), '/app/apk/512');
    },
  );

  it('never serves another file of the folder, whatever the address asks', async () => {
    const dir = releaseDir();
    fs.writeFileSync(path.join(dir, 'murphy-dev-abcdef.apk'), APK);
    for (const url of [
      '/app/apk/..%2Flatest.json',
      '/app/apk/murphy-dev-abcdef.apk',
      '/app/apk/..%2F..%2Fetc%2Fpasswd',
    ]) {
      await expectNoVersion(await appWith(dir), url);
    }
  });

  it('needs the access code', async () => {
    const test = await appWith(releaseDir());
    const response = await test.app.inject({ method: 'GET', url: '/app/apk/512' });
    expect(response.statusCode).toBe(401);
  });

  it('writes the version and the size in the log, never the fingerprint nor the folder', async () => {
    const lines: string[] = [];
    const dir = releaseDir();
    const test = await appWith(dir, {
      logLevel: 'info',
      loggerStream: { write: (line) => void lines.push(line) },
    });
    expect((await get(test, '/app/apk/512')).statusCode).toBe(200);
    const served = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(served).toContainEqual(
      expect.objectContaining({ version: '0.1.512', size: APK.length }),
    );
    const log = lines.join('\n');
    expect(log).not.toContain(SHA256);
    expect(log).not.toContain(dir);
  });
});
