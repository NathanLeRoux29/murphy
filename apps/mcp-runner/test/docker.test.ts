// L'essai Docker du runner (docker.yml) : l'image de test (test/Dockerfile) lancée comme compose la
// décrit, puis l'isolement des serveurs locaux vérifié de l'intérieur. Sans MCP_RUNNER_TEST_IMAGE,
// rien ne tourne : les tests de tous les jours n'ont pas Docker.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const IMAGE = process.env['MCP_RUNNER_TEST_IMAGE'];
const TOKEN = randomBytes(24).toString('hex');
const NAME = `murphy-mcp-runner-essai-${randomBytes(4).toString('hex')}`;

let base = '';
const clients: Client[] = [];

function docker(args: string[]) {
  return spawnSync('docker', args, { encoding: 'utf8' });
}

/** Runs a command in the container, as root (the runner) or as the user given. */
function exec(command: string[], user?: string) {
  return docker(['exec', ...(user === undefined ? [] : ['-u', user]), NAME, ...command]);
}

function api(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function status(id: string): Promise<{ state?: string; lastLine?: string }> {
  return (await (await api('GET', `/servers/${id}`)).json()) as { state?: string };
}

async function until(check: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('never happened');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function connect(id: string): Promise<Client> {
  const client = new Client({ name: 'essai', version: '1.0.0' }, { logger: {} });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/servers/${id}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
    { timeout: 120_000 },
  );
  return client;
}

interface Proc {
  pid: number;
  uid: string;
  capEff: string;
  capPrm: string;
  capBnd: string;
  noNewPrivs: string;
  cmd: string;
}

/** The processes of the container, read in /proc by root. */
function processes(): Proc[] {
  const script = `
    const fs = require('node:fs');
    const out = [];
    for (const pid of fs.readdirSync('/proc').filter((name) => /^\\d+$/.test(name))) {
      try {
        const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
        const field = (key) => (new RegExp('^' + key + ':\\\\s*(.*)$', 'm').exec(status) || [])[1];
        const cmd = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\\0').join(' ');
        out.push({ pid: Number(pid), uid: field('Uid'), capEff: field('CapEff'),
          capPrm: field('CapPrm'), capBnd: field('CapBnd'), noNewPrivs: field('NoNewPrivs'), cmd });
      } catch {}
    }
    console.log(JSON.stringify(out));`;
  const result = exec(['node', '-e', script]);
  return JSON.parse(result.stdout) as Proc[];
}

/** The processes of a slot's user. */
const ofUid = (uid: number) =>
  processes().filter((proc) => proc.uid.split(/\s+/).every((one) => one === String(uid)));

describe.skipIf(IMAGE === undefined)('the image of the runner, run as compose describes it', () => {
  beforeAll(async () => {
    const run = docker([
      'run',
      '--detach',
      '--name',
      NAME,
      '--init',
      '--read-only',
      '--tmpfs',
      '/tmp:size=64m',
      '--tmpfs',
      '/work:size=768m,mode=1733,exec',
      '--cap-drop',
      'ALL',
      '--cap-add',
      'SETUID',
      '--cap-add',
      'SETGID',
      '--cap-add',
      'KILL',
      '--cap-add',
      'NET_ADMIN',
      '--cap-add',
      'SETPCAP',
      '--security-opt',
      'no-new-privileges:true',
      '--oom-score-adj',
      '1000',
      '--memory',
      '2560m',
      '--memory-swap',
      '2560m',
      '--cpus',
      '1',
      '--pids-limit',
      '512',
      '--env',
      `MCP_RUNNER_TOKEN=${TOKEN}`,
      // Only for the test: compose publishes no port.
      '--publish',
      '127.0.0.1::8090',
      IMAGE ?? '',
    ]);
    expect(run.status, run.stderr).toBe(0);
    const port = /:(\d+)\s*$/.exec(docker(['port', NAME, '8090']).stdout.trim())?.[1];
    base = `http://127.0.0.1:${port ?? ''}`;
    await until(async () => (await api('GET', '/health').catch(() => null))?.status === 200);
  }, 120_000);

  afterAll(async () => {
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    docker(['rm', '--force', NAME]);
  });

  it('calls a tool of a local server through the API of the runner', async () => {
    const put = await api('PUT', '/servers/s1', {
      argv: ['npx', 'murphy-mcp-test'],
      env: { DICO_CLE: 'secret-un' },
    });
    expect(await put.json()).toEqual({ state: 'starting' });
    const client = await connect('s1');
    const result = await client.callTool({ name: 'notes_search', arguments: { query: 'vélo' } });
    expect(JSON.stringify(result.content)).toContain('Révision du vélo');
    expect(await status('s1')).toEqual({ state: 'running' });
  }, 180_000);

  it('runs the server as the user of its slot, without any capability', () => {
    const own = ofUid(20001);
    expect(own.some((proc) => proc.cmd.includes('murphy-mcp-test'))).toBe(true);
    for (const proc of own) {
      expect(proc.capEff).toBe('0000000000000000');
      expect(proc.capPrm).toBe('0000000000000000');
      expect(proc.noNewPrivs).toBe('1');
    }
    // Nothing of a server runs as root, but the runner and the init.
    const root = processes().filter((proc) => proc.uid.startsWith('0'));
    for (const proc of root) expect(proc.cmd).toMatch(/docker-init|runner\.mjs|node -e/);
  });

  it('has no Docker socket', () => {
    expect(exec(['test', '-e', '/var/run/docker.sock']).status).not.toBe(0);
    expect(exec(['test', '-e', '/run/docker.sock']).status).not.toBe(0);
  });

  it('keeps each server out of the folder and the environment of the others', async () => {
    await api('PUT', '/servers/s2', {
      argv: ['npx', 'murphy-mcp-test'],
      env: { DICO_CLE: 'secret-deux' },
    });
    await connect('s2');
    const second = ofUid(20002).find((proc) => proc.cmd.includes('murphy-mcp-test'));
    const first = ofUid(20001).find((proc) => proc.cmd.includes('murphy-mcp-test'));
    expect(second).toBeDefined();
    expect(first).toBeDefined();
    // As the user of slot 1: its own folder and environment, nothing of slot 2 nor of the runner.
    expect(exec(['ls', '/work/1'], '20001').status).toBe(0);
    expect(exec(['ls', '/work/2'], '20001').status).not.toBe(0);
    expect(exec(['ls', '/work'], '20001').status).not.toBe(0);
    expect(exec(['cat', `/proc/${String(second?.pid)}/environ`], '20001').status).not.toBe(0);
    const ownEnv = exec(['cat', `/proc/${String(first?.pid)}/environ`], '20001');
    expect(ownEnv.status).toBe(0);
    expect(ownEnv.stdout).toContain('DICO_CLE=secret-un');
    expect(ownEnv.stdout).not.toContain(TOKEN);
    expect(ownEnv.stdout).not.toContain('secret-deux');
    const runner = processes().find((proc) => proc.cmd.startsWith('node runner.mjs'));
    expect(exec(['cat', `/proc/${String(runner?.pid)}/environ`], '20001').status).not.toBe(0);
    // Expected, and said to the owner: the command line of a server is readable by the others
    // (no hidepid in a container). Its secrets go in its variables, never in its command.
    const cmdline = exec(['cat', `/proc/${String(second?.pid)}/cmdline`], '20001');
    expect(cmdline.status).toBe(0);
    expect(cmdline.stdout).toContain('murphy-mcp-test');
  }, 180_000);

  it('keeps /work on a tmpfs of 768 MB, none of the machine’s disk', () => {
    const fs = exec(['stat', '-f', '-c', '%T %b %S', '/work'], '20001').stdout.trim().split(' ');
    expect(fs[0]).toBe('tmpfs');
    expect(Number(fs[1]) * Number(fs[2])).toBe(768 * 1024 * 1024);
    expect(exec(['stat', '-c', '%a %u', '/work']).stdout.trim()).toBe('711 0');
    expect(exec(['stat', '-c', '%a %u', '/work/2']).stdout.trim()).toBe('700 20002');
  });

  it('lets no server lower its rank for the killer of processes', () => {
    expect(exec(['cat', '/proc/self/oom_score_adj'], '20001').stdout.trim()).toBe('1000');
    expect(exec(['sh', '-c', 'echo 0 > /proc/self/oom_score_adj'], '20001').status).not.toBe(0);
  });

  it('lets the servers reach neither the local network nor the runner, the runner unable to undo it', () => {
    const ip = exec(['hostname', '-i']).stdout.trim().split(/\s+/)[0] ?? '';
    const probe = `fetch('http://${ip}:8090/health').then((r) => console.log(r.status), (e) => console.log(e.cause?.code ?? 'erreur'))`;
    // Root (the runner, the health check) reaches its own API; a server does not.
    expect(exec(['node', '-e', probe]).stdout.trim()).toBe('401');
    expect(exec(['node', '-e', probe], '20001').stdout.trim()).toBe('EHOSTUNREACH');
    expect(exec(['node', '-e', probe.replace(ip, '127.0.0.1')], '20001').stdout.trim()).toBe(
      'EHOSTUNREACH',
    );
    // The runner keeps neither NET_ADMIN (12) nor SETPCAP (8), even in its bounding set.
    const runner = processes().find((proc) => proc.cmd.startsWith('node runner.mjs'));
    const bounding = BigInt(`0x${runner?.capBnd ?? '0'}`);
    expect(bounding & (1n << 12n)).toBe(0n);
    expect(bounding & (1n << 8n)).toBe(0n);
  });

  it('is read-only but in /work/<slot> and /tmp', () => {
    for (const path of ['/app/x', '/usr/local/bin/x', '/etc/x', '/work/x', '/work/2/x']) {
      expect(exec(['touch', path], '20001').status, path).not.toBe(0);
    }
    expect(exec(['touch', '/work/1/x'], '20001').status).toBe(0);
    expect(exec(['touch', '/tmp/x'], '20001').status).toBe(0);
  });

  it('stops a server past its memory, keeps one below', async () => {
    await api('PUT', '/servers/s3', { argv: ['npx', 'murphy-mcp-test', '--allocate', '600'] });
    await until(async () => (await status('s3')).state === 'failed', 120_000);
    await api('PUT', '/servers/s3', { argv: ['npx', 'murphy-mcp-test', '--allocate', '300'] });
    const client = await connect('s3');
    expect((await client.listTools()).tools).toHaveLength(3);
    expect((await status('s3')).state).toBe('running');
  }, 300_000);

  it('ends every process of a server removed, and empties its folder and its objects', async () => {
    expect(exec(['touch', '/dev/mqueue/essai-1'], '20001').status).toBe(0);
    expect(exec(['ipcmk', '-M', '4096'], '20001').status).toBe(0);
    expect(exec(['ipcmk', '-Q'], '20001').status).toBe(0);
    const ofOne = () =>
      exec(['cat', '/proc/sysvipc/shm', '/proc/sysvipc/msg'])
        .stdout.split('\n')
        .filter((line) => line.split(/\s+/).includes('20001'));
    expect(ofOne()).toHaveLength(2);
    expect((await api('DELETE', '/servers/s1')).status).toBe(204);
    expect(ofUid(20001)).toEqual([]);
    expect(exec(['ls', '-A', '/work/1'], '20001').stdout.trim()).toBe('');
    expect(exec(['test', '-e', '/dev/mqueue/essai-1']).status).not.toBe(0);
    expect(ofOne()).toEqual([]);
    expect(await (await api('GET', '/servers')).json()).toEqual({ servers: ['s2', 's3'] });
  }, 60_000);

  it('ends what a server given up on left behind, without waiting for its removal', async () => {
    await api('PUT', '/servers/s4', {
      argv: ['npx', 'murphy-mcp-test', '--leave-behind', '600', '--fail-without', 'ABSENTE'],
    });
    await until(async () => (await status('s4')).state === 'failed', 120_000);
    await until(() => Promise.resolve(ofUid(20001).length === 0), 10_000);
    expect((await status('s4')).state).toBe('failed');
  }, 180_000);
});
