import {
  MAX_RUN_DISTANCE_METERS,
  MAX_RUN_DURATION_SECONDS,
  MAX_RUN_ELEVATION_METERS,
  MAX_RUN_INTERVALS,
  MIN_RUN_PACE_SECONDS_PER_KM,
  type TrainingRunBlock,
  type TrainingRunLogRequest,
  type TrainingSessionDetail,
} from '@murphy/shared';

import { formatDistance, formatMinutes, formatPace, formatRunDuration } from './training';
import { formatRest } from './trainingSession';

/*
 * The texts of a run (#332), as the mockup writes them
 * (`docs/superpowers/specs/maquettes/2026-12-13-entrainement.html`, section 3): the run planned,
 * its blocks, then « Ma sortie », the run noted after, read field by field.
 */

/** A number with a French decimal comma, at most `digits` decimals. */
function decimal(value: number, digits: number): string {
  return String(Number(value.toFixed(digits))).replace('.', ',');
}

/** A pace in seconds per kilometre: « 6:50 ». */
function paceClock(secondsPerKm: number): string {
  return `${String(Math.floor(secondsPerKm / 60))}:${String(secondsPerKm % 60).padStart(2, '0')}`;
}

/** The pace of a block: « 6:50 – 7:15 /km », or « 7:00 /km » when both bounds are the same. */
export function paceRange(min: number, max: number): string {
  return min === max ? `${paceClock(min)} /km` : `${paceClock(min)} – ${paceClock(max)} /km`;
}

/** How long or how far a block goes: « 15 min », « 1 min 30 », « 400 m », « 2,5 km ». */
export function blockAmount(block: TrainingRunBlock): string {
  if (block.distanceMeters !== null) {
    const meters = block.distanceMeters;
    return meters < 1_000 ? `${String(meters)} m` : `${decimal(meters / 1_000, 2)} km`;
  }
  const seconds = block.durationSeconds ?? 0;
  return seconds % 60 === 0 ? formatMinutes(seconds / 60) : formatRest(seconds);
}

/** The badge of a block: its repetitions (« 10 × »), or else how long or how far it goes. */
export function blockBadge(block: TrainingRunBlock): string {
  return block.repetitions === null ? blockAmount(block) : `${String(block.repetitions)} ×`;
}

/**
 * The line under a block: its pace and the feeling expected, after the length of each
 * repetition for a block repeated (the badge says how many).
 */
export function blockMeta(block: TrainingRunBlock): string {
  return [
    ...(block.repetitions === null ? [] : [blockAmount(block)]),
    paceRange(block.paceMinSecondsPerKm, block.paceMaxSecondsPerKm),
    block.expectedFeeling,
  ].join(' · ');
}

/** The intervals a run plans: the repetitions of its blocks, `null` without a block repeated. */
export function plannedIntervals(session: Pick<TrainingSessionDetail, 'runBlocks'>): number | null {
  const repeated = session.runBlocks.filter((block) => block.repetitions !== null);
  if (repeated.length === 0) return null;
  return repeated.reduce((sum, block) => sum + (block.repetitions ?? 0), 0);
}

/** A field read: its value (`null` when left empty), or what to say of it. */
export type FieldRead<T> = { value: T } | { error: string };

/** What « Ma sortie » holds as it is typed. */
export interface RunForm {
  distance: string;
  duration: string;
  elevation: string;
  intervals: string;
  note: string;
}

export const EMPTY_RUN_FORM: RunForm = Object.freeze({
  distance: '',
  duration: '',
  elevation: '',
  intervals: '',
  note: '',
});

/** The fields of « Ma sortie » that may be refused, and the pace they give together. */
export type RunFormError = 'distance' | 'duration' | 'elevation' | 'intervals' | 'pace';

/** A text typed, without its spaces (`\s` takes the French thousands' ones) and in lower case. */
function compact(text: string): string {
  return text.replace(/\s/g, '').toLowerCase();
}

/** A text compacted, without the unit that ends it — only when a digit comes before it: the
 * unit alone stays, and is refused. */
function withoutUnit(typed: string, unit: string): string {
  return /\d$/.test(typed.slice(0, -unit.length)) && typed.endsWith(unit)
    ? typed.slice(0, -unit.length)
    : typed;
}

/** « 20 000 », the French way. */
function thousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** A distance in kilometres, a comma or a point for the decimals: in metres. */
export function parseRunDistance(text: string): FieldRead<number | null> {
  const typed = withoutUnit(compact(text), 'km');
  if (typed === '') return { value: null };
  if (!/^\d{1,3}(?:[.,]\d{1,3})?$/.test(typed)) {
    return { error: 'Distance : écris des kilomètres, par exemple 7,4.' };
  }
  const meters = Math.round(Number(typed.replace(',', '.')) * 1_000);
  if (meters < 1) return { error: 'Distance : plus de 0 km attendu.' };
  if (meters > MAX_RUN_DISTANCE_METERS) {
    return { error: `Distance : ${String(MAX_RUN_DISTANCE_METERS / 1_000)} km au plus.` };
  }
  return { value: meters };
}

/** The seconds a duration typed gives: minutes, mm:ss, h:mm:ss, « 1 h 05 » or « 1 h 5 »; `null`
 * unreadable. */
