import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// scripts/version.sh, le seul calcul du numéro de version exact (0.1.N, N = nombre de commits
// de HEAD). Il est copié dans de petits dépôts git temporaires : il lit le package.json et
// l'historique du dépôt où il se trouve, pas ceux du dossier courant.

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const scriptPath = join(repoRoot, 'scripts', 'version.sh');

/** git sans la configuration de la machine : une identité d'essai, aucun crochet. */
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'essai',
  GIT_AUTHOR_EMAIL: '',
  GIT_COMMITTER_NAME: 'essai',
  GIT_COMMITTER_EMAIL: '',
};

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
}

/** A repository holding the script and a package.json at `version`, with `commits` commits. */
function makeRepo(version: string | null, commits: number): string {
  const root = mkdtempSync(join(tmpdir(), 'murphy-version-'));
  roots.push(root);
  mkdirSync(join(root, 'scripts'));
  copyFileSync(scriptPath, join(root, 'scripts', 'version.sh'));
  const manifest = version === null ? { name: 'murphy' } : { name: 'murphy', version };
  writeFileSync(join(root, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (commits > 0) {
    git(root, 'init', '-q', '-b', 'dev');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'premier');
    for (let i = 1; i < commits; i += 1) {
      git(root, 'commit', '-q', '--allow-empty', '-m', `commit ${String(i + 1)}`);
    }
  }
  return root;
}

interface Run {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs the script of `root` from another folder, with `path` as PATH. */
function run(root: string, path = process.env['PATH'] ?? ''): Run {
  try {
    const stdout = execFileSync('/bin/bash', [join(root, 'scripts', 'version.sh')], {
      cwd: tmpdir(),
      env: { ...gitEnv, PATH: path },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? -1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

describe('scripts/version.sh', () => {
  it('écrit 0.1.N, N le nombre de commits de HEAD', () => {
    expect(run(makeRepo('0.1.0', 3))).toEqual({ status: 0, stdout: '0.1.3\n', stderr: '' });
  });

  it('prend la partie écrite à la main (majeur et mineur) dans le package.json racine', () => {
    expect(run(makeRepo('0.2.7', 2)).stdout).toBe('0.2.2\n');
  });

  it('suit l’historique : un commit de plus, un numéro de plus', () => {
    const root = makeRepo('0.1.0', 1);
    expect(run(root).stdout).toBe('0.1.1\n');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'suivant');
    expect(run(root).stdout).toBe('0.1.2\n');
  });

  it('retombe sur la version du package.json + « dev » hors d’un dépôt git', () => {
    expect(run(makeRepo('0.1.0', 0))).toEqual({ status: 0, stdout: '0.1.0-dev\n', stderr: '' });
  });

  it('retombe sur « dev » dans un historique superficiel, où le compte serait faux', () => {
    const origin = makeRepo('0.1.0', 4);
    const shallow = join(origin, 'superficiel');
    git(origin, 'clone', '-q', '--depth', '1', `file://${origin}`, shallow);
    expect(run(shallow).stdout).toBe('0.1.0-dev\n');
  });

  it('retombe sur « dev » quand git est introuvable', () => {
    const root = makeRepo('0.1.0', 2);
    // Un PATH sans git : seulement les outils de base, copiés à part.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['sed', 'head', 'dirname']) {
      const where = execFileSync('/bin/bash', ['-c', `command -v ${tool}`], {
        encoding: 'utf8',
      }).trim();
      copyFileSync(where, join(bin, tool));
      execFileSync('chmod', ['755', join(bin, tool)]);
    }
    expect(run(root, bin)).toEqual({ status: 0, stdout: '0.1.0-dev\n', stderr: '' });
  });

  it('échoue, sans rien écrire sur la sortie, si le package.json n’a pas de version', () => {
    const result = run(makeRepo(null, 1));
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(/version/);
  });

  it('donne, dans ce dépôt, 0.1.N ou 0.1.0-dev', () => {
    expect(run(repoRoot).stdout).toMatch(/^0\.1\.(?:[1-9]\d*|0-dev)\n$/);
  });
});

describe('les numéros des paquets', () => {
  it('un seul numéro pour tout le dépôt : chaque package.json est à 0.1.0', () => {
    for (const manifest of [
      'package.json',
      'apps/mcp-runner/package.json',
      'apps/mobile/package.json',
      'apps/server/package.json',
      'packages/shared/package.json',
      'packages/mcp-test-server/package.json',
    ]) {
      const { version } = JSON.parse(readFileSync(join(repoRoot, manifest), 'utf8')) as {
        version?: unknown;
      };
      expect({ manifest, version }).toEqual({ manifest, version: '0.1.0' });
    }
  });
});
