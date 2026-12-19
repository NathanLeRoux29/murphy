import type { DocumentFile } from '@murphy/shared';

import {
  documentDetails,
  documentLabel,
  documentMediaType,
  documentSize,
  middleCut,
} from '../../src/format/documents';

function doc(fields: Partial<DocumentFile>): DocumentFile {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'contrat.pdf',
    kind: 'pdf',
    bytes: 1000,
    ...fields,
  };
}

describe('taille d’un document', () => {
  it.each([
    [1, '1 Ko'],
    [512, '1 Ko'],
    [2048, '2 Ko'],
    [38 * 1024, '38 Ko'],
    [1023 * 1024, '1023 Ko'],
    // Arrondi à 1024 Ko : dit en Mo.
    [1024 * 1024 - 1, '1 Mo'],
    [1024 * 1024, '1 Mo'],
    [Math.round(1.2 * 1024 * 1024), '1,2 Mo'],
    [Math.round(1.25 * 1024 * 1024), '1,3 Mo'],
    [20 * 1024 * 1024, '20 Mo'],
  ])('%d octets : « %s »', (bytes, expected) => {
    expect(documentSize(bytes)).toBe(expected);
  });
});

describe('ligne grise d’une carte', () => {
  it.each<[string, Partial<DocumentFile>, string]>([
    ['un PDF', { kind: 'pdf', pages: 12 }, 'PDF · 12 pages'],
    ['un PDF d’une page', { kind: 'pdf', pages: 1 }, 'PDF · 1 page'],
    ['un PDF scanné', { kind: 'pdf-scanned', pages: 14 }, 'PDF scanné · 14 pages'],
    ['un Word qui dit ses pages', { kind: 'word', pages: 4 }, 'Word · 4 pages'],
    ['un Word qui ne les dit pas', { kind: 'word' }, 'Word'],
    ['un tableur', { kind: 'sheet', sheets: 3 }, 'Tableur · 3 feuilles'],
    ['un .csv', { kind: 'sheet', sheets: 1 }, 'Tableur · 1 feuille'],
    ['un texte', { kind: 'text', bytes: 2048 }, 'Texte · 2 Ko'],
    ['un PDF sans nombre de pages', { kind: 'pdf' }, 'PDF'],
    ['un tableur sans nombre de feuilles', { kind: 'sheet' }, 'Tableur'],
  ])('%s', (_case, fields, expected) => {
    expect(documentDetails(doc(fields))).toBe(expected);
  });
});

describe('ce que dit le lecteur d’écran d’une carte', () => {
  it('son nom, son type et sa taille', () => {
    expect(documentLabel(doc({ name: 'contrat-location-2026.pdf', pages: 12 }))).toBe(
      'contrat-location-2026.pdf, PDF, 12 pages',
    );
    expect(documentLabel(doc({ name: 'idees.md', kind: 'text', bytes: 2048 }))).toBe(
      'idees.md, Texte, 2 Ko',
    );
    expect(documentLabel(doc({ name: 'cr.docx', kind: 'word' }))).toBe('cr.docx, Word');
  });
});

describe('type de fichier donné à l’appli qui l’ouvre', () => {
  it.each<[string, Partial<DocumentFile>, string]>([
    ['un PDF', { name: 'a.pdf', kind: 'pdf' }, 'application/pdf'],
    ['un PDF scanné', { name: 'scan', kind: 'pdf-scanned' }, 'application/pdf'],
    [
      'un Word',
      { name: 'cr.DOCX', kind: 'word' },
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    [
      'un Word sans extension',
      { name: 'compte-rendu', kind: 'word' },
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    [
      'un xlsx',
      { name: 'budget.xlsx', kind: 'sheet' },
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    [
      'un ods',
      { name: 'budget.ods', kind: 'sheet' },
      'application/vnd.oasis.opendocument.spreadsheet',
    ],
    ['un csv', { name: 'comptes.csv', kind: 'sheet' }, 'text/csv'],
    ['un tsv', { name: 'comptes.tsv', kind: 'sheet' }, 'text/tab-separated-values'],
    [
      'un tableur sans extension connue',
      { name: 'budget', kind: 'sheet' },
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    ['un texte', { name: 'notes.txt', kind: 'text' }, 'text/plain'],
    ['un Markdown, lu comme un texte', { name: 'idees.md', kind: 'text' }, 'text/plain'],
  ])('%s', (_case, fields, expected) => {
    expect(documentMediaType(doc(fields))).toBe(expected);
  });
});

describe('nom coupé au milieu', () => {
  it('garde un nom assez court', () => {
    expect(middleCut('contrat-location-2026.pdf', 30)).toBe('contrat-location-2026.pdf');
    expect(middleCut('a'.repeat(26) + '.pdf', 30)).toBe('a'.repeat(26) + '.pdf');
  });

  it('coupe un nom trop long au milieu, en gardant la fin et l’extension', () => {
    expect(middleCut('releve-de-compte-bancaire-novembre-decembre.pdf', 30)).toBe(
      'releve-de-compte-banca…bre.pdf',
    );
    expect(middleCut('releve-de-compte-bancaire-novembre-decembre.pdf', 30)).toHaveLength(30);
  });

  it('sans extension, garde la fin du nom', () => {
    expect(middleCut('un-nom-sans-extension-beaucoup-trop-long', 20)).toBe('un-nom-sans-ext…long');
  });

  it('une extension trop longue compte comme une partie du nom', () => {
    expect(middleCut(`nom.${'x'.repeat(40)}`, 20)).toBe('nom.xxxxxxxxxxx…xxxx');
  });

  it('ne coupe pas un caractère en deux', () => {
    expect(middleCut('😀'.repeat(40) + '.pdf', 20)).toBe('😀'.repeat(12) + '…😀😀😀.pdf');
  });
});
