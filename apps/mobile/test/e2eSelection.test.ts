// Ce test lit les parcours et la table sous Node : les types Node ne sont chargés qu'ici.
/// <reference types="node" />
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ALL_TAGS,
  buildMatrix,
  type Flow,
  parseFlowTags,
  planShards,
  readFlows,
  readTable,
  selectFlows,
  type SelectionTable,
} from '../scripts/e2eSelection';

const repoRoot = path.join(__dirname, '..', '..', '..');
const table = readTable(repoRoot);
const flows = readFlows(repoRoot);

const table1: SelectionTable = {
  tags: { reglages: 'Réglages', memoire: 'Mémoire', discussion: 'Discussion' },
  paths: {
    'apps/mobile/README.md': [],
    'apps/mobile/test/': [],
    'apps/mobile/src/api/': [ALL_TAGS],
    'apps/mobile/src/api/memory.ts': ['memoire'],
    'apps/mobile/src/app/memory.tsx': ['memoire'],
    'apps/mobile/src/app/personality.tsx': ['reglages'],
    'apps/mobile/src/components/Composer.tsx': ['discussion'],
  },
  e2eServerFiles: ['apps/server/test/e2eServer.ts', 'apps/server/test/fakeSearxng.ts'],
  durations: {
    'reglages.yaml': 40,
    'memoire-a.yaml': 90,
    'memoire-b.yaml': 80,
    'message.yaml': 50,
  },
};
const flows1: Flow[] = [
  { file: 'apps/mobile/e2e/reglages.yaml', tags: ['reglages'] },
  { file: 'apps/mobile/e2e/memoire-a.yaml', tags: ['memoire'] },
  { file: 'apps/mobile/e2e/memoire-b.yaml', tags: ['memoire', 'discussion'] },
  { file: 'apps/mobile/e2e/message.yaml', tags: ['discussion'] },
];
const everyFlow = flows1.map((flow) => flow.file);

function select(changedFiles: string[], event = 'pull_request') {
  return selectFlows({ event, changedFiles, table: table1, flows: flows1 });
}

