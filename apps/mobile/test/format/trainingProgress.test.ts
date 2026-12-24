import type { TrainingProgressResponse } from '@murphy/shared';

import {
  exerciseProgressDetail,
  formatHeld,
  progressLines,
  progressRowLabel,
  runProgressDetail,
  RUN_PROGRESS_KEY,
  setsSummary,
  type ProgressLine,
} from '../../src/format/trainingProgress';
import { progress } from '../trainingFixtures';

/** The exercise of `key`, which the test knows is there. */
function exerciseOf(key: string) {
  const found = progress.exercises.find((one) => one.key === key);
  if (found === undefined) throw new Error(`Pas d’exercice ${key}`);
  return found;
}

/** The line of `key`, which the test knows is there. */
function lineOf(lines: readonly ProgressLine[], key: string): ProgressLine {
  const line = lines.find((one) => one.key === key);
  if (line === undefined) throw new Error(`Pas de ligne ${key}`);
  return line;
}

const empty: TrainingProgressResponse = { exercises: [], runs: [] };

describe('progressLines', () => {
  it('range les lignes du plus récent au plus ancien, la course parmi les exercices', () => {
    expect(progressLines(progress).map((line) => line.name)).toEqual([
      'Presse à cuisses',
      'Pompes',
      'Course',
      'Squat à la barre guidée',
      'Gainage latéral (planche latérale)',
      'Développé couché à la barre guidée',
      'Rowing barre buste penché',
    ]);
  });

  it('à date égale, met d’abord la ligne qui compte le plus de séances', () => {
    const [press, pushUps] = progress.exercises;
    if (press === undefined || pushUps === undefined) throw new Error('Progrès incomplets');
    const lines = progressLines({
      exercises: [pushUps, { ...press, points: press.points.slice(0, 2) }],
      runs: [],
    });
    // Les pompes, faites le 22, passent devant la presse ramenée au 15.
    expect(lines.map((line) => line.name)).toEqual(['Pompes', 'Presse à cuisses']);
    const sameDay = progressLines({
      exercises: [
        { ...press, points: press.points.slice(0, 2) },
        { ...pushUps, points: pushUps.points.slice(0, 2) },
      ],
      runs: [],
    });
    expect(sameDay.map((line) => line.name)).toEqual(['Presse à cuisses', 'Pompes']);
  });

  it('dit la charge max, sa dernière valeur et une hausse', () => {
    const press = lineOf(
      progressLines(progress),
      `exercise:${String(progress.exercises[0]?.exerciseId)}`,
    );
    expect(press).toMatchObject({
      kind: 'load',
      measure: 'Charge max',
      count: '4 séances',
      values: [25, 30, 35, 40],
      value: '40 kg',
      trend: { tone: 'better', text: '+5' },
    });
  });

  it('dit les répétitions max d’un exercice au poids du corps', () => {
    expect(lineOf(progressLines(progress), 'name:pompes')).toMatchObject({
      kind: 'reps',
      measure: 'Répétitions max',
      value: '14 rép.',
      trend: { tone: 'better', text: '+2' },
    });
  });

  it('dit la durée max d’un exercice chronométré', () => {
    expect(lineOf(progressLines(progress), 'name:gainage lateral planche laterale')).toMatchObject({
      kind: 'duration',
      measure: 'Durée max',
      count: '2 séances',
      value: '45 s',
      trend: { tone: 'better', text: '+10 s' },
    });
  });

  it('dit une baisse, une égalité et une première fois', () => {
    const lines = progressLines(progress);
    expect(lineOf(lines, 'exercise:a1b2c3d4-0000-4000-8000-0000000000e2')).toMatchObject({
      value: '22,5 kg',
      trend: { tone: 'worse', text: '−2,5' },
    });
    expect(lineOf(lines, 'name:squat a la barre guidee')).toMatchObject({
      value: '30 kg',
      trend: { tone: 'same', text: '= 0' },
    });
    expect(lineOf(lines, 'name:rowing barre buste penche')).toMatchObject({
      count: '1 séance',
      values: [30],
      trend: { tone: 'first', text: '1re fois' },
    });
  });

  it('fait une ligne Course de l’allure : plus basse, c’est mieux', () => {
    expect(lineOf(progressLines(progress), RUN_PROGRESS_KEY)).toMatchObject({
      kind: 'run',
      exerciseId: null,
      name: 'Course',
      measure: 'Allure moyenne',
      // Les quatre sorties comptent ; celle sans distance n'a pas de point.
      count: '4 sorties',
      values: [415, 403, 391],
      value: '6:31 /km',
      trend: { tone: 'better', text: '−12 s' },
      lastDay: '2026-12-22',
    });
  });

  it('dit une allure plus lente en recul', () => {
    // Dans l'ordre du serveur, la plus ancienne d'abord : la dernière sortie, plus lente (7:00 /km
    // contre 6:43 /km pour la sortie longue).
    const runs = progress.runs.map((run) =>
      run.day === '2026-12-22' ? { ...run, durationSeconds: 2_562 } : run,
    );
    const line = lineOf(progressLines({ exercises: [], runs }), RUN_PROGRESS_KEY);
    expect(line).toMatchObject({ value: '7:00 /km', trend: { tone: 'worse', text: '+17 s' } });
  });

  it('date l’allure quand la toute dernière sortie n’a pas de distance', () => {
    // La sortie du 23 sans distance : la ligne montre l'allure du 22, et le dit.
    const runs = [
      ...progress.runs,
      {
        sessionId: '00000000-0000-4000-8000-000000000044',
        day: '2026-12-23',
        type: 'run' as const,
        title: 'Footing',
        distanceMeters: null,
        durationSeconds: 1_800,
        elevationGainMeters: null,
      },
    ];
    const line = lineOf(progressLines({ exercises: [], runs }), RUN_PROGRESS_KEY);
    expect(line).toMatchObject({
      measure: 'Allure moyenne du 22 déc.',
      count: '5 sorties',
      value: '6:31 /km',
      lastDay: '2026-12-23',
    });
    expect(progressRowLabel(line)).toBe(
      'Course, allure moyenne du 22 déc., 5 sorties : 6:31 /km, en progrès de −12 s',
    );
  });

  it('garde la ligne Course sans aucune allure, sans valeur ni tendance', () => {
    const [, , withoutDistance] = progress.runs;
    if (withoutDistance === undefined) throw new Error('Sorties incomplètes');
    expect(progressLines({ exercises: [], runs: [withoutDistance] })).toEqual([
      expect.objectContaining({ count: '1 sortie', values: [], value: null, trend: null }),
    ]);
  });

  it('n’a aucune ligne sans progrès', () => {
    expect(progressLines(empty)).toEqual([]);
  });
});

