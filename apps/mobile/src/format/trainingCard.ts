import type {
  Action,
  TrainingCard,
  TrainingChange,
  TrainingFeedback,
  TrainingLevel,
  TrainingPlannedSession,
  TrainingRunBlock,
  TrainingRunDone,
} from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';
import { frenchDateLong, frenchDateShort } from './calendarCard';

/*
 * What the cards of Murphy's training tools read in the conversation (maquette de l'étape
 * Entraînement, sections 4, 5, 7 et 8): the card the server built (`proposal.training`, #327),
 * drawn in French written by hand — the days `YYYY-MM-DD` read part by part, never through a time
 * zone, no `Intl` (Hermes does not carry it). Every text of the card is plain text: never a link,
 * never Markdown.
 */

/**
 * The card of the training an action carries, `null` for any other action — and for a program
 * card of a server before `addedPainZones`, which it always writes: such a card told what else
 * confirming writes (the program archived, the pains added, the profile replaced) in its detail
 * only, so it is drawn as a generic card, with that detail.
 */
export function trainingCard(action: Action): TrainingCard | null {
  const card = action.proposal.training;
  if (card === undefined) return null;
  return card.kind === 'program' && card.addedPainZones === undefined ? null : card;
}

/**
 * How a line of a card reads: `plain`; a thing the card adds, `added` (a phase's sentence, #471);
 * the tones of a change, `up` (green), `down` (yellow), `same` (neither more nor less: an exercise
 * swapped, a rest changed, a tip revised) and `kept` (a change `same` that keeps a session as it
 * is, « … : gardée »); a session `postponed` or `removed` (yellow), a session kept and `revised`; a
 * pain `high`, above 5 out of 10 (red). The color only adds to the words.
 */
export type TrainingLineTone =
  | 'plain'
  | 'added'
  | 'up'
  | 'down'
  | 'same'
  | 'kept'
  | 'postponed'
  | 'removed'
  | 'revised'
  | 'high';

export interface TrainingLine {
  tone: TrainingLineTone;
  text: string;
  /** What screen readers say of the line, read as a whole. */
  label: string;
  /** The value before, struck out above the text (a session moved, a field of a pain changed). */
  old?: string;
  /** A discreet sentence under the text: what a phase works on (#470). */
  sub?: string;
}

/** A session a card plans, as « Voir la semaine type » lists it. */
export interface TrainingPlanItem {
  when: string;
  title: string;
  label: string;
  /** Its exercises or its blocks, then why it is there. */
  details: string[];
}

/** What the body of a card of the training shows, under its heading. */
export interface TrainingBody {
  /** The bold line: the program, the sessions of the week, the session, the pain. */
  title: string;
  lines: TrainingLine[];
  /** Written out in yellow above the buttons: the profile replaced, the program archived. */
  warning: string | null;
  /** A discreet line under the others: the agenda that follows, the session that turns done. */
  note: string | null;
  /** The sessions the card plans, opened on demand; `null` when it plans none. */
  plan: { toggle: string; sessions: TrainingPlanItem[] } | null;
}

/** A pain goes red above this, out of 10 (the design's « feu rouge »). */
const PAIN_RED_ABOVE = 5;

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'] as const;

const LEVELS: Record<TrainingLevel, string> = {
  beginner: 'débutant',
  intermediate: 'intermédiaire',
  advanced: 'confirmé',
};

const FORMS: Record<TrainingFeedback['form'], string> = {
  tired: 'fatigué',
  normal: 'normale',
  fresh: 'en forme',
};

/** A number with the French decimal comma: « 12,5 ». */
const decimal = (value: number) => String(Number(value.toFixed(2))).replace('.', ',');

/** An hour `HH:MM` the French way: « 18 h 30 », « 7 h ». */
function clock(time: string): string {
  const [hours = '0', minutes = '00'] = time.split(':');
  const hour = `${String(Number(hours))} h`;
  return minutes === '00' ? hour : `${hour} ${minutes}`;
}

