import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import {
  DOCUMENT_NAME_HEADER,
  DOCUMENT_PASSWORD_MESSAGE,
  DOCUMENT_TOO_COMPLEX_MESSAGE,
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNREADABLE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  DOCUMENTS_BUSY_MESSAGE,
  documentKindSchema,
  documentSchema,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_NAME_LENGTH,
  PDF_PASSWORD_MESSAGE,
} from './documents';

const DOCUMENT_ID = '00000000-0000-4000-8000-000000000001';

/** A document as the server answers it once stored. */
const pdf = { id: DOCUMENT_ID, name: 'contrat.pdf', kind: 'pdf', bytes: 1234, pages: 12 };

describe('document limits and messages', () => {
  it('pins the heaviest document, the longest name and the header that carries it', () => {
    expect(MAX_DOCUMENT_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_DOCUMENT_NAME_LENGTH).toBe(200);
    expect(DOCUMENT_NAME_HEADER).toBe('x-document-name');
  });

  it('pins the messages the owner reads under the field', () => {
    expect(DOCUMENT_TOO_LARGE_MESSAGE).toBe('Ce document dépasse 20 Mo.');
    expect(PDF_PASSWORD_MESSAGE).toBe(
      'Ce PDF est protégé par un mot de passe : Murphy ne peut pas le lire.',
    );
    expect(DOCUMENT_PASSWORD_MESSAGE).toBe(
      'Ce document est protégé par un mot de passe : Murphy ne peut pas le lire.',
    );
    expect(DOCUMENT_UNSUPPORTED_MESSAGE).toBe(
      'Ce type de fichier n’est pas pris en charge (PDF, Word, tableur ou texte).',
    );
    expect(DOCUMENT_UNREADABLE_MESSAGE).toBe(
      'Ce document est illisible : Murphy ne peut pas le lire.',
    );
    expect(DOCUMENT_TOO_COMPLEX_MESSAGE).toBe(
      'Ce document est trop complexe : Murphy ne peut pas le lire.',
    );
    expect(DOCUMENTS_BUSY_MESSAGE).toBe(
      'Murphy lit déjà plusieurs documents : réessayez dans un instant.',
    );
  });
});

describe('documentKindSchema', () => {
  it('knows the five kinds of documents', () => {
    expect(documentKindSchema.options).toEqual(['pdf', 'pdf-scanned', 'word', 'sheet', 'text']);
  });
});

describe('documentSchema', () => {
  it.each([
    ['a PDF and its pages', pdf],
    ['a sheet and its sheets', { ...pdf, kind: 'sheet', pages: undefined, sheets: 3 }],
    [
      'a text, without pages nor sheets',
      { id: DOCUMENT_ID, name: 'a.txt', kind: 'text', bytes: 1 },
    ],
    ['the heaviest document', { ...pdf, bytes: MAX_DOCUMENT_BYTES }],
  ])('accepts %s', (_name, document) => {
    expect(documentSchema.parse(document)).toEqual(document);
  });

  it.each([
    ['an id that is not a uuid', { id: '42' }],
    ['an unknown kind', { kind: 'image' }],
    ['an empty name', { name: '' }],
    ['a name too long', { name: 'a'.repeat(MAX_DOCUMENT_NAME_LENGTH + 1) }],
    ['an empty document', { bytes: 0 }],
    ['a document too heavy', { bytes: MAX_DOCUMENT_BYTES + 1 }],
    ['no page', { pages: 0 }],
    ['a fractional count of sheets', { sheets: 1.5 }],
  ])('refuses %s', (_name, change) => {
    expect(() => documentSchema.parse({ ...pdf, ...change })).toThrow(ZodError);
  });
});
