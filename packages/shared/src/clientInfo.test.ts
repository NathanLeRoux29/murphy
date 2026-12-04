import { describe, expect, it } from 'vitest';
import {
  APP_VERSION_HEADER,
  clientInfoSchema,
  clientInfoValueSchema,
  MAX_CLIENT_INFO_LENGTH,
  PLATFORM_HEADER,
} from './clientInfo';
import * as shared from './index';

describe('client info', () => {
  it('names the two headers the app sends with each message', () => {
    expect(APP_VERSION_HEADER).toBe('X-Murphy-App-Version');
    expect(PLATFORM_HEADER).toBe('X-Murphy-Platform');
  });

  it('is exported by the package', () => {
    expect(shared.APP_VERSION_HEADER).toBe(APP_VERSION_HEADER);
    expect(shared.clientInfoSchema).toBe(clientInfoSchema);
  });

  it('accepts a version and a system, trimmed', () => {
    expect(clientInfoSchema.parse({ appVersion: ' 0.4.0 ', platform: 'android 15' })).toEqual({
      appVersion: '0.4.0',
      platform: 'android 15',
    });
  });

  it('accepts neither: both are optional', () => {
    expect(clientInfoSchema.parse({})).toEqual({});
  });

  it.each([
    ['an empty value', ''],
    ['blanks', '   '],
    ['a line break', '0.4\n.0'],
    ['a tab', 'android\t15'],
    ['a zero-width space', '0.4.0\u200B'],
    ['a bidi override', '\u202Eandroid'],
    ['a value too long', 'a'.repeat(MAX_CLIENT_INFO_LENGTH + 1)],
    ['a list of values', ['0.4.0', '0.5.0']],
    ['a number', 4],
  ])('ignores %s, keeping the other value', (_, value) => {
    expect(clientInfoValueSchema.safeParse(value).success).toBe(false);
    expect(clientInfoSchema.parse({ appVersion: value, platform: 'android 15' })).toEqual({
      platform: 'android 15',
    });
    expect(clientInfoSchema.parse({ appVersion: '0.4.0', platform: value })).toEqual({
      appVersion: '0.4.0',
    });
  });

  it('accepts a value of the longest length', () => {
    const value = 'a'.repeat(MAX_CLIENT_INFO_LENGTH);
    expect(clientInfoValueSchema.parse(value)).toBe(value);
  });
});