/** A day and its hour for the eye: « jeu. 17 déc., 18 h 30 ». */
function whenShort(day: string, time: string | null): string {
  return time === null ? frenchDateShort(day) : `${frenchDateShort(day)}, ${clock(time)}`;
}

/** A day and its hour for screen readers: « jeudi 17 décembre, 18 h 30 ». */
function whenLong(day: string, time: string | null): string {
  return time === null ? frenchDateLong(day) : `${frenchDateLong(day)}, ${clock(time)}`;
}

/** A length of time planned: « 45 min », « 1 h », « 2 h 20 ». */
function minutesText(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} min`;
  const rest = minutes % 60;
  const hours = `${String(Math.floor(minutes / 60))} h`;
  return rest === 0 ? hours : `${hours} ${String(rest).padStart(2, '0')}`;
}

/** A length of time in seconds: « 45 s », « 1 min », « 1 min 30 », « 1 h 05 ». */
function secondsText(seconds: number): string {
  if (seconds < 60) return `${String(seconds)} s`;
  if (seconds >= 3600) return minutesText(Math.round(seconds / 60));
  const rest = seconds % 60;
  const minutes = `${String(Math.floor(seconds / 60))} min`;
  return rest === 0 ? minutes : `${minutes} ${String(rest).padStart(2, '0')}`;
}

/** A distance: « 400 m », « 5,5 km ». */
const distanceText = (meters: number) =>
  meters < 1000 ? `${String(meters)} m` : `${decimal(meters / 1000)} km`;

/** A load: « 16 kg », « 12,5 kg ». */
const kgText = (load: number) => `${decimal(load)} kg`;

/** A pace in seconds per kilometre: « 6:50 ». */
const paceText = (seconds: number) =>
  `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;

/** A word counted: « 1 séance », « 2 séances ». */
const counted = (count: number, word: string) => `${String(count)} ${word}${count > 1 ? 's' : ''}`;

/** The days of a week, for the eye: « du 21 au 27 déc. », « du 28 déc. au 3 janv. », « le dim. 27 déc. ». */
function spanShort(first: string, last: string): string {
  if (first === last) return `le ${frenchDateShort(first)}`;
  const end = frenchDateShort(last).split(' ').slice(1).join(' ');
  const start = frenchDateShort(first).split(' ').slice(1);
  const sameMonth = first.slice(0, 7) === last.slice(0, 7);
  return `du ${sameMonth ? (start[0] ?? '') : start.join(' ')} au ${end}`;
}

/** The days of a week, for screen readers: « du lundi 21 décembre au dimanche 27 décembre ». */
const spanLong = (first: string, last: string) =>
  first === last
    ? `le ${frenchDateLong(first)}`
    : `du ${frenchDateLong(first)} au ${frenchDateLong(last)}`;

/** The weeks of a phase: « semaine 1 », « semaines 1 à 3 ». */
const phaseWeeks = (phase: { startWeek: number; endWeek: number }) =>
  phase.startWeek === phase.endWeek
    ? `semaine ${String(phase.startWeek)}`
    : `semaines ${String(phase.startWeek)} à ${String(phase.endWeek)}`;

/**
 * What a set does, never read as a range: « 10 répétitions », « 0 répétition », « 45 s », then
 * its load, « à 16 kg ».
 */
function setMeasure(set: {
  reps: number | null;
  durationSeconds: number | null;
  loadKg: number | null;
}): string {
  const measure =
    set.reps === null ? secondsText(set.durationSeconds ?? 0) : counted(set.reps, 'répétition');
  return set.loadKg === null ? measure : `${measure} à ${kgText(set.loadKg)}`;
}

/**
 * An exercise planned: « Squat avec haltères : 3 séries de 10 répétitions à 16 kg, repos 1 min 30 »,
 * then its tip for a pain, « Conseil si douleur : … ».
 */