describe('formatHeld', () => {
  it('écrit une durée tenue en secondes, puis en minutes', () => {
    expect(formatHeld(45)).toBe('45 s');
    expect(formatHeld(60)).toBe('1 min');
    expect(formatHeld(95)).toBe('1 min 35 s');
  });
});

describe('progressRowLabel', () => {
  it('dit la ligne d’un trait aux lecteurs d’écran', () => {
    const lines = progressLines(progress);
    expect(progressRowLabel(lineOf(lines, 'name:pompes'))).toBe(
      'Pompes, répétitions max, 4 séances : 14 rép., en progrès de +2',
    );
    expect(progressRowLabel(lineOf(lines, 'name:rowing barre buste penche'))).toBe(
      'Rowing barre buste penché, charge max, 1 séance : 30 kg, 1re fois',
    );
    expect(progressRowLabel(lineOf(lines, 'exercise:a1b2c3d4-0000-4000-8000-0000000000e2'))).toBe(
      'Développé couché à la barre guidée, charge max, 2 séances : 22,5 kg, en recul de −2,5',
    );
    expect(progressRowLabel(lineOf(lines, 'name:squat a la barre guidee'))).toBe(
      'Squat à la barre guidée, charge max, 3 séances : 30 kg, comme la fois d’avant',
    );
  });
});

describe('setsSummary', () => {
  it('résume des séries toutes pareilles, sinon les liste', () => {
    const at40 = { reps: 10, loadKg: 40, durationSeconds: null };
    expect(setsSummary([at40, at40, at40])).toBe('3 × 10 à 40 kg');
    expect(
      setsSummary([
        { reps: 10, loadKg: 30, durationSeconds: null },
        { reps: 8, loadKg: 30, durationSeconds: null },
      ]),
    ).toBe('10 à 30 kg · 8 à 30 kg');
    expect(setsSummary([at40])).toBe('10 à 40 kg');
  });

  it('écrit les répétitions au poids du corps et les durées seules', () => {
    expect(
      setsSummary([
        { reps: 14, loadKg: 0, durationSeconds: null },
        { reps: 12, loadKg: null, durationSeconds: null },
      ]),
    ).toBe('14 · 12');
    expect(
      setsSummary([
        { reps: null, loadKg: null, durationSeconds: 45 },
        { reps: null, loadKg: null, durationSeconds: 40 },
      ]),
    ).toBe('45 s · 40 s');
    expect(
      setsSummary([
        { reps: 12, loadKg: 0, durationSeconds: null },
        { reps: 12, loadKg: null, durationSeconds: null },
      ]),
    ).toBe('2 × 12');
  });
});

