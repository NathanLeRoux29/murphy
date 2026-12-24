import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Le script deploy/murphy-update est testé avec de faux git et docker en tête du
// PATH, dans un dossier temporaire : rien de réel n'est lancé. Les faux sont
// fidèles au vrai docker : ils notent le dossier courant, le dossier de projet
// (--project-directory) et le fichier -f (exigé, relatif au dossier courant
// comme pour le vrai), refusent un « up » sans image construite, et notent
// chaque stop, start et up. Leur comportement se règle par des variables
// FAKE_* et chaque appel est noté dans des fichiers journaux relus par les
// tests. Des repères (stop-started, up-started-<image>, inspect-started)
// servent de rendez-vous aux tests d'interruption : le signal part quand
// l'étape visée est en cours, plus jamais à un délai fixe près.

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const scriptPath = join(repoRoot, 'deploy', 'murphy-update');

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const PREV = 'c'.repeat(40);
const NEXT = 'd'.repeat(40);

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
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
    makeClone(src);
    if (existsSync(scriptPath)) {
      chmodSync(scriptPath, 0o755);
    }

    // Faux git : répond aux appels du script, note chaque invocation et son
    // dossier ; un changement de commit met le clone à jour, compose.yaml compris.
    writeFileSync(
      join(bin, 'git'),
      [
        '#!/usr/bin/env bash',
        'printf "cwd=%s\\ngit %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/git-calls.log"',
        'dir=""',
        'if [ "$1" = "-C" ]; then dir="$2"; shift 2; fi',
        'case "$1 $2" in',
        '  "rev-parse --git-dir") echo .git ;;',
        '  "rev-parse HEAD") echo "${FAKE_GIT_HEAD:-}" ;;',
        '  "rev-parse FETCH_HEAD") echo "${FAKE_GIT_ORIGIN:-}" ;;',
        '  "switch --detach")',
        '    if [ "${FAKE_SWITCH_FAILS:-0}" = 1 ]; then echo "échec du switch" >&2; exit 1; fi',
        '    # Comme un vrai changement de commit : le clone reflète le commit d’arrivée.',
        '    if [ -n "$dir" ] && [ -n "${*: -1}" ]; then printf "compose: %s\\n" "${*: -1}" > "$dir/deploy/compose.yaml"; fi ;;',
        '  "fetch origin")',
        '    if [ "${FAKE_GIT_FETCH_FAILS:-0}" = 1 ]; then echo "fetch échoué" >&2; exit 1; fi ;;',
        '  "cat-file -e")',
        '    rev="${3%%:*}"',
        '    case " ${FAKE_GIT_HEAD:-} ${FAKE_GIT_ORIGIN:-} ${FAKE_GIT_COMMITS:-} " in',
        '      *" $rev "*) ;;',
        '      *) exit 1 ;;',
        '    esac ;;',
        '  "show "*) echo "compose: ${2%%:*}" ;;',
        '  *) echo "faux git : appel inattendu : $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    // Faux docker : construit (ou échoue), arrête, lance, répond au contrôle de
    // santé, liste et retire des images — comme le vrai : fichier -f exigé,
    // image exigée pour un « up ».
    writeFileSync(
      join(bin, 'docker'),
      [
        '#!/usr/bin/env bash',
        'printf "cwd=%s\\ndocker %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/docker-calls.log"',
        'cmd="$1"; shift',
        'f=""',
        'proj=""',
        'args=()',
        'while [ $# -gt 0 ]; do',
        '  if [ "$1" = "-f" ]; then f="$2"; shift 2;',
        '  elif [ "$1" = "--project-directory" ]; then proj="$2"; shift 2;',
        '  else args+=("$1"); shift; fi',
        'done',
        'if [ -n "$proj" ]; then printf "proj=%s\\n" "$proj" >> "$FAKE_DIR/docker-calls.log"; fi',
        'if [ -n "$f" ]; then',
        '  if [ ! -f "$f" ]; then echo "no such file: $f" >&2; exit 1; fi',
        '  if [ "$cmd" = "compose" ]; then printf "compose=%s\\n" "$(head -n 1 "$f")" >> "$FAKE_DIR/docker-calls.log"; fi',
        'fi',
        'sub="${args[0]:-}"',
        'case "$cmd" in',
        '  build)',
        '    if [ "${FAKE_BUILD_FAILS:-0}" = 1 ]; then echo "échec de construction (faux docker)" >&2; exit 1; fi',
        '    prev=""',
        '    for a in "${args[@]}"; do',
        '      [ "$prev" = "-t" ] && img="$a"',
        '      prev="$a"',
        '    done',
        '    if [ -n "${img:-}" ]; then grep -qFx "$img" "$FAKE_DIR/images" 2>/dev/null || printf "%s\\n" "$img" >> "$FAKE_DIR/images"; fi',
        '    ;;',
        '  compose)',
        '    case "$sub" in',
        '      ps) echo fake-container ;;',
        '      stop)',
        '        touch "$FAKE_DIR/stop-started"',
        '        if [ "${FAKE_STOP_WAIT_RELEASE:-0}" = 1 ]; then',
        '          for i in $(seq 200); do',
        '            [ -f "$FAKE_DIR/stop-release" ] && break',
        '            sleep 0.05',
        '          done',
        '        fi',
        '        if [ "${FAKE_STOP_FAILS:-0}" = 1 ]; then echo "échec de l’arrêt (faux docker)" >&2; exit 1; fi',
        '        if [ -n "${FAKE_STOP_LOCKS_HOME:-}" ] && [ ! -f "$FAKE_DIR/home-locked" ]; then',
        '          touch "$FAKE_DIR/home-locked"',
        '          chmod 555 "$MURPHY_HOME"',
        '        fi',
        '        if [ -n "${FAKE_STOP_SLEEP:-}" ]; then sleep "$FAKE_STOP_SLEEP"; fi ;;',
        '      start) ;;',
        '      up)',
        '        printf "%s\\n" "${MURPHY_IMAGE:-latest}" >> "$FAKE_DIR/running-image"',
        '        if ! grep -qFx "murphy-server:${MURPHY_IMAGE:-latest}" "$FAKE_DIR/images" 2>/dev/null; then',
        '          echo "image murphy-server:${MURPHY_IMAGE:-latest} introuvable (faux docker)" >&2',
        '          exit 1',
        '        fi',
        '        if [ "${FAKE_UP_FAILS:-0}" = 1 ] && [ ! -f "$FAKE_DIR/up-failed-once" ]; then',
        '          touch "$FAKE_DIR/up-failed-once"',
        '          echo "échec du lancement (faux docker)" >&2',
        '          exit 1',
        '        fi',
        '        if [ "${FAKE_UP_FAILS_EVERY:-0}" = 1 ]; then',
        '          echo "échec du lancement (faux docker, toujours)" >&2',
        '          exit 1',
        '        fi',
        '        # La nouvelle version « migre » les données, comme un vrai démarrage',
        '        # (une seule fois, et seulement pour l’image qui y est autorisée :',
        '        # la remise en état relance une autre image, qui ne migre pas).',
        '        if [ -n "${FAKE_UP_TOUCHES_DATA:-}" ] && [ "${MURPHY_IMAGE:-}" = "${FAKE_UP_TOUCHES_DATA:-}" ] && [ -d "$MURPHY_HOME/data" ] && [ ! -f "$FAKE_DIR/up-touched-data" ]; then',
        '          printf "migration\\n" >> "$MURPHY_HOME/data/murphy.sqlite"',
        '          touch "$FAKE_DIR/up-touched-data"',
        '        fi',
        '        # Rendez-vous pour les tests d’interruption : le « up » reste en',
        '        # cours jusqu’à ce que le test écrive up-release, pour que le',
        '        # signal tombe pendant lui, quelle que soit la vitesse de la machine.',
        '        if [ "${FAKE_UP_WAIT_RELEASE:-0}" = 1 ]; then',
        '          touch "$FAKE_DIR/up-started-${MURPHY_IMAGE:-latest}"',
        '          for i in $(seq 200); do',
        '            [ -f "$FAKE_DIR/up-release" ] && break',
        '            sleep 0.05',
        '          done',
        '        fi ;;',
        '      *) echo "faux docker : compose $sub inattendu" >&2; exit 1 ;;',
        '    esac',
        '    ;;',
        '  inspect)',
        '    touch "$FAKE_DIR/inspect-started"',
        '    if [ "${FAKE_INSPECT_WAIT_RELEASE:-0}" = 1 ]; then',
        '      for i in $(seq 200); do',
        '        [ -f "$FAKE_DIR/inspect-release" ] && break',
        '        sleep 0.05',
        '      done',
        '    fi',
        '    if [ -n "${FAKE_INSPECT_CHMOD:-}" ] && [ ! -f "$FAKE_DIR/inspect-chmod-done" ]; then',
        '      touch "$FAKE_DIR/inspect-chmod-done"',
        '      chmod "${FAKE_INSPECT_CHMOD}" "$MURPHY_HOME/backups" 2>/dev/null',
        '    fi',
        '    if [ -n "${FAKE_INSPECT_CHMOD_FILES:-}" ] && [ ! -f "$FAKE_DIR/inspect-files-chmod-done" ]; then',
        '      touch "$FAKE_DIR/inspect-files-chmod-done"',
        '      chmod 000 "$MURPHY_HOME"/backups/*/data/* 2>/dev/null',
        '    fi',
        '    if [ "${FAKE_HEALTH_MODE:-healthy}" = stuck ]; then echo starting; else echo healthy; fi',
        '    ;;',
        '  image)',
        '    case "$sub" in',
        '      ls) [ -f "$FAKE_DIR/images" ] && grep -v "^$" "$FAKE_DIR/images" || true ;;',
        '      rm)',
        '        [ -f "$FAKE_DIR/images" ] || exit 0',
        '        for tag in "${args[@]:1}"; do',
        '          grep -vFx "$tag" "$FAKE_DIR/images" > "$FAKE_DIR/images.tmp" 2>/dev/null || true',
        '          mv "$FAKE_DIR/images.tmp" "$FAKE_DIR/images"',
        '        done ;;',
        '      *) echo "faux docker : image $sub inattendu" >&2; exit 1 ;;',
        '    esac',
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
      // Les scénarios d'essai laissent parfois des droits verrouillés
      // (dossier de sauvegardes, data/ illisible) : on les rouvre d'abord.
      try {
        execFileSync('chmod', ['-R', 'u+rwX', dir], { stdio: 'ignore' });
      } catch {
        // chmod absent : on tente le retrait tel quel.
      }
      rmSync(dir, { force: true, recursive: true });
    }
  });

  // Un clone réduit à ce que le script touche : le Dockerfile et le compose.yaml.
  function makeClone(base: string): void {
    mkdirSync(join(base, 'apps', 'server'), { recursive: true });
    mkdirSync(join(base, 'deploy'), { recursive: true });
    writeFileSync(join(base, 'apps', 'server', 'Dockerfile'), '# Dockerfile d’essai\n');
    writeFileSync(join(base, 'deploy', 'compose.yaml'), 'compose: deploy\n');
  }

  // L'environnement commun : faux outils en tête du PATH, MURPHY_HOME dans le
  // dossier temporaire, contrôle de santé rapide pour les tests. Le script est
  // lancé depuis `cwd`, un dossier quelconque : il n'a pas le droit de supposer
  // où il est appelé (service systemd, cron…).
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

  function runScript(envVars: NodeJS.ProcessEnv, cwd = root): RunResult {
    try {
      const stdout = execFileSync('/bin/bash', [scriptPath], {
        env: envVars,
        cwd,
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
    return readFileSync(path, 'utf8').trimEnd().split('\n').at(-1);
  }

  function runningImageHistory(): string[] {
    const path = join(root, 'running-image');
    return existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split('\n') : [];
  }

  function lastGood(): string | undefined {
    const path = join(home, '.update-state');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
  }

  function lastFailed(): string | undefined {
    const path = join(home, '.update-failed');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
  }

  function backupDirs(): string[] {
    const dir = join(home, 'backups');
    if (!existsSync(dir)) return [];
    return readdirSync(dir).sort();
  }

  function buildCount(): number {
    return (calls('docker').match(/docker build/g) ?? []).length;
  }

  // Le registre du faux docker : une image doit exister pour qu'un « up »
  // la lance (une construction la crée).
  function seedImages(tags: string[]): void {
    writeFileSync(
      join(root, 'images'),
      `${tags.map((tag) => `murphy-server:${tag}`).join('\n')}\n`,
    );
  }

  function makeData(content = 'donnees'): string {
    const dataFile = join(home, 'data', 'murphy.sqlite');
    mkdirSync(join(home, 'data'), { recursive: true });
    writeFileSync(dataFile, content);
    return dataFile;
  }

  // Attend qu'un repère du faux docker apparaisse : le rendez-vous avec le
  // script remplace un délai fixe, pour que le signal d'interruption tombe
  // exactement pendant l'étape visée, quelle que soit la vitesse de la
  // machine. Interrogation toutes les 20 ms, 10 s au plus.
  async function waitForFile(path: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!existsSync(path)) {
      if (Date.now() > deadline) {
        throw new Error(`repère attendu absent : ${path}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it('ne construit rien et n’écrit rien quand le dernier commit déployé est déjà origin/dev', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: OLD }));
    expect(result.status).toBe(0);
    expect(calls('git')).toContain('fetch origin dev');
    expect(buildCount()).toBe(0);
    // Rien à faire à chaque passage de 5 min : le journal ne raconte que les
    // changements et les erreurs.
    expect(log()).toBe('');
    expect(lastGood()).toBe(OLD);
    // La comparaison passe par FETCH_HEAD, résultat du fetch.
    expect(calls('git')).toContain('rev-parse FETCH_HEAD');
    expect(calls('git')).not.toContain('rev-parse origin/dev');
  });

  it('ne retente pas un commit jamais healthy tant que dev n’a pas bougé', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const stuck = env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' });
    const first = runScript(stuck);
    expect(first.status).not.toBe(0);
    expect(lastFailed()).toBe(NEW);
    const logAfterFirst = log();
    expect(logAfterFirst).toContain(NEW);
    expect(logAfterFirst).toContain('échec');

    // Deuxième passage : commit ignoré, sans nouvelle construction ni journal.
    const second = runScript(stuck);
    expect(second.status).toBe(0);
    expect(buildCount()).toBe(1);
    expect(log()).toBe(logAfterFirst);

    // Troisième passage : dev a bougé, on retente.
    const third = runScript(
      env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEXT, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(third.status).not.toBe(0);
    expect(buildCount()).toBe(2);
    expect(lastFailed()).toBe(NEXT);
  });

  it('construit et lance au premier passage, même si le clone est déjà sur origin/dev', () => {
    // Clone neuf : HEAD == origin/dev, mais rien n'a encore été déployé.
    const result = runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(buildCount()).toBe(1);
    expect(runningImage()).toBe(NEW);
    expect(lastGood()).toBe(NEW);
    expect(log()).toContain('réussie');
  });

  it('prépare le dossier des APK monté par compose, sans toucher à ce qu’il contient', () => {
    // compose refuse de démarrer murphy si la source d'un montage manque (create_host_path:
    // false) ; créé par le script, le dossier reste à l'utilisateur, jamais à root.
    const result = runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(statSync(join(home, 'apk')).isDirectory()).toBe(true);
    writeFileSync(join(home, 'apk', 'murphy-dev-abc.apk'), 'apk');
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    expect(runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW })).status).toBe(0);
    expect(readFileSync(join(home, 'apk', 'murphy-dev-abc.apk'), 'utf8')).toBe('apk');
  });

  it('construit depuis n’importe quel dossier courant (service systemd, cron…)', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    // Le Dockerfile passé à -f existe bien, où que le script soit lancé.
    expect(calls('docker')).toContain(`-f ${join(src, 'apps', 'server', 'Dockerfile')}`);
    expect(buildCount()).toBe(1);
    expect(lastGood()).toBe(NEW);
  });

  it('construit l’image étiquetée par commit, sauvegarde les données et relance', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);

    const dockerCalls = calls('docker');
    expect(dockerCalls).toContain(`-t murphy-server:${NEW}`);
    // Le conteneur est arrêté avant la relance, pas avant la construction.
    expect(dockerCalls.indexOf('stop murphy')).toBeGreaterThan(dockerCalls.indexOf('build'));
    // compose est toujours appelé avec le clone comme dossier de projet :
    // les chemins relatifs du compose.yaml (settings.yml, contexte de build)
    // y restent justes.
    expect(dockerCalls).toContain(`--project-directory ${join(src, 'deploy')}`);
    expect(dockerCalls).toContain(`-f ${join(src, 'deploy', 'compose.yaml')}`);
    // Aucun « up » ne doit reconstruire, surtout pas un retour arrière.
    expect(dockerCalls).toMatch(/up -d --no-build murphy/);
    expect(runningImage()).toBe(NEW);
    expect(lastGood()).toBe(NEW);
    expect(log()).toContain(NEW);
    expect(log()).toContain('réussie');
    // Le clone est resté sur le commit construit.
    expect(calls('git')).toContain(`switch --detach --force ${NEW}`);
  });

  it('passe à l’image la version calculée par scripts/version.sh du clone', () => {
    // Un faux script, qui dit aussi d'où il est lancé : depuis le clone, quel que soit le
    // dossier courant du service.
    mkdirSync(join(src, 'scripts'));
    writeFileSync(
      join(src, 'scripts', 'version.sh'),
      '#!/usr/bin/env bash\nprintf "%s\\n" "$0" > "$FAKE_DIR/version-script"\necho 0.1.42\n',
    );
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(calls('docker')).toContain(
      `docker build --build-arg MURPHY_VERSION=0.1.42 -f ${join(src, 'apps', 'server', 'Dockerfile')}`,
    );
    expect(readFileSync(join(root, 'version-script'), 'utf8')).toBe(
      `${join(src, 'scripts', 'version.sh')}\n`,
    );
    expect(lastGood()).toBe(NEW);
  });

  it('construit sans version (le serveur dira « dev ») quand le script manque ou échoue', () => {
    // Un commit d'avant le script, ou un script en échec : la mise à jour continue.
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    expect(runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW })).status).toBe(0);
    expect(calls('docker')).not.toContain('--build-arg');
    expect(lastGood()).toBe(NEW);

    mkdirSync(join(src, 'scripts'));
    writeFileSync(join(src, 'scripts', 'version.sh'), '#!/usr/bin/env bash\necho 0.1.9\nexit 1\n');
    expect(runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEXT })).status).toBe(0);
    expect(calls('docker')).not.toContain('--build-arg');
    expect(lastGood()).toBe(NEXT);
  });

  it('laisse le serveur en place quand la construction échoue, sans retenter à l’infini', () => {
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_BUILD_FAILS: '1' }),
    );
    expect(result.status).not.toBe(0);
    expect(calls('docker')).not.toContain('stop murphy');
    expect(calls('docker')).not.toContain('up -d');
    expect(runningImage()).toBeUndefined();
    expect(lastGood()).toBeUndefined();
    // Le commit raté est noté : pas de reconstruction toutes les 5 minutes
    // tant que dev n'a pas bougé.
    expect(lastFailed()).toBe(NEW);
    expect(log()).toContain('échec');
    expect(log()).not.toContain('réussie');
  });

  it('ne reconstruit pas un commit qui a raté à la construction, retente au commit suivant', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const broken = env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_BUILD_FAILS: '1' });
    const first = runScript(broken);
    expect(first.status).not.toBe(0);
    expect(lastFailed()).toBe(NEW);

    // Deuxième passage, même commit : ignoré, aucune construction.
    const logAfterFirst = log();
    const second = runScript(broken);
    expect(second.status).toBe(0);
    expect(buildCount()).toBe(1);
    expect(log()).toBe(logAfterFirst);

    // Troisième passage : dev a bougé, on construit le nouveau commit.
    const third = runScript(env({ FAKE_GIT_HEAD: NEW, FAKE_GIT_ORIGIN: NEXT }));
    expect(third.status).toBe(0);
    expect(buildCount()).toBe(2);
    expect(runningImage()).toBe(NEXT);
    expect(lastGood()).toBe(NEXT);
    expect(lastFailed()).toBeUndefined();
  });

  it('sauvegarde data/ sous le commit qu’on quitte et ne garde que les 5 dernières', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    makeData();
    for (let day = 1; day <= 5; day++) {
      const dir = join(home, 'backups', `2026120${String(day)}-000000-${OLD}`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(2026, 11, day), new Date(2026, 11, day));
    }

    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);

    const dirs = backupDirs();
    expect(dirs).toHaveLength(5);
    // La sauvegarde porte le nom du commit qu'on quitte : c'est l'état des
    // données vu par cette image.
    expect(dirs.at(-1)?.endsWith(`-${OLD}`)).toBe(true);
    expect(dirs).not.toContain(`20261201-000000-${OLD}`);
    const backupData = join(home, 'backups', dirs.at(-1) ?? '', 'data', 'murphy.sqlite');
    expect(readFileSync(backupData, 'utf8')).toBe('donnees');
  });

  it('revient à l’image précédente et à sa configuration, données restaurées', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    for (let day = 1; day <= 5; day++) {
      const dir = join(home, 'backups', `2026120${String(day)}-000000-${PREV}`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(2026, 11, day), new Date(2026, 11, day));
    }
    const result = runScript(
      env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(result.status).not.toBe(0);

    // Deux relances : d'abord la nouvelle image, puis l'ancienne.
    expect(runningImageHistory()).toEqual([NEW, PREV]);
    const dockerCalls = calls('docker');
    expect(dockerCalls.match(/stop murphy/g) ?? []).toHaveLength(2);
    // Le retour arrière remet d'abord le clone sur l'ancien commit, puis
    // lance compose depuis $src/deploy : le compose.yaml utilisé est bien
    // celui de l'ancien commit, et les chemins relatifs restent justes.
    expect(calls('git')).toContain(`switch --detach --force ${PREV}`);
    expect(dockerCalls).toContain(`--project-directory ${join(src, 'deploy')}`);
    expect(dockerCalls).toContain(`-f ${join(src, 'deploy', 'compose.yaml')}`);
    expect(dockerCalls).toContain(`compose=compose: ${PREV}`);
    expect(lastGood()).toBe(PREV);
    expect(lastFailed()).toBe(NEW);
    // Le retour arrière a lui aussi fait tourner les sauvegardes : 5 au total.
    expect(backupDirs()).toHaveLength(5);
    expect(log()).toContain('retour arrière');
    expect(log()).not.toContain('réussie');
  });

  it('déclenche le retour arrière quand le lancement du conteneur échoue', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const result = runScript(
      env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW, FAKE_UP_FAILS: '1' }),
    );
    expect(result.status).not.toBe(0);
    // Lancement de la nouvelle image en échec, puis relance de l'ancienne.
    expect(runningImageHistory()).toEqual([NEW, PREV]);
    expect(lastGood()).toBe(PREV);
    expect(lastFailed()).toBe(NEW);
    expect(log()).toContain('retour arrière');
  });

  it('annonce un serveur arrêté et tourne les sauvegardes quand rien ne repart', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    for (let day = 1; day <= 5; day++) {
      const dir = join(home, 'backups', `2026120${String(day)}-000000-${PREV}`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(2026, 11, day), new Date(2026, 11, day));
    }
    const result = runScript(
      env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_UP_FAILS_EVERY: '1',
      }),
    );
    expect(result.status).not.toBe(0);
    // Les deux lancements ont échoué : le journal dit l'urgence.
    expect(runningImageHistory()).toEqual([NEW, PREV]);
    expect(log()).toContain('intervention nécessaire');
    // Le commit raté est noté et les sauvegardes ont tourné malgré tout.
    expect(lastFailed()).toBe(NEW);
    expect(backupDirs()).toHaveLength(5);
  });

  it('première mise à jour ratée : relance la nouvelle image avec les données d’avant', () => {
    const dataFile = makeData();
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(result.status).not.toBe(0);
    // Le conteneur n'est pas laissé arrêté : relancé avec la nouvelle image.
    expect(runningImageHistory()).toEqual([NEW, NEW]);
    expect((calls('docker').match(/stop murphy/g) ?? []).length).toBe(2);
    expect(runningImage()).toBe(NEW);
    expect(readFileSync(dataFile, 'utf8')).toBe('donnees');
    expect(lastFailed()).toBe(NEW);
    expect(log()).toContain('aucune image précédente');
    expect(log()).toContain('relance');
  });

  it('restitue les données intactes quand la restauration elle-même échoue', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    makeData();
    // Dès le premier contrôle de santé, le dossier des sauvegardes devient
    // illisible : la copie de restauration ne peut pas se faire.
    const result = runScript(
      env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_HEALTH_MODE: 'stuck',
        FAKE_INSPECT_CHMOD: '000',
      }),
    );
    chmodSync(join(home, 'backups'), 0o755);
    expect(result.status).not.toBe(0);
    // data/ n'a jamais été supprimé : la copie incomplète n'a pas pris sa place.
    expect(readFileSync(join(home, 'data', 'murphy.sqlite'), 'utf8')).toBe('donnees');
    // L'ancienne image repart quand même.
    expect(runningImage()).toBe(PREV);
    expect(log()).toContain('échec de la restauration');
  });

  it('laisse data/ intact quand la sauvegarde elle-même est devenue illisible', () => {
    // Mutation testée : sans le `|| return 1` après le cp de restore_data,
    // data/ serait remplacé par une copie incomplète.
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const dataFile = makeData();
    mkdirSync(join(home, 'data', 'photos'), { recursive: true });
    writeFileSync(join(home, 'data', 'photos', 'di'), 'photo');
    const result = runScript(
      env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_HEALTH_MODE: 'stuck',
        FAKE_INSPECT_CHMOD_FILES: '1',
      }),
    );
    expect(result.status).not.toBe(0);
    // La copie de restauration a échoué en cours : data/ garde tout son contenu.
    expect(readFileSync(dataFile, 'utf8')).toBe('donnees');
    expect(readFileSync(join(home, 'data', 'photos', 'di'), 'utf8')).toBe('photo');
    expect(log()).toContain('échec de la restauration');
    expect(runningImage()).toBe(PREV);
  });

  it('déclenche la remise en état quand l’arrêt du conteneur échoue (set -E)', () => {
    // Mutation testée : sans `set -E`, le piège ERR ne joue pas dans la
    // fonction compose() et le script continuerait comme si de rien n'était.
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const result = runScript(
      env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW, FAKE_STOP_FAILS: '1' }),
    );
    expect(result.status).not.toBe(0);
    expect(log()).toContain('remise en état');
    expect(runningImage()).toBe(PREV);
  });

  it('relance le conteneur même si le journal ne peut plus s’écrire', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    // Dès l'arrêt du conteneur, MURPHY_HOME devient inscriptible : le journal
    // et le reste ne peuvent plus s'écrire, la remise en état doit continuer.
    const result = runScript(
      env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW, FAKE_STOP_LOCKS_HOME: '1' }),
    );
    chmodSync(home, 0o755);
    expect(result.status).not.toBe(0);
    expect(runningImage()).toBe(PREV);
  });

  it('relance le conteneur si la sauvegarde échoue (dossier de sauvegardes verrouillé)', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    mkdirSync(join(home, 'backups'), { recursive: true });
    chmodSync(join(home, 'backups'), 0o555);
    const result = runScript(env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW }));
    chmodSync(join(home, 'backups'), 0o755);
    expect(result.status).not.toBe(0);
    expect(runningImage()).toBe(PREV);
    expect(log()).toContain('remise en état');
  });

  it('crie au journal quand la remise en état ne peut pas relancer le serveur', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    mkdirSync(join(home, 'backups'), { recursive: true });
    chmodSync(join(home, 'backups'), 0o555);
    const result = runScript(
      env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_UP_FAILS_EVERY: '1',
      }),
    );
    chmodSync(join(home, 'backups'), 0o755);
    expect(result.status).not.toBe(0);
    expect(log()).toContain('intervention nécessaire');
    expect(lastFailed()).toBe(NEW);
  });

  it('ne compte pas une sauvegarde interrompue et ne détruit pas les données', () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const dataFile = makeData();
    chmodSync(join(home, 'data'), 0o000);
    const result = runScript(env({ FAKE_GIT_HEAD: PREV, FAKE_GIT_ORIGIN: NEW }));
    chmodSync(join(home, 'data'), 0o755);
    expect(result.status).not.toBe(0);
    // Aucune sauvegarde datée n'a été créée (la copie a échoué en cours).
    expect(backupDirs().filter((d) => /-[0-9a-f]{40}$/.test(d))).toEqual([]);
    expect(readFileSync(dataFile, 'utf8')).toBe('donnees');
    expect(runningImage()).toBe(PREV);
  });

  it('restaure data.old au démarrage quand data/ manque (crash pendant l’échange)', () => {
    // Crash simulé entre les deux mv de restore_data : data/ est parti,
    // data.old attend.
    mkdirSync(join(home, 'data.old'), { recursive: true });
    writeFileSync(join(home, 'data.old', 'murphy.sqlite'), 'anciennes');
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(readFileSync(join(home, 'data', 'murphy.sqlite'), 'utf8')).toBe('anciennes');
    expect(existsSync(join(home, 'data.old'))).toBe(false);
    expect(log()).toContain('data.old');
    expect(runningImage()).toBe(NEW);
  });

  it('retire un data.old résiduel quand data/ est en place', () => {
    const dataFile = makeData();
    mkdirSync(join(home, 'data.old'), { recursive: true });
    writeFileSync(join(home, 'data.old', 'murphy.sqlite'), 'vieilles');
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    expect(existsSync(join(home, 'data.old'))).toBe(false);
    expect(readFileSync(dataFile, 'utf8')).toBe('donnees');
    expect(log()).toContain('data.old');
  });

  it('fait tourner les sauvegardes -initial dans la rotation', () => {
    for (let day = 1; day <= 5; day++) {
      const dir = join(home, 'backups', `2026120${String(day)}-000000-initial`);
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(2026, 11, day), new Date(2026, 11, day));
    }
    // Première installation ratée : une nouvelle sauvegarde -initial arrive.
    const result = runScript(
      env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW, FAKE_HEALTH_MODE: 'stuck' }),
    );
    expect(result.status).not.toBe(0);
    const dirs = backupDirs();
    expect(dirs).toHaveLength(5);
    expect(dirs).not.toContain('20261201-000000-initial');
    expect(dirs.some((d) => d.endsWith('-initial'))).toBe(true);
  });

  it('refuse de se lancer deux fois en même temps (verrou)', () => {
    const lock = join(home, '.update.lock');
    const holder = spawn('flock', [lock, '-c', 'sleep 30'], { stdio: 'ignore' });
    try {
      const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
      expect(result.status).toBe(0);
      expect(buildCount()).toBe(0);
      expect(log()).toContain('déjà');
    } finally {
      holder.kill('SIGTERM');
    }
  });

  it('limite la taille du journal sans y perdre la dernière mise à jour', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    const filler = Array.from({ length: 1300 }, (_, i) => `2026-01-01 ligne ${String(i)}`);
    writeFileSync(join(home, 'update.log'), `${filler.join('\n')}\n`);
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    const lines = log().trimEnd().split('\n');
    expect(lines.length).toBeLessThanOrEqual(1200);
    expect(log()).toContain('réussie');
  });

  it('ne garde que les images des deux derniers commits, jamais autre chose', () => {
    writeFileSync(join(home, '.update-state'), `${OLD}\n`);
    writeFileSync(
      join(root, 'images'),
      [
        `murphy-server:${OLD}`,
        `murphy-server:${NEW}`,
        `murphy-server:${'e'.repeat(40)}`,
        'murphy-server:latest',
        'autre-image:1',
      ].join('\n'),
    );
    const result = runScript(env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW }));
    expect(result.status).toBe(0);
    const kept = readFileSync(join(root, 'images'), 'utf8').trimEnd().split('\n').sort();
    expect(kept).toEqual(['autre-image:1', `murphy-server:${OLD}`, `murphy-server:${NEW}`].sort());
  });

  it('n’écrit aucun secret dans le journal ni dans la sortie', () => {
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
    makeClone(join(murphyDefault, 'src'));
    const withoutHome = env({ FAKE_GIT_HEAD: OLD, FAKE_GIT_ORIGIN: NEW });
    delete withoutHome['MURPHY_HOME'];
    const result = runScript(withoutHome);
    expect(result.status).toBe(0);
    expect(existsSync(join(murphyDefault, 'update.log'))).toBe(true);
    expect(runningImage()).toBe(NEW);
  });

  it('remet data/ en place et relance le conteneur si systemd interrompt pendant l’arrêt', async () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const dataFile = makeData();
    const child = spawn('/bin/bash', [scriptPath], {
      env: env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_STOP_WAIT_RELEASE: '1',
      }),
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = new Promise<number | null>((resolve) => {
      child.on('close', (received) => {
        resolve(received);
      });
    });
    // Le signal part quand le faux docker annonce l'arrêt en cours, et le
    // « stop » attend la levée : le rendez-vous remplace un délai fixe, le
    // test ne dépend plus de la vitesse de la machine.
    await waitForFile(join(root, 'stop-started'));
    child.kill('SIGTERM');
    writeFileSync(join(root, 'stop-release'), '');
    const code = await closed;
    expect(code).not.toBe(0);
    // Le conteneur a été relancé avec l'image précédente, data/ est intact.
    expect(runningImage()).toBe(PREV);
    expect(readFileSync(dataFile, 'utf8')).toBe('donnees');
    expect(log()).toContain('remise en état');
  }, 20_000);

  it('si systemd interrompt pendant la relance : arrêt, restauration, ancienne image', async () => {
    // Le signal arrive après la sauvegarde, pendant le « up » de la nouvelle
    // image (qui a déjà écrit dans data/ : une migration). L'arrêt ralenti
    // prouve l'indépendance au temps : même très lent, il ne décale plus le
    // signal, qui attend le rendez-vous du « up ».
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    makeData();
    const child = spawn('/bin/bash', [scriptPath], {
      env: env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_STOP_SLEEP: '0.8',
        FAKE_UP_WAIT_RELEASE: '1',
        FAKE_UP_TOUCHES_DATA: NEW,
      }),
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = new Promise<number | null>((resolve) => {
      child.on('close', (received) => {
        resolve(received);
      });
    });
    // Rendez-vous : le signal part quand le « up » de la nouvelle image est
    // en cours (la migration déjà écrite) ; le faux docker attend alors la
    // levée pour finir, et le script traite le signal à sa sortie.
    await waitForFile(join(root, `up-started-${NEW}`));
    child.kill('SIGTERM');
    writeFileSync(join(root, 'up-release'), '');
    const code = await closed;
    expect(code).not.toBe(0);
    // Le conteneur a été arrêté avant la restauration : data/ est revenu à
    // l'état de la sauvegarde, sans la « migration » de la nouvelle image,
    // et l'ancienne image repart.
    expect(readFileSync(join(home, 'data', 'murphy.sqlite'), 'utf8')).toBe('donnees');
    expect(runningImageHistory()).toEqual([NEW, PREV]);
    expect(log()).toContain('remise en état');
  }, 20_000);

  it('traite un signal pendant l’attente de santé comme un échec (retour arrière)', async () => {
    writeFileSync(join(home, '.update-state'), `${PREV}\n`);
    seedImages([PREV]);
    const child = spawn('/bin/bash', [scriptPath], {
      env: env({
        FAKE_GIT_HEAD: PREV,
        FAKE_GIT_ORIGIN: NEW,
        FAKE_INSPECT_WAIT_RELEASE: '1',
      }),
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const closed = new Promise<number | null>((resolve) => {
      child.on('close', (received) => {
        resolve(received);
      });
    });
    // Le signal part au premier contrôle de santé, pas avant, et
    // l'« inspect » attend la levée : le piège « interruption pendant
    // l'attente » est déjà posé, quelle que soit la vitesse de la machine.
    await waitForFile(join(root, 'inspect-started'));
    child.kill('SIGTERM');
    writeFileSync(join(root, 'inspect-release'), '');
    const code = await closed;
    expect(code).not.toBe(0);
    expect(runningImageHistory()).toEqual([NEW, PREV]);
    expect(lastFailed()).toBe(NEW);
    expect(log()).toContain('retour arrière');
  }, 20_000);
});