function plannedExercise(exercise: TrainingPlannedSession['exercises'][number]): string[] {
  const rest = exercise.restSeconds === 0 ? '' : `, repos ${secondsText(exercise.restSeconds)}`;
  return [
    `${exercise.name} : ${counted(exercise.sets, 'série')} de ${setMeasure(exercise)}${rest}`,
    ...(exercise.painTip === null ? [] : [`Conseil si douleur : ${exercise.painTip}`]),
  ];
}

/** A block of a run: « Côtes : 6 fois 400 m, de 5:00 à 5:20 /km · Dur mais tenable ». */
function runBlock(block: TrainingRunBlock): string {
  const measure =
    block.durationSeconds === null
      ? distanceText(block.distanceMeters ?? 0)
      : secondsText(block.durationSeconds);
  const amount =
    block.repetitions === null ? measure : `${String(block.repetitions)} fois ${measure}`;
  const pace =
    block.paceMinSecondsPerKm === block.paceMaxSecondsPerKm
      ? `à ${paceText(block.paceMinSecondsPerKm)} /km`
      : `de ${paceText(block.paceMinSecondsPerKm)} à ${paceText(block.paceMaxSecondsPerKm)} /km`;
  return `${block.label} : ${amount}, ${pace} · ${block.expectedFeeling}`;
}

/** A session a card plans, as « Voir la semaine type » lists it. */
function planItem(session: TrainingPlannedSession): TrainingPlanItem {
  const length = minutesText(session.plannedMinutes);
  return {
    when: whenShort(session.day, session.time),
    title: `${session.title} · ${length}`,
    label: `${whenLong(session.day, session.time)} : ${session.title}, ${length}`,
    details: [
      ...session.exercises.flatMap(plannedExercise),
      ...session.runBlocks.map(runBlock),
      ...(session.why === null ? [] : [`Pourquoi : ${session.why}`]),
    ],
  };
}

/** The sessions of a card, and their total length: « 2 séances · 2 h 20 ». */
function sessionsSummary(sessions: readonly TrainingPlannedSession[]): string {
  const minutes = sessions.reduce((sum, session) => sum + session.plannedMinutes, 0);
  return `${counted(sessions.length, 'séance')} · ${minutesText(minutes)}`;
}

/** A line read as it is written. */
const plain = (text: string): TrainingLine => ({ tone: 'plain', text, label: text });

/** What screen readers hear before a change, by its tone: neutral when neither more nor less. */
const TONE_WORDS = {
  up: 'En hausse',
  down: 'En baisse',
  same: 'Changement',
  kept: 'Sans changement',
} as const;

/** A change that keeps a session as it is: « Salle mercredi : gardée ». */
const KEPT = /\bgardée?s?\.?$/u;

/** The line the server writes past the cap of the changes: « Et 3 autres changements ». */
const MORE_CHANGES = /^Et \d+ autres changements$/u;

/** A change of a card, by its tone; the line past the cap read as it is. */
function changeOf(change: TrainingChange): TrainingLine {
  if (MORE_CHANGES.test(change.text)) return plain(change.text);
  const tone = change.tone === 'same' && KEPT.test(change.text) ? 'kept' : change.tone;
  return { tone, text: change.text, label: `${TONE_WORDS[tone]} : ${change.text}` };
}

/** A pain out of 10: red above 5, said in words too. */
function painLine(text: string, value: number): TrainingLine {
  const spoken = `${text} : ${String(value)} sur 10`;
  return value > PAIN_RED_ABOVE
    ? {
        tone: 'high',
        text: `${text} : ${String(value)}/10`,
        label: `${spoken}, au-dessus de ${String(PAIN_RED_ABOVE)} sur 10`,
      }
    : { tone: 'plain', text: `${text} : ${String(value)}/10`, label: spoken };
}

/** A line « before → after »: the old value struck out above the new one. */
function changeLine(
  old: { text: string; spoken: string },
  now: { text: string; spoken: string },
  tone: TrainingLineTone = 'plain',
): TrainingLine {
  return {
    tone,
    old: old.text,
    text: now.text,
    label: `Avant : ${old.spoken}. Après : ${now.spoken}`,
  };
}

