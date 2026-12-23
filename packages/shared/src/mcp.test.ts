import { describe, expect, it } from 'vitest';
import { apiErrorSchema } from './api';
import {
  MAX_ACTIVE_MCP_TOOLS,
  MAX_MCP_LAST_LINE_LENGTH,
  MAX_MCP_SERVERS,
  mcpAddServerRequestSchema,
  mcpCardSchema,
  mcpHeaderNameSchema,
  mcpKeyRequestSchema,
  mcpKeySchema,
  mcpLocalUpdateRequestSchema,
  mcpServerDetailResponseSchema,
  mcpServerSchema,
  mcpServersResponseSchema,
  mcpToolUpdateRequestSchema,
  parseMcpUrl,
} from './mcp';

const ID = '00000000-0000-4000-8000-000000000001';
const DATE = '2026-12-23T10:00:00.000Z';

describe('parseMcpUrl', () => {
  it('takes an https address with a path and any port', () => {
    expect(parseMcpUrl('https://notes.example.com/mcp')?.href).toBe(
      'https://notes.example.com/mcp',
    );
    expect(parseMcpUrl('https://notes.example.com:8443/v1/mcp?x=1')?.port).toBe('8443');
  });

  it.each([
    ['http://notes.example.com/mcp'],
    ['ftp://notes.example.com/'],
    ['notes.example.com/mcp'],
    ['https://user:pass@notes/mcp'],
    ['https://user@notes.example.com/mcp'],
    ['https://notes.example.com/mcp#fragment'],
    ['https://notes.example.com/mcp#'],
    [`https://notes.example.com/${'a'.repeat(2048)}`],
    ['pas une adresse'],
  ])('refuses %s', (input) => {
    expect(parseMcpUrl(input)).toBeNull();
  });
});

describe('mcpKeySchema', () => {
  it('takes printable characters, up to 4 096', () => {
    expect(mcpKeySchema.safeParse('sk-abc 123_!').success).toBe(true);
    expect(mcpKeySchema.safeParse('a'.repeat(4096)).success).toBe(true);
  });

  it.each([[''], ['a'.repeat(4097)], ['ab\ncd'], ['ab\rcd'], [' abc'], ['abc '], ['clé']])(
    'refuses %j',
    (key) => {
      expect(mcpKeySchema.safeParse(key).success).toBe(false);
    },
  );
});

describe('mcpHeaderNameSchema', () => {
  it.each([['X-API-Key'], ['Authorization'], ['x_token'], ['a'.repeat(64)]])('takes %s', (name) => {
    expect(mcpHeaderNameSchema.safeParse(name).success).toBe(true);
  });

  it.each([
    [''],
    ['a'.repeat(65)],
    ['X API Key'],
    ['X:Key'],
    ['Host'],
    ['content-type'],
    ['Content-Length'],
    ['Accept'],
    ['accept-encoding'],
    ['Mcp-Session-Id'],
    ['MCP-Protocol-Version'],
    ['Connection'],
    ['Cookie'],
    ['Transfer-Encoding'],
    ['Keep-Alive'],
    ['Upgrade'],
    ['TE'],
    ['Trailer'],
    ['Expect'],
    ['Proxy-Authorization'],
    ['Last-Event-ID'],
    ['X-Murphy-Call'],
    ['x-murphy-anything'],
  ])('refuses %j', (name) => {
    expect(mcpHeaderNameSchema.safeParse(name).success).toBe(false);
  });
});

