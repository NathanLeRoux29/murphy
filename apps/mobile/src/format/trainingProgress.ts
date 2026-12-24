import type {
  TrainingProgressExercise,
  TrainingProgressKind,
  TrainingProgressPoint,
  TrainingProgressResponse,
  TrainingProgressRun,
  TrainingSessionType,
} from '@murphy/shared';

import {
  formatDistance,
  formatKg,
  formatPace,
  formatRunDuration,
  shortMonthDate,
  shortWeekdayMonthDate,
} from './training';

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
  /** « Charge max », « Répétitions max », « Durée max », « Allure moyenne » (« du 22 déc. » after it
   * when the very last run has no distance). */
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
function runPace(run: TrainingProgressRun): number | null {
  return run.distanceMeters === null
    ? null
    : Math.round(run.durationSeconds / (run.distanceMeters / 1000));
}

/**
 * The line « Course »: the pace of the runs with a distance; every run counts. When the very last
 * run has no distance, the pace shown is that of an older run: the measure gives its day.
 */
function runLine(runs: readonly TrainingProgressRun[]): ProgressLine {
  const paced = runs.filter((run) => run.distanceMeters !== null);
  const values = paced.flatMap((run) => {
    const pace = runPace(run);
    return pace === null ? [] : [pace];
  });
  const last = paced.at(-1);
  const older = last !== undefined && last !== runs.at(-1);
  return {
    key: RUN_PROGRESS_KEY,
    kind: 'run',
    exerciseId: null,
    name: 'Course',
    measure: older ? `${MEASURES.run} du ${shortMonthDate(last.day)}` : MEASURES.run,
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

/** A figure of a screen of progress, under its curve: « 40 kg », « Record · 23 déc. ». */
export interface ProgressFigure {
  value: string;
  label: string;
}

/** The curve of a screen of progress, the oldest first, and what it says. */
interface ProgressChart {
  /** « Charge max, séance par séance ». */
  chartTitle: string;
  values: number[];
  /** Said to screen readers: « De 25 kg à 40 kg en 4 séances ». */
  chartLabel: string;
  /** The days under the ends of the curve: « 9 déc. », « 23 déc. ». */
  startLabel: string;
  endLabel: string;
}

/** A session or a run of a screen of progress, which opens it. */
export interface ProgressSessionRow {
  sessionId: string;
  /** « mer. 23 déc. », « Footing · mar. 22 déc. ». */
  title: string;
  /** « 3 × 10 à 40 kg », « 6,1 km · 40 min · 6:31 /km ». */
  detail: string;
}

/** The screen of an exercise (mockup, part 3). */
export interface ExerciseProgressDetail extends ProgressChart {
  record: ProgressFigure;
  /** The gain since the first session (with a load), or the total of the last session. */
  second: ProgressFigure & { tone: ProgressTrend['tone'] };
  /** The most recent first. */
  sessions: ProgressSessionRow[];
}

const CHART_TITLES: Record<TrainingProgressKind, string> = {
  load: 'Charge max, séance par séance',
  reps: 'Répétitions max en une série',
  duration: 'Durée max d’une série',
};

/** From the first value to the last, as the curve's label says it: « 25 kg à 40 kg », « 10 à 14 répétitions ». */
function spokenSpan(kind: TrainingProgressKind, first: number, last: number): string {
  if (kind === 'reps') return `${String(first)} à ${String(last)} répétitions`;
  return `${formatValue(kind, first)} à ${formatValue(kind, last)}`;
}

/** One set as noted: « 10 à 40 kg », « 14 » at body weight, « 45 s » held. */
function setText(set: TrainingProgressPoint['sets'][number]): string {
  if (set.reps === null) return formatHeld(set.durationSeconds ?? 0);
  return set.loadKg === null || set.loadKg === 0
    ? String(set.reps)
    : `${String(set.reps)} à ${formatKg(set.loadKg)}`;
}

/**
 * The sets of a session (mockup, part 3): « 3 × 10 à 40 kg » when they are all alike, else one
 * by one, « 10 à 30 kg · 8 à 30 kg ».
 */
export function setsSummary(sets: TrainingProgressPoint['sets']): string {
  const texts = sets.map(setText);
  const [first] = texts;
  if (first !== undefined && texts.length > 1 && texts.every((text) => text === first)) {
    return `${String(texts.length)} × ${first}`;
  }
  return texts.join(' · ');
}

/** The first point that reached the highest value: the record and its day. */
function recordOf(points: readonly TrainingProgressPoint[]): TrainingProgressPoint | undefined {
  return points.reduce<TrainingProgressPoint | undefined>(
    (best, point) => (best === undefined || point.value > best.value ? point : best),
    undefined,
  );
}

/** The second figure of an exercise (design, « Appli »), by its kind. */
function secondFigure(exercise: TrainingProgressExercise): ExerciseProgressDetail['second'] {
  const first = exercise.points[0];
  const last = exercise.points.at(-1);
  if (exercise.kind === 'load') {
    const change = Math.round(((last?.value ?? 0) - (first?.value ?? 0)) * 100) / 100;
    const sign = change > 0 ? '+' : change < 0 ? MINUS : '';
    return {
      value: `${sign}${formatKg(Math.abs(change))}`,
      label: 'Depuis la 1re séance',
      tone: change > 0 ? 'better' : change < 0 ? 'worse' : 'same',
    };
  }
  const sets = last?.sets ?? [];
  if (exercise.kind === 'reps') {
    const total = sets.reduce((sum, set) => sum + (set.reps ?? 0), 0);
    return { value: `${String(total)} rép.`, label: 'Total de la dernière séance', tone: 'same' };
  }
  const total = sets.reduce((sum, set) => sum + (set.durationSeconds ?? 0), 0);
  return { value: formatHeld(total), label: 'Durée totale de la dernière séance', tone: 'same' };
}

/**
 * A curve and what it says, « De 25 kg à 40 kg en 4 séances »: `span` says its first and last
 * values, `unit` its count of points.
 */
function chartOf(
  chartTitle: string,
  values: number[],
  days: readonly string[],
  span: (first: number, last: number) => string,
  unit: (count: number) => string,
): ProgressChart {
  return {
    chartTitle,
    values,
    chartLabel: `De ${span(values[0] ?? 0, values.at(-1) ?? 0)} en ${unit(values.length)}`,
    startLabel: days[0] === undefined ? '' : shortMonthDate(days[0]),
    endLabel: days.at(-1) === undefined ? '' : shortMonthDate(days.at(-1) ?? ''),
  };
}

/**
 * The screen of an exercise (mockup, part 3): its curve, its record (the first session that
 * reached it), a second figure by its kind, and its sessions, the most recent first.
 */
export function exerciseProgressDetail(exercise: TrainingProgressExercise): ExerciseProgressDetail {
  const { kind, points } = exercise;
  const record = recordOf(points);
  return {
    ...chartOf(
      CHART_TITLES[kind],
      points.map((point) => point.value),
      points.map((point) => point.day),
      (first, last) => spokenSpan(kind, first, last),
      (count) => plural(count, 'séance', 'séances'),
    ),
    record: {
      value: record === undefined ? '' : formatValue(kind, record.value),
      label: record === undefined ? 'Record' : `Record · ${shortMonthDate(record.day)}`,
    },
    second: secondFigure(exercise),
    sessions: [...points].reverse().map((point) => ({
      sessionId: point.sessionId,
      title: shortWeekdayMonthDate(point.day),
      detail: setsSummary(point.sets),
    })),
  };
}

/** The curve the screen of the runs shows: the pace, or the distance (mockup, part 4). */
export type RunCurve = 'pace' | 'distance';

/** The screen of the runs (mockup, part 4). */
export interface RunProgressDetail extends ProgressChart {
  /** `null` without any run with a distance, as `longest`. */
  best: ProgressFigure | null;
  longest: ProgressFigure | null;
  /** The most recent first, each with the kind of its session (its icon). */
  runs: (ProgressSessionRow & { type: TrainingSessionType })[];
}

/** A pace in seconds per km: « 6:31 ». */
function paceClock(seconds: number): string {
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A run noted, as its line says it: distance, duration, pace, elevation when known. */
function runText(run: TrainingProgressRun): string {
  const { distanceMeters, durationSeconds, elevationGainMeters } = run;
  return [
    ...(distanceMeters === null ? [] : [formatDistance(distanceMeters)]),
    formatRunDuration(durationSeconds),
    ...(distanceMeters === null ? [] : [formatPace(durationSeconds, distanceMeters)]),
    ...(elevationGainMeters === null || elevationGainMeters === 0
      ? []
      : [`${String(elevationGainMeters)} m D+`]),
  ].join(' · ');
}

/**
 * The screen of the runs (mockup, part 4): the curve chosen, from the runs with a distance; the
 * best pace and the longest run; every run, the most recent first — one without a distance too.
 */
export function runProgressDetail(
  runs: readonly TrainingProgressRun[],
  curve: RunCurve,
): RunProgressDetail {
  const paced = runs.flatMap((run) => {
    const pace = runPace(run);
    return pace === null || run.distanceMeters === null
      ? []
      : [{ run, pace, distance: run.distanceMeters }];
  });
  const days = paced.map(({ run }) => run.day);
  const runsUnit = (count: number) => plural(count, 'sortie', 'sorties');
  const chart =
    curve === 'pace'
      ? chartOf(
          'Allure moyenne, sortie par sortie (plus bas = plus rapide)',
          paced.map(({ pace }) => pace),
          days,
          (first, last) => `${paceClock(first)} à ${paceClock(last)} par kilomètre`,
          runsUnit,
        )
      : chartOf(
          'Distance, sortie par sortie',
          paced.map(({ distance }) => distance),
          days,
          (first, last) => `${formatDistance(first)} à ${formatDistance(last)}`,
          runsUnit,
        );
  const best = paced.reduce<(typeof paced)[number] | undefined>(
    (fastest, one) => (fastest === undefined || one.pace < fastest.pace ? one : fastest),
    undefined,
  );
  const longest = Math.max(0, ...paced.map(({ distance }) => distance));
  return {
    ...chart,
    best:
      best === undefined
        ? null
        : {
            value: formatPace(best.run.durationSeconds, best.distance),
            label: `Meilleure allure · ${shortMonthDate(best.run.day)}`,
          },
    longest: longest === 0 ? null : { value: formatDistance(longest), label: 'Plus longue sortie' },
    runs: [...runs].reverse().map((run) => ({
      sessionId: run.sessionId,
      type: run.type,
      title: `${run.title} · ${shortWeekdayMonthDate(run.day)}`,
      detail: runText(run),
    })),
  };
}
