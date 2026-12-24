import { createHash } from 'node:crypto';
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
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

// Le script deploy/murphy-apk est testé comme deploy/murphy-update : de faux git et pnpm en tête
// du PATH, dans un dossier temporaire, rien de réel n'est lancé. Le faux `pnpm exec expo prebuild`
// pose un faux `android/gradlew`, qui note ses arguments et son environnement et écrit un faux APK.
// Leur comportement se règle par des variables FAKE_* ; chaque appel est noté dans des fichiers
// journaux relus par les tests. Le repère gradle-started sert de rendez-vous au test d'interruption.

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const scriptPath = join(repoRoot, 'deploy', 'murphy-apk');

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const NEXT = 'd'.repeat(40);

const STORE_PASSWORD = 'mdp-du-magasin-a-ne-jamais-montrer';
const KEY_PASSWORD = 'mdp-de-la-cle-a-ne-jamais-montrer';
const KEY_FILE = [
  '# La clé de publication de Murphy',
  'MURPHY_RELEASE_STORE_FILE=murphy-release.jks',
  `MURPHY_RELEASE_STORE_PASSWORD=${STORE_PASSWORD}`,
  'MURPHY_RELEASE_KEY_ALIAS=murphy',
  `MURPHY_RELEASE_KEY_PASSWORD='${KEY_PASSWORD}'`,
  '',
].join('\n');

/** Ce que le faux Gradle range comme APK. */
const APK_CONTENT = 'faux apk signé';

interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

interface Latest {
  version: string;
  versionCode: number;
  size: number;
  sha256: string;
  commit: string;
  builtAt: string;
}

