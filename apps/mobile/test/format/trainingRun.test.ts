import type { TrainingRunBlock } from '@murphy/shared';

import {
  blockAmount,
  blockBadge,
  blockMeta,
  EMPTY_RUN_FORM,
  paceRange,
  parseRunDistance,
  parseRunDuration,
  parseRunElevation,
  parseRunIntervals,
  plannedIntervals,
  readRunForm,
  runFormPace,
  runLogSummary,
} from '../../src/format/trainingRun';
import { fridayIntervals } from '../trainingFixtures';

function block(over: Partial<TrainingRunBlock> = {}): TrainingRunBlock {
  return {
    label: 'Échauffement',
    durationSeconds: 900,
    distanceMeters: null,
    repetitions: null,
    paceMinSecondsPerKm: 410,
    paceMaxSecondsPerKm: 435,
    expectedFeeling: 'tu peux parler',
    ...over,
  };
}

describe('blocs de la sortie prévue', () => {
  it('dit la durée ou la distance d’un bloc', () => {
    expect(blockAmount(block())).toBe('15 min');
    expect(blockAmount(block({ durationSeconds: 90 }))).toBe('1 min 30');
    expect(blockAmount(block({ durationSeconds: 45 }))).toBe('45 s');
    expect(blockAmount(block({ durationSeconds: 4_500 }))).toBe('1 h 15');
    expect(blockAmount(block({ durationSeconds: null, distanceMeters: 400 }))).toBe('400 m');
    expect(blockAmount(block({ durationSeconds: null, distanceMeters: 2_500 }))).toBe('2,5 km');
    expect(blockAmount(block({ durationSeconds: null, distanceMeters: 1_250 }))).toBe('1,25 km');
  });

  it('met les répétitions dans la pastille, et la longueur de chacune dans la ligne', () => {
    const repeated = block({
      label: '1 min vite, 1 min trot',
      durationSeconds: 60,
      repetitions: 10,
      paceMinSecondsPerKm: 320,
      paceMaxSecondsPerKm: 340,
      expectedFeeling: 'dur mais contrôlé, 7/10',
    });
    expect(blockBadge(repeated)).toBe('10 ×');
    expect(blockMeta(repeated)).toBe('1 min · 5:20 – 5:40 /km · dur mais contrôlé, 7/10');
    expect(blockBadge(block())).toBe('15 min');
    expect(blockMeta(block())).toBe('6:50 – 7:15 /km · tu peux parler');
  });

  it('écrit une allure seule quand les deux bornes sont égales', () => {
    expect(paceRange(420, 420)).toBe('7:00 /km');
    expect(paceRange(305, 330)).toBe('5:05 – 5:30 /km');
  });

  it('compte les fractions prévues : la somme des répétitions, aucune sans bloc répété', () => {
    expect(plannedIntervals({ ...fridayIntervals, runBlocks: [] })).toBeNull();
    expect(plannedIntervals({ ...fridayIntervals, runBlocks: [block()] })).toBeNull();
    expect(
      plannedIntervals({
        ...fridayIntervals,
        runBlocks: [block(), block({ repetitions: 10 }), block({ repetitions: 4 })],
      }),
    ).toBe(14);
  });
});

