import {
  addDays,
  DEFAULT_TRAINING_REVIEW_TIME,
  DEFAULT_TRAINING_REVIEW_WEEKDAY,
  daysBetween,
  programLastDay,
  programReviewDay,
  programWeekDays,
  programWeekOf,
  type TrainingActiveProgramResponse,
  type TrainingAvailability,
  type TrainingPain,
  type TrainingPainLog,
  type TrainingPhase,
  type TrainingProfile,
  type TrainingProgram,
  type TrainingSessionDetail,
} from '@murphy/shared';

import { localDateOf } from './greetings';

/*
 * The texts of the Entraînement page and of its entry in the tools menu (#328), as the mockup
 * writes them (`docs/superpowers/specs/maquettes/2026-12-13-entrainement.html`, sections 1 and 6).
 * The days are `YYYY-MM-DD`, read part by part: never converted through a time zone.
 */

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'] as const;
const WEEKDAYS_SHORT = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'] as const;
const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
] as const;
const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
] as const;

/** The parts of a day `YYYY-MM-DD`: its day of the week (`0` is Sunday), month and date. */
function partsOf(day: string): { weekday: number; month: number; date: number } {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return { weekday: new Date(Date.UTC(year, month - 1, date)).getUTCDay(), month, date };
}

/** The day of the week of a day `YYYY-MM-DD`, as the profile counts them: `0` is Sunday. */
export function weekdayOf(day: string): number {
  return partsOf(day).weekday;
}

type ProgramStage = 'upcoming' | 'running' | 'finished';

/**
 * Where a program stands on `today`: not begun yet, running, or past its last week — past the
 * Sunday of its last week, the weeks running from Monday to Sunday.
 */
export function programStage(
  program: Pick<TrainingProgram, 'startDay' | 'weeks'>,
  today: string,
): ProgramStage {
  if (today < program.startDay) return 'upcoming';
  return today > programLastDay(program.startDay, program.weeks) ? 'finished' : 'running';
}

/**
 * Whether `day` is the day of the review of the week `weekNumber`: its last day falling on the
 * day of the review of the profile — the second Sunday of a long first week, not the first.
 */
export function isReviewDay(
  program: Pick<TrainingProgram, 'startDay'>,
  weekNumber: number,
  profile: Pick<TrainingProfile, 'reviewWeekday'>,
  day: string,
): boolean {
  return programReviewDay(program.startDay, weekNumber, profile.reviewWeekday) === day;
}

/** A day in full: « lundi 14 décembre », « vendredi 1er janvier ». */
export function longDate(day: string): string {
  const { weekday, month, date } = partsOf(day);
  const ordinal = date === 1 ? '1er' : String(date);
  return `${WEEKDAYS[weekday] ?? ''} ${ordinal} ${MONTHS[month - 1] ?? ''}`;
}

/**
 * The count of the entry « Entraînement » of the tools menu: « séance du jour » while a session
 * stays planned today, « bilan prêt » on the day of the review of the current week from its hour
 * (`isReviewDay`), « repos » otherwise; nothing without a program, nor before its start or after
 * its end. Today and the hour are the server's, as `GET /training/program` gives them.
 */
export function trainingCountLabel(
  active: TrainingActiveProgramResponse,
  profile: TrainingProfile | null,
): string | null {
  const { program, today, time } = active;
  if (program === null || programStage(program, today) !== 'running') return null;
  if (active.sessions.some((session) => session.day === today && session.status === 'planned')) {
    return 'séance du jour';
  }
  if (
    profile !== null &&
    isReviewDay(program, programWeekOf(program.startDay, program.weeks, today), profile, today) &&
    time >= profile.reviewTime
  ) {
    return 'bilan prêt';
  }
  return 'repos';
}

/**
 * The days of the week `weekNumber` of the program, from its first to its last: from Monday to
 * Sunday, 4 to 10 days for the first week.
 */
export function weekDays(program: TrainingProgram, weekNumber: number): string[] {
  const { first, last } = programWeekDays(program.startDay, weekNumber);
  return Array.from({ length: daysBetween(first, last) + 1 }, (_, index) => addDays(first, index));
}

