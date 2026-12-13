import {
  availabilityLabel,
  dayParts,
  equipmentLabel,
  formatClock,
  formatDistance,
  formatKg,
  formatMinutes,
  formatPace,
  formatRunDuration,
  historySessionMeta,
  historySessionTitle,
  painLevelTone,
  painReadings,
  programProgress,
  progressExerciseOf,
  sessionBadge,
  sessionsDoneLabel,
  shortDate,
  trainingCountLabel,
  weekDays,
  weekdayOf,
  weekSessionMeta,
} from '../../src/format/training';
import {
  activeProgram,
  back,
  fridayIntervals,
  history,
  knee,
  kneeHistory,
  lastWeekGym,
  lastWeekTrail,
  mondayHome,
  noProgram,
  profile,
  program,
  saturdayTrail,
  session,
  tuesdayRun,
  wednesdayGym,
} from '../trainingFixtures';

// Les tests tournent dans le fuseau Pacific/Kiritimati (UTC+14, jest.config.js) : les instants
// sont écrits pour tomber sur le bon jour local.
/** Wednesday 30 December 2026, 12:00 on the phone. */
const WEDNESDAY_NOON = new Date('2026-12-29T22:00:00Z');
/** Sunday 3 January 2027, 19:30 on the phone. */
const SUNDAY_EVENING = new Date('2027-01-03T05:30:00Z');
/** Sunday 3 January 2027, 18:59 on the phone. */
const SUNDAY_BEFORE_REVIEW = new Date('2027-01-03T04:59:00Z');

describe('le compteur de l’entrée « Entraînement »', () => {
  it('ne dit rien sans programme', () => {
    expect(trainingCountLabel(noProgram, profile, WEDNESDAY_NOON)).toBeNull();
  });

  it('dit « séance du jour » quand une séance reste prévue aujourd’hui', () => {
    expect(trainingCountLabel(activeProgram, profile, WEDNESDAY_NOON)).toBe('séance du jour');
  });

  it('dit « repos » quand la séance du jour est faite, ou qu’il n’y en a pas', () => {
    const done = {
      ...activeProgram,
      sessions: [{ ...wednesdayGym, status: 'done' as const }],
    };
    expect(trainingCountLabel(done, profile, WEDNESDAY_NOON)).toBe('repos');
    const thursday = new Date('2026-12-30T22:00:00Z');
    expect(trainingCountLabel(activeProgram, profile, thursday)).toBe('repos');
  });

  it('dit « bilan prêt » le jour du bilan, à partir de son heure', () => {
    expect(trainingCountLabel(activeProgram, profile, SUNDAY_EVENING)).toBe('bilan prêt');
    expect(trainingCountLabel(activeProgram, profile, SUNDAY_BEFORE_REVIEW)).toBe('repos');
    expect(trainingCountLabel(activeProgram, null, SUNDAY_EVENING)).toBe('repos');
  });

  it('préfère la séance du jour au bilan', () => {
    const sunday = session(9, { day: '2027-01-03', title: 'Gainage' });
    const withSunday = { ...activeProgram, sessions: [sunday] };
    expect(trainingCountLabel(withSunday, profile, SUNDAY_EVENING)).toBe('séance du jour');
  });
});

