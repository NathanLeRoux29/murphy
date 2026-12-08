import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Le script deploy/murphy-update est testé avec de faux git et docker en tête du
// PATH, dans un dossier temporaire : rien de réel n'est lancé. Les faux lisent
// leur comportement dans des variables FAKE_* et notent leurs appels dans des
// fichiers journaux que les tests relisent.

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const scriptPath = join(repoRoot, 'deploy', 'murphy-update');

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const PREV = 'c'.repeat(40);

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

function runScript(env: NodeJS.ProcessEnv): RunResult {
  try {
    const stdout = execFileSync('/bin/bash', [scriptPath], {
      env,
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { status: 0, stdout, stderr: '' };
  } catch (error) {
    const err = error as {
      status?: number;
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      message?: string;
    };
    return {
      status: err.status ?? -1,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : (err.message ?? 'échec sans message'),
    };
  }
}

describe('deploy/murphy-update', () => {
  const roots: string[] = [];
  let root: string;
  let bin: string;
  let home: string;
  let src: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'murphy-update-'));
    roots.push(root);
    bin = join(root, 'bin');
    home = join(root, 'home');
    src = join(home, 'src');
    mkdirSync(bin);
    mkdirSync(src, { recursive: true });
    if (existsSync(scriptPath)) {
      chmodSync(scriptPath, 0o755);
    }

    // Faux git : répond aux appels du script, note chaque invocation.
    writeFileSync(
      join(bin, 'git'),
      [
        '#!/usr/bin/env bash',
        'printf "git %s\\n" "$*" >> "$FAKE_DIR/git-calls.log"',
        '[ "$1" = "-C" ] && shift 2',
        'case "$1 $2" in',
        '  "rev-parse --git-dir") echo .git ;;',
        '  "rev-parse HEAD") echo "${FAKE_GIT_HEAD:-}" ;;',
        '  "rev-parse origin/dev") echo "${FAKE_GIT_ORIGIN:-}" ;;',
        '  "switch --detach") ;;',
        '  "fetch origin") if [ "${FAKE_GIT_FETCH_FAILS:-0}" = 1 ]; then echo "fetch échoué" >&2; exit 1; fi ;;',
        '  *) echo "faux git : appel inattendu : $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    // Faux docker : construit (ou échoue), arrête et relance le conteneur,
    // répond au contrôle de santé.
    writeFileSync(
      join(bin, 'docker'),
      [
        '#!/usr/bin/env bash',
        'printf "docker %s\\n" "$*" >> "$FAKE_DIR/docker-calls.log"',
        'cmd="$1"; shift',
        'case "$cmd" in',
        '  build)',
        '    if [ "${FAKE_BUILD_FAILS:-0}" = 1 ]; then echo "échec de construction" >&2; exit 1; fi',
        '    ;;',
        '  compose)',
        '    [ "$1" = "-f" ] && shift 2',
        '    sub="$1"; shift',
        '    case "$sub" in',
        '      ps) echo fake-container ;;',
        '      stop) ;;',
        '      up) printf "%s\\n" "${MURPHY_IMAGE:-latest}" >> "$FAKE_DIR/running-image" ;;',
        '      *) echo "faux docker : compose $sub inattendu" >&2; exit 1 ;;',
        '    esac',
        '    ;;',
        '  inspect)',
        '    if [ "${FAKE_HEALTH_MODE:-healthy}" = stuck ]; then echo starting; else echo healthy; fi',
        '    ;;',
        '  *) echo "faux docker : $cmd inattendu" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    chmodSync(join(bin, 'git'), 0o755);
    chmodSync(join(bin, 'docker'), 0o755);
  });

  afterAll(() => {
    for (const dir of roots) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  // L'environnement commun : faux outils en tête du PATH, MURPHY_HOME dans le
  // dossier temporaire, contrôle de santé rapide pour les tests.
  function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      FAKE_DIR: root,
      MURPHY_HOME: home,
      MURPHY_UPDATE_HEALTH_INTERVAL: '0.05',
      MURPHY_UPDATE_HEALTH_TIMEOUT: '1',
      ...extra,
    };
  }

  function log(): string {
    return existsSync(join(home, 'update.log'))
      ? readFileSync(join(home, 'update.log'), 'utf8')
      : '';
  }

  function calls(name: string): string {
    const path = join(root, `${name}-calls.log`);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  }

  function runningImage(): string | undefined {
    const path = join(root, 'running-image');
    if (!existsSync(path)) return undefined;
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    return lines.at(-1);
  }

  function lastGood(): string | undefined {
    const path = join(home, '.update-state');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
  }

  function backupDirs(): string[] {
    const dir = join(home, 'backups');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).sort();
  }

  it('ne construit rien quand le dernier commit déployé est déjà origin/dev', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: OLD }));
    expect(result.status).toBe(0);
    expect(calls('git')).toContain('fetch origin dev');
    expect(calls('docker')).not.toContain('build');
    expect(log()).toContain(OLD);
    expect(lastGood()).toBe(OLD);
  });

  it('construit et lance au premier passage, même si le clone est déjà sur origin/dev', () => {
    // Clone neuf : HEAD == origin/dev, mais rien n'a encore été déployé.
    const result = runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(calls('docker')).toContain(`build -f apps/server/Dockerfile -t murphy-server:${NEW}`);
    expect(runningImage()).toBe(NEW);
    expect(lastGood()).toBe(NEW);
    expect(log()).toContain('réussie');
  });

  it('construit l’image étiquetée par commit, sauvegarde les données et relance', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);

    const dockerCalls = calls('docker');
    expect(dockerCalls).toContain(`build -f apps/server/Dockerfile -t murphy-server:${NEW}`);
    // Le conteneur est arrêté avant la relance, pas avant la construction.
    expect(dockerCalls.indexOf('stop murphy')).toBeGreaterThan(dockerCalls.indexOf('build'));
    expect(runningImage()).toBe(NEW);
    expect(lastGood()).toBe(NEW);
    expect(log()).toContain(NEW);
    expect(log()).toContain('réussie');
    // Le clone est resté sur le commit construit, pour la prochaine comparaison.
    expect(calls('git')).toContain(`switch --detach ${NEW}`);
  });

  it('réessaie au passage suivant après un échec de construction', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    // Premier passage : le clone est passé sur origin/dev, mais la construction échoue.
    const first = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_BUILD_FAILS: '1' }),
    );
    expect(first.status).not.toBe(0);
    // Second passage : le clone est resté sur origin/dev, la mise à jour n'est pas perdue.
    const second = runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEW }));
    expect(second.status).toBe(0);
    expect(calls('docker')).toContain(`build -f apps/server/Dockerfile -t murphy-server:${NEW}`);
    expect(runningImage()).toBe(NEW);
    expect(lastGood()).toBe(NEW);
  });

  it('laisse le serveur en place quand la construction échoue', () => {
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_BUILD_FAILS: '1' }),
    );
    expect(result.status).not.toBe(0);
    expect(calls('docker')).not.toContain('stop murphy');
    expect(calls('docker')).not.toContain('up -d');
    expect(runningImage()).toBeUndefined();
    expect(lastGood()).toBeUndefined();
    expect(log()).toContain('échec');
    expect(log()).not.toContain('réussie');
  });

  it('sauvegarde data/ dans backups/<date>-<commit> et ne garde que les 5 dernières', () => {
    const dataFile = join(home, 'data', 'murphy.sqlite');
    mkdirSync(join(home, 'data'), { recursive: true });
    writeFileSync(dataFile, 'donnees');
    // Cinq sauvegardes anciennes, la sixième arrivera avec la mise à jour.
    for (let day = 1; day <= 5; day++) {
      const dir = join(home, 'backups', `2026120${String(day)}-000000-${OLD}`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(2026, 11, day), new Date(2026, 11, day));
    }

    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);

    const dirs = backupDirs();
    expect(dirs).toHaveLength(5);
    expect(dirs.some((d) => d.endsWith(`-${NEW}`))).toBe(true);
    // La plus ancienne a cédé la place à la nouvelle.
    expect(dirs).not.toContain(`20261201-000000-${OLD}`);
    const backupData = join(home, 'backups', dirs.at(-1) ?? '', 'data', 'murphy.sqlite');
    expect(readFileSync(backupData, 'utf8')).toBe('donnees');
  });

  it("revient à l'image précédente et à la sauvegarde si le serveur ne devient pas healthy", () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    const result = runScript(
      env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(result.status).not.toBe(0);

    // Deux relances : d'abord la nouvelle image, puis l'ancienne.
    const history = readFileSync(join(root, 'running-image'), 'utf8').trim().split('\n');
    expect(history).toEqual([NEW, PREV]);
    // Le retour arrière arrête à nouveau le conteneur avant de relancer l'ancienne image.
    const dockerCalls = calls('docker');
    expect(dockerCalls.match(/stop murphy/g) ?? []).toHaveLength(2);
    expect(lastGood()).toBe(PREV);
    expect(log()).toContain('retour arrière');
    expect(log()).not.toContain('réussie');
  });

  it('laisse le nouveau conteneur en place à la première mise à jour ratée (aucune image précédente)', () => {
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(result.status).not.toBe(0);
    expect(runningImage()).toBe(NEW);
    expect(log()).toContain('retour arrière');
    expect(log()).toContain('aucune image précédente');
  });

  it('note le fetch qui échoue dans le journal et ne touche à rien', () => {
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_GIT_FETCH_FAILS: '1' }),
    );
    expect(result.status).not.toBe(0);
    expect(calls('docker')).not.toContain('build');
    expect(log()).toContain('fetch');
  });

  it('relance le conteneur avec l’image en place si la sauvegarde échoue', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    mkdirSync(join(home, 'backups'), { recursive: true });
    chmodSync(join(home, 'backups'), 0o555);
    const result = runScript(env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW }));
    chmodSync(join(home, 'backups'), 0o755);
    expect(result.status).not.toBe(0);
    expect(runningImage()).toBe(PREV);
    expect(log()).toContain('relance');
  });

  it('refuse de se lancer deux fois en même temps (verrou)', () => {
    const lock = join(home, '.update.lock');
    const holder = spawn('flock', [lock, '-c', 'sleep 30'], { stdio: 'ignore' });
    try {
      const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
      expect(result.status).toBe(0);
      expect(calls('docker')).not.toContain('build');
      expect(log()).toContain('déjà');
    } finally {
      holder.kill('SIGTERM');
    }
  });

  it("n'écrit aucun secret dans le journal ni dans la sortie", () => {
    const result = runScript(
      env({
        FAKE_GIT_HEAD: OLD,
        FAKE_GIT_ORIGIN: NEW,
        LLM_API_KEY: 'cle-du-modele-a-ne-pas-journaliser',
        ACCESS_TOKEN: 'code-d-acces-a-ne-pas-journaliser',
        SEARXNG_SECRET: 'secret-searxng-a-ne-pas-journaliser',
      }),
    );
    expect(result.status).toBe(0);
    const everything = `${log()}\n${result.stdout}\n${result.stderr}`;
    expect(everything).not.toContain('cle-du-modele-a-ne-pas-journaliser');
    expect(everything).not.toContain('code-d-acces-a-ne-pas-journaliser');
    expect(everything).not.toContain('secret-searxng-a-ne-pas-journaliser');
  });

  it('répond une erreur claire quand le clone est absent', () => {
    rmSync(src, { recursive: true });
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/src/);
  });

  it("prend ~/murphy par défaut quand MURPHY_HOME n'est pas réglée", () => {
    const murphyDefault = join(home, 'murphy');
    mkdirSync(join(murphyDefault, 'src'), { recursive: true });
    const withoutHome = env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW });
    delete withoutHome['MURPHY_HOME'];
    const result = runScript(withoutHome);
    expect(result.status).toBe(0);
    expect(existsSync(join(murphyDefault, 'update.log'))).toBe(true);
    expect(runningImage()).toBe(NEW);
  });
});
