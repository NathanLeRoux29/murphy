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
  keptWeekLabel,
  pendingSetsLabel,
  sendingLabel,
  phoneClock,
  longDate,
  painDetails,
  painReadings,
  painTone,
  PHASE_STATE_LABELS,
  phaseRankLabel,
  phaseState,
  phaseWeeksLabel,
  programProgress,
  programStage,
  programWeekState,
  relativeDay,
  sessionBadge,
  sessionsDoneLabel,
  currentWeekLine,
  shortDate,
  shortDayLabel,
  shortMonthDate,
  shortWeekdayMonthDate,
  timelineGroups,
  timelineLabel,
  trainingCountLabel,
  weekCellLabel,
  weekDays,
  weekdayOf,
  weekSessionMeta,
  weekSheetComing,
  weekSheetDays,
  weekSpanLabel,
} from '../../src/format/training';
import type { TrainingPainLog } from '@murphy/shared';

import {
  activeProgram,
  back,
  fridayIntervals,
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

/** The program on Sunday 3 January 2027 at `time`, on the server: the day of the review. */
function sundayAt(time: string) {
  return { ...activeProgram, today: '2027-01-03', time };
}

describe('le compteur de l’entrée « Entraînement »', () => {
  it('ne dit rien sans programme', () => {
    expect(trainingCountLabel(noProgram, profile)).toBeNull();
  });

  it('dit « séance du jour » quand une séance reste prévue aujourd’hui, au jour du serveur', () => {
    expect(trainingCountLabel(activeProgram, profile)).toBe('séance du jour');
  });

  it('dit « repos » quand la séance du jour est faite, ou qu’il n’y en a pas', () => {
    const done = {
      ...activeProgram,
      sessions: [{ ...wednesdayGym, status: 'done' as const }],
    };
    expect(trainingCountLabel(done, profile)).toBe('repos');
    expect(trainingCountLabel({ ...activeProgram, today: '2026-12-31' }, profile)).toBe('repos');
  });

  it('dit « bilan prêt » le jour du bilan, à partir de son heure sur le serveur', () => {
    expect(trainingCountLabel(sundayAt('19:30'), profile)).toBe('bilan prêt');
    expect(trainingCountLabel(sundayAt('19:00'), profile)).toBe('bilan prêt');
    expect(trainingCountLabel(sundayAt('18:59'), profile)).toBe('repos');
    expect(trainingCountLabel(sundayAt('19:30'), null)).toBe('repos');
  });

  it('ne dit « bilan prêt » qu’au jour du bilan de la semaine : le second dimanche d’une semaine 1 allongée', () => {
    // Un programme du samedi 19 décembre : la semaine 1 va jusqu’au dimanche 27.
    const fromSaturday = {
      ...activeProgram,
      program: { ...program, startDay: '2026-12-19', weeks: 6 },
      currentWeek: 1,
      sessions: [],
      time: '19:30',
    };
    expect(trainingCountLabel({ ...fromSaturday, today: '2026-12-20' }, profile)).toBe('repos');
    expect(trainingCountLabel({ ...fromSaturday, today: '2026-12-27' }, profile)).toBe(
      'bilan prêt',
    );
    expect(trainingCountLabel({ ...fromSaturday, today: '2027-01-03' }, profile)).toBe(
      'bilan prêt',
    );
  });

  it('préfère la séance du jour au bilan', () => {
    const sunday = session(9, { day: '2027-01-03', title: 'Gainage' });
    expect(trainingCountLabel({ ...sundayAt('19:30'), sessions: [sunday] }, profile)).toBe(
      'séance du jour',
    );
  });

  it('ne dit rien avant le début du programme, ni après sa fin', () => {
    expect(trainingCountLabel({ ...activeProgram, today: '2026-12-13' }, profile)).toBeNull();
    expect(trainingCountLabel({ ...activeProgram, today: '2027-03-08' }, profile)).toBeNull();
  });
});

describe('le moment du programme', () => {
  it('dit s’il est à venir, en cours ou terminé, au jour du serveur', () => {
    expect(programStage(program, '2026-12-13')).toBe('upcoming');
    expect(programStage(program, '2026-12-14')).toBe('running');
    // Douze semaines du lundi 14 décembre : la dernière finit le dimanche 7 mars.
    expect(programStage(program, '2027-03-07')).toBe('running');
    expect(programStage(program, '2027-03-08')).toBe('finished');
  });

  it('finit le dimanche de la dernière semaine, les semaines allant du lundi au dimanche', () => {
    // Six semaines du samedi 19 décembre : la semaine 1 finit le dimanche 27, la 6e le 31 janvier.
    const fromSaturday = { ...program, startDay: '2026-12-19', weeks: 6 };
    expect(programStage(fromSaturday, '2027-01-31')).toBe('running');
    expect(programStage(fromSaturday, '2027-02-01')).toBe('finished');
    // Du jeudi 17 décembre : la semaine 1 finit le dimanche 20, la 6e le 24 janvier.
    const fromThursday = { ...program, startDay: '2026-12-17', weeks: 6 };
    expect(programStage(fromThursday, '2027-01-24')).toBe('running');
    expect(programStage(fromThursday, '2027-01-25')).toBe('finished');
  });

  it('écrit le jour du début en toutes lettres', () => {
    expect(longDate('2026-12-14')).toBe('lundi 14 décembre');
    expect(longDate('2027-01-01')).toBe('vendredi 1er janvier');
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

  it('rend les 9 jours de la semaine 1 d’un programme commencé un samedi, puis du lundi au dimanche', () => {
    const fromSaturday = { ...program, startDay: '2026-12-19', weeks: 6 };
    expect(weekDays(fromSaturday, 1)).toEqual([
      '2026-12-19',
      '2026-12-20',
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
    ]);
    expect(weekDays(fromSaturday, 2)[0]).toBe('2026-12-28');
    expect(weekDays(fromSaturday, 2)).toHaveLength(7);
    // Du jeudi 17 : 4 jours.
    expect(weekDays({ ...program, startDay: '2026-12-17' }, 1)).toEqual([
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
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
});

describe('l’objectif', () => {
  it('dit la semaine et la phase', () => {
    expect(programProgress(program, 3)).toBe('Semaine 3 sur 12 · phase « reprise »');
  });

  it('tait la phase quand aucune ne couvre la semaine', () => {
    const noPhase = {
      ...program,
      phases: [{ name: 'reprise', startWeek: 1, endWeek: 2, focus: null }],
    };
    expect(programProgress(noPhase, 3)).toBe('Semaine 3 sur 12');
  });
});

/** The program of the fixtures in its third week, on Wednesday 30 December at noon. */
const running = { program, currentWeek: 3, today: '2026-12-30', time: '12:00' };
/** The same program before its start (Sunday 13 December) and after its end (8 March). */
const notYet = { program, currentWeek: 1, today: '2026-12-13', time: '12:00' };
const over = { program, currentWeek: 12, today: '2027-03-08', time: '12:00' };

/** The text of a sheet's line, its parts put together. */
function textOf(parts: readonly { text: string }[] | null): string | null {
  return parts === null ? null : parts.map((part) => part.text).join('');
}

describe('le programme et ses semaines', () => {
  it('dit chaque semaine faite, en cours ou à venir, selon le moment du programme', () => {
    expect([1, 2, 3, 4, 12].map((week) => programWeekState(running, week))).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
      'upcoming',
    ]);
    expect([1, 2, 12].map((week) => programWeekState(notYet, week))).toEqual([
      'upcoming',
      'upcoming',
      'upcoming',
    ]);
    expect([1, 11, 12].map((week) => programWeekState(over, week))).toEqual([
      'done',
      'done',
      'done',
    ]);
  });

  it('dit chaque phase faite, en cours ou à venir', () => {
    const [reprise, developpement] = program.phases;
    if (reprise === undefined || developpement === undefined) throw new Error('phases');
    expect(phaseState(running, reprise)).toBe('current');
    expect(phaseState(running, developpement)).toBe('upcoming');
    expect(phaseState({ ...running, currentWeek: 5, today: '2027-01-13' }, reprise)).toBe('done');
    expect(phaseState(notYet, reprise)).toBe('upcoming');
    expect(phaseState(over, developpement)).toBe('done');
    expect(PHASE_STATE_LABELS).toEqual({ done: 'Faite', current: 'En cours', upcoming: 'À venir' });
  });

  it('écrit les semaines d’une phase', () => {
    expect(phaseWeeksLabel({ startWeek: 5, endWeek: 10 })).toBe('semaines 5 à 10');
    expect(phaseWeeksLabel({ startWeek: 11, endWeek: 12 })).toBe('semaines 11 et 12');
    expect(phaseWeeksLabel({ startWeek: 3, endWeek: 3 })).toBe('semaine 3');
  });

  it('écrit les dates courtes d’une semaine, d’un mois à l’autre, le 1er comme tel', () => {
    expect(weekSpanLabel(program, 4)).toBe('4 au 10 janv.');
    expect(weekSpanLabel(program, 3)).toBe('28 déc. au 3 janv.');
    expect(weekSpanLabel(program, 12)).toBe('1er au 7 mars');
    // La semaine 1 d'un programme commencé un samedi : 9 jours.
    expect(weekSpanLabel({ ...program, startDay: '2026-12-19' }, 1)).toBe('19 au 27 déc.');
    expect(weekSpanLabel({ ...program, startDay: '2027-01-30' }, 1)).toBe('30 janv. au 7 févr.');
  });

  it('dit la ligne de la semaine en cours, sous la carte', () => {
    expect(currentWeekLine(program, 3)).toBe('Semaine 3 · 28 déc. au 3 janv.');
  });

  it('dit le rang d’une semaine dans sa phase, « 1re » pour la première', () => {
    expect(phaseRankLabel(program, 1)).toBe('reprise · 1re semaine sur 4');
    expect(phaseRankLabel(program, 7)).toBe('développement · 3e semaine sur 6');
    expect(phaseRankLabel(program, 12)).toBe('affûtage · 2e semaine sur 2');
    const gap = {
      ...program,
      phases: [{ name: 'reprise', startWeek: 1, endWeek: 2, focus: null }],
    };
    expect(phaseRankLabel(gap, 3)).toBeNull();
  });

  it('nomme une case de semaine pour les lecteurs d’écran : numéro, état, dates, phase', () => {
    expect(weekCellLabel(running, 4)).toBe('Semaine 4, à venir, 4 au 10 janv., phase « reprise »');
    expect(weekCellLabel(running, 3)).toBe(
      'Semaine 3, en cours, 28 déc. au 3 janv., phase « reprise »',
    );
    expect(weekCellLabel(running, 1)).toBe('Semaine 1, faite, 14 au 20 déc., phase « reprise »');
  });

  it('découpe la frise par phase, une semaine hors de toute phase à part, sans nom', () => {
    const gap = {
      ...program,
      weeks: 6,
      phases: [
        { name: 'reprise', startWeek: 1, endWeek: 2, focus: null },
        { name: 'affûtage', startWeek: 5, endWeek: 6, focus: null },
      ],
    };
    expect(timelineGroups(gap)).toEqual([
      { name: 'reprise', weeks: [1, 2] },
      { name: null, weeks: [3, 4] },
      { name: 'affûtage', weeks: [5, 6] },
    ]);
    // Une première semaine hors de toute phase.
    const lateStart = {
      ...program,
      weeks: 3,
      phases: [{ name: 'reprise', startWeek: 2, endWeek: 3, focus: null }],
    };
    expect(timelineGroups(lateStart)).toEqual([
      { name: null, weeks: [1] },
      { name: 'reprise', weeks: [2, 3] },
    ]);
  });

  it('dit la frise d’un bloc aux lecteurs d’écran', () => {
    expect(timelineLabel(running)).toBe(
      'Semaines 1 et 2 faites, semaine 3 en cours, 9 semaines à venir',
    );
    expect(timelineLabel({ ...running, currentWeek: 5, today: '2027-01-13' })).toBe(
      'Semaines 1 à 4 faites, semaine 5 en cours, 7 semaines à venir',
    );
    expect(timelineLabel({ ...running, currentWeek: 2, today: '2026-12-23' })).toBe(
      'Semaine 1 faite, semaine 2 en cours, 10 semaines à venir',
    );
    expect(timelineLabel({ ...running, currentWeek: 1, today: '2026-12-14' })).toBe(
      'Semaine 1 en cours, 11 semaines à venir',
    );
    expect(timelineLabel({ ...running, currentWeek: 12, today: '2027-03-03' })).toBe(
      'Semaines 1 à 11 faites, semaine 12 en cours',
    );
    expect(timelineLabel({ ...running, currentWeek: 11, today: '2027-02-24' })).toBe(
      'Semaines 1 à 10 faites, semaine 11 en cours, 1 semaine à venir',
    );
    expect(timelineLabel(notYet)).toBe('12 semaines à venir');
    expect(timelineLabel(over)).toBe('12 semaines faites');
  });

  it('écrit un jour en court : « dimanche 27 déc. »', () => {
    expect(shortDayLabel('2026-12-27')).toBe('dimanche 27 déc.');
    expect(shortDayLabel('2027-02-01')).toBe('lundi 1er févr.');
    expect(shortMonthDate('2026-12-09')).toBe('9 déc.');
    expect(shortWeekdayMonthDate('2026-12-23')).toBe('mer. 23 déc.');
    expect(shortWeekdayMonthDate('2027-02-01')).toBe('lun. 1er févr.');
  });
});

describe('la feuille d’une semaine', () => {
  it('la prochaine : les séances arrivent au bilan de cette semaine, à son heure', () => {
    const line = weekSheetComing(running, profile, 4);
    expect(textOf(line)).toBe(
      'Les séances arrivent dimanche 3 janv. à 19 h, au bilan de cette semaine. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
    expect(line?.filter((part) => part.strong).map((part) => part.text)).toEqual([
      'dimanche 3 janv. à 19 h',
    ]);
  });

  it('plus loin : au bilan de la semaine d’avant, son jour et son heure', () => {
    const line = weekSheetComing(running, profile, 11);
    expect(textOf(line)).toBe(
      'Les séances arrivent au bilan de la semaine 10, dimanche 21 févr. à 19 h. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
    expect(line?.filter((part) => part.strong).map((part) => part.text)).toEqual([
      'bilan de la semaine 10',
    ]);
  });

  it('suit le jour et l’heure du bilan du profil', () => {
    const wednesday = { ...profile, reviewWeekday: 3, reviewTime: '20:30' };
    expect(
      textOf(weekSheetComing({ ...running, currentWeek: 2, today: '2026-12-21' }, wednesday, 3)),
    ).toBe(
      'Les séances arrivent mercredi 23 déc. à 20 h 30, au bilan de cette semaine. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
  });

  it('sans profil, compte le dimanche à 19 h', () => {
    expect(textOf(weekSheetComing(running, null, 4))).toBe(
      'Les séances arrivent dimanche 3 janv. à 19 h, au bilan de cette semaine. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
  });

  it('le bilan passé, la semaine suivante attend encore : il est prêt', () => {
    const sunday = { ...running, today: '2027-01-03', time: '19:00' };
    expect(textOf(weekSheetComing(sunday, profile, 4))).toBe(
      'Les séances arrivent au bilan de cette semaine : il est prêt.',
    );
    const wednesday = { ...profile, reviewWeekday: 3 };
    const friday = { ...running, today: '2027-01-01' };
    expect(textOf(weekSheetComing(friday, wednesday, 4))).toBe(
      'Les séances arrivent au bilan de cette semaine : il est prêt.',
    );
    // Le dimanche avant l'heure : pas encore.
    expect(textOf(weekSheetComing({ ...sunday, time: '18:59' }, profile, 4))).toMatch(
      /^Les séances arrivent dimanche 3 janv\. à 19 h,/,
    );
  });

  it('sans jour de bilan dans la semaine d’avant : les séances se préparent avec Murphy', () => {
    // Du jeudi 17 décembre, bilan le mardi : la semaine 1 (17 au 20) n'a pas de mardi.
    const fromThursday = {
      program: { ...program, startDay: '2026-12-17' },
      currentWeek: 1,
      today: '2026-12-18',
      time: '12:00',
    };
    expect(textOf(weekSheetComing(fromThursday, { ...profile, reviewWeekday: 2 }, 2))).toBe(
      'Les séances se préparent avec Murphy.',
    );
  });

  it('avant le début : la semaine 1 arrive avec le programme, la suite au bilan de la semaine d’avant', () => {
    expect(textOf(weekSheetComing(notYet, profile, 1))).toBe(
      'Les séances arrivent avec le programme : elles sont déjà prêtes.',
    );
    expect(textOf(weekSheetComing(notYet, profile, 2))).toBe(
      'Les séances arrivent au bilan de la semaine 1, dimanche 20 déc. à 19 h. Murphy les prépare d’après ce que tu auras fait d’ici là.',
    );
  });

  it('ne dit rien des séances d’une semaine faite ni de la semaine en cours', () => {
    expect(weekSheetComing(running, profile, 2)).toBeNull();
    expect(weekSheetComing(running, profile, 3)).toBeNull();
    expect(weekSheetComing(over, profile, 12)).toBeNull();
  });

  it('dit les dates de la feuille, et l’état d’une semaine faite ou en cours', () => {
    expect(weekSheetDays(running, 2)).toBe('21 au 27 déc. · semaine faite');
    expect(weekSheetDays(running, 3)).toBe('28 déc. au 3 janv. · en cours');
    expect(weekSheetDays(running, 4)).toBe('4 au 10 janv.');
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
      { value: 5, day: '2026-12-15' },
      { value: 3, day: '2026-12-22' },
      { value: 2, day: '2026-12-29' },
    ]);
  });

  it('dit depuis quand et ce qui réveille une douleur', () => {
    expect(painDetails(knee)).toBe('Depuis 6 mois · réveillée par : les escaliers et la descente');
    expect(painDetails({ ...knee, since: null })).toBe(
      'réveillée par : les escaliers et la descente',
    );
    expect(painDetails({ ...knee, trigger: null })).toBe('Depuis 6 mois');
    expect(painDetails(back)).toBe('');
  });
});

describe('les feux d’une douleur', () => {
  let count = 0;
  /** A reading of the knee, `days` after 1 December 2026. */
  function log(
    moment: 'during' | 'check' | 'next_morning',
    value: number | 'better' | 'same' | 'worse',
    days: number,
  ): TrainingPainLog {
    count += 1;
    const at = `2026-12-${String(days).padStart(2, '0')}T08:00:00.000Z`;
    const id = `a1b2c3d4-0000-4000-c000-${count.toString(16).padStart(12, '0')}`;
    const sessionId = 'a1b2c3d4-0000-4000-8000-000000000001';
    return { id, painId: knee.id, at, moment, value, sessionId } as TrainingPainLog;
  }

  it('n’a pas de feu sans relevé d’intensité', () => {
    expect(painTone([])).toBeNull();
    expect(painTone([log('next_morning', 'worse', 2)])).toBeNull();
  });

  it('passe au rouge au-delà de 5/10', () => {
    expect(painTone([log('during', 6, 1)])).toBe('red');
    expect(painTone([log('during', 8, 1), log('check', 6, 2)])).toBe('red');
  });

  it('passe à l’orange quand le lendemain va moins bien que d’habitude', () => {
    expect(painTone([log('during', 2, 1), log('next_morning', 'worse', 2)])).toBe('orange');
  });

  it('compte « pareil » le lendemain comme revenue à la normale', () => {
    expect(painTone([log('during', 2, 1), log('next_morning', 'same', 2)])).toBe('green');
    expect(painTone([log('during', 2, 1), log('next_morning', 'better', 2)])).toBe('green');
  });

  it('ne retient que la réponse du lendemain qui suit le dernier relevé pendant', () => {
    expect(
      painTone([log('during', 2, 1), log('next_morning', 'worse', 2), log('during', 2, 5)]),
    ).toBe('green');
    expect(
      painTone([
        log('during', 2, 1),
        log('next_morning', 'better', 2),
        log('during', 2, 5),
        log('next_morning', 'worse', 6),
      ]),
    ).toBe('orange');
  });

  it('passe à l’orange quand l’intensité monte, et reste vert quand elle baisse ou tient', () => {
    expect(painTone([log('during', 2, 1), log('during', 4, 5)])).toBe('orange');
    expect(painTone([log('during', 4, 1), log('check', 2, 5)])).toBe('green');
    expect(painTone([log('during', 4, 1), log('during', 4, 5)])).toBe('green');
  });

  it('juge une douleur sans réponse du lendemain sur son intensité et sa tendance', () => {
    expect(painTone([log('check', 5, 1)])).toBe('green');
    expect(painTone(kneeHistory.logs)).toBe('green');
  });
});

describe('les dates relatives des courbes', () => {
  const today = '2026-12-30';

  it('dit « aujourd’hui », « hier », puis les jours, puis les semaines', () => {
    expect(relativeDay('2026-12-30', today)).toBe('aujourd’hui');
    expect(relativeDay('2026-12-29', today)).toBe('hier');
    expect(relativeDay('2026-12-27', today)).toBe('il y a 3 j');
    expect(relativeDay('2026-12-24', today)).toBe('il y a 6 j');
    expect(relativeDay('2026-12-23', today)).toBe('il y a 1 sem.');
    expect(relativeDay('2026-12-09', today)).toBe('il y a 3 sem.');
  });

  it('dit « aujourd’hui » d’un relevé daté plus tard que le jour du serveur', () => {
    expect(relativeDay('2026-12-31', today)).toBe('aujourd’hui');
  });
});

describe('hors connexion (#463)', () => {
  it('dit quand la semaine a été gardée, à l’heure du téléphone', () => {
    // 18:02 UTC le 30 : le 31 à 08:02 à Kiritimati (UTC+14), le fuseau des tests.
    expect(keptWeekLabel('2026-12-30T18:02:00.000Z')).toBe('semaine gardée jeu. 31 à 08:02');
    expect(keptWeekLabel('2026-12-29T10:05:00.000Z')).toBe('semaine gardée mer. 30 à 00:05');
  });

  it('compte les séries en attente', () => {
    expect(pendingSetsLabel(1)).toBe('1 série en attente');
    expect(pendingSetsLabel(3)).toBe('3 séries en attente');
  });

  it('dit ce qui part au retour du réseau (#463 C)', () => {
    expect(sendingLabel(1)).toBe('Envoi de 1 série…');
    expect(sendingLabel(3)).toBe('Envoi de 3 séries…');
    // Seulement le ressenti : rien à compter.
    expect(sendingLabel(0)).toBe('Envoi…');
  });

  it('donne le jour et l’heure du téléphone, comme le serveur les écrit', () => {
    // 22:00 UTC le 1er : le 2 janvier à midi à Kiritimati.
    expect(phoneClock(new Date('2027-01-01T22:00:00Z'))).toEqual({
      today: '2027-01-02',
      time: '12:00',
    });
    expect(phoneClock(new Date('2027-01-01T10:07:00Z'))).toEqual({
      today: '2027-01-02',
      time: '00:07',
    });
  });
});
