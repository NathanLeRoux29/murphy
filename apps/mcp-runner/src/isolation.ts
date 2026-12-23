import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { chmodSync } from 'node:fs';

/** How many local servers run at once: one per slot. */
export const SLOT_COUNT = 3;

/** The user of the first slot; the others follow. */
const FIRST_UID = 20001;

/**
 * Where the folders of the slots are, each its user's alone (0700): a tmpfs of fixed size,
 * mounted `1733` by compose, each folder made by its user at the start of the runner, then
 * `/work` closed to `0711` (`makeSlotFolders`).
 */
const WORK = '/work';

/**
 * The folders every user may write in: a server's files there are taken out with its folder, its
 * message queues of POSIX (`/dev/mqueue`) too.
 */
const SHARED_FOLDERS = ['/tmp', '/dev/shm', '/dev/mqueue'];

/** The objects of System V (shared memory, queues, semaphores), as the kernel lists them. */
const SYSV_IPC = '/proc/sysvipc';

/** The system's own programs, for the commands of the runner. */
const SYSTEM_PATH = '/usr/local/bin:/usr/bin:/bin';

/** The user, and its group, of a slot (1 to 3). */
export function slotUid(slot: number): number {
  return FIRST_UID + slot - 1;
}

/** The folder of a slot: its `HOME`, its caches. */
export function slotHome(slot: number): string {
  return `${WORK}/${String(slot)}`;
}

/**
 * The limits of each local server, set by `prlimit` before it runs:
 * - 1 GiB of data (`RLIMIT_DATA`). It counts the memory a process reserves, not only what it
 *   uses: Node reserves some 560 MB at rest and does not start under 512 MB. At 1 GiB, a server
 *   of Node holds 300 MB and fails at 450 MB; one of Python may use up to 1 GiB, within the
 *   1.75 GB of the container;
 * - 128 processes (its user's, threads included), 1 024 open files, files of 256 MB at most, no
 *   core file.
 * `choom` puts it at 1000 for the killer of processes, as compose puts the whole container
 * (`oom_score_adj`): it cannot go lower. The runner, at 1000 too, weighs less: a server is the one
 * the kernel stops in practice, not by a guarantee. `nice` leaves the processor to the runner.
 */
const LIMITS = [
  '--data=1073741824',
  '--nproc=128',
  '--nofile=1024',
  '--fsize=268435456',
  '--core=0',
];

/**
 * The program and its arguments that start a local server: `env -C` enters its folder (the
 * runner, root without any right on files, could not), then the limits, then the command, its
 * arguments as they are. No shell anywhere.
 */
export function isolatedCommand(
  slot: number,
  argv: readonly string[],
): { file: string; args: string[] } {
  return {
    file: 'env',
    args: [
      '-C',
      slotHome(slot),
      '--',
      'choom',
      '-n',
      '1000',
      '--',
      'prlimit',
      ...LIMITS,
      '--',
      'nice',
      '-n',
      '10',
      '--',
      ...argv,
    ],
  };
}

/**
 * Run by Node as the user of a slot (`node -e SLOT_SCRIPT <folder> <create> <kill> <ipc>
 * <shared>…`):
 * - with `kill` at 1, ends every process of that user, those that left the group of the server
 *   too (`kill(-1)` reaches only them, the script spared);
 * - empties the folder of the slot, what the server closed to itself included, and puts it back
 *   to 0700; fails if the folder is not the user's own;
 * - takes the user's files out of the shared folders (`/tmp`, `/dev/shm`, `/dev/mqueue`);
 * - removes the objects of System V the user owns or made, as `<ipc>` lists them (`-`: none);
 * - with `create` at 1, makes its `tmp` again.
 */
