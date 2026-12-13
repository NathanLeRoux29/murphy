import {
  exercisePlan,
  formatCountdown,
  formatRest,
  moveButtonLabel,
  moveTargets,
  parseLoad,
  parseSetCount,
  sessionHeading,
  todaysSession,
} from '../../src/format/trainingSession';
import { activeProgram, fridayIntervals, program, wednesdayGym } from '../trainingFixtures';
import { weekDays } from '../../src/format/training';

const [squat, wallSit] = wednesdayGym.exercises;

describe('sessionHeading', () => {
  it('dit le jour, l’heure, le nombre d’exercices et la durée', () => {
    expect(sessionHeading(wednesdayGym)).toBe('Mer. 30 déc. · 18 h 30 · 2 exercices · 50 min');
  });

  it('sans heure ni exercice, le jour et la durée seulement', () => {
    expect(sessionHeading(fridayIntervals)).toBe('Ven. 1er janv. · 45 min');
  });

  it('accorde un seul exercice', () => {
    expect(sessionHeading({ ...wednesdayGym, exercises: wednesdayGym.exercises.slice(0, 1) })).toBe(
      'Mer. 30 déc. · 18 h 30 · 1 exercice · 50 min',
    );
  });
});

describe('exercisePlan', () => {
  it('dit les séries, les répétitions ou la durée, et le repos', () => {
    expect(squat && exercisePlan(squat)).toBe('3 × 10 · repos 1 min 30');
    expect(wallSit && exercisePlan(wallSit)).toBe('4 × 30 s · repos 1 min');
  });

  it('sans repos, ne le dit pas', () => {
    expect(squat && exercisePlan({ ...squat, restSeconds: 0 })).toBe('3 × 10');
  });
});

describe('formatRest et formatCountdown', () => {
  it('dit un repos prévu en minutes et secondes', () => {
    expect(formatRest(90)).toBe('1 min 30');
    expect(formatRest(60)).toBe('1 min');
    expect(formatRest(45)).toBe('45 s');
    expect(formatRest(125)).toBe('2 min 05');
  });

  it('dit le temps qui reste comme un chronomètre', () => {
    expect(formatCountdown(72)).toBe('1:12');
    expect(formatCountdown(5)).toBe('0:05');
    expect(formatCountdown(0)).toBe('0:00');
  });
});

describe('todaysSession', () => {
  it('rend la séance prévue du jour, la plus tôt d’abord, les sans-heure en dernier', () => {
    const early = { ...fridayIntervals, id: 'x', day: '2026-12-30', time: '07:00' };
    const later = { ...fridayIntervals, id: 'y', day: '2026-12-30', time: null };
    expect(todaysSession([later, wednesdayGym, early], '2026-12-30')).toBe(early);
    expect(todaysSession(activeProgram.sessions, '2026-12-30')).toBe(wednesdayGym);
  });

  it('ignore une séance faite ou sautée, et rend null sans séance prévue', () => {
    expect(todaysSession([{ ...wednesdayGym, status: 'done' }], '2026-12-30')).toBeNull();
    expect(todaysSession([{ ...wednesdayGym, status: 'skipped' }], '2026-12-30')).toBeNull();
    expect(todaysSession(activeProgram.sessions, '2026-12-31')).toBeNull();
  });
});

describe('moveTargets', () => {
  it('grise les jours passés et ceux qui ont déjà une séance ; le jour actuel est à part', () => {
    const days = weekDays(program, 3);
    expect(moveTargets(days, activeProgram.sessions, wednesdayGym, '2026-12-30')).toEqual([
      { day: '2026-12-28', state: 'past' },
      { day: '2026-12-29', state: 'past' },
      { day: '2026-12-30', state: 'current' },
      { day: '2026-12-31', state: 'free' },
      { day: '2027-01-01', state: 'busy' },
      // Samedi : la sortie longue est sautée, le jour est libre.
      { day: '2027-01-02', state: 'free' },
      { day: '2027-01-03', state: 'free' },
    ]);
  });
});

describe('moveButtonLabel', () => {
  it('dit le jour choisi, et l’heure quand il y en a une', () => {
    expect(moveButtonLabel('2026-12-31', '18:30')).toBe('Déplacer à jeudi 31 décembre, 18 h 30');
    expect(moveButtonLabel('2027-01-01', null)).toBe('Déplacer à vendredi 1er janvier');
  });
});

describe('parseSetCount et parseLoad', () => {
  it('lit des répétitions entières, zéro compris, jusqu’à 200', () => {
    expect(parseSetCount('8', 'reps')).toBe(8);
    expect(parseSetCount(' 0 ', 'reps')).toBe(0);
    expect(parseSetCount('201', 'reps')).toBeUndefined();
    expect(parseSetCount('8,5', 'reps')).toBeUndefined();
    expect(parseSetCount('', 'reps')).toBeUndefined();
  });

  it('lit une durée en secondes, d’une seconde à une heure', () => {
    expect(parseSetCount('45', 'duration')).toBe(45);
    expect(parseSetCount('0', 'duration')).toBeUndefined();
    expect(parseSetCount('3601', 'duration')).toBeUndefined();
  });

  it('lit une charge avec une virgule ou un point ; vide, il n’y en a pas', () => {
    expect(parseLoad('12,5')).toBe(12.5);
    expect(parseLoad('16')).toBe(16);
    expect(parseLoad(' 7.25 ')).toBe(7.25);
    expect(parseLoad('')).toBeNull();
    expect(parseLoad('501')).toBeUndefined();
    expect(parseLoad('12,01')).toBeUndefined();
    expect(parseLoad('douze')).toBeUndefined();
  });
});
