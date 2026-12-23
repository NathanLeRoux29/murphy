import { type ChildProcess, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createIsolatedLauncher,
  isolatedCommand,
  SLOT_COUNT,
  slotHome,
  slotUid,
  SLOT_SCRIPT,
  type Spawn,
} from './isolation.js';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    spawnSync('chmod', ['-R', 'u+rwx', folder]);
    rmSync(folder, { recursive: true, force: true });
  }
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'runner-slot-'));
  folders.push(made);
  return made;
}

/** Runs the script of the slots as the launcher does, without ending any process (`0`). */
function runScript(home: string, create: boolean, shared: string[]) {
  return spawnSync(
    process.execPath,
    ['-e', SLOT_SCRIPT, home, create ? '1' : '0', '0', ...shared],
    {
      env: { PATH: process.env['PATH'] ?? '' },
    },
  );
}

describe('the slots of the runner', () => {
  it('gives each of the 3 slots its own user and its own folder', () => {
    expect(SLOT_COUNT).toBe(3);
    expect([1, 2, 3].map(slotUid)).toEqual([20001, 20002, 20003]);
    expect([1, 2, 3].map(slotHome)).toEqual(['/work/1', '/work/2', '/work/3']);
  });
});

describe('isolatedCommand', () => {
  it('runs the arguments as they are, in the folder of the slot, under its limits', () => {
    expect(isolatedCommand(2, ['npx', '-y', 'paquet@1.0.0', '$(id)', ';'])).toEqual({
      file: 'env',
      args: [
        '-C',
        '/work/2',
        '--',
        'choom',
        '-n',
        '1000',
        '--',
        'prlimit',
        '--data=1073741824',
        '--nproc=128',
        '--nofile=1024',
        '--fsize=268435456',
        '--core=0',
        '--',
        'nice',
        '-n',
        '10',
        '--',
        'npx',
        '-y',
        'paquet@1.0.0',
        '$(id)',
        ';',
      ],
    });
  });
});

describe('SLOT_SCRIPT', () => {
  it('empties the folder, even what the server closed to itself, and makes its tmp again', () => {
    const home = folder();
    mkdirSync(join(home, '.npm', 'cache'), { recursive: true });
    writeFileSync(join(home, '.npm', 'cache', 'paquet.tgz'), 'x');
    mkdirSync(join(home, 'ferme'));
    writeFileSync(join(home, 'ferme', 'secret'), 'x');
    chmodSync(join(home, 'ferme'), 0o000);
    chmodSync(home, 0o755);
    const result = runScript(home, true, []);
    expect(result.status).toBe(0);
    expect(existsSync(join(home, '.npm'))).toBe(false);
    expect(existsSync(join(home, 'ferme'))).toBe(false);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, 'tmp')).mode & 0o777).toBe(0o700);
  });

  it('only empties when the server stops, and takes its files out of the shared folders', () => {
    const home = folder();
    const shared = folder();
    writeFileSync(join(home, 'trace'), 'x');
    mkdirSync(join(shared, 'reste'));
    writeFileSync(join(shared, 'reste', 'fichier'), 'x');
    writeFileSync(join(shared, 'autre'), 'x');
    expect(runScript(home, false, [shared]).status).toBe(0);
    expect(existsSync(join(home, 'trace'))).toBe(false);
    expect(existsSync(join(home, 'tmp'))).toBe(false);
    expect(existsSync(join(shared, 'reste'))).toBe(false);
    expect(existsSync(join(shared, 'autre'))).toBe(false);
  });

  it('fails without the folder of the slot, never making it', () => {
    const missing = join(folder(), 'absent');
    expect(runScript(missing, true, []).status).not.toBe(0);
    expect(existsSync(missing)).toBe(false);
  });

  it('ends every process of the user first', () => {
    expect(SLOT_SCRIPT).toContain("process.kill(-1, 'SIGKILL')");
  });
});

describe('createIsolatedLauncher', () => {
  /** A spawn that records its calls; each process ends at once with `code`. */
  function fakeSpawn(code: number | null, error?: Error) {
    const calls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
    const spawn = ((file: string, args: readonly string[], options: Record<string, unknown>) => {
      calls.push({ file, args, options });
      const child = new EventEmitter();
      setImmediate(() => {
        if (error === undefined) child.emit('exit', code);
        else child.emit('error', error);
      });
      return child as unknown as ChildProcess;
    }) as unknown as Spawn;
    return { spawn, calls };
  }

  it('starts each server as the user of its slot, its own group, in exactly its environment', () => {
    const { spawn, calls } = fakeSpawn(0);
    const launcher = createIsolatedLauncher(spawn);
    expect(launcher.home(3)).toBe('/work/3');
    launcher.spawn(3, ['uvx', 'outil'], { HOME: '/work/3' });
    expect(calls).toEqual([
      {
        file: 'env',
        args: isolatedCommand(3, ['uvx', 'outil']).args,
        options: {
          uid: 20003,
          gid: 20003,
          cwd: '/',
          env: { HOME: '/work/3' },
          detached: true,
          stdio: 'pipe',
        },
      },
    ]);
  });

  it('prepares and clears the slot by its script, as its user, every process of it ended', async () => {
    const { spawn, calls } = fakeSpawn(0);
    const launcher = createIsolatedLauncher(spawn);
    await launcher.prepare(1);
    await launcher.clear(2);
    expect(calls.map(({ file, args, options }) => [file, args.slice(2), options])).toEqual([
      [
        process.execPath,
        ['/work/1', '1', '1', '/tmp', '/dev/shm'],
        {
          uid: 20001,
          gid: 20001,
          cwd: '/',
          env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
          stdio: 'ignore',
        },
      ],
      [
        process.execPath,
        ['/work/2', '0', '1', '/tmp', '/dev/shm'],
        {
          uid: 20002,
          gid: 20002,
          cwd: '/',
          env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
          stdio: 'ignore',
        },
      ],
    ]);
    expect(calls[0]?.args.slice(0, 2)).toEqual(['-e', SLOT_SCRIPT]);
  });

  it('fails when the script fails, or cannot start', async () => {
    await expect(createIsolatedLauncher(fakeSpawn(1).spawn).prepare(1)).rejects.toThrow();
    await expect(
      createIsolatedLauncher(fakeSpawn(null, new Error('EPERM')).spawn).clear(1),
    ).rejects.toThrow();
  });
});