export const SLOT_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [dir, create, kill, ipc, ...shared] = process.argv.slice(1);
if (kill === '1') { try { process.kill(-1, 'SIGKILL'); } catch {} }
const uid = process.getuid();
const own = (p) => { try { const s = fs.lstatSync(p); return s.uid === uid ? s : null; } catch { return null; } };
const open = (p) => {
  const s = own(p);
  if (s === null || !s.isDirectory()) return;
  try { fs.chmodSync(p, 0o700); } catch {}
  let names = [];
  try { names = fs.readdirSync(p); } catch {}
  for (const name of names) open(path.join(p, name));
};
const empty = (d) => {
  let names = [];
  try { names = fs.readdirSync(d); } catch {}
  for (const name of names) {
    const p = path.join(d, name);
    if (own(p) !== null) { open(p); fs.rmSync(p, { recursive: true, force: true }); }
  }
};
const home = own(dir);
if (home === null || !home.isDirectory()) throw new Error('slot folder');
fs.chmodSync(dir, 0o700);
empty(dir);
for (const d of shared) empty(d);
if (ipc !== '-') {
  for (const [file, flag] of [['shm', '-m'], ['msg', '-q'], ['sem', '-s']]) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(ipc, file), 'utf8').trim().split('\\n'); } catch {}
    const head = (lines.shift() || '').trim().split(/\\s+/);
    const at = (name) => head.indexOf(name);
    for (const line of lines) {
      const f = line.trim().split(/\\s+/);
      if (String(uid) !== f[at('uid')] && String(uid) !== f[at('cuid')]) continue;
      try { execFileSync('ipcrm', [flag, f[1]], { stdio: 'ignore' }); } catch {}
    }
  }
}
if (create === '1') fs.mkdirSync(path.join(dir, 'tmp'), { mode: 0o700 });
`;

/** How the runner starts local servers and empties their slots. */
export interface Launcher {
  /** The folder of the slot: the `HOME` of its server. */
  home(slot: number): string;
  /** Before each start: every process of the slot ended, its folder emptied, its `tmp` made. */
  prepare(slot: number): Promise<void>;
  /** After a stop: every process of the slot ended, its folder emptied. */
  clear(slot: number): Promise<void>;
  /**
   * Starts the server, a group of processes of its own (`detached`), its three streams piped,
   * in exactly `env`.
   */
  spawn(slot: number, argv: readonly string[], env: Readonly<Record<string, string>>): ChildProcess;
}

/** How a process starts: `child_process.spawn`, replaced by the tests. */
export type Spawn = typeof nodeSpawn;

/**
 * The launcher of the image: each server as the user of its slot (no capability left once it is
 * not root, `no-new-privileges` keeping it so), in its folder, under its limits. The script of
 * the slots runs as that user too.
 */
export function createIsolatedLauncher(spawn: Spawn = nodeSpawn): Launcher {
  const runSlotScript = (slot: number, create: boolean): Promise<void> =>
    new Promise((resolve, reject) => {
      const uid = slotUid(slot);
      const child = spawn(
        process.execPath,
        ['-e', SLOT_SCRIPT, slotHome(slot), create ? '1' : '0', '1', SYSV_IPC, ...SHARED_FOLDERS],
        { uid, gid: uid, cwd: '/', env: { PATH: SYSTEM_PATH }, stdio: 'ignore' },
      );
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`slot ${String(slot)} not ready`));
      });
    });
  return {
    home: slotHome,
    prepare: (slot) => runSlotScript(slot, true),
    clear: (slot) => runSlotScript(slot, false),
    spawn(slot, argv, env) {
      const uid = slotUid(slot);
      const { file, args } = isolatedCommand(slot, argv);
      return spawn(file, args, { uid, gid: uid, cwd: '/', env, detached: true, stdio: 'pipe' });
    },
  };
}

/**
 * Run by Node as the user of a slot (`node -e MKDIR_SCRIPT <folder>`): makes its folder, 0700, or
 * takes it back to 0700 if its user already made it; fails on anything else in its place.
 */
export const MKDIR_SCRIPT = `
const fs = require('node:fs');
const dir = process.argv[1];
try { fs.mkdirSync(dir, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
const s = fs.lstatSync(dir);
if (!s.isDirectory() || s.uid !== process.getuid()) throw new Error('slot folder');
fs.chmodSync(dir, 0o700);
`;

/**
 * At the start of the runner, before any server: the folder of each slot made by its user in
 * `/work` (mounted `1733`: anyone may make a folder there, none may list it), then `/work`
 * closed to `0711`, the runner its owner. No server can then make, nor take, the folder of
 * another slot.
 */
export async function makeSlotFolders(
  spawn: Spawn = nodeSpawn,
  chmod: (path: string, mode: number) => void = chmodSync,
): Promise<void> {
  for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
    const uid = slotUid(slot);
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', MKDIR_SCRIPT, slotHome(slot)], {
        uid,
        gid: uid,
        cwd: '/',
        env: { PATH: SYSTEM_PATH },
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`slot ${String(slot)} folder not made`));
      });
    });
  }
  chmod(WORK, 0o711);
}