describe('sélection des parcours e2e', () => {
  it.each(['push', 'workflow_dispatch'])('joue tous les parcours sur %s', (event) => {
    const selection = select(['docs/README.md'], event);

    expect(selection.flows).toEqual(everyFlow);
    expect(selection.tags).toEqual([]);
  });

  it.each([
    ['une PR serveur seule', ['apps/server/src/server.ts', 'apps/server/test/app.test.ts']],
    ['une PR de documentation', ['docs/superpowers/plans/feuille-de-route.md', 'README.md']],
    ['une PR sur un autre workflow', ['.github/workflows/ci.yml']],
    ["une PR qui ne touche que les tests unitaires de l'appli", ['apps/mobile/test/a.test.ts']],
    ['une PR sans fichier', []],
  ])('ne joue rien pour %s', (_case, changedFiles) => {
    const selection = select(changedFiles);

    expect(selection.flows).toEqual([]);
    expect(selection.reason).not.toBe('');
  });

  // La nuit, sur dev : la liste des fichiers changés depuis le dernier run réussi.
  it('choisit la nuit comme sur une PR, d’après les changements depuis le dernier run réussi', () => {
    expect(select(['apps/mobile/src/app/memory.tsx'], 'schedule').tags).toEqual(['memoire']);
    expect(select(['packages/shared/src/api.ts'], 'schedule').flows).toEqual(everyFlow);
    expect(select(['apps/server/test/e2eServer.ts'], 'schedule').flows).toEqual(everyFlow);
  });

  it.each([
    ['le serveur seul', ['apps/server/src/server.ts']],
    ['la documentation', ['docs/superpowers/plans/feuille-de-route.md']],
    ["les tests unitaires de l'appli", ['apps/mobile/test/a.test.ts']],
    ['aucun changement', []],
  ])('ne joue rien la nuit pour %s', (_case, changedFiles) => {
    const selection = select(changedFiles, 'schedule');

    expect(selection.flows).toEqual([]);
    expect(selection.reason).not.toMatch(/\bPR\b/);
  });

  it("ne joue que les parcours de l'écran Mémoire pour une PR sur cet écran", () => {
    const selection = select([
      'apps/mobile/src/app/memory.tsx',
      'apps/mobile/test/screens/memory.test.tsx',
      'apps/server/src/memory.ts',
    ]);

    expect(selection.tags).toEqual(['memoire']);
    expect(selection.flows).toEqual([
      'apps/mobile/e2e/memoire-a.yaml',
      'apps/mobile/e2e/memoire-b.yaml',
    ]);
  });

  it('réunit les tags de plusieurs fichiers', () => {
    const selection = select([
      'apps/mobile/src/app/personality.tsx',
      'apps/mobile/src/components/Composer.tsx',
    ]);

    expect(selection.tags).toEqual(['discussion', 'reglages']);
    expect(selection.flows).toEqual([
      'apps/mobile/e2e/reglages.yaml',
      'apps/mobile/e2e/memoire-b.yaml',
      'apps/mobile/e2e/message.yaml',
    ]);
  });

  it("prend l'entrée la plus précise de la table", () => {
    expect(select(['apps/mobile/src/api/memory.ts']).tags).toEqual(['memoire']);
    expect(select(['apps/mobile/src/api/client.ts']).flows).toEqual(everyFlow);
  });

  it('joue un parcours modifié avec ses tags', () => {
    const selection = select(['apps/mobile/e2e/reglages.yaml']);

    expect(selection.tags).toEqual(['reglages']);
    expect(selection.flows).toEqual(['apps/mobile/e2e/reglages.yaml']);
  });

  it.each([
    ['packages/shared', 'packages/shared/src/api.ts'],
    ['pnpm-lock.yaml', 'pnpm-lock.yaml'],
    ['pnpm-workspace.yaml', 'pnpm-workspace.yaml'],
    ['une config racine', 'package.json'],
    ['.nvmrc', '.nvmrc'],
    ['le workflow e2e', '.github/workflows/mobile-e2e.yml'],
    ['le serveur de bout en bout', 'apps/server/test/e2eServer.ts'],
    ['un faux service du serveur de bout en bout', 'apps/server/test/fakeSearxng.ts'],
    ['la partie commune de e2e/', 'apps/mobile/e2e/common/reglages.yaml'],
    ['la table de sélection', 'apps/mobile/e2e/selection.json'],
    ['le script de sélection', 'apps/mobile/scripts/e2eSelection.ts'],
    ["une config de l'appli", 'apps/mobile/app.json'],
    ["un fichier de l'appli absent de la table", 'apps/mobile/src/nouveau.ts'],
    ['un parcours inconnu', 'apps/mobile/e2e/inconnu.yaml'],
  ])('joue tout pour %s', (_case, file) => {
    const selection = select([file, 'apps/mobile/src/app/memory.tsx']);

    expect(selection.flows).toEqual(everyFlow);
    expect(selection.tags).toEqual([]);
  });
});

describe('répartition des parcours', () => {
  const durations: Record<string, number> = {
    'a.yaml': 90,
    'b.yaml': 85,
    'c.yaml': 80,
    'd.yaml': 75,
    'e.yaml': 60,
  };
  const files = Object.keys(durations).map((name) => `apps/mobile/e2e/${name}`);

  it("n'ouvre qu'un émulateur pour une petite sélection", () => {
    expect(planShards(['apps/mobile/e2e/a.yaml'], durations)).toEqual([['apps/mobile/e2e/a.yaml']]);
    expect(planShards(files.slice(3), durations)).toHaveLength(1);
  });

  it("garde au moins deux parcours par émulateur : en ouvrir un de plus coûte plus qu'il ne rapporte", () => {
    expect(planShards(files.slice(0, 2), durations)).toHaveLength(1);
    expect(planShards(files.slice(0, 3), durations)).toHaveLength(1);
  });

  it('répartit une grande sélection par durée, sans morceau vide', () => {
    const shards = planShards(files, durations);

    expect(shards).toHaveLength(2);
    expect(shards.flat().sort()).toEqual(files);
    const totals = shards.map((shard) =>
      shard.reduce((sum, file) => sum + (durations[path.basename(file)] ?? 0), 0),
    );
    expect(Math.max(...totals)).toBeLessThanOrEqual(225);
  });

  it('ne dépasse jamais six émulateurs', () => {
    const many = Object.fromEntries(
      Array.from({ length: 18 }, (_, i) => [`f${String(i)}.yaml`, 100]),
    );
    const shards = planShards(
      Object.keys(many).map((name) => `apps/mobile/e2e/${name}`),
      many,
    );

    expect(shards).toHaveLength(6);
    expect(shards.every((shard) => shard.length === 3)).toBe(true);
  });

  it('ne rend aucun morceau pour une sélection vide', () => {
    expect(planShards([], durations)).toEqual([]);
  });

  // Une ligne par parcours : un nom de fichier avec une espace reste un seul parcours.
  it('sépare les parcours de chaque émulateur par des retours à la ligne', () => {
    expect(buildMatrix([['e2e/a b.yaml', 'e2e/c.yaml'], ['e2e/d.yaml']])).toEqual({
      include: [
        { index: 1, total: 2, flows: 'e2e/a b.yaml\ne2e/c.yaml', count: 2 },
        { index: 2, total: 2, flows: 'e2e/d.yaml', count: 1 },
      ],
    });
  });
});

