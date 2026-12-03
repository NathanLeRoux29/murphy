import type { MemoryFact } from '@murphy/shared';

import type { CalendarDayOf } from '../../src/format/groupByDate';
import {
  factAccessibilityLabel,
  factDate,
  factSource,
  factsOutOf,
  fillRatio,
  memoryFill,
  originLabel,
} from '../../src/format/memory';

/** The calendar day in UTC: the tests do not depend on the time zone of the machine. */
const utcDay: CalendarDayOf = (instant) => ({
  year: instant.getUTCFullYear(),
  monthIndex: instant.getUTCMonth(),
  day: instant.getUTCDate(),
});

const NOW = new Date('2026-12-03T12:00:00.000Z');

function fact(overrides: Partial<MemoryFact> = {}): MemoryFact {
  return {
    id: '3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b',
    text: 'Habite à Grenoble',
    origin: 'said',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-03T10:00:00.000Z',
    conversationId: '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d',
    conversationTitle: 'Marchés du samedi',
    ...overrides,
  };
}

describe('origine d’un fait', () => {
  it.each([
    ['said', 'Dit par toi'],
    ['inferred', 'Déduit par Murphy'],
    ['manual', 'Ajouté par toi'],
  ] as const)('écrit %s en toutes lettres : %s', (origin, label) => {
    expect(originLabel(origin)).toBe(label);
  });
});

describe('date d’un fait', () => {
  it.each([
    ['2026-01-05T12:00:00Z', '5 janv.', '5 janvier'],
    ['2026-02-14T12:00:00Z', '14 févr.', '14 février'],
    ['2026-03-14T12:00:00Z', '14 mars', '14 mars'],
    ['2026-04-02T12:00:00Z', '2 avr.', '2 avril'],
    ['2026-05-08T12:00:00Z', '8 mai', '8 mai'],
    ['2026-06-21T12:00:00Z', '21 juin', '21 juin'],
    ['2026-07-14T12:00:00Z', '14 juil.', '14 juillet'],
    ['2026-08-15T12:00:00Z', '15 août', '15 août'],
    ['2026-09-30T12:00:00Z', '30 sept.', '30 septembre'],
    ['2026-10-31T12:00:00Z', '31 oct.', '31 octobre'],
    ['2026-11-11T12:00:00Z', '11 nov.', '11 novembre'],
    ['2026-12-03T10:00:00Z', '3 déc.', '3 décembre'],
  ])('%s : « %s », « %s »', (iso, short, long) => {
    expect(factDate(iso, 'short', NOW, utcDay)).toBe(short);
    expect(factDate(iso, 'long', NOW, utcDay)).toBe(long);
  });

  it('écrit « 1er » pour le premier du mois', () => {
    expect(factDate('2026-12-01T12:00:00Z', 'short', NOW, utcDay)).toBe('1er déc.');
    expect(factDate('2026-12-01T12:00:00Z', 'long', NOW, utcDay)).toBe('1er décembre');
  });

  it('ajoute l’année quand ce n’est pas l’année en cours', () => {
    expect(factDate('2025-11-30T12:00:00Z', 'short', NOW, utcDay)).toBe('30 nov. 2025');
    expect(factDate('2025-11-30T12:00:00Z', 'long', NOW, utcDay)).toBe('30 novembre 2025');
  });

  it('lit le jour dans le fuseau du téléphone par défaut', () => {
    const local = new Date(2026, 11, 3, 12);
    expect(factDate(local.toISOString(), 'long', local)).toBe('3 décembre');
  });
});

describe('étiquette d’un fait pour les lecteurs d’écran', () => {
  it('dit le fait, son origine et la date de son texte actuel', () => {
    expect(factAccessibilityLabel(fact(), NOW, utcDay)).toBe(
      'Habite à Grenoble. Dit par toi, le 3 décembre.',
    );
  });
});

describe('discussion d’origine', () => {
  it('nomme la discussion où le fait a été appris', () => {
    expect(factSource(fact())).toEqual({
      kind: 'conversation',
      conversationId: '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d',
      title: 'Marchés du samedi',
    });
  });

  it('nomme « Nouvelle discussion » une discussion sans titre', () => {
    expect(factSource(fact({ conversationTitle: null }))).toMatchObject({
      title: 'Nouvelle discussion',
    });
  });

  it('dit qu’un fait ajouté à la main n’a pas de discussion', () => {
    expect(
      factSource(fact({ origin: 'manual', conversationId: null, conversationTitle: null })),
    ).toEqual({ kind: 'manual' });
  });

  it('dit que la discussion d’un fait a été supprimée', () => {
    expect(factSource(fact({ conversationId: null, conversationTitle: null }))).toEqual({
      kind: 'deleted',
    });
  });
});

describe('remplissage de la fiche', () => {
  it.each([
    [0, 'normal'],
    [23, 'normal'],
    [89, 'normal'],
    [90, 'almostFull'],
    [99, 'almostFull'],
    [100, 'full'],
    [101, 'full'],
  ] as const)('%i faits : %s', (count, fill) => {
    expect(memoryFill(count)).toBe(fill);
  });
});

describe('nombre de faits', () => {
  it.each([
    [0, '0 fait sur 100'],
    [1, '1 fait sur 100'],
    [2, '2 faits sur 100'],
    [23, '23 faits sur 100'],
  ])('%i : « %s »', (count, text) => {
    expect(factsOutOf(count)).toBe(text);
  });
});

describe('remplissage en chiffres', () => {
  it.each([
    [0, '0 / 100'],
    [23, '23 / 100'],
    [100, '100 / 100'],
  ])('%i : « %s »', (count, text) => {
    expect(fillRatio(count)).toBe(text);
  });
});