describe('les jours de la semaine', () => {
  it('rend les sept jours de la semaine n du programme', () => {
    expect(weekDays(program, 3)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });

  it('nomme un jour comme la maquette, en abrégé', () => {
    expect(dayParts('2026-12-28')).toEqual({ weekday: 'LUN', date: '28', name: 'lundi 28' });
    expect(dayParts('2027-01-03')).toEqual({ weekday: 'DIM', date: '3', name: 'dimanche 3' });
    expect(shortDate('2026-12-29')).toBe('mar. 29');
  });

  it('compte les jours de la semaine comme le profil, dimanche à 0', () => {
    expect(weekdayOf('2027-01-03')).toBe(0);
    expect(weekdayOf('2026-12-28')).toBe(1);
  });
});

describe('les mesures', () => {
  it('écrit les durées prévues en minutes, puis en heures', () => {
    expect(formatMinutes(35)).toBe('35 min');
    expect(formatMinutes(60)).toBe('1 h');
    expect(formatMinutes(70)).toBe('1 h 10');
    expect(formatMinutes(125)).toBe('2 h 05');
  });

  it('écrit l’heure à la française', () => {
    expect(formatClock('18:30')).toBe('18 h 30');
    expect(formatClock('07:00')).toBe('7 h');
    expect(formatClock('07:05')).toBe('7 h 05');
  });

  it('écrit une sortie : distance, durée, allure, charge', () => {
    expect(formatDistance(6100)).toBe('6,1 km');
    expect(formatDistance(10_000)).toBe('10 km');
    expect(formatRunDuration(2460)).toBe('41 min');
    expect(formatRunDuration(3900)).toBe('1 h 05');
    expect(formatPace(2460, 6100)).toBe('6:43 /km');
    expect(formatPace(3600, 12_000)).toBe('5:00 /km');
    expect(formatKg(14)).toBe('14 kg');
    expect(formatKg(12.5)).toBe('12,5 kg');
  });
});

describe('l’état d’une séance de la semaine', () => {
  const today = '2026-12-30';

  it('dit « Fait », « Sautée », « Aujourd’hui » et « Déplacé »', () => {
    expect(sessionBadge(mondayHome, today)).toEqual({ label: 'Fait', tone: 'done' });
    expect(sessionBadge(saturdayTrail, today)).toEqual({ label: 'Sautée', tone: 'skipped' });
    expect(sessionBadge(wednesdayGym, today)).toEqual({ label: 'Aujourd’hui', tone: 'today' });
    expect(sessionBadge(fridayIntervals, today)).toEqual({ label: 'Déplacé', tone: 'moved' });
  });

  it('ne dit rien d’une séance prévue un autre jour', () => {
    expect(sessionBadge(wednesdayGym, '2026-12-28')).toBeNull();
  });

  it('dit « Aujourd’hui » d’une séance déplacée sur aujourd’hui', () => {
    expect(sessionBadge({ ...wednesdayGym, originalDay: '2026-12-29' }, today)).toEqual({
      label: 'Aujourd’hui',
      tone: 'today',
    });
  });
});

describe('la ligne d’une séance de la semaine', () => {
  it('dit la durée prévue et l’heure d’une séance à venir', () => {
    expect(weekSessionMeta(wednesdayGym)).toBe('50 min · 18 h 30');
    expect(weekSessionMeta(fridayIntervals)).toBe('45 min');
  });

  it('dit la sortie notée d’une course faite', () => {
    expect(weekSessionMeta(tuesdayRun)).toBe('6,1 km · 41 min · 6:43 /km');
  });

  it('dit la difficulté d’une séance faite', () => {
    expect(weekSessionMeta(mondayHome)).toBe('35 min · difficulté 6/10');
  });
});

describe('l’historique', () => {
  const pains = new Map([
    [knee.id, knee],
    [back.id, back],
  ]);

  it('titre une séance faite avec son jour', () => {
    expect(historySessionTitle(tuesdayRun)).toBe('Footing · mar. 29');
  });

  it('dit une course : distance, durée, allure, dénivelé et ressenti', () => {
    expect(historySessionMeta(tuesdayRun, pains)).toBe(
      '6,1 km · 41 min · 6:43 /km · ressenti 4/10',
    );
    expect(historySessionMeta(lastWeekTrail, pains)).toBe('9,4 km · 1 h 05 · 6:55 /km · 180 m D+');
  });

  it('dit une séance de renfo : durée, ressenti et douleurs pendant', () => {
    expect(historySessionMeta(mondayHome, pains)).toBe(
      '35 min · ressenti 6/10 · Genou droit, sous la rotule : 2/10',
    );
    expect(historySessionMeta(lastWeekGym, pains)).toBe('50 min · ressenti 7/10');
  });

  it('tait une douleur inconnue', () => {
    expect(historySessionMeta(mondayHome, new Map())).toBe('35 min · ressenti 6/10');
  });

  it('compte les séances faites sur les prévues', () => {
    expect(sessionsDoneLabel(2, 5)).toBe('2 séances sur 5');
    expect(sessionsDoneLabel(1, 4)).toBe('1 séance sur 4');
    expect(sessionsDoneLabel(0, 1)).toBe('0 séance sur 1');
  });

  it('choisit l’exercice du catalogue le plus récent fait avec une charge', () => {
    expect(progressExerciseOf(history)).toBe(lastWeekGym.exercises[0]?.exerciseId);
    expect(progressExerciseOf({ weeks: [] })).toBeNull();
  });
});

describe('l’objectif', () => {
  it('dit la semaine, la phase, et l’avancée du cycle', () => {
    expect(programProgress(program, 3)).toEqual({
      label: 'Semaine 3 sur 12 · phase « reprise »',
      ratio: 0.25,
    });
  });

  it('tait la phase quand aucune ne couvre la semaine', () => {
    const noPhase = { ...program, phases: [{ name: 'reprise', startWeek: 1, endWeek: 2 }] };
    expect(programProgress(noPhase, 3).label).toBe('Semaine 3 sur 12');
  });
});

describe('le profil', () => {
  it('dit le matériel', () => {
    expect(equipmentLabel(profile.equipment)).toBe('salle · haltères 4–12 kg à la maison');
    expect(equipmentLabel([])).toBe('Aucun');
  });

  it('dit les disponibilités', () => {
    expect(availabilityLabel(profile.availability)).toBe(
      '4 séances · 1 h max en semaine · 2 h le week-end',
    );
    expect(
      availabilityLabel({
        ...profile.availability,
        sessionsPerWeek: 1,
        maxWeekendMinutes: 60,
      }),
    ).toBe('1 séance · 1 h max');
  });

  it('garde les relevés d’intensité d’une douleur, sans les réponses du lendemain', () => {
    expect(painReadings(kneeHistory.logs)).toEqual([
      { value: 5, date: '15 déc.' },
      { value: 3, date: '22 déc.' },
      { value: 2, date: '29 déc.' },
    ]);
  });

  it('colore une douleur comme les feux de la maquette', () => {
    expect(painLevelTone(0)).toBe('good');
    expect(painLevelTone(3)).toBe('good');
    expect(painLevelTone(5)).toBe('mid');
    expect(painLevelTone(6)).toBe('high');
  });
});