/** The note of a session whose event in the agenda follows the change. */
const calendarNote = (follows: boolean) => (follows ? 'L’événement de l’agenda suit.' : null);

const NO_PLAN = { warning: null, note: null, plan: null } as const;

/** The sentences of a warning, one after the other; `null` when there is none. */
function warningOf(sentences: readonly (string | null)[]): string | null {
  const said = sentences.filter((sentence) => sentence !== null);
  return said.length === 0 ? null : said.join(' ');
}

type ProgramPhase = Extract<TrainingCard, { kind: 'program' }>['phases'][number];

/**
 * The phases of « Créer le programme »: each on its line, what it works on under it (#470); on one
 * line as before for a card whose phases none describes — a card before #470.
 */
function phaseLines(phases: readonly ProgramPhase[]): TrainingLine[] {
  if (phases.every((phase) => phase.focus === null)) {
    const all = phases.map((phase) => `${phase.name} (${phaseWeeks(phase)})`).join(', ');
    return [plain(`${counted(phases.length, 'phase')} : ${all}`)];
  }
  return phases.map((phase) => {
    const text = `Phase « ${phase.name} » · ${phaseWeeks(phase)}`;
    const spoken = `Phase « ${phase.name} », ${phaseWeeks(phase)}`;
    return phase.focus === null
      ? { tone: 'plain', text, label: spoken }
      : { tone: 'plain', text, sub: phase.focus, label: `${spoken} : ${phase.focus}` };
  });
}

/** The body of « Créer le programme ». */
function programBody(card: Extract<TrainingCard, { kind: 'program' }>): TrainingBody {
  const { profile } = card;
  const { availability } = profile;
  const added = card.addedPainZones ?? [];
  const excluded = availability.excludedWeekdays.map((weekday) => WEEKDAYS[weekday] ?? '');
  const before = [
    `Objectif : ${card.goal}`,
    `${counted(card.weeks, 'semaine')} à partir du ${frenchDateShort(card.startDay)}`,
  ];
  const after = [
    `Semaine 1 : ${sessionsSummary(card.sessions)}`,
    ...(card.painZones.length === 0 ? [] : [`Renfo ciblé : ${card.painZones.join(', ')}`]),
    ...(added.length === 0 ? [] : [`Douleurs suivies ajoutées : ${added.join(', ')}`]),
    `Bilan chaque ${WEEKDAYS[profile.reviewWeekday] ?? 'dimanche'} à ${clock(profile.reviewTime)}`,
    ...(profile.goal === card.goal ? [] : [`Objectif du profil : ${profile.goal}`]),
    ...(profile.goalDay === null
      ? []
      : [`Date visée : ${frenchDateLong(profile.goalDay)} ${profile.goalDay.slice(0, 4)}`]),
    `Niveau ${LEVELS[profile.level]} · ${counted(availability.sessionsPerWeek, 'séance')} par semaine · ${minutesText(availability.maxWeekdayMinutes)} au plus en semaine, ${minutesText(availability.maxWeekendMinutes)} le week-end`,
    `Matériel : ${profile.equipment.length === 0 ? 'aucun' : profile.equipment.join(', ')}`,
    ...(excluded.length === 0 ? [] : [`Jours exclus : ${excluded.join(', ')}`]),
  ];
  return {
    title: card.title,
    lines: [...before.map(plain), ...phaseLines(card.phases), ...after.map(plain)],
    warning: warningOf([
      card.profileReplaced === true ? 'Ton profil sera remplacé.' : null,
      card.archivedTitle === undefined ? null : `« ${card.archivedTitle} » sera archivé.`,
    ]),
    note: null,
    plan: { toggle: 'Voir la semaine type', sessions: card.sessions.map(planItem) },
  };
}

type PhasesCard = Extract<TrainingCard, { kind: 'phases' }>;

