import type {
  TrainingProgressExercise,
  TrainingProgressKind,
  TrainingProgressResponse,
  TrainingProgressRun,
} from '@murphy/shared';

import { formatKg, formatPace } from './training';

/** What the Historique tab and the Progrès screen say before any set noted (mockup, part 5). */
export const NO_PROGRESS = 'Tes progrès apparaîtront ici dès ta première série notée.';

/** The key of the line « Course », apart from the keys of the exercises (`exercise:…`, `name:…`). */
export const RUN_PROGRESS_KEY = 'run';

/** The kind of a line: that of its exercise, or the runs. */
export type ProgressLineKind = TrainingProgressKind | 'run';

/**
 * How the last point compares to the one before (design, « Règles »): better (a green arrow up),
 * worse (a red arrow down), the same, or a first time; `text` is the change, signed.
 */
export interface ProgressTrend {
  tone: 'better' | 'worse' | 'same' | 'first';
  text: string;
}

/** A line of the progress (mockup, parts 1 and 2): an exercise done, or « Course ». */
export interface ProgressLine {
  key: string;
  kind: ProgressLineKind;
  /** The entry of the catalog behind it, `null` for a free exercise or the runs. */
  exerciseId: string | null;
  name: string;
  /** « Charge max », « Répétitions max », « Durée max », « Allure moyenne ». */
  measure: string;
  /** « 4 séances », « 3 sorties ». */
  count: string;
  /** The curve, the oldest first: kg, repetitions, seconds, or seconds per km. */
  values: number[];
  /** The last value written out, `null` for runs without any pace. */
  value: string | null;
  /** `null` without any point. */
  trend: ProgressTrend | null;
  /** The day it was last done: the order of the list. */
  lastDay: string;
  /** How many sessions or runs it counts: the order of the list, between lines of the same day. */
  sessions: number;
}

const MEASURES: Record<ProgressLineKind, string> = {
  load: 'Charge max',
  reps: 'Répétitions max',
  duration: 'Durée max',
  run: 'Allure moyenne',
};

/** The minus sign of the mockup (« −2,5 »), not a hyphen. */
const MINUS = '\u2212';

/** A number with a French decimal comma, at most two decimals. */
function decimal(value: number): string {
  return String(Number(value.toFixed(2))).replace('.', ',');
}

/** A length of time held: « 45 s », « 1 min », « 1 min 35 s ». */
export function formatHeld(seconds: number): string {
  if (seconds < 60) return `${String(seconds)} s`;
  const rest = seconds % 60;
  const minutes = `${String(Math.floor(seconds / 60))} min`;
  return rest === 0 ? minutes : `${minutes} ${String(rest)} s`;
}

/** A value of the curve of a kind, written out: « 40 kg », « 14 rép. », « 45 s ». */
function formatValue(kind: TrainingProgressKind, value: number): string {
  if (kind === 'load') return formatKg(value);
  if (kind === 'reps') return `${String(value)} rép.`;
  return formatHeld(value);
}

/** A change written out, without its sign: « 5 », « 2,5 », « 10 s ». */
function formatChange(kind: ProgressLineKind, change: number): string {
  if (kind === 'load' || kind === 'reps') return decimal(change);
  return formatHeld(change);
}

/**
 * The trend of a curve: its last value against the one before; better when higher, or lower for
 * a pace (`lowerIsBetter`).
 */
function trendOf(kind: ProgressLineKind, values: readonly number[]): ProgressTrend | null {
  const last = values.at(-1);
  if (last === undefined) return null;
  const previous = values.at(-2);
  if (previous === undefined) return { tone: 'first', text: '1re fois' };
  // Loads go by 0.05 kg: the difference is rounded so that a float never says a change.
  const change = Math.round((last - previous) * 100) / 100;
  if (change === 0) return { tone: 'same', text: '= 0' };
  const better = kind === 'run' ? change < 0 : change > 0;
  const text = `${change > 0 ? '+' : MINUS}${formatChange(kind, Math.abs(change))}`;
  return { tone: better ? 'better' : 'worse', text };
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count > 1 ? many : one}`;
}

function exerciseLine(exercise: TrainingProgressExercise): ProgressLine {
  const values = exercise.points.map((point) => point.value);
  const last = values.at(-1);
  return {
    key: exercise.key,
    kind: exercise.kind,
    exerciseId: exercise.exerciseId,
    name: exercise.name,
    measure: MEASURES[exercise.kind],
    count: plural(values.length, 'séance', 'séances'),
    values,
    value: last === undefined ? null : formatValue(exercise.kind, last),
    trend: trendOf(exercise.kind, values),
    lastDay: exercise.points.at(-1)?.day ?? '',
    sessions: values.length,
  };
}

/** The pace of a run, in seconds per km, rounded as it is shown; `null` without a distance. */
export function runPace(run: TrainingProgressRun): number | null {
  return run.distanceMeters === null
    ? null
    : Math.round(run.durationSeconds / (run.distanceMeters / 1000));
}

/** The line « Course »: the pace of the runs with a distance; every run counts. */
function runLine(runs: readonly TrainingProgressRun[]): ProgressLine {
  const paced = runs.filter((run) => run.distanceMeters !== null);
  const values = paced.flatMap((run) => {
    const pace = runPace(run);
    return pace === null ? [] : [pace];
  });
  const last = paced.at(-1);
  return {
    key: RUN_PROGRESS_KEY,
    kind: 'run',
    exerciseId: null,
    name: 'Course',
    measure: MEASURES.run,
    count: plural(runs.length, 'sortie', 'sorties'),
    values,
    value:
      last?.distanceMeters == null ? null : formatPace(last.durationSeconds, last.distanceMeters),
    trend: trendOf('run', values),
    lastDay: runs.at(-1)?.day ?? '',
    sessions: runs.length,
  };
}

/**
 * Every line of the progress (design, « Règles »): the exercise done the latest first, then the
 * one with the most sessions; « Course » among them, at the day of its last run, after the
 * exercises of the same day and count. The server's order stays between lines otherwise equal.
 */
export function progressLines(progress: TrainingProgressResponse): ProgressLine[] {
  const lines = progress.exercises.map(exerciseLine);
  if (progress.runs.length > 0) lines.push(runLine(progress.runs));
  return lines
    .map((line, index) => ({ line, index }))
    .sort(
      (a, b) =>
        b.line.lastDay.localeCompare(a.line.lastDay) ||
        b.line.sessions - a.line.sessions ||
        a.index - b.index,
    )
    .map(({ line }) => line);
}

const SPOKEN_TRENDS: Record<ProgressTrend['tone'], (text: string) => string> = {
  better: (text) => `en progrès de ${text}`,
  worse: (text) => `en recul de ${text}`,
  same: () => 'comme la fois d’avant',
  first: () => '1re fois',
};

/**
 * A line said to screen readers in one go: « Pompes, répétitions max, 4 séances : 14 rép., en
 * progrès de +2 ».
 */
export function progressRowLabel(line: ProgressLine): string {
  const head = `${line.name}, ${line.measure.toLocaleLowerCase('fr')}, ${line.count}`;
  if (line.value === null || line.trend === null) return head;
  return `${head} : ${line.value}, ${SPOKEN_TRENDS[line.trend.tone](line.trend.text)}`;
}
