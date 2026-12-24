import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Le dossier deploy/ n'est pas du TypeScript : ces tests vérifient le contenu des
// fichiers de déploiement (compose.yaml, unités systemd) avec des assertions de texte,
// et, quand l'outil est présent, la validation hors ligne `docker compose config`
// (qui ne démarre aucun conteneur).

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const composeFile = join(repoRoot, 'deploy', 'compose.yaml');
const cpuOverride = join(repoRoot, 'deploy', 'compose.voix-cpu.yaml');

// Les lignes de commentaire ne comptent pas dans les assertions de structure.
function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

describe('deploy/compose.yaml', () => {
  const text = withoutComments(readFileSync(composeFile, 'utf8'));

  it('groupe murphy et searxng dans un projet nommé, sans chemin absolu ni secret', () => {
    expect(text).toMatch(/^name: murphy$/m);
    expect(text).not.toMatch(/\/home\//);
    // Côté machine, tout passe par MURPHY_HOME ou un chemin relatif au dépôt :
    // les chemins absolus restent permis seulement du côté des conteneurs (target:).
    expect(text).not.toMatch(/env_file:.*\//);
    expect(text).not.toMatch(/source: \//);
    expect(text).not.toMatch(/SECRET=/);
    expect(text).not.toMatch(/API_KEY=/);
  });

  it('définit murphy : image du dépôt, redémarrage, arrêt propre, port 3000', () => {
    expect(text).toMatch(/dockerfile: apps\/server\/Dockerfile/);
    expect(text).toMatch(/image: murphy-server:\$\{MURPHY_IMAGE:-latest\}/);
    expect(text).toMatch(/restart: unless-stopped/);
    expect(text).toMatch(/stop_grace_period: 20s/);
    expect(text).toMatch(/'3000:3000'/);
  });

  it('borne la mémoire de murphy : un document piégé ne peut pas épuiser la machine', () => {
    // Le serveur, deux lectures de documents (768 Mo chacune au plus) et deux lectures de pages
    // web (512 Mo) tiennent dessous, avec de la marge pour une lecture qui décode les images d'un
    // PDF scanné ; au-delà, le noyau tue le plus gros processus.
    expect(text).toMatch(/^ {4}mem_limit: 5g$/m);
    // Sans quoi le conteneur pourrait déborder sur le swap au-delà de sa limite.
    expect(text).toMatch(/^ {4}memswap_limit: 5g$/m);
  });

  it('branche murphy sur la configuration hors du dépôt et le dossier des données', () => {
    expect(text).toMatch(/env_file:[\s\S]*?\$\{MURPHY_HOME:-\$HOME\/murphy\}\/murphy\.env/);
    expect(text).toMatch(/source: \$\{MURPHY_HOME:-\$HOME\/murphy\}\/data[\s\S]*?target: \/data/);
    expect(text).toMatch(/create_host_path: false/);
    expect(text).toMatch(/TZ: Europe\/Paris/);
    expect(text).toMatch(/SEARXNG_URL: http:\/\/searxng:8080/);
  });

  it('monte le dossier des APK en lecture seule et le donne au serveur', () => {
    // deploy/murphy-apk y range les APK et leur latest.json ; le serveur ne fait que les lire.
    expect(text).toMatch(
      /source: \$\{MURPHY_HOME:-\$HOME\/murphy\}\/apk\n\s+target: \/apk\n\s+read_only: true\n\s+bind:\n\s+create_host_path: false/,
    );
    expect(text).toMatch(/APP_UPDATES_DIR: \/apk/);
  });

  it('définit searxng : même image épinglée que le README, port local, durcissement', () => {
    const readme = readFileSync(join(repoRoot, 'apps', 'server', 'README.md'), 'utf8');
    const pinned = /searxng\/searxng:\S+@sha256:[0-9a-f]{64}/.exec(readme)?.[0];
    expect(pinned).toBeDefined();
    expect(text).toContain(`image: ${pinned ?? ''}`);

    expect(text).toMatch(/env_file:[\s\S]*?searxng\.env/);
    expect(text).toMatch(/'127\.0\.0\.1:8080:8080'/);
    expect(text).toMatch(/cap_drop: (\[ALL\]|\n\s+- ALL)/);
    expect(text).toMatch(/no-new-privileges:true/);
    // Même settings.yml que la configuration suivie par Git, monté en lecture seule,
    // et refus de créer un dossier vide si le fichier manque.
    expect(text).toMatch(
      /source: \.\.\/apps\/server\/searxng\/settings\.yml[\s\S]*?target: \/etc\/searxng\/settings\.yml[\s\S]*?read_only: true/,
    );
  });

  describe('services vocaux (profil voix)', () => {
    /** The block of `name` in the compose file: from its key to the next service. */
    function service(name: string): string {
      const start = text.indexOf(`\n  ${name}:\n`);
      expect(start).toBeGreaterThan(-1);
      const next = text.slice(start + 1).search(/\n {2}[a-z-]+:\n/);
      return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
    }

    it('ne lance stt et tts qu’avec le profil voix, sans toucher à murphy', () => {
      expect(service('stt')).toMatch(/profiles: \[voix\]/);
      expect(service('tts')).toMatch(/profiles: \[voix\]/);
      // murphy ne dépend pas d'eux et ne reçoit aucune adresse vocale de compose :
      // elles vont dans murphy.env, une fois le profil activé.
      expect(service('murphy')).not.toMatch(/stt|tts|VOICE_/);
      expect(service('searxng')).not.toMatch(/profiles:/);
    });

    it('épingle les images par digest et n’ouvre les ports qu’à la machine', () => {
      expect(service('stt')).toMatch(
        /image: ghcr\.io\/speaches-ai\/speaches:[\w.-]+-cuda@sha256:[0-9a-f]{64}/,
      );
      expect(service('tts')).toMatch(/image: vllm\/vllm-omni:v[\d.]+@sha256:[0-9a-f]{64}/);
      expect(service('stt')).toMatch(/'127\.0\.0\.1:8010:8000'/);
      expect(service('tts')).toMatch(/'127\.0\.0\.1:8011:8091'/);
      expect(service('tts')).toMatch(/--revision\n\s+- \$\{VOICE_TTS_REVISION:-[0-9a-f]{40}\}/);
    });

    it('garde les modèles sous MURPHY_HOME/voix et réserve la carte graphique', () => {
      expect(service('stt')).toMatch(
        /source: \$\{MURPHY_HOME:-\$HOME\/murphy\}\/voix\/stt[\s\S]*?create_host_path: false/,
      );
      expect(service('tts')).toMatch(
        /source: \$\{MURPHY_HOME:-\$HOME\/murphy\}\/voix\/tts[\s\S]*?create_host_path: false/,
      );
      for (const name of ['stt', 'tts']) {
        expect(service(name)).toMatch(/driver: nvidia[\s\S]*?capabilities: \[gpu\]/);
      }
      expect(service('stt')).toContain(
        '${VOICE_STT_MODEL:-deepdml/faster-whisper-large-v3-turbo-ct2}',
      );
      expect(service('tts')).toContain('${VOICE_TTS_MODEL:-Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice}');
    });

    it('garde les enregistrements reçus par la reconnaissance en mémoire, jamais sur disque', () => {
      // Speaches recopie un envoi de plus de 1 Mo dans /tmp : en mémoire, il ne touche pas le disque.
      expect(service('stt')).toMatch(/tmpfs:\n\s+- \/tmp\b/);
    });

    it('a une surcharge processeur seul : Speaches sur le processeur, sans la voix', () => {
      const cpu = withoutComments(readFileSync(cpuOverride, 'utf8'));
      expect(cpu).toMatch(/image: ghcr\.io\/speaches-ai\/speaches:[\w.-]+-cpu@sha256:[0-9a-f]{64}/);
      expect(cpu).toContain('${VOICE_STT_MODEL:-Systran/faster-whisper-small}');
      expect(cpu).toMatch(/deploy: !reset \{\}/);
      expect(cpu).toMatch(/profiles: !override \[voix-gpu\]/);
    });
  });

  describe('serveurs MCP locaux (profil mcp)', () => {
    /** The block of `name` in the compose file: from its key to the next service. */
    function service(name: string): string {
      const start = text.indexOf(`\n  ${name}:\n`);
      expect(start).toBeGreaterThan(-1);
      const next = text.slice(start + 1).search(/\n {2}[a-z-]+:\n|\n[a-z]+:\n/);
      return next === -1 ? text.slice(start) : text.slice(start, start + 1 + next);
    }

    it('ne donne le socket Docker à personne, commentaires compris', () => {
      const raw = readFileSync(composeFile, 'utf8');
      expect(raw).not.toContain('docker.sock');
      expect(raw).not.toMatch(/privileged/);
    });

    it('ne lance mcp-runner qu’avec le profil mcp, depuis son image du dépôt', () => {
      const runner = service('mcp-runner');
      expect(runner).toMatch(/profiles: \[mcp\]/);
      expect(runner).toMatch(/dockerfile: apps\/mcp-runner\/Dockerfile/);
      expect(runner).toMatch(/image: murphy-mcp-runner:latest/);
      expect(runner).toMatch(/restart: unless-stopped/);
      expect(runner).toMatch(/init: true/);
    });

    it('durcit mcp-runner : lecture seule, aucune capacité sauf changer d’utilisateur, arrêter et poser le filtre', () => {
      const runner = service('mcp-runner');
      expect(runner).toMatch(/read_only: true/);
      expect(runner).toMatch(/tmpfs:\n\s+- \/tmp:size=64m\n\s+- \/work:size=768m,mode=1733,exec\n/);
      expect(runner).toMatch(/cap_drop: \[ALL\]/);
      expect(runner).toMatch(/cap_add: \[SETUID, SETGID, KILL, NET_ADMIN, SETPCAP\]/);
      expect(runner).toMatch(/no-new-privileges:true/);
      expect(runner).toMatch(/^ {4}oom_score_adj: 1000$/m);
      expect(runner).toMatch(/^ {4}mem_limit: 2560m$/m);
      expect(runner).toMatch(/^ {4}memswap_limit: 2560m$/m);
      expect(runner).toMatch(/^ {4}cpus: 1$/m);
      expect(runner).toMatch(/^ {4}pids_limit: 512$/m);
    });

    it('ne partage rien avec murphy ni avec le disque : aucun volume, son fichier d’environnement, aucun port', () => {
      const runner = service('mcp-runner');
      expect(runner).not.toMatch(/volumes:/);
      expect(runner).not.toMatch(/\/data|murphy\.env|searxng/);
      expect(runner).toMatch(/env_file:\n\s+- \$\{MURPHY_HOME:-\$HOME\/murphy\}\/mcp-runner\.env/);
      expect(runner).not.toMatch(/ports:/);
      expect(text).not.toMatch(/mcp-work/);
    });

    it('relie mcp-runner à murphy seul par un réseau interne, et à internet par un autre', () => {
      expect(service('mcp-runner')).toMatch(/networks: \[mcp-internal, mcp-egress\]/);
      expect(service('murphy')).toMatch(/networks: \[default, mcp-internal\]/);
      expect(service('searxng')).not.toMatch(/networks:/);
      expect(text).toMatch(/^networks:\n {2}mcp-internal:\n {4}internal: true\n {2}mcp-egress:/m);
      // murphy ne reçoit ni l'adresse ni le jeton de compose : ils vont dans murphy.env.
      expect(service('murphy')).not.toMatch(/MCP_RUNNER/);
    });
  });

  describe('validé par docker compose config (quand il est disponible)', () => {
    const murphyHome = mkdtempSync(join(tmpdir(), 'murphy-compose-'));
    let available = false;

    beforeAll(() => {
      try {
        execFileSync('docker', ['compose', 'version'], { stdio: 'ignore' });
        // Les fichiers d'environnement doivent exister pour la validation.
        writeFileSync(join(murphyHome, 'murphy.env'), 'ACCESS_TOKEN=essai\n');
        writeFileSync(join(murphyHome, 'searxng.env'), 'SEARXNG_SECRET=essai\n');
        writeFileSync(join(murphyHome, 'mcp-runner.env'), 'MCP_RUNNER_TOKEN=essai\n');
        available = true;
      } catch {
        available = false; // Pas de Docker ici : le test de structure ci-dessus suffit.
      }
    });

    afterAll(() => {
      rmSync(murphyHome, { force: true, recursive: true });
    });

    it('produit une configuration valide, avec les chemins de MURPHY_HOME résolus', () => {
      if (!available) return;
      const resolved = execFileSync('docker', ['compose', '-f', composeFile, 'config'], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          MURPHY_HOME: murphyHome,
          MURPHY_IMAGE: 'abc1234',
        },
      });
      // `docker compose config` ne rend pas les chemins env_file : il se contente
      // de les exiger (voir le test suivant). Le reste de la configuration :
      expect(resolved).toContain(join(murphyHome, 'data'));
      expect(resolved).toContain('target: /data');
      expect(resolved).toContain('TZ: Europe/Paris');
      expect(resolved).toContain('SEARXNG_URL: http://searxng:8080');
      expect(resolved).toContain('image: murphy-server:abc1234');
      expect(resolved).toContain('stop_grace_period: 20s');
      expect(resolved).toContain('apps/server/searxng/settings.yml');
      expect(resolved).toMatch(/published: "3000"/);
      expect(resolved).toMatch(/published: "8080"/);
      expect(resolved).toMatch(/host_ip: 127\.0\.0\.1/);
      expect(resolved).toMatch(/cap_drop:\s*\n\s*-\s+ALL/);
      expect(resolved).toContain('no-new-privileges:true');
    });

    function services(args: string[]): string[] {
      return execFileSync('docker', ['compose', ...args, 'config', '--services'], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, MURPHY_HOME: murphyHome },
      })
        .split('\n')
        .filter((line) => line !== '')
        .sort();
    }

    it('ne lance mcp-runner qu’avec le profil mcp, sans port ni socket', () => {
      if (!available) return;
      expect(services(['-f', composeFile, '--profile', 'mcp'])).toEqual([
        'mcp-runner',
        'murphy',
        'searxng',
      ]);
      const resolved = execFileSync(
        'docker',
        ['compose', '-f', composeFile, '--profile', 'mcp', 'config', 'mcp-runner'],
        { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, MURPHY_HOME: murphyHome } },
      );
      expect(resolved).not.toMatch(/ports:|published|docker\.sock/);
      expect(resolved).toMatch(/read_only: true/);
      expect(resolved).toMatch(/- \/work:size=768m,mode=1733,exec/);
      expect(resolved).toMatch(/oom_score_adj: 1000/);
      expect(resolved).toMatch(/internal: true/);
    });

    it('ne lance les services vocaux qu’avec le profil voix', () => {
      if (!available) return;
      expect(services(['-f', composeFile])).toEqual(['murphy', 'searxng']);
      expect(services(['-f', composeFile, '--profile', 'voix'])).toEqual([
        'murphy',
        'searxng',
        'stt',
        'tts',
      ]);
      // Sans carte graphique : la reconnaissance seule, sans réservation de GPU.
      const cpu = ['-f', composeFile, '-f', cpuOverride, '--profile', 'voix'];
      expect(services(cpu)).toEqual(['murphy', 'searxng', 'stt']);
      const resolved = execFileSync('docker', ['compose', ...cpu, 'config', 'stt'], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, MURPHY_HOME: murphyHome },
      });
      expect(resolved).toMatch(/speaches:[\w.-]+-cpu@sha256/);
      expect(resolved).not.toContain('nvidia');
      expect(resolved).toContain(join(murphyHome, 'voix', 'stt'));
    });

    it('exige les fichiers murphy.env et searxng.env dans MURPHY_HOME', () => {
      if (!available) return;
      const absent = join(murphyHome, 'absent');
      expect(() =>
        execFileSync('docker', ['compose', '-f', composeFile, 'config'], {
          cwd: repoRoot,
          encoding: 'utf8',
          env: { ...process.env, MURPHY_HOME: absent },
        }),
      ).toThrow();
    });

    it('retombe sur $HOME/murphy quand MURPHY_HOME n’est pas réglée', () => {
      if (!available) return;
      // Avec HOME = <tmp>, le défaut vaut <tmp>/murphy : les fichiers d'environnement
      // et le dossier de données y attendus.
      const murphyDefault = join(murphyHome, 'murphy');
      mkdirSync(murphyDefault, { recursive: true });
      writeFileSync(join(murphyDefault, 'murphy.env'), 'ACCESS_TOKEN=essai\n');
      writeFileSync(join(murphyDefault, 'searxng.env'), 'SEARXNG_SECRET=essai\n');
      const withoutMurphyHome = { ...process.env };
      delete withoutMurphyHome['MURPHY_HOME'];
      const resolved = execFileSync('docker', ['compose', '-f', composeFile, 'config'], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...withoutMurphyHome, HOME: murphyHome, MURPHY_IMAGE: 'abc1234' },
      });
      expect(resolved).toContain(join(murphyDefault, 'data'));
    });
  });
});
