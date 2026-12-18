// Verdicts des mesures de performance de l'appli (.github/workflows/mobile-perf.yml).
//
// - Rendus : Reassure compare la branche à sa base (.reassure/output.json). Seule une hausse du
//   nombre de rendus fait échouer ; les durées, trop variables d'une machine à l'autre, ne sont
//   données qu'à titre d'information (dans le rapport Markdown de Reassure).
// - Bundle : la taille de `expo export --platform android` de la base et de la branche. Une hausse
//   de plus de 10 % du code JavaScript est signalée par un avertissement, sans faire échouer.
//
// Lancé par le CI avec Node, sans dépendance :
//   node apps/mobile/perf/report.ts renders apps/mobile/.reassure
//   node apps/mobile/perf/report.ts bundle <export de la base, ou « - »> <export de la branche>
// Les annotations (::error::, ::warning::, ::notice::) vont sur la sortie ; le résumé (rapport
// Markdown de Reassure, tableau des tailles) aussi, et dans $GITHUB_STEP_SUMMARY. `renders` sort
// en erreur sur une hausse des rendus.
/// <reference types="node" />
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** Ce que le CI lit d'une mesure comparée par Reassure. */
export interface CompareEntry {
  name: string;
  baseline: { meanCount: number; meanDuration: number };
  current: { meanCount: number; meanDuration: number };
  /** Rendus de la branche moins ceux de la base, en moyenne. */
  countDiff: number;
}

/**
 * Ce que le CI lit de .reassure/output.json : les mesures dont le nombre de rendus a changé, celles
 * de la branche seule (`added`) et celles de la base seule (`removed`, supprimées ou renommées).
 */
export interface ReassureOutput {
  countChanged: CompareEntry[];
  added: { name: string }[];
  removed: { name: string }[];
}

export interface Verdict {
  failed: boolean;
  annotations: string[];
  /** Ce qui s'ajoute au rapport de Reassure dans le résumé du job, ou rien. */
  summary: string;
}

/** Taille d'un export, en octets : le code JavaScript (Hermes) et l'ensemble des fichiers. */
export interface BundleSize {
  js: number;
  total: number;
}

/** Au-delà de cette hausse du JavaScript, un avertissement. */
const BUNDLE_WARNING_RATIO = 0.1;
/** Le dossier du code JavaScript dans un export Expo. */
const JS_DIR = path.join('_expo', 'static', 'js');

/** Un nombre à la française, espaces ordinaires (le Markdown du résumé les garde). */
function number(value: number, digits: { min: number; max: number }): string {
  return new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: digits.min,
    maximumFractionDigits: digits.max,
  })
    .format(value)
    .replace(/\s/g, ' ');
}

function count(value: number): string {
  return number(value, { min: 0, max: 1 });
}

function kib(bytes: number): string {
  return `${number(bytes / 1024, { min: 1, max: 1 })} Kio`;
}

function percent(ratio: number): string {
  return `${ratio > 0 ? '+' : ''}${number(ratio * 100, { min: 1, max: 1 })} %`;
}

/**
 * Échoue si une mesure rend plus souvent que sur la base. Une mesure de la base absente de la
 * branche donne un avertissement (une suppression volontaire reste possible), une nouvelle mesure
 * une note. `null` : la base n'a pas de mesure.
 */
export function checkRenders(output: ReassureOutput | null): Verdict {
  if (output === null)
    return {
      failed: false,
      annotations: [
        '::notice::Pas de référence sur la base : les rendus sont mesurés sans comparaison.',
      ],
      summary: '',
    };
  const increases = output.countChanged.filter((item) => item.countDiff > 0);
  const annotations = [
    ...increases.map(
      (item) =>
        `::error::Rendus en hausse pour « ${item.name} » : ${count(item.baseline.meanCount)} → ` +
        `${count(item.current.meanCount)} (+${count(item.countDiff)}).`,
    ),
    ...output.removed.map(
      (item) =>
        `::warning::Mesure « ${item.name} » absente de la branche (supprimée ou renommée) : plus comparée.`,
    ),
    ...output.added.map(
      (item) => `::notice::Nouvelle mesure « ${item.name} » : pas de référence sur la base.`,
    ),
  ];
  const summary =
    output.removed.length === 0
      ? ''
      : [
          '### Mesures retirées',
          '',
          ...output.removed.map(
            (item) =>
              `- « ${item.name} » : présente sur la base, absente de la branche (supprimée ou renommée).`,
          ),
          '',
        ].join('\n');
  return { failed: increases.length > 0, annotations, summary };
}