describe('deploy/murphy-apk', () => {
  const roots: string[] = [];
  let root: string;
  let bin: string;
  let home: string;
  let src: string;
  let apkDir: string;
  let keysDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'murphy-apk-'));
    roots.push(root);
    bin = join(root, 'bin');
    home = join(root, 'home');
    src = join(home, 'apk-src');
    apkDir = join(home, 'apk');
    keysDir = join(home, 'keys');
    mkdirSync(bin);
    makeClone(src);
    if (existsSync(scriptPath)) {
      chmodSync(scriptPath, 0o755);
    }

    // Faux git : répond aux appels du script et note chacun avec son dossier.
    writeFileSync(
      join(bin, 'git'),
      [
        '#!/usr/bin/env bash',
        'printf "cwd=%s\\ngit %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/git-calls.log"',
        'if [ "$1" = "-C" ]; then shift 2; fi',
        'case "$1" in',
        '  rev-parse)',
        '    case "$2" in',
        '      --git-dir) echo .git ;;',
        '      FETCH_HEAD) echo "${FAKE_GIT_ORIGIN:-}" ;;',
        '      *) echo "faux git : rev-parse $2 inattendu" >&2; exit 1 ;;',
        '    esac ;;',
        '  fetch)',
        '    if [ "${FAKE_GIT_FETCH_FAILS:-0}" = 1 ]; then echo "fetch échoué" >&2; exit 1; fi ;;',
        '  switch) printf "%s\\n" "${*: -1}" > "$FAKE_DIR/head" ;;',
        '  cat-file)',
        '    rev="${3%%^*}"',
        '    case " ${FAKE_GIT_COMMITS:-} " in',
        '      *" $rev "*) ;;',
        '      *) exit 1 ;;',
        '    esac ;;',
        '  diff) [ -z "${FAKE_GIT_DIFF:-}" ] || printf "%s\\n" "$FAKE_GIT_DIFF" ;;',
        '  *) echo "faux git : appel inattendu : $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    // Faux pnpm : l'installation, puis le prebuild, qui pose le faux gradlew dans android/.
    writeFileSync(
      join(bin, 'pnpm'),
      [
        '#!/usr/bin/env bash',
        'printf "cwd=%s\\npnpm %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/pnpm-calls.log"',
        'env | grep MURPHY_RELEASE >> "$FAKE_DIR/pnpm-env.log" || true',
        'case "$*" in',
        '  "install --frozen-lockfile")',
        '    if [ "${FAKE_INSTALL_FAILS:-0}" = 1 ]; then echo "installation ratée" >&2; exit 1; fi ;;',
        '  "exec expo prebuild --platform android --no-install")',
        '    mkdir -p android',
        '    cp "$FAKE_DIR/gradlew" android/gradlew',
        '    chmod +x android/gradlew ;;',
        '  *) echo "faux pnpm : appel inattendu : $*" >&2; exit 1 ;;',
        'esac',
      ].join('\n'),
    );
    // Faux Gradle : note ses arguments et ce qu'il reçoit par l'environnement, puis range l'APK.
    writeFileSync(
      join(root, 'gradlew'),
      [
        '#!/usr/bin/env bash',
        'printf "cwd=%s\\ngradlew %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/gradle-calls.log"',
        'env | grep -E "^(ORG_GRADLE_PROJECT_|ANDROID_HOME=|JAVA_HOME=|EXPO_PUBLIC_DEFAULT_SERVER_URL=|CI=)" | sort > "$FAKE_DIR/gradle-env"',
        'touch "$FAKE_DIR/gradle-started"',
        'if [ "${FAKE_GRADLE_WAIT_RELEASE:-0}" = 1 ]; then',
        '  for i in $(seq 200); do',
        '    [ -f "$FAKE_DIR/gradle-release" ] && break',
        '    sleep 0.05',
        '  done',
        'fi',
        'if [ "${FAKE_GRADLE_FAILS:-0}" = 1 ]; then echo "BUILD FAILED (faux gradle)"; exit 1; fi',
        'mkdir -p app/build/outputs/apk/release',
        'printf "%s" "${FAKE_APK_CONTENT:-}" > app/build/outputs/apk/release/app-release.apk',
      ].join('\n'),
    );
    // Faux mv : le vrai, après avoir noté sa destination (ordre des renommages).
    writeFileSync(
      join(bin, 'mv'),
      [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "${*: -1}" >> "$FAKE_DIR/mv-calls.log"',
        'PATH=/usr/bin:/bin exec mv "$@"',
      ].join('\n'),
    );
    for (const tool of ['git', 'pnpm', 'mv']) chmodSync(join(bin, tool), 0o755);
  });

  afterAll(() => {
    for (const dir of roots) {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  // Un clone réduit à ce que le script touche : scripts/version.sh, qui donne FAKE_VERSION.
  function makeClone(base: string): void {
    mkdirSync(join(base, 'apps', 'mobile'), { recursive: true });
    mkdirSync(join(base, 'scripts'), { recursive: true });
    writeFileSync(
      join(base, 'scripts', 'version.sh'),
      '#!/usr/bin/env bash\necho "${FAKE_VERSION:-0.1.42}"\n',
    );
  }

  /** La clé de publication : son fichier de variables (droits `mode`) et un faux magasin. */
  function writeKey(content = KEY_FILE, mode = 0o600): string {
    mkdirSync(keysDir, { recursive: true });
    writeFileSync(join(keysDir, 'murphy-release.jks'), 'faux magasin');
    const envFile = join(keysDir, 'murphy-release.env');
    writeFileSync(envFile, content);
    chmodSync(envFile, mode);
    return envFile;
  }

  // L'environnement commun : faux outils en tête du PATH, MURPHY_HOME dans le dossier temporaire,
  // pas de nvm (NVM_DIR vide), un JDK et un SDK Android donnés. Le script est lancé depuis un
  // dossier quelconque, comme par systemd.
  function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      FAKE_DIR: root,
      MURPHY_HOME: home,
      NVM_DIR: join(root, 'pas-de-nvm'),
      JAVA_HOME: join(root, 'jdk'),
      ANDROID_HOME: join(root, 'sdk'),
      FAKE_GIT_ORIGIN: NEW,
      FAKE_APK_CONTENT: APK_CONTENT,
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

  function read(path: string): string {
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  }

  function log(): string {
    return read(join(home, 'apk.log'));
  }

  function calls(name: string): string {
    return read(join(root, `${name}-calls.log`));
  }

  function gradleCount(): number {
    return (calls('gradle').match(/^gradlew /gm) ?? []).length;
  }

  function latest(): Latest {
    return JSON.parse(readFileSync(join(apkDir, 'latest.json'), 'utf8')) as Latest;
  }

  function lastBuilt(): string | undefined {
    const path = join(home, '.apk-state');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
  }

  function lastFailed(): string | undefined {
    const path = join(home, '.apk-failed');
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : undefined;
  }

  function apkFiles(): string[] {
    return existsSync(apkDir) ? readdirSync(apkDir).sort() : [];
  }

  /** Tout ce que le script a pu écrire ou montrer. */
  function everything(result: RunResult): string {
    return [
      log(),
      read(join(home, 'apk-build.log')),
      result.stdout,
      result.stderr,
      calls('git'),
      calls('pnpm'),
      calls('gradle'),
      read(join(root, 'pnpm-env.log')),
    ].join('\n');
  }

  describe('sans clé utilisable', () => {
    it('sans clé : ne construit rien, ne va pas chercher dev, le dit une fois au journal', () => {
      const first = runScript(env());
      expect(first.status).toBe(0);
      expect(calls('git')).toBe('');
      expect(gradleCount()).toBe(0);
      expect(log()).toContain('pas de clé de signature');
      expect(log()).toContain('murphy-release.env');
      // Toutes les 10 minutes : le journal ne se répète pas.
      const logAfterFirst = log();
      expect(runScript(env()).status).toBe(0);
      expect(log()).toBe(logAfterFirst);
      expect(existsSync(join(apkDir, 'latest.json'))).toBe(false);
    });

    it('refuse une clé dont les droits sont plus larges que 600, sans la lire', () => {
      for (const mode of [0o644, 0o640, 0o604, 0o700, 0o660]) {
        writeKey(KEY_FILE, mode);
        const result = runScript(env());
        expect(result.status).not.toBe(0);
        expect(gradleCount()).toBe(0);
        expect(calls('git')).toBe('');
        expect(log()).toContain('chmod 600');
        expect(everything(result)).not.toContain(STORE_PASSWORD);
        rmSync(join(home, '.apk-notice'), { force: true });
      }
    });

    it('accepte une clé en lecture seule pour son propriétaire (400)', () => {
      writeKey(KEY_FILE, 0o400);
      expect(runScript(env()).status).toBe(0);
      expect(gradleCount()).toBe(1);
    });

    it('refuse un lien à la place du fichier de la clé', () => {
      const elsewhere = join(root, 'ailleurs.env');
      writeFileSync(elsewhere, KEY_FILE);
      chmodSync(elsewhere, 0o600);
      mkdirSync(keysDir, { recursive: true });
      symlinkSync(elsewhere, join(keysDir, 'murphy-release.env'));
      const result = runScript(env());
      expect(result.status).not.toBe(0);
      expect(gradleCount()).toBe(0);
      expect(log()).toContain('fichier ordinaire');
    });

    it('nomme la variable qui manque, sans rien montrer des autres', () => {
      writeKey(KEY_FILE.replace(/^MURPHY_RELEASE_KEY_ALIAS=.*\n/m, ''));
      const result = runScript(env());
      expect(result.status).not.toBe(0);
      expect(gradleCount()).toBe(0);
      expect(log()).toContain('MURPHY_RELEASE_KEY_ALIAS');
      expect(everything(result)).not.toContain(STORE_PASSWORD);
      expect(everything(result)).not.toContain(KEY_PASSWORD);
    });

    it('refuse quand le magasin de clés est introuvable', () => {
      writeKey();
      rmSync(join(keysDir, 'murphy-release.jks'));
      const result = runScript(env());
      expect(result.status).not.toBe(0);
      expect(gradleCount()).toBe(0);
      expect(log()).toContain('magasin de clés introuvable');
    });

    it('ne joue jamais le fichier de la clé comme un script', () => {
      writeKey(`${KEY_FILE}touch "$FAKE_DIR/joue"\n$(touch "$FAKE_DIR/joue2")\n`);
      runScript(env());
      expect(existsSync(join(root, 'joue'))).toBe(false);
      expect(existsSync(join(root, 'joue2'))).toBe(false);
    });
  });

  describe('avec la clé', () => {
    beforeEach(() => {
      writeKey();
    });

    it('construit l’APK signé au premier passage et le range avec latest.json', () => {
      const result = runScript(env({ FAKE_VERSION: '0.1.512' }));
      expect(result.status).toBe(0);
      expect(read(join(root, 'head')).trim()).toBe(NEW);
      // Installation à la racine du clone, prebuild dans apps/mobile, Gradle dans android.
      expect(calls('pnpm')).toBe(
        [
          `cwd=${src}`,
          'pnpm install --frozen-lockfile',
          `cwd=${join(src, 'apps', 'mobile')}`,
          'pnpm exec expo prebuild --platform android --no-install',
          '',
        ].join('\n'),
      );
      expect(calls('gradle')).toBe(
        [
          `cwd=${join(src, 'apps', 'mobile', 'android')}`,
          'gradlew --no-daemon createBundleReleaseJsAndAssets --rerun assembleRelease -PreactNativeArchitectures=arm64-v8a',
          '',
        ].join('\n'),
      );
      const apk = join(apkDir, 'murphy-0.1.512.apk');
      expect(readFileSync(apk, 'utf8')).toBe(APK_CONTENT);
      expect(statSync(apk).mode & 0o777).toBe(0o644);
      expect(statSync(join(apkDir, 'latest.json')).mode & 0o777).toBe(0o644);
      const release = latest();
      expect(release).toEqual({
        version: '0.1.512',
        versionCode: 512,
        size: Buffer.byteLength(APK_CONTENT),
        sha256: createHash('sha256').update(APK_CONTENT).digest('hex'),
        commit: NEW,
        builtAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/) as unknown,
      });
      expect(apkFiles()).toEqual(['latest.json', 'murphy-0.1.512.apk']);
      expect(lastBuilt()).toBe(NEW);
      expect(log()).toContain('0.1.512');
      expect(log()).toContain('prêt');
    });

    it('donne la clé à Gradle par l’environnement, jamais en argument ni à un autre outil', () => {
      const result = runScript(env());
      expect(result.status).toBe(0);
      expect(read(join(root, 'gradle-env'))).toBe(
        [
          `ANDROID_HOME=${join(root, 'sdk')}`,
          'CI=1',
          'EXPO_PUBLIC_DEFAULT_SERVER_URL=',
          `JAVA_HOME=${join(root, 'jdk')}`,
          'ORG_GRADLE_PROJECT_MURPHY_RELEASE_KEY_ALIAS=murphy',
          `ORG_GRADLE_PROJECT_MURPHY_RELEASE_KEY_PASSWORD=${KEY_PASSWORD}`,
          `ORG_GRADLE_PROJECT_MURPHY_RELEASE_STORE_FILE=${join(keysDir, 'murphy-release.jks')}`,
          `ORG_GRADLE_PROJECT_MURPHY_RELEASE_STORE_PASSWORD=${STORE_PASSWORD}`,
          '',
        ].join('\n'),
      );
      // Ni sur une ligne de commande (visible dans ps), ni dans l'environnement de pnpm, ni au journal.
      expect(everything(result)).not.toContain(STORE_PASSWORD);
      expect(everything(result)).not.toContain(KEY_PASSWORD);
      expect(read(join(root, 'pnpm-env.log'))).toBe('');
    });

    it('prend le magasin de clés au chemin absolu donné', () => {
      const elsewhere = join(root, 'cles', 'autre.jks');
      mkdirSync(join(root, 'cles'));
      writeFileSync(elsewhere, 'magasin');
      writeKey(KEY_FILE.replace('=murphy-release.jks', `=${elsewhere}`));
      expect(runScript(env()).status).toBe(0);
      expect(read(join(root, 'gradle-env'))).toContain(
        `ORG_GRADLE_PROJECT_MURPHY_RELEASE_STORE_FILE=${elsewhere}\n`,
      );
    });

    it('ne fait rien, sans même écrire au journal, quand le dernier APK est déjà celui de dev', () => {
      writeFileSync(join(home, '.apk-state'), `${NEW}\n`);
      const result = runScript(env());
      expect(result.status).toBe(0);
      expect(calls('git')).toContain('fetch');
      expect(gradleCount()).toBe(0);
      expect(log()).toBe('');
    });

    it('ne construit que si un commit touche l’appli, shared ou les dépendances', () => {
      writeFileSync(join(home, '.apk-state'), `${OLD}\n`);
      const quiet = runScript(env({ FAKE_GIT_COMMITS: `${OLD} ${NEW}`, FAKE_GIT_DIFF: '' }));
      expect(quiet.status).toBe(0);
      expect(gradleCount()).toBe(0);
      expect(log()).toBe('');
      expect(calls('git')).toContain(
        `diff --name-only ${OLD} ${NEW} -- apps/mobile packages/shared pnpm-lock.yaml pnpm-workspace.yaml package.json`,
      );
      // Le dernier APK reste celui d'avant : le prochain commit sera comparé à lui.
      expect(lastBuilt()).toBe(OLD);

      const built = runScript(
        env({ FAKE_GIT_COMMITS: `${OLD} ${NEW}`, FAKE_GIT_DIFF: 'apps/mobile/src/app.tsx' }),
      );
      expect(built.status).toBe(0);
      expect(gradleCount()).toBe(1);
      expect(lastBuilt()).toBe(NEW);
    });

    it('construit quand le commit du dernier APK n’est plus connu du clone', () => {
      writeFileSync(join(home, '.apk-state'), `${OLD}\n`);
      expect(runScript(env({ FAKE_GIT_COMMITS: NEW })).status).toBe(0);
      expect(gradleCount()).toBe(1);
    });

    it('construction ratée : latest.json et les APK restent tels quels, retentée au commit suivant', () => {
      mkdirSync(apkDir, { recursive: true });
      writeFileSync(join(apkDir, 'murphy-0.1.40.apk'), 'ancien');
      const previous = '{"version":"0.1.40"}\n';
      writeFileSync(join(apkDir, 'latest.json'), previous);
      const failing = env({ FAKE_GRADLE_FAILS: '1' });
      const first = runScript(failing);
      expect(first.status).not.toBe(0);
      expect(read(join(apkDir, 'latest.json'))).toBe(previous);
      expect(apkFiles()).toEqual(['latest.json', 'murphy-0.1.40.apk']);
      expect(lastFailed()).toBe(NEW);
      expect(log()).toContain('échec');
      expect(log()).toContain('apk-build.log');
      // La sortie de Gradle est gardée à part, pour comprendre l'échec.
      expect(read(join(home, 'apk-build.log'))).toContain('BUILD FAILED');

      // Même commit : pas de nouvel essai toutes les 10 minutes.
      const logAfterFirst = log();
      expect(runScript(failing).status).toBe(0);
      expect(gradleCount()).toBe(1);
      expect(log()).toBe(logAfterFirst);

      // Nouveau commit : nouvel essai.
      expect(runScript(env({ FAKE_GIT_ORIGIN: NEXT })).status).toBe(0);
      expect(gradleCount()).toBe(2);
      expect(lastFailed()).toBeUndefined();
      expect(latest().commit).toBe(NEXT);
    });

    it('ne construit pas sans version 0.1.N (clone superficiel) et le dit', () => {
      const result = runScript(env({ FAKE_VERSION: '0.1.0-dev' }));
      expect(result.status).not.toBe(0);
      expect(gradleCount()).toBe(0);
      expect(lastFailed()).toBe(NEW);
      expect(log()).toContain('clone complet');
    });

    it('note l’échec de l’installation des dépendances sans appeler Gradle', () => {
      const result = runScript(env({ FAKE_INSTALL_FAILS: '1' }));
      expect(result.status).not.toBe(0);
      expect(gradleCount()).toBe(0);
      expect(lastFailed()).toBe(NEW);
      expect(existsSync(join(apkDir, 'latest.json'))).toBe(false);
    });

    it('écrit l’APK, puis latest.json en dernier, par renommage', () => {
      expect(runScript(env({ FAKE_VERSION: '0.1.7' })).status).toBe(0);
      const moves = calls('mv')
        .trimEnd()
        .split('\n')
        .filter((target) => target.startsWith(apkDir));
      expect(moves).toEqual([join(apkDir, 'murphy-0.1.7.apk'), join(apkDir, 'latest.json')]);
      // Aucun fichier de travail ne reste dans le dossier servi.
      expect(apkFiles()).toEqual(['latest.json', 'murphy-0.1.7.apk']);
    });

    it('garde les 3 derniers APK murphy-X.Y.N.apk, sans toucher aux autres fichiers', () => {
      mkdirSync(apkDir, { recursive: true });
      const others = ['murphy-dev-abc1234.apk', 'notes.txt', 'murphy-0.1.x.apk'];
      for (const name of [
        'murphy-0.1.8.apk',
        'murphy-0.1.9.apk',
        'murphy-0.1.10.apk',
        'murphy-0.1.11.apk',
        ...others,
      ]) {
        writeFileSync(join(apkDir, name), name);
      }
      expect(runScript(env({ FAKE_VERSION: '0.1.12' })).status).toBe(0);
      expect(apkFiles()).toEqual(
        [
          'latest.json',
          'murphy-0.1.10.apk',
          'murphy-0.1.11.apk',
          'murphy-0.1.12.apk',
          ...others,
        ].sort(),
      );
    });

    it('refuse de se lancer deux fois en même temps (verrou)', () => {
      const holder = spawn('flock', [join(home, '.apk.lock'), '-c', 'sleep 30'], {
        stdio: 'ignore',
      });
      try {
        // Le verrou est pris avant que le script ne tourne : on attend qu'il existe.
        execFileSync('bash', [
          '-c',
          `until [ -e '${join(home, '.apk.lock')}' ]; do sleep 0.02; done`,
        ]);
        const result = runScript(env());
        expect(result.status).toBe(0);
        expect(gradleCount()).toBe(0);
        expect(log()).toContain('déjà');
      } finally {
        holder.kill('SIGTERM');
      }
    });

    it('charge Node avec nvm depuis le clone quand nvm est là', () => {
      const nvmDir = join(root, 'nvm');
      mkdirSync(nvmDir);
      writeFileSync(
        join(nvmDir, 'nvm.sh'),
        'nvm() { printf "cwd=%s\\nnvm %s\\n" "$(pwd)" "$*" >> "$FAKE_DIR/nvm-calls.log"; }\n',
      );
      expect(runScript(env({ NVM_DIR: nvmDir })).status).toBe(0);
      expect(calls('nvm')).toBe(`cwd=${src}\nnvm use\n`);
    });

    it('prend le SDK Android par défaut dans ~/Android/Sdk', () => {
      const withoutSdk = env();
      delete withoutSdk['ANDROID_HOME'];
      expect(runScript(withoutSdk).status).toBe(0);
      expect(read(join(root, 'gradle-env'))).toContain(
        `ANDROID_HOME=${join(home, 'Android', 'Sdk')}\n`,
      );
    });

    it('répond une erreur claire quand le clone est absent', () => {
      rmSync(src, { recursive: true });
      const result = runScript(env());
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('apk-src');
      expect(log()).toContain('apk-src');
    });

    it('limite la taille du journal sans y perdre la dernière construction', () => {
      const filler = Array.from({ length: 1300 }, (_, i) => `2026-01-01 ligne ${String(i)}`);
      writeFileSync(join(home, 'apk.log'), `${filler.join('\n')}\n`);
      expect(runScript(env()).status).toBe(0);
      expect(log().trimEnd().split('\n').length).toBeLessThanOrEqual(1200);
      expect(log()).toContain('prêt');
    });

    it('si systemd interrompt la construction : latest.json inchangé, échec noté', async () => {
      const child = spawn('/bin/bash', [scriptPath], {
        env: env({ FAKE_GRADLE_WAIT_RELEASE: '1' }),
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = new Promise<number | null>((resolve) => {
        child.on('close', (received) => {
          resolve(received);
        });
      });
      // Rendez-vous : le signal part pendant Gradle, qui finit ensuite ; le script traite le
      // signal dès que Gradle rend la main, avant de ranger quoi que ce soit.
      await waitForFile(join(root, 'gradle-started'));
      child.kill('SIGTERM');
      writeFileSync(join(root, 'gradle-release'), '');
      const code = await closed;
      expect(code).not.toBe(0);
      expect(apkFiles()).toEqual([]);
      expect(lastFailed()).toBe(NEW);
      expect(log()).toContain('interrompu');
    }, 20_000);
  });

  it("prend ~/murphy par défaut quand MURPHY_HOME n'est pas réglée", () => {
    const murphyDefault = join(home, 'murphy');
    makeClone(join(murphyDefault, 'apk-src'));
    const withoutHome = env();
    delete withoutHome['MURPHY_HOME'];
    expect(runScript(withoutHome).status).toBe(0);
    expect(read(join(murphyDefault, 'apk.log'))).toContain('pas de clé de signature');
  });

  async function waitForFile(path: string): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!existsSync(path)) {
      if (Date.now() > deadline) {
        throw new Error(`repère attendu absent : ${path}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
});
