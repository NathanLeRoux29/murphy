import * as DocumentPicker from 'expo-document-picker';

import { DOCUMENT_PICKER_TYPES } from '../../src/documents/accepted';
import { pickDocuments } from '../../src/documents/picker';

jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));

const getDocumentAsync = jest.mocked(DocumentPicker.getDocumentAsync);

beforeEach(() => {
  getDocumentAsync.mockReset();
});

describe('choix de documents', () => {
  it('ouvre le sélecteur d’Android sur les formats pris en charge, plusieurs à la fois, copiés dans le cache', async () => {
    getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });

    await pickDocuments();

    expect(getDocumentAsync).toHaveBeenCalledWith({
      type: [...DOCUMENT_PICKER_TYPES],
      multiple: true,
      copyToCacheDirectory: true,
    });
  });

  it('rend les fichiers choisis, dans l’ordre, avec leur nom, leur type et leur poids', async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        {
          uri: 'file:///cache/a.pdf',
          name: 'a.pdf',
          size: 1200,
          mimeType: 'application/pdf',
          lastModified: 0,
        },
        { uri: 'file:///cache/b.md', name: 'b.md', lastModified: 0 },
      ],
    });

    await expect(pickDocuments()).resolves.toEqual([
      { uri: 'file:///cache/a.pdf', name: 'a.pdf', size: 1200, mimeType: 'application/pdf' },
      { uri: 'file:///cache/b.md', name: 'b.md', size: null, mimeType: null },
    ]);
  });

  it('rend null quand le choix est annulé, ou vide', async () => {
    getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });
    await expect(pickDocuments()).resolves.toBeNull();

    getDocumentAsync.mockResolvedValue({ canceled: false, assets: [] });
    await expect(pickDocuments()).resolves.toBeNull();
  });
});