/** What « Compléter le programme » writes, and nothing else (#471). */
const ONLY_SENTENCES =
  'Seules ces phrases s’ajoutent : les noms, les semaines et les séances ne changent pas.';

/** The body of « Compléter le programme »: each phase, its weeks, what it will work on. */
function phasesBody(card: PhasesCard): TrainingBody {
  return {
    title: card.title,
    lines: card.phases.map((phase) => ({
      tone: 'added',
      text: `${phase.name} · ${phaseWeeks(phase)}`,
      sub: phase.focus,
      label: `${phase.name}, ${phaseWeeks(phase)} : ${phase.focus}`,
    })),
    warning: null,
    note: ONLY_SENTENCES,
    plan: null,
  };
}

/** The phases a card describes: « 3 phases décrites ». */
const described = (card: PhasesCard) => {
  const count = card.phases.length;
  return `${counted(count, 'phase')} décrite${count > 1 ? 's' : ''}`;
};

/** A session of the week the card postpones or removes: « Renfo maison (mar. 22 déc.) ». */
type CardSession = Extract<TrainingCard, { kind: 'week' }>['postponed'][number];

/** The body of « Semaine N »: every list the server wrote, in the order of the mockup. */
function weekBody(card: Extract<TrainingCard, { kind: 'week' }>): TrainingBody {
  const next = `reportée en semaine ${String(card.weekNumber + 1)}`;
  const fate = (session: CardSession, tone: 'postponed' | 'removed', what: string) => ({
    tone,
    text: `${session.title} (${whenShort(session.day, session.time)}) : ${what}`,
    label: `${session.title}, ${whenLong(session.day, session.time)} : ${what}`,
  });
  return {
    title: card.sessions.length === 0 ? 'Aucune séance prévue' : sessionsSummary(card.sessions),
    lines: [
      ...card.changes.map(changeOf),
      ...card.postponed.map((session) => fate(session, 'postponed', next)),
      ...card.removed.map((session) => fate(session, 'removed', 'retirée')),
      ...card.revised.map((text) => ({
        tone: 'revised' as const,
        text,
        label: `Modifié : ${text}`,
      })),
    ],
    warning: null,
    note: null,
    plan:
      card.sessions.length === 0
        ? null
        : { toggle: 'Voir le détail', sessions: card.sessions.map(planItem) },
  };
}

/** A run noted: « Sortie : 6,5 km en 45 min · D+ 80 m · 6 fractions tenues ». */
function runDone(run: TrainingRunDone): string {
  const distance = run.distanceMeters === null ? '' : `${distanceText(run.distanceMeters)} en `;
  return [
    `Sortie : ${distance}${secondsText(run.durationSeconds)}`,
    ...(run.elevationGainMeters === null ? [] : [`D+ ${String(run.elevationGainMeters)} m`]),
    ...(run.intervalsDone === null
      ? []
      : [`${counted(run.intervalsDone, 'fraction')} tenue${run.intervalsDone > 1 ? 's' : ''}`]),
    ...(run.note === null ? [] : [run.note]),
  ].join(' · ');
}

/** The body of « Enregistrer la séance ». */
function logBody(card: Extract<TrainingCard, { kind: 'session_log' }>): TrainingBody {
  const { session, feedback } = card;
  return {
    title: `${session.title} · ${whenShort(session.day, session.time)}`,
    lines: [
      ...card.exercises.map((exercise) =>
        plain(`${exercise.name} : ${exercise.sets.map(setMeasure).join(', ')}`),
      ),
      ...(card.run === null ? [] : [plain(runDone(card.run))]),
      ...(feedback === null
        ? []
        : [
            {
              tone: 'plain' as const,
              text: `Difficulté ${String(feedback.difficulty)}/10 · forme ${FORMS[feedback.form]}`,
              label: `Difficulté ${String(feedback.difficulty)} sur 10, forme ${FORMS[feedback.form]}`,
            },
          ]),
      ...card.pains.map((pain) => painLine(`${pain.zone} pendant la séance`, pain.value)),
      ...(card.note === null ? [] : [plain(`Note : ${card.note}`)]),
    ],
    warning: null,
    note: 'La séance passera en « faite ».',
    plan: null,
  };
}

