// Choix et répartition des parcours Maestro du CI (.github/workflows/mobile-e2e.yml).
//
// Sur une PR, et la nuit sur dev (`schedule`, d'après les fichiers changés depuis le dernier run
// réussi), seuls les parcours des écrans touchés tournent : la table apps/mobile/e2e/selection.json
// associe des chemins à des tags, et chaque parcours porte ses tags dans son en-tête. Tout tourne dès
// qu'un fichier commun change, ou qu'un fichier de l'appli n'est couvert par aucune entrée de la
// table. Rien ne tourne si les changements ne touchent ni l'appli, ni packages/shared, ni les
// dépendances, ni les configs racine, ni ce workflow, ni le serveur de bout en bout (e2eServerFiles
// de la table). En lancement manuel, tout tourne.
// Les parcours retenus sont ensuite répartis par durée mesurée entre un à six émulateurs, avec au
// moins deux parcours par émulateur.
//
// Lancé par le CI avec Node, sans dépendance :
//   node apps/mobile/scripts/e2eSelection.ts --event pull_request --changed-files fichiers.txt
// Il écrit run, tags et matrix dans $GITHUB_OUTPUT et un résumé dans $GITHUB_STEP_SUMMARY.
/// <reference types="node" />
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Dans la table, ce pseudo-tag fait jouer tous les parcours. */
export const ALL_TAGS = '*';

const E2E_DIR = 'apps/mobile/e2e';
const TABLE_FILE = `${E2E_DIR}/selection.json`;
const MAX_SHARDS = 6;
/** Durée de parcours visée par émulateur : au-delà, un émulateur de plus fait gagner du temps. */
const TARGET_SECONDS_PER_SHARD = 150;
const MIN_FLOWS_PER_SHARD = 2;
/** Durée prise pour un parcours sans mesure (nouveau parcours). */
const DEFAULT_SECONDS = 60;

export interface SelectionTable {
  /** Les tags connus, avec ce qu'ils couvrent. */
  tags: Record<string, string>;
  /** Chemin (fichier, ou dossier terminé par « / ») vers ses tags ; la plus longue entrée l'emporte. */
  paths: Record<string, string[]>;
  /**
   * Le serveur de bout en bout et ses faux services, dont les parcours attendent les réponses. Le
   * reste du serveur n'en fait pas partie : un changement seulement côté serveur ne joue rien, ni
   * sur sa PR ni la nuit ; le lancement manuel joue tout. Le CI (ci.yml) lit aussi cette liste : la
   * changer fait jouer tous les tests unitaires, dont celui qui la compare aux imports.
   */
  e2eServerFiles: string[];
  /** Durée mesurée de chaque parcours en CI, en secondes, pour la répartition. */
  durations: Record<string, number>;
}

export interface Flow {
  file: string;
  tags: string[];
}

export interface Selection {
  /** Parcours à jouer, dans l'ordre du dossier ; vide : rien à jouer. */
  flows: string[];
  /** Tags retenus (--include-tags) ; vide quand tous les parcours tournent. */
  tags: string[];
  reason: string;
}

/** Fichiers qui changent l'appli construite ou son environnement : hors d'eux, l'e2e ne sert pas. */
function concernsApp(file: string, table: SelectionTable): boolean {
  if (file.startsWith('apps/mobile/') || file.startsWith('packages/shared/')) return true;
  if (file === '.github/workflows/mobile-e2e.yml' || table.e2eServerFiles.includes(file))
    return true;
  // Fichiers de la racine : dépendances (pnpm-lock.yaml, pnpm-workspace.yaml, package.json) et
  // configs. Seule la documentation en est exclue.
  return !file.includes('/') && !file.endsWith('.md');
}

/** Fichiers communs à toute l'appli : tout tourne. */
function isCommon(file: string): boolean {
  return (
    !file.startsWith('apps/mobile/') ||
    file.startsWith(`${E2E_DIR}/common/`) ||
    file === TABLE_FILE ||
    file.startsWith('apps/mobile/scripts/')
  );
}

/** Tags d'un fichier de l'appli, ou ALL_TAGS si tout doit tourner. */
function tagsOf(file: string, table: SelectionTable, flows: readonly Flow[]): string[] {
  if (isCommon(file)) return [ALL_TAGS];
  if (path.posix.dirname(file) === E2E_DIR && file.endsWith('.yaml')) {
    return flows.find((flow) => flow.file === file)?.tags ?? [ALL_TAGS];
  }
  const entry = Object.keys(table.paths)
    .filter((key) => (key.endsWith('/') ? file.startsWith(key) : file === key))
    .sort((a, b) => b.length - a.length)[0];
  return entry === undefined ? [ALL_TAGS] : (table.paths[entry] ?? [ALL_TAGS]);
}