/**
 * Le résumé des mesures de la branche seule (.reassure/current.perf : une ligne JSON par mesure,
 * après celle des métadonnées), quand la base n'a pas de mesure à comparer.
 */
export function rendersWithoutBaseline(perf: string): string {
  const rows = perf
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Partial<CompareEntry['current'] & { name: string }>)
    .flatMap((item) =>
      item.name === undefined || item.meanCount === undefined || item.meanDuration === undefined
        ? []
        : [
            `| ${item.name} | ${count(item.meanCount)} | ${number(item.meanDuration, { min: 1, max: 1 })} ms |`,
          ],
    );
  return [
    '### Rendus (Reassure)',
    '',
    'Pas de référence sur la base : mesures de la branche seule.',
    '',
    '| Mesure | Rendus | Durée moyenne |',
    '| --- | ---: | ---: |',
    ...rows,
    '',
  ].join('\n');
}

function sizeOf(dir: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((item) => item.isFile())
    .reduce((sum, item) => sum + statSync(path.join(item.parentPath, item.name)).size, 0);
}

/** La taille d'un dossier produit par `expo export`. */
export function measureBundle(dir: string): BundleSize {
  return { js: sizeOf(path.join(dir, JS_DIR)), total: sizeOf(dir) };
}

/** Le résumé des tailles, et un avertissement si le JavaScript grossit de plus de 10 %. */
export function checkBundle(
  base: BundleSize | null,
  head: BundleSize,
): { annotations: string[]; summary: string } {
  const row = (label: string, before: number | undefined, after: number) =>
    before === undefined
      ? `| ${label} | — | ${kib(after)} | — |`
      : `| ${label} | ${kib(before)} | ${kib(after)} | ${percent((after - before) / before)} |`;
  const annotations: string[] = [];
  if (base !== null) {
    const growth = (head.js - base.js) / base.js;
    if (growth > BUNDLE_WARNING_RATIO)
      annotations.push(
        `::warning::Le bundle JavaScript grossit de ${number(growth * 100, { min: 1, max: 1 })} % : ` +
          `${kib(base.js)} → ${kib(head.js)}.`,
      );
  }
  const summary = [
    '### Taille du bundle Android',
    '',
    '| | Base | Branche | Écart |',
    '| --- | ---: | ---: | ---: |',
    row('JavaScript (Hermes)', base?.js, head.js),
    row('Export entier', base?.total, head.total),
    '',
    'Une hausse de plus de 10 % du JavaScript est signalée, sans faire échouer.',
    '',
  ].join('\n');
  return { annotations, summary };
}

function main(args: readonly string[]): void {
  // Expo's types (expo-modules-core) give every variable of `process.env` the type `any`: the
  // script reads them as the strings, or nothing, that they are.
  const env: Record<string, string | undefined> = process.env;
  const summaryFile = env['GITHUB_STEP_SUMMARY'];
  const summarize = (text: string) => {
    process.stdout.write(text);
    if (summaryFile) appendFileSync(summaryFile, text);
  };
  const [command, first, second] = args;
  if (command === 'renders' && first !== undefined) {
    // Le dossier .reassure : output.json et output.md n'existent qu'après une comparaison.
    const read = (name: string) => readFileSync(path.join(first, name), 'utf8');
    const compared = existsSync(path.join(first, 'output.json'));
    const verdict = checkRenders(
      compared ? (JSON.parse(read('output.json')) as ReassureOutput) : null,
    );
    for (const line of verdict.annotations) process.stdout.write(`${line}\n`);
    summarize(
      compared
        ? `${read('output.md')}\n${verdict.summary}`
        : rendersWithoutBaseline(read('current.perf')),
    );
    if (verdict.failed) process.exitCode = 1;
    return;
  }
  if (command === 'bundle' && first !== undefined && second !== undefined) {
    const verdict = checkBundle(first === '-' ? null : measureBundle(first), measureBundle(second));
    for (const line of verdict.annotations) process.stdout.write(`${line}\n`);
    summarize(verdict.summary);
    return;
  }
  throw new Error('Usage : report.ts renders <dossier .reassure> | bundle <base|-> <branche>');
}

if (process.argv[1]?.endsWith('report.ts')) main(process.argv.slice(2));