describe('mcpAddServerRequestSchema', () => {
  it('takes a remote server, its key and header optional, the name cleaned', () => {
    expect(
      mcpAddServerRequestSchema.parse({
        kind: 'remote',
        name: '  Notes   de test ',
        url: 'https://notes.example.com/mcp',
      }),
    ).toEqual({ kind: 'remote', name: 'Notes de test', url: 'https://notes.example.com/mcp' });
    expect(
      mcpAddServerRequestSchema.parse({
        kind: 'remote',
        name: 'Notes',
        url: 'https://notes.example.com/mcp',
        key: 'cle',
        header: 'X-API-Key',
      }),
    ).toMatchObject({ key: 'cle', header: 'X-API-Key' });
  });

  it('takes a local server, with its variables', () => {
    expect(
      mcpAddServerRequestSchema.parse({
        kind: 'local',
        name: 'Dictionnaire',
        command: 'npx -y dico@1.0.0',
        env: [{ name: 'DICO_CLE', value: 'secret' }],
      }),
    ).toMatchObject({ kind: 'local', env: [{ name: 'DICO_CLE', value: 'secret' }] });
    expect(
      mcpAddServerRequestSchema.parse({ kind: 'local', name: 'D', command: 'uvx dico' }),
    ).toMatchObject({ env: [] });
  });

  it.each([
    [{ kind: 'remote', name: '', url: 'https://a.example/' }],
    [{ kind: 'remote', name: 'a'.repeat(41), url: 'https://a.example/' }],
    [{ kind: 'remote', name: 'A', url: '' }],
    [{ kind: 'remote', name: 'A', url: 'https://a.example/', header: 'X-Key' }],
    [{ kind: 'remote', name: 'A', url: 'https://a.example/', autre: 1 }],
    [{ kind: 'local', name: 'A', command: '' }],
    [{ kind: 'local', name: 'A', command: 'npx a', env: [{ name: 'bad name', value: 'v' }] }],
    [{ kind: 'local', name: 'A', command: 'npx a', env: [{ name: 'A', value: 'a\u0000b' }] }],
    [{ kind: 'autre', name: 'A' }],
  ])('refuses %j', (body) => {
    expect(mcpAddServerRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('the other requests', () => {
  it('updates a tool by its switches, one at least', () => {
    expect(mcpToolUpdateRequestSchema.parse({ enabled: true })).toEqual({ enabled: true });
    expect(mcpToolUpdateRequestSchema.parse({ confirm: false })).toEqual({ confirm: false });
    expect(mcpToolUpdateRequestSchema.safeParse({}).success).toBe(false);
    expect(mcpToolUpdateRequestSchema.safeParse({ enabled: 'oui' }).success).toBe(false);
  });

  it('changes the command or the variables of a local server, a value kept when absent', () => {
    expect(mcpLocalUpdateRequestSchema.parse({ command: 'npx -y paquet@2.0.0' })).toEqual({
      command: 'npx -y paquet@2.0.0',
    });
    expect(
      mcpLocalUpdateRequestSchema.parse({ env: [{ name: 'CLE', value: 'x' }, { name: 'AUTRE' }] }),
    ).toEqual({ env: [{ name: 'CLE', value: 'x' }, { name: 'AUTRE' }] });
    expect(mcpLocalUpdateRequestSchema.safeParse({}).success).toBe(false);
    expect(mcpLocalUpdateRequestSchema.safeParse({ command: '' }).success).toBe(false);
    expect(mcpLocalUpdateRequestSchema.safeParse({ env: [{ name: 'cle' }] }).success).toBe(false);
    expect(mcpLocalUpdateRequestSchema.safeParse({ autre: 1, command: 'npx x' }).success).toBe(
      false,
    );
  });

  it('replaces a key, with its header or not', () => {
    expect(mcpKeyRequestSchema.parse({ key: 'cle' })).toEqual({ key: 'cle' });
    expect(mcpKeyRequestSchema.safeParse({ key: 'cle', header: 'Host' }).success).toBe(false);
  });
});

describe('the responses', () => {
  const server = {
    id: ID,
    name: 'Notes de test',
    kind: 'remote',
    state: 'connected',
    stateSince: DATE,
    address: 'notes.example.com/mcp',
    hasKey: true,
    env: [],
    toolsActive: 2,
    toolsTotal: 3,
    toReview: 1,
  };

  it('reads the list of the servers', () => {
    expect(
      mcpServersResponseSchema.parse({
        servers: [server],
        localAvailable: false,
        activeTools: 2,
        maxActiveTools: MAX_ACTIVE_MCP_TOOLS,
      }).servers[0],
    ).toEqual(server);
    expect(MAX_MCP_SERVERS).toBe(10);
  });

  it('reads an error it does not know as absent', () => {
    expect(
      mcpServersResponseSchema.parse({
        servers: [{ ...server, state: 'error', error: 'inconnue' }],
        localAvailable: false,
        activeTools: 0,
        maxActiveTools: 20,
      }).servers[0]?.error,
    ).toBeUndefined();
  });

  it('reads a server and its tools', () => {
    const tool = {
      name: 'note_create',
      description: 'Crée une note.',
      readOnly: false,
      enabled: true,
      confirm: true,
      confirmRestored: true,
      review: 'changed',
      changes: ['description'],
      previousDescription: 'Avant.',
      present: true,
    };
    expect(
      mcpServerDetailResponseSchema.parse({
        server,
        tools: [tool, { ...tool, review: null, changes: [], refused: 'too_big' }],
      }).tools,
    ).toHaveLength(2);
  });

  it('reads a local server: its command, the names of its variables, its last line', () => {
    const expected = {
      ...Object.fromEntries(Object.entries(server).filter(([key]) => key !== 'address')),
      kind: 'local',
      command: 'npx -y paquet@1.0.0',
      hasKey: false,
      env: ['DICO_CLE'],
      state: 'error',
      error: 'crashed',
      lastLine: 'DICO_CLE manquante',
      exitCode: 1,
    };
    expect(
      mcpServersResponseSchema.parse({
        servers: [expected],
        localAvailable: true,
        activeTools: 0,
        maxActiveTools: 20,
      }).servers[0],
    ).toEqual(expected);
  });

  it('gives the last line of a local server that stopped beside the error', () => {
    expect(
      apiErrorSchema.parse({
        error: {
          code: 'unavailable',
          message: 'Le serveur s’est arrêté au démarrage.',
          reason: 'crashed',
          lastLine: 'DICO_CLE manquante',
          exitCode: 1,
        },
      }).error,
    ).toMatchObject({ lastLine: 'DICO_CLE manquante', exitCode: 1 });
  });

  it('refuses a last line past its length, and an exit code that is no integer', () => {
    const error = { code: 'unavailable', message: 'Arrêté.', reason: 'crashed' };
    const long = 'x'.repeat(MAX_MCP_LAST_LINE_LENGTH + 1);
    expect(apiErrorSchema.safeParse({ error: { ...error, lastLine: long } }).success).toBe(false);
    expect(apiErrorSchema.safeParse({ error: { ...error, exitCode: 1.5 } }).success).toBe(false);
    expect(mcpServerSchema.safeParse({ ...server, lastLine: long }).success).toBe(false);
    expect(mcpServerSchema.safeParse({ ...server, exitCode: 'un' }).success).toBe(false);
  });

  it('gives the reason of a refusal beside the code of the error', () => {
    expect(
      apiErrorSchema.parse({
        error: { code: 'invalid_request', message: 'Adresse refusée.', reason: 'invalid_url' },
      }).error.reason,
    ).toBe('invalid_url');
  });
});

describe('mcpCardSchema', () => {
  const card = {
    service: 'Notes de test',
    tool: 'note_create',
    description: 'Crée une note.',
    args: { title: 'Révision du vélo', tags: ['vélo'], pinned: true },
    titles: { title: 'Titre' },
    summary: 'Révision du vélo',
  };

  it('takes the card of a tool of a service, its summary optional', () => {
    expect(mcpCardSchema.parse(card)).toEqual(card);
    const withoutSummary: Partial<typeof card> = { ...card };
    delete withoutSummary.summary;
    expect(mcpCardSchema.parse(withoutSummary)).toEqual(withoutSummary);
  });

  it('bounds the description in code points, the cut mark included', () => {
    const long = `${'é'.repeat(1000)}…`;
    expect(mcpCardSchema.parse({ ...card, description: long }).description).toBe(long);
    expect(mcpCardSchema.safeParse({ ...card, description: `${long}x` }).success).toBe(false);
  });

  it('refuses a summary past 60 characters, and arguments past 8 KB', () => {
    expect(mcpCardSchema.safeParse({ ...card, summary: 'a'.repeat(61) }).success).toBe(false);
    expect(mcpCardSchema.safeParse({ ...card, args: { text: 'a'.repeat(8 * 1024) } }).success).toBe(
      false,
    );
  });
});
