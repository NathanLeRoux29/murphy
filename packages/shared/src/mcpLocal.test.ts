import { describe, expect, it } from 'vitest';
import {
  formatMcpCommand,
  isMcpArgvAllowed,
  isMcpEnvAllowed,
  MAX_MCP_ARG_LENGTH,
  MAX_MCP_ARGS,
  splitMcpCommand,
} from './mcpLocal';

describe('splitMcpCommand', () => {
  it('splits on spaces and tabs, without any expansion', () => {
    expect(splitMcpCommand('  npx -y   @scope/serveur@1.2.3\t/data ')).toEqual([
      'npx',
      '-y',
      '@scope/serveur@1.2.3',
      '/data',
    ]);
    expect(splitMcpCommand('npx paquet $HOME ~ *.txt `id` $(id) ; rm > f | g && h')).toEqual([
      'npx',
      'paquet',
      '$HOME',
      '~',
      '*.txt',
      '`id`',
      '$(id)',
      ';',
      'rm',
      '>',
      'f',
      '|',
      'g',
      '&&',
      'h',
    ]);
  });

  it('keeps what single and double quotes hold together, quotes taken out', () => {
    expect(splitMcpCommand(`npx paquet 'deux mots' "trois  mots là" --opt="a b"'c'`)).toEqual([
      'npx',
      'paquet',
      'deux mots',
      'trois  mots là',
      '--opt=a bc',
    ]);
    // No escape: a backslash is a character like any other, `$` inside double quotes too.
    expect(splitMcpCommand(String.raw`uvx outil "a\b" "$HOME" 'it''s'`)).toEqual([
      'uvx',
      'outil',
      String.raw`a\b`,
      '$HOME',
      'its',
    ]);
    expect(splitMcpCommand(`npx paquet "" ''`)).toEqual(['npx', 'paquet', '', '']);
  });

  it('refuses a quote left open', () => {
    expect(splitMcpCommand(`npx paquet "ouvert`)).toBeNull();
    expect(splitMcpCommand(`npx 'paquet`)).toBeNull();
  });

  it('gives an empty list for a blank line', () => {
    expect(splitMcpCommand('   ')).toEqual([]);
  });
});

describe('formatMcpCommand', () => {
  it('writes the arguments in one line that splits back into them', () => {
    const cases = [
      ['npx', '-y', 'paquet@1.0.0'],
      ['uvx', 'outil', 'deux mots', "l'apostrophe", 'les "guillemets"', `l'un "et" l'autre`],
      ['npx', 'paquet', '$HOME', 'a\\b', ';'],
    ];
    for (const argv of cases) expect(splitMcpCommand(formatMcpCommand(argv))).toEqual(argv);
    expect(formatMcpCommand(['npx', '-y', 'paquet@1.0.0'])).toBe('npx -y paquet@1.0.0');
    expect(formatMcpCommand(['uvx', 'deux mots'])).toBe('uvx "deux mots"');
  });
});