export function selectFlows(input: {
  event: string;
  changedFiles: readonly string[];
  table: SelectionTable;
  flows: readonly Flow[];
}): Selection {
  const { event, changedFiles, table, flows } = input;
  const every = flows.map((flow) => flow.file);
  if (event !== 'pull_request' && event !== 'schedule') {
    return { flows: every, tags: [], reason: `${event} : tous les parcours tournent.` };
  }
  const appFiles = changedFiles.filter((file) => concernsApp(file, table));
  if (appFiles.length === 0) {
    const reason =
      event === 'schedule'
        ? "Rien de l'appli n'a changé sur dev depuis le dernier run réussi : rien à jouer."
        : "La PR ne touche pas l'appli : rien à jouer.";
    return { flows: [], tags: [], reason };
  }
  const tags = new Set<string>();
  for (const file of appFiles) {
    const fileTags = tagsOf(file, table, flows);
    if (fileTags.includes(ALL_TAGS)) {
      return { flows: every, tags: [], reason: `${file} est commun : tous les parcours tournent.` };
    }
    for (const tag of fileTags) tags.add(tag);
  }
  if (tags.size === 0) {
    return {
      flows: [],
      tags: [],
      reason: 'Aucun écran touché (tests unitaires, doc) : rien à jouer.',
    };
  }
  const selected = flows.filter((flow) => flow.tags.some((tag) => tags.has(tag)));
  return {
    flows: selected.map((flow) => flow.file),
    tags: [...tags].sort(),
    reason: `Parcours des tags ${[...tags].sort().join(', ')}.`,
  };
}

/**
 * Répartit les parcours entre un à six émulateurs, sans morceau vide : le plus long parcours va
 * au morceau le moins chargé (LPT). Chaque émulateur reçoit au moins deux parcours : démarrer un
 * émulateur de plus coûte plus que le parcours qu'il prendrait.
 */
export function planShards(
  flows: readonly string[],
  durations: Readonly<Record<string, number>>,
): string[][] {
  if (flows.length === 0) return [];
  const seconds = (file: string) => durations[path.posix.basename(file)] ?? DEFAULT_SECONDS;
  const total = flows.reduce((sum, file) => sum + seconds(file), 0);
  const count = Math.min(
    MAX_SHARDS,
    Math.max(1, Math.floor(flows.length / MIN_FLOWS_PER_SHARD)),
    Math.max(1, Math.ceil(total / TARGET_SECONDS_PER_SHARD)),
  );
  const shards = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }));
  const longestFirst = [...flows].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b));
  for (const file of longestFirst) {
    const lightest = shards.reduce((min, shard) => (shard.seconds < min.seconds ? shard : min));
    lightest.files.push(file);
    lightest.seconds += seconds(file);
  }
  return shards.map((shard) => shard.files);
}

/**
 * Matrice des émulateurs du workflow : les parcours de chacun, un par ligne (un nom avec une espace
 * reste un seul parcours).
 */
export function buildMatrix(shards: readonly (readonly string[])[]) {
  return {
    include: shards.map((files, i) => ({
      index: i + 1,
      total: shards.length,
      flows: files.join('\n'),
      count: files.length,
    })),
  };
}

/** Tags de l'en-tête d'un parcours (avant « --- »), écrits en liste. */
export function parseFlowTags(source: string): string[] {
  const header = source.split(/^---$/m)[0] ?? '';
  const lines = header.split('\n');
  const start = lines.findIndex((line) => /^tags:\s*$/.test(line));
  if (start === -1) return [];
  const tags: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^\s+-\s+(\S+)\s*$/.exec(line);
    if (!item?.[1]) break;
    tags.push(item[1]);
  }
  return tags;
}

export function readFlows(repoRoot: string): Flow[] {
  return readdirSync(path.join(repoRoot, E2E_DIR))
    .filter((name) => name.endsWith('.yaml'))
    .sort()
    .map((name) => ({
      file: `${E2E_DIR}/${name}`,
      tags: parseFlowTags(readFileSync(path.join(repoRoot, E2E_DIR, name), 'utf8')),
    }));
}

export function readTable(repoRoot: string): SelectionTable {
  return JSON.parse(readFileSync(path.join(repoRoot, TABLE_FILE), 'utf8')) as SelectionTable;
}

function option(args: readonly string[], name: string): string {
  const value = args[args.indexOf(name) + 1];
  if (!args.includes(name) || value === undefined) throw new Error(`Option ${name} manquante`);
  return value;
}

function main(args: readonly string[]): void {
  const repoRoot = process.cwd();
  const changedFiles = readFileSync(option(args, '--changed-files'), 'utf8')
    .split('\n')
    .filter((line) => line !== '');
  const table = readTable(repoRoot);
  const selection = selectFlows({
    event: option(args, '--event'),
    changedFiles,
    table,
    flows: readFlows(repoRoot),
  });
  const shards = planShards(selection.flows, table.durations);
  const matrix = buildMatrix(shards);
  // Expo's types (expo-modules-core) give every variable of `process.env` the type `any`: the
  // script reads them as the strings, or nothing, that they are.
  const env: Record<string, string | undefined> = process.env;
  const output = env['GITHUB_OUTPUT'];
  if (output) {
    appendFileSync(
      output,
      `run=${String(shards.length > 0)}\ntags=${selection.tags.join(',')}\nmatrix=${JSON.stringify(matrix)}\n`,
    );
  }
  const summary = [
    '### Parcours e2e retenus',
    '',
    selection.reason,
    '',
    ...shards.map(
      (files, i) =>
        `- Émulateur ${String(i + 1)}/${String(shards.length)} : ${files.map((f) => path.posix.basename(f)).join(', ')}`,
    ),
    '',
  ].join('\n');
  const summaryFile = env['GITHUB_STEP_SUMMARY'];
  if (summaryFile) appendFileSync(summaryFile, summary);
  process.stdout.write(`${summary}\n${JSON.stringify(matrix)}\n`);
}

if (process.argv[1]?.endsWith('e2eSelection.ts')) main(process.argv.slice(2));
