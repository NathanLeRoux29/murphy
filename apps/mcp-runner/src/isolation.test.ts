import { type ChildProcess, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
  makeSlotFolders,
  MKDIR_SCRIPT,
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

/**
 * Runs the script of the slots as the launcher does, without ending any process (`0`) nor
 * removing any object of System V of this user (`-`) unless `ipc` names a fake folder of them.
 */
function runScript(
  home: string,
  create: boolean,
  shared: string[],
  ipc: { dir: string; path: string } | null = null,
) {
  return spawnSync(
    process.execPath,
    ['-e', SLOT_SCRIPT, home, create ? '1' : '0', '0', ipc?.dir ?? '-', ...shared],
    {
      env: { PATH: ipc?.path ?? process.env['PATH'] ?? '' },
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

describe('MKDIR_SCRIPT', () => {
  it('makes the folder of the slot, 0700, and accepts it already made by its user', () => {
    const work = folder();
    const home = join(work, '1');
    const run = () => spawnSync(process.execPath, ['-e', MKDIR_SCRIPT, home]);
    expect(run().status).toBe(0);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    chmodSync(home, 0o755);
    expect(run().status).toBe(0);
    expect(statSync(home).mode & 0o777).toBe(0o700);
    writeFileSync(join(work, '2'), 'x');
    expect(spawnSync(process.execPath, ['-e', MKDIR_SCRIPT, join(work, '2')]).status).not.toBe(0);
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

  it('removes the objects of System V the user owns or made, those alone', () => {
    const uid = process.getuid?.() ?? 0;
    const other = uid + 1;
    const ipc = folder();
    writeFileSync(
      join(ipc, 'shm'),
      `       key      shmid perms   size  cpid  lpid nattch   uid   gid  cuid  cgid\n` +
        ` 1 7 644 4096 1 0 0 ${String(uid)} ${String(uid)} ${String(uid)} ${String(uid)}\n` +
        ` 2 8 644 4096 1 0 0 ${String(other)} 0 ${String(other)} 0\n`,
    );
    writeFileSync(
      join(ipc, 'msg'),
      `       key      msqid perms  cbytes  qnum lspid lrpid   uid   gid  cuid  cgid\n` +
        ` 3 9 644 0 0 0 0 ${String(other)} 0 ${String(uid)} 0\n`,
    );
    writeFileSync(
      join(ipc, 'sem'),
      `       key      semid perms      nsems   uid   gid  cuid  cgid\n` +
        ` 4 10 600 1 ${String(uid)} 0 ${String(uid)} 0\n`,
    );
    // A fake ipcrm writes what it was asked to remove.
    const bin = folder();
    const asked = join(bin, 'asked');
    writeFileSync(join(bin, 'ipcrm'), `#!/bin/sh\necho "$@" >> ${asked}\n`, { mode: 0o755 });
    const result = runScript(folder(), false, [], { dir: ipc, path: `${bin}:/usr/bin:/bin` });
    expect(result.status).toBe(0);
    expect(readFileSync(asked, 'utf8').trim().split('\n')).toEqual(['-m 7', '-q 9', '-s 10']);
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
        ['/work/1', '1', '1', '/proc/sysvipc', '/tmp', '/dev/shm', '/dev/mqueue'],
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
        ['/work/2', '0', '1', '/proc/sysvipc', '/tmp', '/dev/shm', '/dev/mqueue'],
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

  it('makes the folder of each slot as its user, then closes /work to listing', async () => {
    const { spawn, calls } = fakeSpawn(0);
    const modes: [string, number][] = [];
    await makeSlotFolders(spawn, (path, mode) => {
      modes.push([path, mode]);
    });
    expect(calls.map(({ args, options }) => [args.slice(2), options['uid']])).toEqual([
      [['/work/1'], 20001],
      [['/work/2'], 20002],
      [['/work/3'], 20003],
    ]);
    expect(calls[0]?.args.slice(0, 2)).toEqual(['-e', MKDIR_SCRIPT]);
    expect(modes).toEqual([['/work', 0o711]]);
    await expect(makeSlotFolders(fakeSpawn(1).spawn, () => undefined)).rejects.toThrow();
  });

  it('fails when the script fails, or cannot start', async () => {
    await expect(createIsolatedLauncher(fakeSpawn(1).spawn).prepare(1)).rejects.toThrow();
    await expect(
      createIsolatedLauncher(fakeSpawn(null, new Error('EPERM')).spawn).clear(1),
    ).rejects.toThrow();
  });
});