type PainCard = Extract<TrainingCard, { kind: 'pain' }>;

/** The fields of a pain, in their order, and how the card names them. */
const PAIN_FIELDS = [
  ['zone', 'Zone'],
  ['description', 'Description'],
  ['since', 'Depuis'],
  ['trigger', 'Ce qui la réveille'],
] as const satisfies readonly (readonly [keyof PainCard['pain'], string])[];

/** The body of « Suivre une douleur ». */
function painBody(card: PainCard): TrainingBody {
  const { pain } = card;
  const reading = card.check === undefined ? [] : [painLine('Relevé du jour', card.check)];
  const shown = (value: string | null | undefined) => value ?? 'non précisé';
  const lines = ((): TrainingLine[] => {
    switch (card.operation) {
      case 'create':
        return [
          plain('Nouvelle douleur suivie'),
          ...PAIN_FIELDS.flatMap(([field, name]) => {
            const value = pain[field];
            return field === 'zone' || value === null ? [] : [plain(`${name} : ${value}`)];
          }),
          ...reading,
        ];
      case 'update': {
        const before = card.before ?? {};
        return [
          ...PAIN_FIELDS.flatMap(([field, name]) =>
            field in before
              ? [
                  {
                    tone: 'plain' as const,
                    old: `${name} : ${shown(before[field])}`,
                    text: `${name} : ${shown(pain[field])}`,
                    label: `${name}, avant : ${shown(before[field])}. Après : ${shown(pain[field])}`,
                  },
                ]
              : [],
          ),
          ...reading,
        ];
      }
      case 'resolve':
        return [plain('Douleur close : elle ne sera plus demandée après les séances.')];
      case 'check':
        return reading;
    }
  })();
  return { title: pain.zone, lines, ...NO_PLAN };
}

/** What the body of a card of the training shows, by its kind. */
export function trainingBody(card: TrainingCard): TrainingBody {
  switch (card.kind) {
    case 'program':
      return programBody(card);
    case 'phases':
      return phasesBody(card);
    case 'week':
      return weekBody(card);
    case 'session_adjust':
      return {
        title: `${card.session.title} · ${whenShort(card.session.day, card.session.time)}`,
        lines: card.changes.map(changeOf),
        ...NO_PLAN,
      };
    case 'session_move': {
      const { session, to } = card;
      return {
        title: session.title,
        lines: [
          changeLine(
            {
              text: whenShort(session.day, session.time),
              spoken: whenLong(session.day, session.time),
            },
            { text: whenShort(to.day, to.time), spoken: whenLong(to.day, to.time) },
          ),
        ],
        ...NO_PLAN,
        note: calendarNote(card.calendarFollows),
      };
    }
    case 'session_postpone': {
      const { session, to } = card;
      const week = `semaine ${String(to.weekNumber)}`;
      return {
        title: session.title,
        lines: [
          changeLine(
            {
              text: whenShort(session.day, session.time),
              spoken: whenLong(session.day, session.time),
            },
            {
              text: `${whenShort(to.day, session.time)} · ${week}`,
              spoken: `${whenLong(to.day, session.time)}, ${week}`,
            },
            'postponed',
          ),
        ],
        ...NO_PLAN,
        note: calendarNote(card.calendarFollows),
      };
    }
    case 'session_skip':
      return {
        title: `${card.session.title} · ${whenShort(card.session.day, card.session.time)}`,
        lines: [
          {
            tone: 'removed',
            text: 'Elle ne sera pas faite cette semaine.',
            label: 'Elle ne sera pas faite cette semaine.',
          },
        ],
        ...NO_PLAN,
        note: calendarNote(card.calendarFollows),
      };
    case 'session_log':
      return logBody(card);
    case 'pain':
      return painBody(card);
  }
}