describe("lecture des tags d'un parcours", () => {
  it("lit la liste des tags de l'en-tête", () => {
    const source =
      'appId: x\nname: Y\ntags:\n  - memoire\n  - discussion\nenv:\n  A: b\n---\n- tags:\n  - z\n';

    expect(parseFlowTags(source)).toEqual(['memoire', 'discussion']);
  });

  it('rend une liste vide sans tags', () => {
    expect(parseFlowTags('appId: x\n---\n- launchApp\n')).toEqual([]);
  });
});

describe('la table et les parcours du dépôt', () => {
  it('trouve les huit parcours', () => {
    expect(flows.length).toBeGreaterThanOrEqual(8);
  });

  it.each(flows.map((flow) => [path.basename(flow.file), flow] as const))(
    '%s a au moins un tag, tous connus de la table',
    (_name, flow) => {
      expect(flow.tags.length).toBeGreaterThan(0);
      for (const tag of flow.tags) expect(Object.keys(table.tags)).toContain(tag);
    },
  );

  it('chaque tag de la table sert à au moins un parcours', () => {
    const used = new Set(flows.flatMap((flow) => flow.tags));

    expect(Object.keys(table.tags).filter((tag) => !used.has(tag))).toEqual([]);
  });

  // La liste suit les imports locaux des deux points d'entrée, dans apps/server/test/ : un faux
  // service ajouté, renommé ou retiré la fait échouer. Le reste du serveur (src/) n'en est pas.
  it('la liste du serveur de bout en bout suit ses imports', () => {
    const roots = ['apps/server/scripts/e2e-serve.ts', 'apps/server/test/e2eServer.ts'];
    const reached = new Set<string>();
    const queue = [...roots];
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      if (reached.has(file)) continue;
      reached.add(file);
      const source = readFileSync(path.join(repoRoot, file), 'utf8');
      for (const [, spec = ''] of source.matchAll(
        /^(?:import|export)\s[^;]*?from\s+'(\.[^']+)'/gms,
      )) {
        const target = path.posix.join(path.posix.dirname(file), spec).replace(/\.js$/, '.ts');
        if (target.startsWith('apps/server/test/')) queue.push(target);
      }
    }

    expect([...reached].sort()).toEqual([...table.e2eServerFiles].sort());
  });

  it('chaque chemin de la table existe et ne cite que des tags connus', () => {
    for (const [entry, tags] of Object.entries(table.paths)) {
      expect([entry, existsSync(path.join(repoRoot, entry))]).toEqual([entry, true]);
      for (const tag of tags)
        expect([entry, [ALL_TAGS, ...Object.keys(table.tags)]]).toEqual([
          entry,
          expect.arrayContaining([tag]),
        ]);
    }
  });

  it('chaque parcours a une durée mesurée, et seulement eux', () => {
    expect(Object.keys(table.durations).sort()).toEqual(
      flows.map((flow) => path.basename(flow.file)).sort(),
    );
  });

  const srcDir = path.join(repoRoot, 'apps', 'mobile', 'src');
  const sources = readdirSync(srcDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(repoRoot, path.join(entry.parentPath, entry.name)));
  const flowsOf = (file: string) =>
    selectFlows({ event: 'pull_request', changedFiles: [file], table, flows }).flows;

  it("une PR sur l'écran Mémoire ne joue que ses parcours, sur un seul émulateur", () => {
    const selection = selectFlows({
      event: 'pull_request',
      changedFiles: ['apps/mobile/src/app/memory.tsx'],
      table,
      flows,
    });

    expect(selection.tags).toEqual(['memoire']);
    expect(selection.flows.length).toBeGreaterThan(0);
    expect(planShards(selection.flows, table.durations)).toHaveLength(1);
  });

  it.each([
    'apps/mobile/src/components/Composer.tsx',
    'apps/mobile/src/components/AddPhotoSheet.tsx',
    'apps/mobile/src/components/PendingPhotos.tsx',
    'apps/mobile/src/components/MessageBubble.tsx',
    'apps/mobile/src/components/PhotoGrid.tsx',
    'apps/mobile/src/components/PhotoViewer.tsx',
    'apps/mobile/e2e/photo-de-test.png',
  ])('une PR sur %s joue le parcours des photos', (file) => {
    expect(flowsOf(file)).toContain('apps/mobile/e2e/photos.yaml');
  });

  it("l'image de test du parcours des photos ne joue que lui", () => {
    expect(flowsOf('apps/mobile/e2e/photo-de-test.png')).toEqual(['apps/mobile/e2e/photos.yaml']);
  });

  it.each([
    'apps/mobile/src/components/Composer.tsx',
    'apps/mobile/src/components/AddPhotoSheet.tsx',
    'apps/mobile/src/components/PendingPhotos.tsx',
    'apps/mobile/src/components/MessageBubble.tsx',
    'apps/mobile/src/components/DocumentCards.tsx',
    'apps/mobile/src/components/useDocumentDraft.ts',
    'apps/mobile/src/documents/picker.ts',
    'apps/mobile/src/documents/upload.ts',
    'apps/mobile/src/format/documents.ts',
    'apps/mobile/e2e/documents-de-test/contrat-de-test.pdf',
    'apps/mobile/e2e/documents-de-test/page-de-test.html',
  ])('une PR sur %s joue le parcours des documents', (file) => {
    expect(flowsOf(file)).toContain('apps/mobile/e2e/documents.yaml');
  });

  it('les fichiers de test du parcours des documents ne jouent que lui', () => {
    expect(flowsOf('apps/mobile/e2e/documents-de-test/contrat-de-test.pdf')).toEqual([
      'apps/mobile/e2e/documents.yaml',
    ]);
  });

  it.each([
    'apps/mobile/perf/drawer.perf-test.tsx',
    'apps/mobile/perf/app.tsx',
    'apps/mobile/perf/report.ts',
  ])('les mesures de performance (%s) ne jouent aucun parcours', (file) => {
    expect(flowsOf(file)).toEqual([]);
  });

  it('chaque fichier de src/ fait jouer au moins un parcours', () => {
    for (const file of sources) {
      expect([file, flowsOf(file).length > 0]).toEqual([file, true]);
    }
  });

  // Un fichier importé sert aux écrans de ceux qui l'importent : sa modification doit faire jouer
  // au moins leurs parcours (les imports relatifs de src/ ; les « export … from » n'en sont pas).
  it("chaque fichier de src/ fait jouer les parcours des fichiers qui l'importent", () => {
    const resolveImport = (from: string, spec: string) =>
      ['', '.ts', '.tsx', '/index.ts']
        .map((ext) => path.join(path.dirname(from), spec) + ext)
        .find((candidate) => sources.includes(candidate));
    const missing: string[] = [];
    for (const importer of sources) {
      const source = readFileSync(path.join(repoRoot, importer), 'utf8');
      for (const [, spec = ''] of source.matchAll(/^import\s[^;]*?from\s+'(\.[^']+)'/gms)) {
        const imported = resolveImport(importer, spec);
        if (imported === undefined) continue;
        const importedFlows = flowsOf(imported);
        const lacking = flowsOf(importer).filter((flow) => !importedFlows.includes(flow));
        if (lacking.length > 0) missing.push(`${imported} (importé par ${importer})`);
      }
    }

    expect(missing).toEqual([]);
  });

  it('chaque parcours du dossier est lu', () => {
    const e2eDir = path.join(repoRoot, 'apps', 'mobile', 'e2e');
    const yamlFiles = readdirSync(e2eDir).filter((name) => name.endsWith('.yaml'));

    expect(flows.map((flow) => path.basename(flow.file)).sort()).toEqual(yamlFiles.sort());
    expect(readFileSync(path.join(e2eDir, 'selection.json'), 'utf8')).toContain('"tags"');
  });
});