function durationSeconds(typed: string): number | null {
  const minutes = /^(\d{1,4})(?:min)?$/.exec(typed);
  if (minutes !== null) return Number(minutes[1]) * 60;
  const clock = /^(?:(\d{1,2}):)?(\d{1,4}):([0-5]\d)$/.exec(typed);
  if (clock !== null) {
    const [, hours, mins = '0', secs = '0'] = clock;
    if (hours !== undefined && Number(mins) > 59) return null;
    return Number(hours ?? 0) * 3_600 + Number(mins) * 60 + Number(secs);
  }
  const hourly = /^(\d{1,2})h(?:([0-5]?\d)(?:min)?)?$/.exec(typed);
  if (hourly !== null) return Number(hourly[1]) * 3_600 + Number(hourly[2] ?? 0) * 60;
  return null;
}

/** A duration, the only field required: in seconds. */
export function parseRunDuration(text: string): FieldRead<number> {
  const typed = compact(text);
  if (typed === '') return { error: 'Durée : elle est obligatoire.' };
  const seconds = durationSeconds(typed);
  if (seconds === null) {
    return { error: 'Durée : écris-la en minutes, en mm:ss ou en h:mm:ss, par exemple 46:20.' };
  }
  if (seconds < 1) return { error: 'Durée : plus de 0 seconde attendu.' };
  if (seconds > MAX_RUN_DURATION_SECONDS) {
    return { error: `Durée : ${String(MAX_RUN_DURATION_SECONDS / 3_600)} h au plus.` };
  }
  return { value: seconds };
}

/** A positive elevation, in whole metres. */
export function parseRunElevation(text: string): FieldRead<number | null> {
  const typed = withoutUnit(compact(text), 'm');
  if (typed === '') return { value: null };
  if (!/^\d{1,6}$/.test(typed)) {
    return { error: 'Dénivelé : écris des mètres entiers, par exemple 250.' };
  }
  const meters = Number(typed);
  if (meters > MAX_RUN_ELEVATION_METERS) {
    return { error: `Dénivelé : ${thousands(MAX_RUN_ELEVATION_METERS)} m au plus.` };
  }
  return { value: meters };
}

/** The intervals held: a whole number, at most those planned (`planned`, when known). */
export function parseRunIntervals(text: string, planned: number | null): FieldRead<number | null> {
  const typed = compact(text);
  if (typed === '') return { value: null };
  if (!/^\d{1,4}$/.test(typed)) {
    return { error: 'Fractions tenues : écris un nombre entier, par exemple 8.' };
  }
  const count = Number(typed);
  const most = Math.min(planned ?? MAX_RUN_INTERVALS, MAX_RUN_INTERVALS);
  if (count > most) return { error: `Fractions tenues : ${String(most)} au plus.` };
  return { value: count };
}

/** The pace of the run being typed, once its distance and its duration read: « 6:16 /km ». */
export function runFormPace(form: RunForm): string | null {
  const distance = parseRunDistance(form.distance);
  const duration = parseRunDuration(form.duration);
  if (!('value' in distance) || distance.value === null || !('value' in duration)) return null;
  return formatPace(duration.value, distance.value);
}

/**
 * « Ma sortie » read: the run to send, or what to say of each field refused — and of a pace
 * faster than anyone runs, which says the distance or the duration is wrong.
 */
export function readRunForm(
  form: RunForm,
  planned: number | null,
): { run: TrainingRunLogRequest } | { errors: Partial<Record<RunFormError, string>> } {
  const distance = parseRunDistance(form.distance);
  const duration = parseRunDuration(form.duration);
  const elevation = parseRunElevation(form.elevation);
  const intervals = parseRunIntervals(form.intervals, planned);
  const errors: Partial<Record<RunFormError, string>> = {};
  if ('error' in distance) errors.distance = distance.error;
  if ('error' in duration) errors.duration = duration.error;
  if ('error' in elevation) errors.elevation = elevation.error;
  if ('error' in intervals) errors.intervals = intervals.error;
  if ('value' in distance && 'value' in duration && distance.value !== null) {
    const perKm = Math.round(duration.value / (distance.value / 1_000));
    if (perKm < MIN_RUN_PACE_SECONDS_PER_KM) {
      errors.pace = `Allure de ${paceClock(perKm)} /km : plus rapide que possible, vérifie la distance et la durée.`;
    }
  }
  if (
    Object.keys(errors).length > 0 ||
    !('value' in distance) ||
    !('value' in duration) ||
    !('value' in elevation) ||
    !('value' in intervals)
  ) {
    return { errors };
  }
  const note = form.note.trim();
  return {
    run: {
      distanceMeters: distance.value,
      durationSeconds: duration.value,
      elevationGainMeters: elevation.value,
      intervalsDone: intervals.value,
      note: note === '' ? null : note,
    },
  };
}

/**
 * What a run noted says: its distance, its duration, its pace when both are known, its
 * elevation (none when nil) and the intervals held, out of those planned when known.
 */
export function runLogSummary(
  run: Pick<
    TrainingRunLogRequest,
    'distanceMeters' | 'durationSeconds' | 'elevationGainMeters' | 'intervalsDone'
  >,
  planned: number | null,
): string {
  const parts: string[] = [];
  if (run.distanceMeters !== null) parts.push(formatDistance(run.distanceMeters));
  parts.push(formatRunDuration(run.durationSeconds));
  if (run.distanceMeters !== null) parts.push(formatPace(run.durationSeconds, run.distanceMeters));
  if (run.elevationGainMeters !== null && run.elevationGainMeters > 0) {
    parts.push(`${thousands(run.elevationGainMeters)} m D+`);
  }
  if (run.intervalsDone !== null) {
    const held = `${String(run.intervalsDone)} fraction${run.intervalsDone > 1 ? 's' : ''}`;
    parts.push(planned === null ? held : `${held} sur ${String(planned)}`);
  }
  return parts.join(' · ');
}