describe('isMcpArgvAllowed', () => {
  it.each([
    [['npx', '-y', '@modelcontextprotocol/server-filesystem@1.0.0', '/data']],
    [['uvx', 'mcp-server-fetch==1.2.0']],
    [['uvx', '--from', 'git+https://exemple.test/outil', 'outil']],
    [['npx', 'paquet', '--api-key', 'abc']],
    // Past the package, the options are the server's own, `-c` included.
    [['npx', '-y', 'srv', '-c', 'conf.json']],
    [['npx', '--yes', '--', 'srv', '--shell', 'zsh']],
    [['npx', '--package=@a/b', 'b-cli', '--call', 'x']],
    [['npx', '-q', '-p', '@a/b', 'b-cli', '-c', 'x']],
  ])('takes %j', (argv) => {
    expect(isMcpArgvAllowed(argv)).toBe(true);
  });

  it.each([
    [[]],
    [['npx']],
    [['node', 'serveur.js']],
    [['/usr/bin/npx', 'paquet']],
    [['NPX', 'paquet']],
    [['bash', '-c', 'npx paquet']],
    [['npx', '-c', 'id']],
    [['npx', '-yc', 'id']],
    [['npx', '--call', 'id']],
    [['npx', '--call=id']],
    [['npx', '--shell', '/bin/sh', 'paquet']],
    [['npx', '--shell=/bin/sh', 'paquet']],
    [['npx', '--script-shell=/bin/sh', 'paquet']],
    [['npx', '--package', 'x', '-c', 'id']],
    [['npx', '-y']],
    [['npx', '-p']],
    [['npx', '-p', '-c', 'id']],
    [['npx', '--registry=https://exemple.test', 'paquet']],
    [['npx', '--prefix', '/tmp', 'paquet']],
    [['uvx', '--with-requirements', 'req.txt', 'outil']],
    [['uvx', '--with-requirements=req.txt', 'outil']],
    [['npx', 'paquet', 'ligne\nautre']],
    [['npx', 'paquet', 'nul\u0000']],
    [['npx', 'paquet', '']],
    [['npx', 'x'.repeat(MAX_MCP_ARG_LENGTH + 1)]],
    [['npx', ...Array.from({ length: MAX_MCP_ARGS }, () => 'a')]],
  ])('refuses %j', (argv) => {
    expect(isMcpArgvAllowed(argv)).toBe(false);
  });

  it('takes 20 arguments of 512 characters', () => {
    const argv = ['npx', ...Array.from({ length: MAX_MCP_ARGS - 1 }, () => 'a')];
    expect(isMcpArgvAllowed(argv)).toBe(true);
    expect(isMcpArgvAllowed(['npx', 'x'.repeat(MAX_MCP_ARG_LENGTH)])).toBe(true);
  });

  it('refuses anything but a list of texts', () => {
    expect(isMcpArgvAllowed('npx paquet')).toBe(false);
    expect(isMcpArgvAllowed(['npx', 3])).toBe(false);
  });
});

describe('isMcpEnvAllowed', () => {
  it('takes upper-case names and their values', () => {
    expect(isMcpEnvAllowed({})).toBe(true);
    expect(isMcpEnvAllowed({ DICO_CLE: 'secret', _X1: '', API_TOKEN: 'é'.repeat(4096) })).toBe(
      true,
    );
  });

  it.each([
    [{ dico_cle: 'x' }],
    [{ '1ABC': 'x' }],
    [{ 'A-B': 'x' }],
    [{ ['A'.repeat(65)]: 'x' }],
    [{ CLE: 'nul\u0000' }],
    [{ CLE: 'x'.repeat(4097) }],
    [{ PATH: '/tmp' }],
    [{ HOME: '/' }],
    [{ TMPDIR: '/' }],
    [{ NODE_OPTIONS: '--require=/x' }],
    [{ LD_PRELOAD: '/x.so' }],
    [{ LD_LIBRARY_PATH: '/x' }],
    [{ NPM_CONFIG_CACHE: '/x' }],
    [{ NPM_CONFIG_CALL: 'id' }],
    [{ NPM_CONFIG_SHELL: '/bin/sh' }],
    [{ NPM_CONFIG_SCRIPT_SHELL: '/bin/sh' }],
    [{ NPM_CONFIG_NODE_OPTIONS: '--require=/x' }],
    [{ NPM_CONFIG_USERCONFIG: '/x' }],
    [{ NPM_CONFIG_GLOBALCONFIG: '/x' }],
    [{ NPM_CONFIG_PREFIX: '/x' }],
    [{ NPM_CONFIG_UPDATE_NOTIFIER: 'true' }],
    [{ UV_CACHE_DIR: '/x' }],
    [{ UV_PYTHON_INSTALL_DIR: '/x' }],
    [Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`V${String(index)}`, 'x']))],
  ])('refuses %j', (env) => {
    expect(isMcpEnvAllowed(env)).toBe(false);
  });

  it('refuses anything but an object of texts', () => {
    expect(isMcpEnvAllowed(null)).toBe(false);
    expect(isMcpEnvAllowed(['A'])).toBe(false);
    expect(isMcpEnvAllowed({ A: 1 })).toBe(false);
  });
});
