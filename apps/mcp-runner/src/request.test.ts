import { describe, expect, it } from 'vitest';

import { isServerId, parseServerRequest } from './request.js';

describe('parseServerRequest', () => {
  it('takes a list of arguments and the variables', () => {
    expect(
      parseServerRequest({ argv: ['npx', '-y', 'paquet@1.0.0'], env: { DICO_CLE: 'secret' } }),
    ).toEqual({
      ok: true,
      value: { argv: ['npx', '-y', 'paquet@1.0.0'], env: { DICO_CLE: 'secret' } },
    });
    expect(parseServerRequest({ argv: ['uvx', 'outil'] })).toEqual({
      ok: true,
      value: { argv: ['uvx', 'outil'], env: {} },
    });
  });

  it.each([
    [{ argv: 'npx paquet' }],
    [{ argv: ['sh', '-c', 'npx paquet'] }],
    [{ argv: ['npx', '-c', 'id'] }],
    [{ argv: ['npx'] }],
    [{ argv: ['npx', 'paquet'], autre: true }],
  ])('refuses the command of %j', (body) => {
    expect(parseServerRequest(body)).toEqual({ ok: false, reason: 'invalid_command' });
  });

  it.each([
    [{ argv: ['npx', 'paquet'], env: { PATH: '/tmp' } }],
    [{ argv: ['npx', 'paquet'], env: { LD_PRELOAD: '/x.so' } }],
    [{ argv: ['npx', 'paquet'], env: { cle: 'x' } }],
    [{ argv: ['npx', 'paquet'], env: ['A=x'] }],
  ])('refuses the variables of %j', (body) => {
    expect(parseServerRequest(body)).toEqual({ ok: false, reason: 'invalid_env' });
  });

  it('passes the arguments as they are: no shell ever reads them', () => {
    const argv = ['npx', 'paquet', '; rm -rf /', '$(id)', '> /etc/passwd'];
    expect(parseServerRequest({ argv })).toEqual({ ok: true, value: { argv, env: {} } });
  });

  it('refuses anything but an object', () => {
    expect(parseServerRequest(null)).toEqual({ ok: false, reason: 'invalid_command' });
    expect(parseServerRequest(['npx'])).toEqual({ ok: false, reason: 'invalid_command' });
  });
});

describe('isServerId', () => {
  it('takes the identifiers Murphy gives, nothing else', () => {
    expect(isServerId('3f2b8c1e-5d4a-4c1b-9e7f-0a1b2c3d4e5f')).toBe(true);
    expect(isServerId('../etc')).toBe(false);
    expect(isServerId('')).toBe(false);
    expect(isServerId('a'.repeat(65))).toBe(false);
  });
});
