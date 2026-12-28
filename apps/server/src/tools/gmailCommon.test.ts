import { describe, expect, it, vi } from 'vitest';

import { migrationsFolder } from '../../test/helpers.js';
import { createDb, type Db } from '../db/client.js';
import { GoogleError } from '../google/http.js';
import { CALENDAR_SCOPE, GMAIL_SCOPE } from '../google/oauth.js';
import {
  createGmailAccount,
  gmailFailure,
  gmailOffered,
  isGmailTool,
  mailAddressText,
} from './gmailCommon.js';

const ACCOUNT = 'proprietaire@exemple.test';

function openDb(now: () => number = () => 1_000): Db {
  return createDb(':memory:', { migrationsFolder, now });
}

describe('isGmailTool', () => {
  it('tells the tools of Gmail by their name', () => {
    expect(isGmailTool('gmail_search')).toBe(true);
    expect(isGmailTool('gmail_send')).toBe(true);
    expect(isGmailTool('calendar_events')).toBe(false);
    expect(isGmailTool('gmail')).toBe(false);
  });
});

describe('gmailOffered', () => {
  it('offers Gmail once the connection holds its right, expired or not', () => {
    const db = openDb();
    expect(gmailOffered(db)).toBe(false);
    db.googleConnection.save({ refreshToken: 'jeton', scope: CALENDAR_SCOPE });
    expect(gmailOffered(db)).toBe(false);
    db.googleConnection.save({ refreshToken: 'jeton', scope: `${CALENDAR_SCOPE} ${GMAIL_SCOPE}` });
    expect(gmailOffered(db)).toBe(true);
    // Expired: the tools stay, and fail as disconnected, so that Murphy tells the owner.
    db.googleConnection.markExpired('jeton');
    expect(gmailOffered(db)).toBe(true);
    db.googleConnection.remove();
    expect(gmailOffered(db)).toBe(false);
  });
});

describe('createGmailAccount', () => {
  const signal = new AbortController().signal;

  it('reads the address of the account once per connection', async () => {
    let clock = 1_000;
    const db = openDb(() => clock);
    db.googleConnection.save({ refreshToken: 'jeton', scope: GMAIL_SCOPE });
    const profile = vi
      .fn()
      .mockResolvedValueOnce({ emailAddress: ACCOUNT, historyId: '1' })
      .mockResolvedValueOnce({ emailAddress: 'autre@exemple.test', historyId: '2' });
    const account = createGmailAccount({ profile });

    await expect(account.address(db, signal)).resolves.toBe(ACCOUNT);
    await expect(account.address(db, signal)).resolves.toBe(ACCOUNT);
    expect(profile).toHaveBeenCalledTimes(1);

    // A new connection may be another account: read again.
    clock = 2_000;
    db.googleConnection.save({ refreshToken: 'autre-jeton', scope: GMAIL_SCOPE });
    await expect(account.address(db, signal)).resolves.toBe('autre@exemple.test');
    expect(profile).toHaveBeenCalledTimes(2);
  });

  it('keeps no failure: the next call reads again', async () => {
    const db = openDb();
    db.googleConnection.save({ refreshToken: 'jeton', scope: GMAIL_SCOPE });
    const profile = vi
      .fn()
      .mockRejectedValueOnce(new GoogleError('unavailable', 503))
      .mockResolvedValueOnce({ emailAddress: ACCOUNT, historyId: '1' });
    const account = createGmailAccount({ profile });

    await expect(account.address(db, signal)).rejects.toBeInstanceOf(GoogleError);
    await expect(account.address(db, signal)).resolves.toBe(ACCOUNT);
  });
});

describe('gmailFailure', () => {
  const signal = new AbortController().signal;

  it('says Gmail is disconnected, without anything of the error', () => {
    const result = gmailFailure(new GoogleError('disconnected', 400), signal, false);
    expect(result).toEqual({
      ok: false,
      error: expect.stringContaining('expired') as unknown,
      outage: true,
    });
  });

  it('sends the owner to Réglages › Google once the app can connect Google (#570)', () => {
    const fromApp = gmailFailure(new GoogleError('disconnected', 400), signal, true);
    expect(!fromApp.ok && fromApp.error).toContain('Réglages › Google');
    expect(!fromApp.ok && fromApp.error).not.toContain('PC');
    const fromPc = gmailFailure(new GoogleError('disconnected', 400), signal, false);
    expect(!fromPc.ok && fromPc.error).toContain('from the PC');
  });

  it('says a mail is gone, as a refusal and not a breakdown', () => {
    const result = gmailFailure(new GoogleError('notFound', 404), signal, false);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty('outage');
  });

  it('says Gmail is unavailable on any other failure of Google', () => {
    for (const reason of ['unavailable', 'unreadable', 'refused'] as const) {
      expect(gmailFailure(new GoogleError(reason, 500), signal, false)).toMatchObject({
        ok: false,
        outage: true,
      });
    }
  });

  it('throws what is not a failure of Google, and anything once the reply is aborted', () => {
    expect(() => gmailFailure(new Error('bug'), signal, false)).toThrow('bug');
    const aborted = AbortSignal.abort();
    expect(() => gmailFailure(new GoogleError('unavailable'), aborted, false)).toThrow();
  });
});

describe('mailAddressText', () => {
  it('writes a person by name and address, or by address alone', () => {
    expect(mailAddressText({ name: 'Claire', address: 'claire@exemple.test' })).toBe(
      'Claire <claire@exemple.test>',
    );
    expect(mailAddressText({ address: 'claire@exemple.test' })).toBe('claire@exemple.test');
    expect(mailAddressText(null)).toBe('');
  });
});