/** What a card is about: the thing it acts on, short for the eye, long for screen readers. */
function subject(card: TrainingCard): { short: string; long: string } {
  switch (card.kind) {
    case 'program':
      return { short: card.title, long: card.title };
    case 'phases':
      return {
        short: `${card.title} · ${described(card)}`,
        long: `${card.title}, ${described(card)}`,
      };
    case 'week': {
      const week = `Semaine ${String(card.weekNumber)}`;
      return {
        short: `${week}, ${spanShort(card.startDay, card.endDay)}`,
        long: `${week}, ${spanLong(card.startDay, card.endDay)}`,
      };
    }
    case 'pain':
      return { short: card.pain.zone, long: card.pain.zone };
    case 'session_adjust':
    case 'session_move':
    case 'session_postpone':
    case 'session_skip':
    case 'session_log': {
      const { session } = card;
      return {
        short: `${session.title}, ${whenShort(session.day, session.time)}`,
        long: `${session.title}, ${whenLong(session.day, session.time)}`,
      };
    }
  }
}

/** The words of a card, by its kind: its heading, its button, its waiting and its end. */
interface Words {
  heading: string;
  confirmLabel: string;
  runningText: string;
  doneLead: string;
  cancelledText: string;
  /** What the card acts on, for its failures: `changed`, `gone`. */
  about: 'program' | 'week' | 'session' | 'pain';
}

const SESSION_CANCELLED = 'Tu as annulé. La séance n’a pas changé.';
const SESSION_RUNNING = 'Modification de la séance…';

function wordsOf(card: TrainingCard): Words {
  switch (card.kind) {
    case 'program':
      return {
        heading: 'Créer le programme',
        confirmLabel: 'Créer le programme',
        runningText: 'Création du programme…',
        doneLead: 'Programme créé',
        cancelledText: 'Tu as annulé. Aucun programme n’a été créé.',
        about: 'program',
      };
    case 'phases':
      return {
        heading: 'Compléter le programme',
        confirmLabel: 'Valider',
        runningText: 'Enregistrement des phrases…',
        doneLead: 'Programme complété',
        cancelledText: 'Tu as annulé. Les phases restent comme elles étaient.',
        about: 'program',
      };
    case 'week': {
      const week = `Semaine ${String(card.weekNumber)}`;
      return {
        heading: `${week} · ${spanShort(card.startDay, card.endDay)}`,
        confirmLabel: 'Valider la semaine',
        runningText: 'Validation de la semaine…',
        doneLead: `${week} validée`,
        cancelledText: 'Tu as annulé. La semaine reste comme elle était.',
        about: 'week',
      };
    }
    case 'session_adjust':
      return {
        heading: 'Ajuster une séance',
        confirmLabel: 'Valider',
        runningText: SESSION_RUNNING,
        doneLead: 'Séance ajustée',
        cancelledText: SESSION_CANCELLED,
        about: 'session',
      };
    case 'session_move':
      return {
        heading: 'Déplacer une séance',
        confirmLabel: 'Déplacer',
        runningText: SESSION_RUNNING,
        doneLead: 'Séance déplacée',
        cancelledText: SESSION_CANCELLED,
        about: 'session',
      };
    case 'session_postpone':
      return {
        heading: 'Reporter une séance',
        confirmLabel: 'Reporter',
        runningText: SESSION_RUNNING,
        doneLead: 'Séance reportée',
        cancelledText: SESSION_CANCELLED,
        about: 'session',
      };
    case 'session_skip':
      return {
        heading: 'Sauter une séance',
        confirmLabel: 'Sauter',
        runningText: SESSION_RUNNING,
        doneLead: 'Séance sautée',
        cancelledText: SESSION_CANCELLED,
        about: 'session',
      };
    case 'session_log':
      return {
        heading: 'Enregistrer la séance',
        confirmLabel: 'Enregistrer',
        runningText: 'Enregistrement de la séance…',
        doneLead: 'Séance enregistrée',
        cancelledText: 'Tu as annulé. Rien n’a été enregistré.',
        about: 'session',
      };
    case 'pain':
      return {
        heading: 'Suivre une douleur',
        ...PAIN_WORDS[card.operation],
        runningText: 'Enregistrement…',
        cancelledText: 'Tu as annulé. Rien n’a changé.',
        about: 'pain',
      };
  }
}

