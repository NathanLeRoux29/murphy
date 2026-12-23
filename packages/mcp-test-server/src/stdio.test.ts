import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url));

const clients: Client[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function connect(args: string[] = [], env: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: 'essai', version: '1.0.0' }, { logger: {} });
  clients.push(client);
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, ...args],
      env: { PATH: process.env['PATH'] ?? '', ...env },
      stderr: 'pipe',
    }),
  );
  return client;
}

/** Runs the binary without a client: its exit code and its error output. */
function run(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...env }, stdio: 'pipe' });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => {
      resolve({ code, stderr });
    });
  });
}

describe('murphy-mcp-test (stdio)', () => {
  it('serves « Notes de test » on the standard streams', async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['notes_search', 'note_create', 'note_delete']);
    const result = await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
  });

  it('stops at once without the variable --fail-without names, saying so', async () => {
    expect(await run(['--fail-without', 'DICO_CLE'])).toEqual({
      code: 1,
      stderr: 'DICO_CLE manquante\n',
    });
  });

  it('leaves a process of its own behind with --leave-behind, out of its group, then goes on', async () => {
    const result = await run(['--leave-behind', '30', '--fail-without', 'DICO_CLE']);
    expect(result.code).toBe(1);
    const pid = Number(/laissé (\d+)/.exec(result.stderr)?.[1]);
    expect(result.stderr).toMatch(/DICO_CLE manquante\n$/);
    expect(() => process.kill(pid, 0)).not.toThrow();
    process.kill(pid, 'SIGKILL');
  });

  it('starts with that variable', async () => {
    const client = await connect(['--fail-without', 'DICO_CLE'], { DICO_CLE: 'secret' });
    expect((await client.listTools()).tools).toHaveLength(3);
  });

  it('stops after n calls with --crash-after', async () => {
    const client = await connect(['--crash-after', '1']);
    const closed = new Promise<void>((resolve) => {
      client.onclose = resolve;
    });
    await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    await closed;
  });

  it('holds the megabytes --allocate asks for, then serves', async () => {
    const client = await connect(['--allocate', '20']);
    expect((await client.listTools()).tools).toHaveLength(3);
  });

  it('refuses unknown or incomplete options', async () => {
    expect((await run(['--crash-after', 'zéro'])).code).toBe(2);
    expect((await run(['--allocate', '-1'])).code).toBe(2);
    expect((await run(['--autre'])).code).toBe(2);
    expect((await run(['--fail-without'])).code).toBe(2);
  });
});
