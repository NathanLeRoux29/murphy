import { describe, expect, it } from 'vitest';
import {
  APK_CONTENT_TYPE,
  appReleaseSchema,
  MAX_APP_VERSION_CODE,
  MAX_APK_BYTES,
} from './appUpdates';
import * as shared from './index';

const SHA256 = 'a'.repeat(64);
const release = { version: '0.1.512', versionCode: 512, size: 38_000_000, sha256: SHA256 };

describe('app release', () => {
  it('is exported by the package', () => {
    expect(shared.appReleaseSchema).toBe(appReleaseSchema);
    expect(shared.APK_CONTENT_TYPE).toBe('application/vnd.android.package-archive');
    expect(APK_CONTENT_TYPE).toBe('application/vnd.android.package-archive');
  });

  it('accepts a version, its code, its size and its fingerprint', () => {
    expect(appReleaseSchema.parse(release)).toEqual(release);
  });

  it('keeps only the four fields: the commit and the date of the build stay on the PC', () => {
    expect(
      appReleaseSchema.parse({ ...release, commit: 'f'.repeat(40), builtAt: '2026-12-24T10:00Z' }),
    ).toEqual(release);
  });

  it.each([
    ['a version that is not X.Y.N', { version: '0.1.512-dev' }],
    ['a version with a path in it', { version: '../0.1.512' }],
    ['a version with a slash', { version: '0.1/512' }],
    ['a version without its patch', { version: '0.1' }],
    ['a patch other than the code', { version: '0.1.511' }],
    ['a patch with a leading zero', { version: '0.1.0512' }],
    ['a code of zero', { version: '0.1.0', versionCode: 0 }],
    ['a code too high for Android', { versionCode: MAX_APP_VERSION_CODE + 1 }],
    ['a fractional code', { versionCode: 512.5 }],
    ['a code as text', { versionCode: '512' }],
    ['an empty file', { size: 0 }],
    ['a file too large', { size: MAX_APK_BYTES + 1 }],
    ['a fractional size', { size: 1.5 }],
    ['a fingerprint too short', { sha256: 'a'.repeat(63) }],
    ['a fingerprint in capitals', { sha256: 'A'.repeat(64) }],
    ['a fingerprint that is not hexadecimal', { sha256: 'g'.repeat(64) }],
  ])('refuses %s', (_label, change) => {
    expect(appReleaseSchema.safeParse({ ...release, ...change }).success).toBe(false);
  });

  it.each(['version', 'versionCode', 'size', 'sha256'])('refuses a release without %s', (key) => {
    const partial = Object.fromEntries(Object.entries(release).filter(([name]) => name !== key));
    expect(appReleaseSchema.safeParse(partial).success).toBe(false);
  });

  it('accepts the highest code Android allows', () => {
    const version = `0.1.${String(MAX_APP_VERSION_CODE)}`;
    expect(
      appReleaseSchema.parse({ ...release, version, versionCode: MAX_APP_VERSION_CODE })
        .versionCode,
    ).toBe(MAX_APP_VERSION_CODE);
  });
});