/** A day as a row of the week shows it (« LUN », « 28 »), and as a screen reader says it. */
export function dayParts(day: string): { weekday: string; date: string; name: string } {
  const { weekday, date } = partsOf(day);
  const name = WEEKDAYS[weekday] ?? '';
  return {
    weekday: name.slice(0, 3).toUpperCase(),
    date: String(date),
    name: `${name} ${String(date)}`,
  };
}

/** A day of the history: « mar. 29 ». */
export function shortDate(day: string): string {
  const { weekday, date } = partsOf(day);
  return `${WEEKDAYS_SHORT[weekday] ?? ''} ${String(date)}`;
}

/** The day and the hour of an instant on the phone, as the server writes them: `YYYY-MM-DD`, `HH:mm`. */
export function phoneClock(now: Date): { today: string; time: string } {
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return { today: localDateOf(now), time: `${hours}:${minutes}` };
}

/** When the copy of the week was kept (#463), on the phone: « semaine gardée mer. 24 à 18:02 ». */
export function keptWeekLabel(savedAt: string): string {
  const { today, time } = phoneClock(new Date(savedAt));
  return `semaine gardée ${shortDate(today)} à ${time}`;
}

/** The sets of a session waiting to be sent (#463): « 1 série en attente », « 3 séries… ». */
export function pendingSetsLabel(count: number): string {
  return `${String(count)} ${count === 1 ? 'série' : 'séries'} en attente`;
}

/** What leaves when the network is back (#463): « Envoi de 3 séries… », « Envoi… » alone. */
export function sendingLabel(sets: number): string {
  if (sets === 0) return 'Envoi…';
  return `Envoi de ${String(sets)} ${sets === 1 ? 'série' : 'séries'}…`;
}

