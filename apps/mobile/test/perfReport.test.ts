// Ce test lit des dossiers temporaires sous Node : les types Node ne sont chargés qu'ici.
/// <reference types="node" />
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  checkBundle,
  checkRenders,
  measureBundle,
  rendersWithoutBaseline,
  type CompareEntry,
  type ReassureOutput,
} from '../perf/report';

function entry(name: string, baselineCount: number, currentCount: number): CompareEntry {
  return {
    name,
    baseline: { meanCount: baselineCount, meanDuration: 120 },
    current: { meanCount: currentCount, meanDuration: 80 },
    countDiff: currentCount - baselineCount,
  };
}

function output(
  countChanged: CompareEntry[],
  more: { added?: string[]; removed?: string[] } = {},
): ReassureOutput {
  return {
    countChanged,
    added: (more.added ?? []).map((name) => ({ name })),
    removed: (more.removed ?? []).map((name) => ({ name })),
  };
}

describe('nombre de rendus (Reassure)', () => {
  it('réussit quand aucun nombre de rendus ne change, même si les durées changent', () => {
    const verdict = checkRenders(output([]));

    expect(verdict.failed).toBe(false);
    expect(verdict.annotations).toEqual([]);
    expect(verdict.summary).toBe('');
  });

  it('échoue sur une hausse du nombre de rendus, en nommant la mesure', () => {
    const verdict = checkRenders(
      output([entry('discussion de 500 messages', 12, 14), entry('menu', 5, 4)]),
    );

    expect(verdict.failed).toBe(true);
    expect(verdict.annotations).toEqual([
      '::error::Rendus en hausse pour « discussion de 500 messages » : 12 → 14 (+2).',
    ]);
  });

  it('accepte une baisse du nombre de rendus', () => {
    expect(checkRenders(output([entry('menu', 5, 4)])).failed).toBe(false);
  });

  it('arrondit les moyennes affichées au dixième', () => {
    const verdict = checkRenders(output([entry('flux', 80, 81.25)]));

    expect(verdict.annotations).toEqual([
      '::error::Rendus en hausse pour « flux » : 80 → 81,3 (+1,3).',
    ]);
  });

  it('signale une mesure de la base absente de la branche, sans faire échouer', () => {
    const verdict = checkRenders(output([], { removed: ['menu', 'flux'] }));

    expect(verdict.failed).toBe(false);
    expect(verdict.annotations).toEqual([
      '::warning::Mesure « menu » absente de la branche (supprimée ou renommée) : plus comparée.',
      '::warning::Mesure « flux » absente de la branche (supprimée ou renommée) : plus comparée.',
    ]);
    expect(verdict.summary).toBe(
      [
        '### Mesures retirées',
        '',
        '- « menu » : présente sur la base, absente de la branche (supprimée ou renommée).',
        '- « flux » : présente sur la base, absente de la branche (supprimée ou renommée).',
        '',
      ].join('\n'),
    );
  });

  it('note une nouvelle mesure, sans référence sur la base', () => {
    const verdict = checkRenders(output([], { added: ['agenda'] }));

    expect(verdict.failed).toBe(false);
    expect(verdict.annotations).toEqual([
      '::notice::Nouvelle mesure « agenda » : pas de référence sur la base.',
    ]);
    expect(verdict.summary).toBe('');
  });

  it('garde l’échec d’une hausse à côté d’une mesure retirée', () => {
    const verdict = checkRenders(output([entry('flux', 10, 11)], { removed: ['menu'] }));

    expect(verdict.failed).toBe(true);
    expect(verdict.annotations).toEqual([
      '::error::Rendus en hausse pour « flux » : 10 → 11 (+1).',
      '::warning::Mesure « menu » absente de la branche (supprimée ou renommée) : plus comparée.',
    ]);
  });

  it('sans référence (la base n’a pas encore de mesure), réussit et le dit', () => {
    const verdict = checkRenders(null);

    expect(verdict.failed).toBe(false);
    expect(verdict.annotations).toEqual([
      '::notice::Pas de référence sur la base : les rendus sont mesurés sans comparaison.',
    ]);
  });
});

describe('rendus sans référence', () => {
  it('résume en Markdown les mesures de la branche, lues dans current.perf', () => {
    const perf = [
      JSON.stringify({ metadata: { branch: 'feat/31', commitHash: 'abc' } }),
      JSON.stringify({ name: 'discussion de 500 messages', meanCount: 14, meanDuration: 1234.56 }),
      JSON.stringify({ name: 'menu', meanCount: 6.5, meanDuration: 80 }),
      '',
    ].join('\n');

    expect(rendersWithoutBaseline(perf)).toBe(
      [
        '### Rendus (Reassure)',
        '',
        'Pas de référence sur la base : mesures de la branche seule.',
        '',
        '| Mesure | Rendus | Durée moyenne |',
        '| --- | ---: | ---: |',
        '| discussion de 500 messages | 14 | 1 234,6 ms |',
        '| menu | 6,5 | 80,0 ms |',
        '',
      ].join('\n'),
    );
  });
});

describe('taille du bundle', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'perf-report-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function write(file: string, bytes: number): void {
    const full = path.join(dir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, Buffer.alloc(bytes));
  }

  it('compte à part le code JavaScript (_expo/static/js) et l’ensemble de l’export', () => {
    write('_expo/static/js/android/entry-abc.hbc', 3000);
    write('_expo/static/js/android/chunk.hbc', 500);
    write('assets/icon.png', 1000);
    write('metadata.json', 20);

    expect(measureBundle(dir)).toEqual({ js: 3500, total: 4520 });
  });

  it('signale une hausse de plus de 10 % du JavaScript, sans faire échouer', () => {
    const verdict = checkBundle(
      { js: 1_000_000, total: 2_000_000 },
      { js: 1_100_001, total: 2_100_001 },
    );

    expect(verdict.annotations).toEqual([
      '::warning::Le bundle JavaScript grossit de 10,0 % : 976,6 Kio → 1 074,2 Kio.',
    ]);
  });

  it('ne dit rien jusqu’à 10 % de hausse, ni pour une baisse', () => {
    expect(checkBundle({ js: 1000, total: 2000 }, { js: 1100, total: 2100 }).annotations).toEqual(
      [],
    );
    expect(checkBundle({ js: 1000, total: 2000 }, { js: 500, total: 900 }).annotations).toEqual([]);
  });

  it('résume les deux tailles et leur écart en Markdown', () => {
    const verdict = checkBundle(
      { js: 2_097_152, total: 4_194_304 },
      { js: 2_202_010, total: 4_194_304 },
    );

    expect(verdict.summary).toBe(
      [
        '### Taille du bundle Android',
        '',
        '| | Base | Branche | Écart |',
        '| --- | ---: | ---: | ---: |',
        '| JavaScript (Hermes) | 2 048,0 Kio | 2 150,4 Kio | +5,0 % |',
        '| Export entier | 4 096,0 Kio | 4 096,0 Kio | 0,0 % |',
        '',
        'Une hausse de plus de 10 % du JavaScript est signalée, sans faire échouer.',
        '',
      ].join('\n'),
    );
  });

  it('sans base, donne la taille de la branche seule', () => {
    const verdict = checkBundle(null, { js: 1024, total: 2048 });

    expect(verdict.annotations).toEqual([]);
    expect(verdict.summary).toContain('| JavaScript (Hermes) | — | 1,0 Kio | — |');
  });
});
