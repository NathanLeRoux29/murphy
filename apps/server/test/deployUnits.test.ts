import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Les unités systemd utilisateur de deploy/ : du texte, vérifié par assertions
// de contenu. Aucun chemin absolu : le dossier de l'utilisateur passe par %h,
// le reste par MURPHY_HOME (défaut $HOME/murphy) résolu par le script.

const repoRoot = join(import.meta.dirname, '..', '..', '..');
const deployDir = join(repoRoot, 'deploy');

function unit(name: string): string {
  return readFileSync(join(deployDir, name), 'utf8');
}

describe('deploy/murphy-update.service', () => {
  const text = unit('murphy-update.service');

  it('lance le script du clone en oneshot, sans chemin absolu', () => {
    expect(text).toMatch(/Type=oneshot/);
    expect(text).toMatch(/ExecStart=%h\/murphy\/src\/deploy\/murphy-update/);
    expect(text).not.toMatch(/\/home\//);
    // La construction peut prendre plusieurs minutes : le délai par défaut de
    // systemd (90 s) tuerait la mise à jour en pleine construction.
    expect(text).toMatch(/TimeoutStartSec=/);
  });

  it('décrit son rôle en français', () => {
    expect(text).toMatch(/^Description=Mise à jour du serveur Murphy depuis dev$/m);
  });
});

describe('deploy/murphy-update.timer', () => {
  const text = unit('murphy-update.timer');

  it('déclenche le service toutes les 5 minutes et au démarrage, même raté', () => {
    expect(text).toMatch(/Unit=murphy-update\.service/);
    expect(text).toMatch(/OnBootSec=/);
    expect(text).toMatch(/OnUnitActiveSec=5min/);
    expect(text).toMatch(/Persistent=true/);
  });

  it("s'installe avec les minuteurs de la session", () => {
    expect(text).toMatch(/WantedBy=timers\.target/);
    expect(text).not.toMatch(/\/home\//);
  });
});

describe('deploy/murphy-apk.service', () => {
  const text = unit('murphy-apk.service');

  it('lance le script du clone de déploiement en oneshot, 30 minutes au plus, sans chemin absolu', () => {
    expect(text).toMatch(/Type=oneshot/);
    // Le script vient du clone que murphy-update tient à jour, pas de celui qu'il construit.
    expect(text).toMatch(/^ExecStart=%h\/murphy\/src\/deploy\/murphy-apk$/m);
    expect(text).toMatch(/^TimeoutStartSec=30min$/m);
    expect(text).not.toMatch(/\/home\//);
  });

  it('laisse la priorité au reste du PC (processeur et disque)', () => {
    expect(text).toMatch(/^Nice=1[5-9]$/m);
    expect(text).toMatch(/^IOSchedulingClass=idle$/m);
  });

  it('décrit son rôle en français', () => {
    expect(text).toMatch(/^Description=Construction de l'APK de Murphy depuis dev$/m);
  });
});

describe('deploy/murphy-apk.timer', () => {
  const text = unit('murphy-apk.timer');

  it('déclenche le service toutes les 10 minutes et au démarrage', () => {
    expect(text).toMatch(/^Unit=murphy-apk\.service$/m);
    expect(text).toMatch(/^OnBootSec=/m);
    expect(text).toMatch(/^OnUnitActiveSec=10min$/m);
  });

  it("s'installe avec les minuteurs de la session", () => {
    expect(text).toMatch(/WantedBy=timers\.target/);
    expect(text).not.toMatch(/\/home\//);
  });
});
