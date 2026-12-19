import {
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  MAX_DOCUMENT_BYTES,
} from '@murphy/shared';

import { DOCUMENT_PICKER_TYPES, documentRefusal } from '../../src/documents/accepted';

describe('documents acceptés sur le téléphone', () => {
  it.each([
    ['contrat.pdf', 'application/pdf'],
    ['notes.txt', 'text/plain'],
    ['idees.md', 'text/markdown'],
    ['idees.md', 'application/octet-stream'],
    ['compte-rendu.docx', null],
    ['budget.xlsx', 'application/octet-stream'],
    ['budget.ods', null],
    ['comptes.csv', 'text/comma-separated-values'],
    ['comptes.tsv', null],
    ['RAPPORT.PDF', null],
    // Sans extension, le type donné par le téléphone suffit.
    ['contrat', 'application/pdf'],
    ['tableau', 'text/csv'],
  ])('%s (%s) est accepté', (name, mimeType) => {
    expect(documentRefusal({ name, mimeType, size: 1000 })).toBeNull();
  });

  it.each([
    ['photo.jpg', 'image/jpeg'],
    ['ancien.doc', 'application/msword'],
    ['ancien.xls', 'application/vnd.ms-excel'],
    ['archive.zip', 'application/zip'],
    ['sans-extension', null],
    ['présentation.pptx', null],
  ])('%s (%s) est refusé : type non pris en charge', (name, mimeType) => {
    expect(documentRefusal({ name, mimeType, size: 1000 })).toBe(DOCUMENT_UNSUPPORTED_MESSAGE);
  });

  it('refuse un document de plus de 20 Mo', () => {
    expect(
      documentRefusal({ name: 'gros.pdf', mimeType: null, size: MAX_DOCUMENT_BYTES }),
    ).toBeNull();
    expect(
      documentRefusal({ name: 'gros.pdf', mimeType: null, size: MAX_DOCUMENT_BYTES + 1 }),
    ).toBe(DOCUMENT_TOO_LARGE_MESSAGE);
  });

  it('un poids inconnu n’est pas refusé : le serveur le vérifie', () => {
    expect(documentRefusal({ name: 'a.pdf', mimeType: null, size: null })).toBeNull();
  });

  it('le type passe avant le poids', () => {
    expect(
      documentRefusal({ name: 'film.mp4', mimeType: 'video/mp4', size: MAX_DOCUMENT_BYTES * 5 }),
    ).toBe(DOCUMENT_UNSUPPORTED_MESSAGE);
  });

  it('filtre le sélecteur sur les formats pris en charge', () => {
    expect(DOCUMENT_PICKER_TYPES).toEqual([
      'application/pdf',
      'text/*',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.oasis.opendocument.spreadsheet',
    ]);
  });
});