describe('saisie de « Ma sortie »', () => {
  it('lit une distance en km, avec la virgule ou le point', () => {
    expect(parseRunDistance('7,4')).toEqual({ value: 7_400 });
    expect(parseRunDistance(' 7.4 km ')).toEqual({ value: 7_400 });
    expect(parseRunDistance('10')).toEqual({ value: 10_000 });
    expect(parseRunDistance('21,097')).toEqual({ value: 21_097 });
    expect(parseRunDistance('')).toEqual({ value: null });
  });

  it('refuse une distance illisible, nulle ou démesurée', () => {
    expect(parseRunDistance('sept')).toEqual({
      error: 'Distance : écris des kilomètres, par exemple 7,4.',
    });
    expect(parseRunDistance('7,4,2')).toHaveProperty('error');
    expect(parseRunDistance('0')).toEqual({ error: 'Distance : plus de 0 km attendu.' });
    expect(parseRunDistance('0,0001')).toHaveProperty('error');
    expect(parseRunDistance('301')).toEqual({ error: 'Distance : 300 km au plus.' });
    expect(parseRunDistance('km')).toEqual({
      error: 'Distance : écris des kilomètres, par exemple 7,4.',
    });
  });

  it('lit une durée en minutes, mm:ss, h:mm:ss ou « 1 h 05 »', () => {
    expect(parseRunDuration('46:20')).toEqual({ value: 2_780 });
    expect(parseRunDuration('1:05:30')).toEqual({ value: 3_930 });
    expect(parseRunDuration('46')).toEqual({ value: 2_760 });
    expect(parseRunDuration('46 min')).toEqual({ value: 2_760 });
    expect(parseRunDuration('1 h 05')).toEqual({ value: 3_900 });
    expect(parseRunDuration('1 h 5')).toEqual({ value: 3_900 });
    expect(parseRunDuration('1h5min')).toEqual({ value: 3_900 });
    expect(parseRunDuration('2h')).toEqual({ value: 7_200 });
    expect(parseRunDuration('75:00')).toEqual({ value: 4_500 });
  });

  it('exige la durée, et refuse une durée illisible, nulle ou démesurée', () => {
    expect(parseRunDuration('  ')).toEqual({ error: 'Durée : elle est obligatoire.' });
    const unreadable = {
      error: 'Durée : écris-la en minutes, en mm:ss ou en h:mm:ss, par exemple 46:20.',
    };
    expect(parseRunDuration('46:7')).toEqual(unreadable);
    expect(parseRunDuration('46:75')).toEqual(unreadable);
    expect(parseRunDuration('1:75:00')).toEqual(unreadable);
    expect(parseRunDuration('une heure')).toEqual(unreadable);
    expect(parseRunDuration('1 h 75')).toEqual(unreadable);
    expect(parseRunDuration('0:00')).toEqual({ error: 'Durée : plus de 0 seconde attendu.' });
    expect(parseRunDuration('49:00:00')).toEqual({ error: 'Durée : 48 h au plus.' });
  });

  it('lit un dénivelé en mètres, les espaces de milliers compris', () => {
    expect(parseRunElevation('40')).toEqual({ value: 40 });
    expect(parseRunElevation('1 200 m')).toEqual({ value: 1_200 });
    expect(parseRunElevation('1 200')).toEqual({ value: 1_200 });
    expect(parseRunElevation('0')).toEqual({ value: 0 });
    expect(parseRunElevation('')).toEqual({ value: null });
    expect(parseRunElevation('40,5')).toEqual({
      error: 'Dénivelé : écris des mètres entiers, par exemple 250.',
    });
    expect(parseRunElevation('20001')).toEqual({ error: 'Dénivelé : 20 000 m au plus.' });
    expect(parseRunElevation('m')).toEqual({
      error: 'Dénivelé : écris des mètres entiers, par exemple 250.',
    });
  });

  it('lit les fractions tenues, au plus celles prévues', () => {
    expect(parseRunIntervals('8', 10)).toEqual({ value: 8 });
    expect(parseRunIntervals('', 10)).toEqual({ value: null });
    expect(parseRunIntervals('0', 10)).toEqual({ value: 0 });
    expect(parseRunIntervals('11', 10)).toEqual({ error: 'Fractions tenues : 10 au plus.' });
    expect(parseRunIntervals('huit', 10)).toEqual({
      error: 'Fractions tenues : écris un nombre entier, par exemple 8.',
    });
    expect(parseRunIntervals('100', null)).toEqual({ value: 100 });
    expect(parseRunIntervals('101', null)).toEqual({ error: 'Fractions tenues : 100 au plus.' });
  });

  it('calcule l’allure dès que la distance et la durée se lisent', () => {
    expect(runFormPace({ ...EMPTY_RUN_FORM, distance: '7,4', duration: '46:20' })).toBe('6:16 /km');
    expect(runFormPace({ ...EMPTY_RUN_FORM, duration: '46:20' })).toBeNull();
    expect(runFormPace({ ...EMPTY_RUN_FORM, distance: '7,4', duration: '46:7' })).toBeNull();
  });

  it('rend la sortie à envoyer, le mot nettoyé', () => {
    expect(
      readRunForm(
        {
          distance: '7,4',
          duration: '46:20',
          elevation: '40',
          intervals: '10',
          note: '  genou ok  ',
        },
        10,
      ),
    ).toEqual({
      run: {
        distanceMeters: 7_400,
        durationSeconds: 2_780,
        elevationGainMeters: 40,
        intervalsDone: 10,
        note: 'genou ok',
      },
    });
    expect(readRunForm({ ...EMPTY_RUN_FORM, duration: '30' }, null)).toEqual({
      run: {
        distanceMeters: null,
        durationSeconds: 1_800,
        elevationGainMeters: null,
        intervalsDone: null,
        note: null,
      },
    });
  });

  it('rend chaque erreur à son champ, et refuse une allure impossible', () => {
    expect(readRunForm({ ...EMPTY_RUN_FORM, distance: 'x', elevation: 'y' }, null)).toEqual({
      errors: {
        distance: 'Distance : écris des kilomètres, par exemple 7,4.',
        duration: 'Durée : elle est obligatoire.',
        elevation: 'Dénivelé : écris des mètres entiers, par exemple 250.',
      },
    });
    expect(readRunForm({ ...EMPTY_RUN_FORM, distance: '42', duration: '60' }, null)).toEqual({
      errors: {
        pace: 'Allure de 1:26 /km : plus rapide que possible, vérifie la distance et la durée.',
      },
    });
  });
});

describe('runLogSummary', () => {
  const run = {
    distanceMeters: 7_400,
    durationSeconds: 2_780,
    elevationGainMeters: 40,
    intervalsDone: 10,
  };

  it('dit la distance, la durée, l’allure, le dénivelé et les fractions tenues', () => {
    expect(runLogSummary(run, 10)).toBe(
      '7,4 km · 46 min · 6:16 /km · 40 m D+ · 10 fractions sur 10',
    );
    expect(runLogSummary({ ...run, intervalsDone: 1 }, null)).toBe(
      '7,4 km · 46 min · 6:16 /km · 40 m D+ · 1 fraction',
    );
  });

  it('laisse de côté ce qui n’a pas été noté, et un dénivelé nul', () => {
    expect(
      runLogSummary(
        {
          distanceMeters: null,
          durationSeconds: 1_800,
          elevationGainMeters: 0,
          intervalsDone: null,
        },
        10,
      ),
    ).toBe('30 min');
  });
});