describe('exerciseProgressDetail', () => {
  it('donne la courbe, le record et le gain depuis la 1re séance d’un exercice avec charge', () => {
    const detail = exerciseProgressDetail(
      exerciseOf('exercise:a1b2c3d4-0000-4000-8000-0000000000e3'),
    );
    expect(detail).toMatchObject({
      chartTitle: 'Charge max, séance par séance',
      values: [25, 30, 35, 40],
      chartLabel: 'De 25 kg à 40 kg en 4 séances',
      startLabel: '9 déc.',
      endLabel: '23 déc.',
      record: { value: '40 kg', label: 'Record · 23 déc.' },
      second: { value: '+15 kg', label: 'Depuis la 1re séance', tone: 'better' },
    });
    expect(detail.sessions).toEqual([
      { sessionId: expect.any(String) as string, title: 'mer. 23 déc.', detail: '3 × 10 à 40 kg' },
      { sessionId: expect.any(String) as string, title: 'ven. 18 déc.', detail: '3 × 10 à 35 kg' },
      {
        sessionId: expect.any(String) as string,
        title: 'mar. 15 déc.',
        detail: '10 à 30 kg · 10 à 30 kg · 8 à 30 kg',
      },
      { sessionId: expect.any(String) as string, title: 'mer. 9 déc.', detail: '3 × 10 à 25 kg' },
    ]);
  });

  it('date le record de la première séance qui l’atteint, et dit une perte depuis la 1re', () => {
    expect(exerciseProgressDetail(exerciseOf('name:squat a la barre guidee'))).toMatchObject({
      record: { value: '30 kg', label: 'Record · 16 déc.' },
      second: { value: '+5 kg', tone: 'better' },
    });
    expect(
      exerciseProgressDetail(exerciseOf('exercise:a1b2c3d4-0000-4000-8000-0000000000e2')).second,
    ).toEqual({ value: '−2,5 kg', label: 'Depuis la 1re séance', tone: 'worse' });
    expect(exerciseProgressDetail(exerciseOf('name:rowing barre buste penche')).second).toEqual({
      value: '0 kg',
      label: 'Depuis la 1re séance',
      tone: 'same',
    });
  });

  it('donne le total de répétitions de la dernière séance au poids du corps', () => {
    expect(exerciseProgressDetail(exerciseOf('name:pompes'))).toMatchObject({
      chartTitle: 'Répétitions max en une série',
      chartLabel: 'De 10 à 14 répétitions en 4 séances',
      record: { value: '14 rép.', label: 'Record · 22 déc.' },
      second: { value: '38 rép.', label: 'Total de la dernière séance', tone: 'same' },
    });
  });

  it('donne la durée totale de la dernière séance d’un exercice chronométré', () => {
    const detail = exerciseProgressDetail(exerciseOf('name:gainage lateral planche laterale'));
    expect(detail).toMatchObject({
      chartTitle: 'Durée max d’une série',
      chartLabel: 'De 35 s à 45 s en 2 séances',
      record: { value: '45 s', label: 'Record · 21 déc.' },
      second: { value: '2 min 5 s', label: 'Durée totale de la dernière séance', tone: 'same' },
    });
    expect(detail.sessions[0]?.detail).toBe('45 s · 40 s · 40 s');
  });
});

describe('runProgressDetail', () => {
  it('donne la courbe de l’allure, sortie par sortie, sans la sortie sans distance', () => {
    expect(runProgressDetail(progress.runs, 'pace')).toMatchObject({
      chartTitle: 'Allure moyenne, sortie par sortie (plus bas = plus rapide)',
      values: [415, 403, 391],
      chartLabel: 'De 6:55 à 6:31 par kilomètre en 3 sorties',
      startLabel: '11 déc.',
      endLabel: '22 déc.',
    });
  });

  it('donne la courbe de la distance', () => {
    expect(runProgressDetail(progress.runs, 'distance')).toMatchObject({
      chartTitle: 'Distance, sortie par sortie',
      values: [5_000, 8_200, 6_100],
      chartLabel: 'De 5 km à 6,1 km en 3 sorties',
    });
  });

  it('donne la meilleure allure et la plus longue sortie', () => {
    expect(runProgressDetail(progress.runs, 'pace')).toMatchObject({
      best: { value: '6:31 /km', label: 'Meilleure allure · 22 déc.' },
      longest: { value: '8,2 km', label: 'Plus longue sortie' },
    });
  });

  it('liste les sorties de la plus récente à la plus ancienne, celle sans distance comprise', () => {
    expect(
      runProgressDetail(progress.runs, 'pace').runs.map(({ title, detail, type }) => [
        title,
        detail,
        type,
      ]),
    ).toEqual([
      ['Footing · mar. 22 déc.', '6,1 km · 40 min · 6:31 /km', 'run'],
      ['Footing · lun. 21 déc.', '30 min', 'run'],
      ['Sortie longue · dim. 20 déc.', '8,2 km · 55 min · 6:43 /km · 120 m D+', 'trail'],
      ['Footing · ven. 11 déc.', '5 km · 35 min · 6:55 /km', 'run'],
    ]);
  });

  it('sans aucune distance, n’a ni courbe ni chiffres', () => {
    const [, , withoutDistance] = progress.runs;
    if (withoutDistance === undefined) throw new Error('Sorties incomplètes');
    expect(runProgressDetail([withoutDistance], 'pace')).toMatchObject({
      values: [],
      best: null,
      longest: null,
    });
  });
});
