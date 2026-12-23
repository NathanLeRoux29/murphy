import type { Action, TrainingCard, TrainingPlannedSession } from '@murphy/shared';

import { ACTION_ID } from './fakeServer';

/*
 * The cards of Murphy's training tools, as the server builds them (#327): made-up sessions, pains
 * and programs, never the owner's. `trainingAction` wraps a card in an action waiting for the
 * owner; `more` changes its state, result, failure…
 */

const SESSION_ID = '00000000-0000-4000-8000-0000000000a1';
const OTHER_SESSION_ID = '00000000-0000-4000-8000-0000000000a2';
export const PAIN_ID = '00000000-0000-4000-8000-0000000000b1';

/** The tool of each kind of card, as the server names them. */
const TOOLS: Record<TrainingCard['kind'], string> = {
  program: 'training_program_propose',
  phases: 'training_phases_describe',
  week: 'training_week_propose',
  session_adjust: 'training_session_change',
  session_move: 'training_session_change',
  session_postpone: 'training_session_change',
  session_skip: 'training_session_change',
  session_log: 'training_log',
  pain: 'training_pain_update',
};

/** The server's title of each kind of card. */
const TITLES: Record<TrainingCard['kind'], string> = {
  program: 'Créer le programme',
  phases: 'Compléter le programme',
  week: 'Semaine 4',
  session_adjust: 'Ajuster une séance',
  session_move: 'Déplacer une séance',
  session_postpone: 'Déplacer une séance',
  session_skip: 'Déplacer une séance',
  session_log: 'Enregistrer la séance',
  pain: 'Suivre une douleur',
};

/** An action of the training waiting for the owner, its card `card`. */
export function trainingAction(card: TrainingCard, more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: TOOLS[card.kind],
    state: 'pending',
    proposal: {
      title: card.kind === 'week' ? `Semaine ${String(card.weekNumber)}` : TITLES[card.kind],
      detail: 'Le détail écrit par le serveur.',
      training: card,
    },
    args: {},
    ...more,
  };
}

/** A gym session planned on Wednesday 23 December 2026 at 18:30, the squat in it. */
export function gymSession(
  overrides: Partial<TrainingPlannedSession> = {},
): TrainingPlannedSession {
  return {
    type: 'gym',
    title: 'Salle · bas du corps',
    day: '2026-12-23',
    time: '18:30',
    plannedMinutes: 60,
    why: 'Le renfo du genou.',
    exercises: [
      {
        exerciseId: '00000000-0000-4000-8000-00000000cafe',
        name: 'Squat avec haltères',
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg: 16,
        restSeconds: 90,
        painTip: null,
      },
      {
        exerciseId: null,
        name: 'Chaise contre le mur',
        sets: 3,
        reps: null,
        durationSeconds: 45,
        loadKg: null,
        restSeconds: 60,
        painTip: 'Arrête si le genou dépasse 5 sur 10.',
      },
    ],
    runBlocks: [],
    ...overrides,
  };
}

/** A long run on Saturday 26 December 2026, without hour, of two blocks. */
export function runSession(
  overrides: Partial<TrainingPlannedSession> = {},
): TrainingPlannedSession {
  return {
    type: 'trail',
    title: 'Sortie longue',
    day: '2026-12-26',
    time: null,
    plannedMinutes: 80,
    why: null,
    exercises: [],
    runBlocks: [
      {
        label: 'Échauffement',
        durationSeconds: 900,
        distanceMeters: null,
        repetitions: null,
        paceMinSecondsPerKm: 410,
        paceMaxSecondsPerKm: 435,
        expectedFeeling: 'Tu peux parler',
      },
      {
        label: 'Côtes',
        durationSeconds: null,
        distanceMeters: 400,
        repetitions: 6,
        paceMinSecondsPerKm: 300,
        paceMaxSecondsPerKm: 320,
        expectedFeeling: 'Dur mais tenable',
      },
    ],
    ...overrides,
  };
}