const PAIN_WORDS = {
  create: { confirmLabel: 'Suivre', doneLead: 'Douleur suivie' },
  update: { confirmLabel: 'Enregistrer', doneLead: 'Douleur modifiée' },
  resolve: { confirmLabel: 'Clore', doneLead: 'Douleur close' },
  check: { confirmLabel: 'Noter', doneLead: 'Relevé noté' },
} as const;

/** What the card says when what it showed changed since, or is gone, by what it acts on. */
const FAILURES = {
  program: {
    changed: 'Ton entraînement a changé depuis la proposition.',
    gone: 'Ce programme n’est plus là.',
  },
  week: {
    changed: 'La semaine a changé depuis la proposition.',
    gone: 'Ce programme n’est plus là.',
  },
  session: {
    changed: 'La séance a changé depuis la proposition.',
    gone: 'Cette séance n’est plus là.',
  },
  pain: {
    changed: 'La douleur a changé depuis la proposition.',
    gone: 'Cette douleur n’est plus là.',
  },
} as const;

const GENERIC_FAILURE = {
  text: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
  announcement: 'Le résultat n’est pas confirmé, réessaie.',
} as const;

/** The note of a card reviewed (« Revoir »): it waits again, on the training as it stands. */
const REVIEW_NOTE = 'Revue avec la version actuelle de ton entraînement.';

/** Said aloud: the final period left out. */
const spokenOf = (text: string) => text.replace(/\.$/u, '');

/**
 * The content of a card of the training, chosen by its kind and its state: the same states as any
 * card, the words of the mockup, and a folded line once decided — a `gone` failure folds too, in
 * grey: what it acted on is no longer there.
 */
export function trainingContent(action: Action, card: TrainingCard): ActionContent {
  const words = wordsOf(card);
  const about = subject(card);
  const body = trainingBody(card);
  const failures = FAILURES[words.about];
  const failure =
    action.failure === 'changed' || action.failure === 'gone'
      ? { text: failures[action.failure], announcement: spokenOf(failures[action.failure]) }
      : GENERIC_FAILURE;
  const gone = action.state === 'failed' && action.failure === 'gone';
  const doneLead = action.result?.label ?? words.doneLead;
  const lineOf = (mark: FoldedLine['mark'], lead: string): FoldedLine => ({
    mark,
    lead,
    label: `${lead} : ${about.long}. Ouvrir le détail`,
  });
  const line =
    action.state === 'done'
      ? lineOf('done', doneLead)
      : action.state === 'cancelled'
        ? lineOf('cancelled', 'Annulé')
        : gone
          ? lineOf('cancelled', failure.announcement)
          : null;
  const announcement =
    action.state === 'done'
      ? doneLead
      : action.state === 'cancelled'
        ? 'Annulé'
        : action.state === 'failed'
          ? failure.announcement
          : null;
  return {
    heading: words.heading,
    headerLabel:
      card.kind === 'week' ? `${about.long} : ${body.title}` : `${words.heading} : ${about.long}`,
    labels: [],
    notice: null,
    confirmLabel: words.confirmLabel,
    runningText: words.runningText,
    failedText: failure.text,
    failedAnnouncement: failure.announcement,
    linkLabel: '',
    cancelledText: words.cancelledText,
    line,
    lineTitle: about.short,
    announcement,
    editable: false,
    lineStruck: gone || action.state === 'cancelled',
    lineGrey: gone,
    reviewNote: REVIEW_NOTE,
  };
}