/** A length of time planned: « 35 min », « 1 h », « 1 h 10 ». */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = String(Math.floor(minutes / 60));
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${String(rest).padStart(2, '0')}`;
}

/** An hour `HH:mm` the French way: « 18 h 30 », « 7 h ». */
export function formatClock(time: string): string {
  const [hours = '0', minutes = '00'] = time.split(':');
  const hour = String(Number(hours));
  return minutes === '00' ? `${hour} h` : `${hour} h ${minutes}`;
}

/** A number with a French decimal comma, at most `digits` decimals. */
function decimal(value: number, digits: number): string {
  return String(Number(value.toFixed(digits))).replace('.', ',');
}

/** A distance run: « 6,1 km ». */
export function formatDistance(meters: number): string {
  return `${decimal(meters / 1000, 1)} km`;
}

/** The duration of a run, rounded to the minute: « 41 min », « 1 h 05 ». */
export function formatRunDuration(seconds: number): string {
  return formatMinutes(Math.round(seconds / 60));
}

/** The pace of a run: « 6:43 /km ». */
export function formatPace(seconds: number, meters: number): string {
  const perKm = Math.round(seconds / (meters / 1000));
  return `${String(Math.floor(perKm / 60))}:${String(perKm % 60).padStart(2, '0')} /km`;
}

/** A load: « 14 kg », « 12,5 kg ». */
export function formatKg(kg: number): string {
  return `${decimal(kg, 2)} kg`;
}

/** The state of a session of the week, as its badge says it. */
export interface SessionBadge {
  label: 'Fait' | 'Sautée' | 'Aujourd’hui' | 'Déplacé';
  tone: 'done' | 'skipped' | 'today' | 'moved';
}

/** The badge of a session: done, skipped, today, or moved from its day; none otherwise. */
export function sessionBadge(session: TrainingSessionDetail, today: string): SessionBadge | null {
  if (session.status === 'done') return { label: 'Fait', tone: 'done' };
  if (session.status === 'skipped') return { label: 'Sautée', tone: 'skipped' };
  if (session.day === today) return { label: 'Aujourd’hui', tone: 'today' };
  if (session.originalDay !== null) return { label: 'Déplacé', tone: 'moved' };
  return null;
}

/** What a run noted says: its distance, its duration, its pace when both are known. */
function runParts(run: NonNullable<TrainingSessionDetail['runLog']>): string[] {
  return [
    ...(run.distanceMeters === null ? [] : [formatDistance(run.distanceMeters)]),
    formatRunDuration(run.durationSeconds),
    ...(run.distanceMeters === null ? [] : [formatPace(run.durationSeconds, run.distanceMeters)]),
  ];
}

/**
 * The line under a session of the week: what was done of it (the run noted, or the length and
 * the difficulty), or else its length and its hour.
 */
export function weekSessionMeta(session: TrainingSessionDetail): string {
  if (session.status === 'done' && session.runLog !== null) {
    return runParts(session.runLog).join(' · ');
  }
  const minutes = formatMinutes(session.plannedMinutes);
  if (session.status === 'done' && session.feedback !== null) {
    return `${minutes} · difficulté ${String(session.feedback.difficulty)}/10`;
  }
  return session.time === null ? minutes : `${minutes} · ${formatClock(session.time)}`;
}

/** A session of the history: « Footing · mar. 29 ». */
export function historySessionTitle(session: TrainingSessionDetail): string {
  return `${session.title} · ${shortDate(session.day)}`;
}

/**
 * The line under a session of the history: the run noted (and its elevation) or the length,
 * then the feeling and the pains during it. A pain the page does not know is left out.
 */
export function historySessionMeta(
  session: TrainingSessionDetail,
  pains: ReadonlyMap<string, TrainingPain>,
): string {
  const run = session.runLog;
  const parts =
    run === null
      ? [formatMinutes(session.plannedMinutes)]
      : [
          ...runParts(run),
          ...(run.elevationGainMeters === null || run.elevationGainMeters === 0
            ? []
            : [`${String(run.elevationGainMeters)} m D+`]),
        ];
  if (session.feedback !== null) parts.push(`ressenti ${String(session.feedback.difficulty)}/10`);
  for (const { painId, value } of session.painsDuring) {
    const pain = pains.get(painId);
    if (pain !== undefined) parts.push(`${pain.zone} : ${String(value)}/10`);
  }
  return parts.join(' · ');
}

/** « 2 séances sur 5 », « 1 séance sur 4 ». */
export function sessionsDoneLabel(done: number, planned: number): string {
  return `${String(done)} ${done > 1 ? 'séances' : 'séance'} sur ${String(planned)}`;
}

/** Where the cycle stands: « Semaine 3 sur 12 · phase « reprise » ». */
export function programProgress(program: TrainingProgram, weekNumber: number): string {
  const phase = phaseOfWeek(program, weekNumber);
  const weeks = `Semaine ${String(weekNumber)} sur ${String(program.weeks)}`;
  return phase === undefined ? weeks : `${weeks} · phase « ${phase.name} »`;
}

/** The equipment: « salle · haltères 4–12 kg », or « Aucun ». */
export function equipmentLabel(equipment: readonly string[]): string {
  return equipment.length === 0 ? 'Aucun' : equipment.join(' · ');
}

/** The availability: « 4 séances · 1 h max en semaine · 2 h le week-end ». */
export function availabilityLabel(availability: TrainingAvailability): string {
  const count = availability.sessionsPerWeek;
  const sessions = `${String(count)} ${count > 1 ? 'séances' : 'séance'}`;
  const weekday = formatMinutes(availability.maxWeekdayMinutes);
  if (availability.maxWeekendMinutes === availability.maxWeekdayMinutes) {
    return `${sessions} · ${weekday} max`;
  }
  return `${sessions} · ${weekday} max en semaine · ${formatMinutes(availability.maxWeekendMinutes)} le week-end`;
}

/** A reading of the intensity of a pain, from 0 to 10, and its day on the phone. */
interface PainReading {
  value: number;
  day: string;
}

/**
 * The intensities of a pain, the oldest first: those noted during a session or on a check. The
 * answers of the next morning (better, the same, worse) are not intensities: left out.
 */
export function painReadings(logs: readonly TrainingPainLog[]): PainReading[] {
  const readings: PainReading[] = [];
  for (const log of logs) {
    if (log.moment !== 'next_morning') {
      readings.push({ value: log.value, day: localDateOf(new Date(log.at)) });
    }
  }
  return readings;
}

/** The light of a pain. */
type PainTone = 'green' | 'orange' | 'red';

/**
 * The light of a pain, from its logs the oldest first: red when the last intensity goes beyond
 * 5/10; orange when the next morning that follows the last reading during a session went worse
 * than usual, or when the last intensity is higher than the one before; green otherwise (« pareil »
 * the next morning counts as back to normal). `null` without any intensity.
 */
export function painTone(logs: readonly TrainingPainLog[]): PainTone | null {
  const readings = painReadings(logs);
  const last = readings.at(-1);
  if (last === undefined) return null;
  if (last.value > 5) return 'red';
  const lastDuring = logs.findLastIndex((log) => log.moment === 'during');
  const morning =
    lastDuring === -1
      ? undefined
      : logs.slice(lastDuring + 1).findLast((log) => log.moment === 'next_morning');
  if (morning?.value === 'worse') return 'orange';
  const previous = readings.at(-2);
  return previous !== undefined && last.value > previous.value ? 'orange' : 'green';
}

/** Since when and what wakes a pain: « Depuis 6 mois · réveillée par : les escaliers ». */
export function painDetails(pain: TrainingPain): string {
  const parts: string[] = [];
  if (pain.since !== null) parts.push(pain.since);
  if (pain.trigger !== null) {
    parts.push(
      `réveillée par : ${pain.trigger.charAt(0).toLocaleLowerCase('fr')}${pain.trigger.slice(1)}`,
    );
  }
  return parts.join(' · ');
}

/**
 * How long ago a day was, from today: « aujourd’hui », « hier », « il y a 3 j », then in weeks
 * from 7 days, « il y a 1 sem. ». A day after today (a phone ahead of the server) is today.
 */
export function relativeDay(day: string, today: string): string {
  const days = daysBetween(day, today);
  if (days <= 0) return 'aujourd’hui';
  if (days === 1) return 'hier';
  if (days < 7) return `il y a ${String(days)} j`;
  return `il y a ${String(Math.floor(days / 7))} sem.`;
}

/*
 * The program and its weeks to come (#472, spec `2026-12-23-programme-design.md`, « Appli »; mockup
 * `maquettes/2026-12-23-programme.html`): the card of the program, its timeline, its phases and
 * the sheet of a week. Nothing is made up: what the program already knows, and when the sessions
 * of a week come — at the review of the week before.
 */

/** Where the program stands, as the page reads it from the server: its week, its day and hour. */
export interface ProgramPosition {
  program: TrainingProgram;
  currentWeek: number;
  /** The server's day, `YYYY-MM-DD`. */
  today: string;
  /** The server's hour, `HH:mm`. */
  time: string;
}

/** A week done, the week of today, or a week to come. */
export type ProgramWeekState = 'done' | 'current' | 'upcoming';

/** How the state of a phase is shown, as its pill says it. */
export const PHASE_STATE_LABELS = {
  done: 'Faite',
  current: 'En cours',
  upcoming: 'À venir',
} as const satisfies Record<ProgramWeekState, string>;

/** How the state of a week is said to screen readers. */
const WEEK_STATE_LABELS = {
  done: 'faite',
  current: 'en cours',
  upcoming: 'à venir',
} as const satisfies Record<ProgramWeekState, string>;

/** The phase that covers the week `weekNumber`; none for a week between phases. */
function phaseOfWeek(program: TrainingProgram, weekNumber: number): TrainingPhase | undefined {
  return program.phases.find(
    ({ startWeek, endWeek }) => startWeek <= weekNumber && weekNumber <= endWeek,
  );
}

/**
 * The state of the week `weekNumber`: before the start every week is to come, after the end every
 * week is done; while the program runs, the weeks before the current one are done.
 */
export function programWeekState(position: ProgramPosition, weekNumber: number): ProgramWeekState {
  const stage = programStage(position.program, position.today);
  if (stage === 'upcoming') return 'upcoming';
  if (stage === 'finished' || weekNumber < position.currentWeek) return 'done';
  return weekNumber === position.currentWeek ? 'current' : 'upcoming';
}

/** The state of a phase: done when its last week is, current when it holds the current week. */
export function phaseState(
  position: ProgramPosition,
  phase: Pick<TrainingPhase, 'startWeek' | 'endWeek'>,
): ProgramWeekState {
  if (programWeekState(position, phase.endWeek) === 'done') return 'done';
  return programWeekState(position, phase.startWeek) === 'upcoming' ? 'upcoming' : 'current';
}

/** The weeks of a phase: « semaines 5 à 10 », « semaines 11 et 12 », « semaine 3 ». */
export function phaseWeeksLabel(phase: Pick<TrainingPhase, 'startWeek' | 'endWeek'>): string {
  const { startWeek, endWeek } = phase;
  if (startWeek === endWeek) return `semaine ${String(startWeek)}`;
  const link = endWeek === startWeek + 1 ? 'et' : 'à';
  return `semaines ${String(startWeek)} ${link} ${String(endWeek)}`;
}

/** The date of a day, « 1er » for the first of the month. */
function dateOrdinal(date: number): string {
  return date === 1 ? '1er' : String(date);
}

/** A day in short: « 27 déc. », « 1er févr. ». */
export function shortMonthDate(day: string): string {
  const { month, date } = partsOf(day);
  return `${dateOrdinal(date)} ${MONTHS_SHORT[month - 1] ?? ''}`;
}

/** A day in short, with its day of the week in short: « mer. 23 déc. ». */
export function shortWeekdayMonthDate(day: string): string {
  return `${WEEKDAYS_SHORT[partsOf(day).weekday] ?? ''} ${shortMonthDate(day)}`;
}

/** A day with its day of the week, its month in short: « dimanche 27 déc. ». */
export function shortDayLabel(day: string): string {
  return `${WEEKDAYS[partsOf(day).weekday] ?? ''} ${shortMonthDate(day)}`;
}

/** The dates of a week, in short: « 4 au 10 janv. », « 28 déc. au 3 janv. », « 1er au 7 mars ». */
export function weekSpanLabel(
  program: Pick<TrainingProgram, 'startDay'>,
  weekNumber: number,
): string {
  const { first, last } = programWeekDays(program.startDay, weekNumber);
  const sameMonth = partsOf(first).month === partsOf(last).month;
  const from = sameMonth ? dateOrdinal(partsOf(first).date) : shortMonthDate(first);
  return `${from} au ${shortMonthDate(last)}`;
}

/** The line under the card of the program: « Semaine 5 · 21 au 27 déc. ». */
export function currentWeekLine(program: TrainingProgram, weekNumber: number): string {
  return `Semaine ${String(weekNumber)} · ${weekSpanLabel(program, weekNumber)}`;
}

/** The rank of a week in its phase: « 1re », « 3e ». */
function rankLabel(rank: number): string {
  return rank === 1 ? '1re' : `${String(rank)}e`;
}

/**
 * The phase of a week and its rank there: « Développement · 3e semaine sur 6 ». `null` for a week
 * between phases.
 */
export function phaseRankLabel(program: TrainingProgram, weekNumber: number): string | null {
  const phase = phaseOfWeek(program, weekNumber);
  if (phase === undefined) return null;
  const rank = rankLabel(weekNumber - phase.startWeek + 1);
  const length = String(phase.endWeek - phase.startWeek + 1);
  return `${phase.name} · ${rank} semaine sur ${length}`;
}

/** A week's pill, said to screen readers: « Semaine 7, à venir, 4 au 10 janv., phase « … » ». */
export function weekCellLabel(position: ProgramPosition, weekNumber: number): string {
  const phase = phaseOfWeek(position.program, weekNumber);
  return [
    `Semaine ${String(weekNumber)}`,
    WEEK_STATE_LABELS[programWeekState(position, weekNumber)],
    weekSpanLabel(position.program, weekNumber),
    ...(phase === undefined ? [] : [`phase « ${phase.name} »`]),
  ].join(', ');
}

/** A group of the timeline: the weeks of a phase, or of a gap between phases (`name: null`). */
export interface TimelineGroup {
  name: string | null;
  weeks: number[];
}

/** The timeline cut by phases, in order; the weeks no phase covers make their own groups. */
export function timelineGroups(program: TrainingProgram): TimelineGroup[] {
  const groups: (TimelineGroup & { phase: TrainingPhase | undefined })[] = [];
  for (let week = 1; week <= program.weeks; week += 1) {
    const phase = phaseOfWeek(program, week);
    const last = groups.at(-1);
    if (last !== undefined && last.phase === phase) last.weeks.push(week);
    else groups.push({ phase, name: phase?.name ?? null, weeks: [week] });
  }
  return groups.map(({ name, weeks }) => ({ name, weeks }));
}

/** « Semaine 1 faite », « Semaines 1 et 2 faites », « Semaines 1 à 4 faites ». */
function doneWeeksLabel(count: number): string {
  if (count === 1) return 'Semaine 1 faite';
  return `Semaines 1 ${count === 2 ? 'et' : 'à'} ${String(count)} faites`;
}

/** « 7 semaines à venir », « 1 semaine à venir ». */
function weeksToComeLabel(count: number): string {
  return `${String(count)} ${count > 1 ? 'semaines' : 'semaine'} à venir`;
}

/**
 * The timeline, said in one piece to screen readers: « Semaines 1 à 4 faites, semaine 5 en cours,
 * 7 semaines à venir »; « 12 semaines à venir » before the start, « 12 semaines faites » after.
 */
export function timelineLabel(position: ProgramPosition): string {
  const { program, currentWeek } = position;
  const stage = programStage(program, position.today);
  if (stage === 'upcoming') return weeksToComeLabel(program.weeks);
  if (stage === 'finished') return `${String(program.weeks)} semaines faites`;
  const parts =
    currentWeek > 1
      ? [doneWeeksLabel(currentWeek - 1), `semaine ${String(currentWeek)} en cours`]
      : ['Semaine 1 en cours'];
  if (currentWeek < program.weeks) parts.push(weeksToComeLabel(program.weeks - currentWeek));
  return parts.join(', ');
}

/** A part of a line of the sheet: the strong ones are drawn in bold. */
export interface SheetTextPart {
  text: string;
  strong: boolean;
}

/** What follows the date of the review in the sheet. */
const PREPARED_FROM = ' Murphy les prépare d’après ce que tu auras fait d’ici là.';

/**
 * When the sessions of a week to come arrive, as the sheet of the week says it (spec, « La feuille
 * d’une semaine »): at the review of the week before, its day and its hour from the profile
 * (Sunday at 19 h without one). `null` for a week done or the current one: nothing to come.
 */
export function weekSheetComing(
  position: ProgramPosition,
  profile: Pick<TrainingProfile, 'reviewWeekday' | 'reviewTime'> | null,
  weekNumber: number,
): SheetTextPart[] | null {
  const { program, currentWeek, today, time } = position;
  if (programWeekState(position, weekNumber) !== 'upcoming') return null;
  const plain = (text: string): SheetTextPart => ({ text, strong: false });
  const strong = (text: string): SheetTextPart => ({ text, strong: true });
  if (weekNumber === 1) {
    return [plain('Les séances arrivent avec le programme : elles sont déjà prêtes.')];
  }
  const weekday = profile?.reviewWeekday ?? DEFAULT_TRAINING_REVIEW_WEEKDAY;
  const reviewTime = profile?.reviewTime ?? DEFAULT_TRAINING_REVIEW_TIME;
  const review = programReviewDay(program.startDay, weekNumber - 1, weekday);
  if (review === null) return [plain('Les séances se préparent avec Murphy.')];
  const when = `${shortDayLabel(review)} à ${formatClock(reviewTime)}`;
  const next = programStage(program, today) === 'running' && weekNumber === currentWeek + 1;
  if (!next) {
    return [
      plain('Les séances arrivent au '),
      strong(`bilan de la semaine ${String(weekNumber - 1)}`),
      plain(`, ${when}.${PREPARED_FROM}`),
    ];
  }
  if (review < today || (review === today && time >= reviewTime)) {
    return [plain('Les séances arrivent au bilan de cette semaine : il est prêt.')];
  }
  return [
    plain('Les séances arrivent '),
    strong(when),
    plain(`, au bilan de cette semaine.${PREPARED_FROM}`),
  ];
}

/** The dates at the top of the sheet, and the state of a week done or current. */
export function weekSheetDays(position: ProgramPosition, weekNumber: number): string {
  const span = weekSpanLabel(position.program, weekNumber);
  const state = programWeekState(position, weekNumber);
  if (state === 'done') return `${span} · semaine faite`;
  return state === 'current' ? `${span} · en cours` : span;
}
