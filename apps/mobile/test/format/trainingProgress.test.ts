import type { TrainingProgressResponse } from '@murphy/shared';

import {
  formatHeld,
  progressLines,
  progressRowLabel,
  RUN_PROGRESS_KEY,
  type ProgressLine,
} from '../../src/format/trainingProgress';
import { progress } from '../trainingFixtures';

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
    const [first, second] = progress.runs;
    if (first === undefined || second === undefined) throw new Error('Sorties incomplètes');
    const line = lineOf(
      progressLines({ exercises: [], runs: [second, { ...first, day: '2026-12-24' }] }),
      RUN_PROGRESS_KEY,
    );
    expect(line.trend).toEqual({ tone: 'worse', text: '+12 s' });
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