/**
 * « Créer le programme »: twelve weeks from Monday 21 December 2026, an old program archived, the
 * profile there replaced.
 */
export function programCard(
  overrides: Partial<Extract<TrainingCard, { kind: 'program' }>> = {},
): TrainingCard {
  return {
    kind: 'program',
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-21',
    weeks: 12,
    phases: [
      {
        name: 'Reprise',
        startWeek: 1,
        endWeek: 3,
        focus: 'Courir sans douleur, 3 fois par semaine.',
      },
      {
        name: 'Développement',
        startWeek: 4,
        endWeek: 10,
        focus: 'On monte le volume de course d’environ 10 % par semaine.',
      },
      {
        name: 'Affûtage',
        startWeek: 11,
        endWeek: 12,
        focus: 'On baisse le volume avant le trail.',
      },
    ],
    profile: {
      goal: 'Remise en forme, puis un trail de 25 km',
      goalDay: '2027-06-12',
      level: 'beginner',
      equipment: ['salle', 'haltères 4–12 kg'],
      availability: {
        sessionsPerWeek: 4,
        maxWeekdayMinutes: 60,
        maxWeekendMinutes: 120,
        excludedWeekdays: [3, 5],
      },
      reviewWeekday: 0,
      reviewTime: '19:00',
    },
    sessions: [gymSession(), runSession()],
    painZones: ['Genou droit', 'Bas du dos'],
    archivedTitle: 'Remise en forme',
    addedPainZones: ['Bas du dos'],
    profileReplaced: true,
    ...overrides,
  };
}

/** « Compléter le programme » (#471): the three phases of a program created before their sentences. */
export function phasesCard(
  overrides: Partial<Extract<TrainingCard, { kind: 'phases' }>> = {},
): TrainingCard {
  return {
    kind: 'phases',
    title: 'Reprise course et renfo',
    phases: [
      {
        name: 'Reprise',
        startWeek: 1,
        endWeek: 4,
        focus: 'On réhabitue le corps : course facile avec un peu de marche.',
      },
      {
        name: 'Développement',
        startWeek: 5,
        endWeek: 10,
        focus: 'On monte le volume de course d’environ 10 % par semaine.',
      },
      {
        name: 'Affûtage',
        startWeek: 11,
        endWeek: 12,
        focus: 'On baisse le volume pour arriver frais au 10 km.',
      },
    ],
    ...overrides,
  };
}

/** « Semaine 4 »: from Monday 21 to Sunday 27 December 2026, every list the server fills. */
export function weekCard(
  overrides: Partial<Extract<TrainingCard, { kind: 'week' }>> = {},
): TrainingCard {
  return {
    kind: 'week',
    weekNumber: 4,
    startDay: '2026-12-21',
    endDay: '2026-12-27',
    sessions: [gymSession(), runSession()],
    changes: [
      { tone: 'up', text: 'Sortie longue : 1 h 10 → 1 h 20' },
      { tone: 'down', text: 'Moins de fractionné' },
      { tone: 'same', text: 'Salle mercredi : gardée' },
    ],
    postponed: [
      {
        id: SESSION_ID,
        weekNumber: 4,
        type: 'run',
        title: 'Fractionné court',
        day: '2026-12-24',
        time: '18:30',
      },
    ],
    removed: [
      {
        id: OTHER_SESSION_ID,
        weekNumber: 4,
        type: 'home',
        title: 'Renfo maison',
        day: '2026-12-22',
        time: null,
      },
    ],
    revised: ['Squat avec haltères : 3 × 10 à 16 kg → 4 × 8 à 18 kg'],
    ...overrides,
  };
}

/** The session a card of a change points at: a short interval run on Friday 18 December. */
export const CARD_SESSION = {
  id: SESSION_ID,
  weekNumber: 3,
  type: 'run' as const,
  title: 'Fractionné court',
  day: '2026-12-18',
  time: '18:30',
};
