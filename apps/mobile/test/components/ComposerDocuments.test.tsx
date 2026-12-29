import {
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  DOCUMENTS_BUSY_MESSAGE,
  MAX_DOCUMENT_BYTES,
  PDF_PASSWORD_MESSAGE,
  type DocumentFile,
} from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ApiError } from '../../src/api/errors';
import { Composer } from '../../src/components/Composer';
import type { PickedFile } from '../../src/documents/accepted';
import { pickDocuments } from '../../src/documents/picker';
import { uploadPickedDocument } from '../../src/documents/upload';
import { deletePickedCopy, type LocalPhoto } from '../../src/photos/files';
import { pickFromGallery } from '../../src/photos/picker';
import { preparePhoto } from '../../src/photos/prepare';
import type { Share } from '../../src/share/store';
import { colors, MIN_TOUCH } from '../../src/theme';

jest.mock('../../src/documents/picker', () => ({ pickDocuments: jest.fn() }));
jest.mock('../../src/documents/upload', () => ({ uploadPickedDocument: jest.fn() }));
jest.mock('../../src/photos/picker', () => ({ takePhoto: jest.fn(), pickFromGallery: jest.fn() }));
jest.mock('../../src/photos/prepare', () => ({
  ...jest.requireActual<object>('../../src/photos/prepare'),
  preparePhoto: jest.fn(),
}));
jest.mock('../../src/photos/files', () => ({
  deletePhotoFile: jest.fn(),
  deletePickedCopy: jest.fn(),
}));

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 800 },
  insets: { top: 24, bottom: 16, left: 0, right: 0 },
};

function file(name: string, size: number | null = 1_258_291): PickedFile {
  return { uri: `file:///cache/DocumentPicker/${name}`, name, mimeType: null, size };
}

function stored(name: string, fields: Partial<DocumentFile> = {}): DocumentFile {
  return {
    id: `00000000-0000-4000-8000-${String(name.length).padStart(12, '0')}`,
    name,
    kind: 'pdf',
    bytes: 1_258_291,
    pages: 12,
    ...fields,
  };
}

/** An upload the test ends by hand. */
interface Upload {
  file: PickedFile;
  signal: AbortSignal;
  resolve(document: DocumentFile): void;
  reject(error: unknown): void;
}

let uploads: Upload[] = [];

async function finishUploads(): Promise<void> {
  const pending = uploads;
  uploads = [];
  await act(async () => {
    for (const item of pending) item.resolve(stored(item.file.name));
    await Promise.resolve();
  });
}

let announce: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  uploads = [];
  jest.mocked(uploadPickedDocument).mockImplementation(
    (picked, signal) =>
      new Promise((resolve, reject) => {
        uploads.push({ file: picked, signal, resolve, reject });
      }),
  );
  jest.mocked(pickDocuments).mockResolvedValue([file('contrat-location-2026.pdf')]);
  jest
    .mocked(preparePhoto)
    .mockImplementation((uri) =>
      Promise.resolve({ uri: uri.replace('origine', 'reduite'), width: 1600, height: 1200 }),
    );
  jest
    .mocked(pickFromGallery)
    .mockResolvedValue({ kind: 'picked', uris: ['file:///cache/origine-a.jpg'] });
  announce = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => undefined);
});

type OnSend = jest.Mock<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>;

async function renderComposer(onSend: OnSend = jest.fn<boolean, Parameters<OnSend>>(() => true)) {
  await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <Composer replying={false} onSend={onSend} onStop={jest.fn()} />
    </SafeAreaProvider>,
  );
  return { onSend };
}

function addButton() {
  return screen.getByRole('button', { name: 'Ajouter une pièce jointe' });
}

function sendButton() {
  return screen.getByRole('button', { name: 'Envoyer' });
}

async function choose(choice: string): Promise<void> {
  await fireEvent.press(addButton());
  await fireEvent.press(screen.getByRole('button', { name: choice }));
  await act(async () => {
    await Promise.resolve();
  });
}

async function addDocument(): Promise<void> {
  await choose('Choisir un document');
}

function announced(): string[] {
  return announce.mock.calls.map(([text]) => text as string);
}

describe('panneau « Ajouter une pièce jointe »', () => {
  it('titre, places restantes et trois lignes, « Choisir un document » avec sa feuille de texte', async () => {
    await renderComposer();
    expect(addButton()).toHaveStyle({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });

    await fireEvent.press(addButton());

    const sheet = within(screen.getByTestId('add-photo-sheet'));
    expect(sheet.getByRole('header', { name: 'Ajouter une pièce jointe' })).toBeOnTheScreen();
    expect(sheet.getByText('Encore 3 pièces jointes')).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Prendre une photo' })).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Choisir dans la galerie' })).toBeOnTheScreen();
    const documents = sheet.getByRole('button', { name: 'Choisir un document' });
    expect(
      within(documents).getByTestId('add-document-icon', { includeHiddenElements: true }),
    ).toBeTruthy();
  });

  it('« Encore 1 pièce jointe » au singulier', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('a.pdf'), file('b.pdf')]);
    await renderComposer();
    await addDocument();

    await fireEvent.press(addButton());

    expect(screen.getByText('Encore 1 pièce jointe')).toBeOnTheScreen();
  });
});

describe('document en attente', () => {
  it('part au serveur dès qu’il est choisi, avec une roue ; l’envoi attend la fin', async () => {
    const { onSend } = await renderComposer();

    await addDocument();

    expect(uploadPickedDocument).toHaveBeenCalledWith(
      file('contrat-location-2026.pdf'),
      expect.any(AbortSignal),
    );
    expect(screen.getByTestId('pending-document-0-busy')).toBeOnTheScreen();
    expect(screen.getByText('contrat-location-2026.pdf')).toBeOnTheScreen();
    expect(screen.getByText('1,2 Mo')).toBeOnTheScreen();
    expect(screen.getByText('1/3')).toBeOnTheScreen();
    expect(sendButton()).toBeDisabled();
    expect(
      screen.getByLabelText('contrat-location-2026.pdf, 1,2 Mo, en cours d’envoi'),
    ).toBeOnTheScreen();

    await finishUploads();

    expect(screen.queryByTestId('pending-document-0-busy')).toBeNull();
    expect(screen.getByLabelText('contrat-location-2026.pdf, PDF, 1,2 Mo')).toBeOnTheScreen();
    expect(sendButton()).toBeEnabled();
    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalledWith('', [], [stored('contrat-location-2026.pdf')]);
    expect(screen.queryByText('contrat-location-2026.pdf')).toBeNull();
  });

  it('suit la maquette : vignette large, tuile violette, nom sur deux lignes', async () => {
    await renderComposer();
    await addDocument();

    expect(screen.getByTestId('pending-document-0')).toHaveStyle({
      width: 160,
      height: 64,
      borderColor: colors.borderStrong,
      backgroundColor: colors.userBubble,
    });
    expect(screen.getByTestId('pending-document-0-tile')).toHaveStyle({
      width: 32,
      height: 32,
      backgroundColor: colors.accentDim,
    });
    const name = screen.getByText('contrat-location-2026.pdf');
    expect(name).toHaveProp('numberOfLines', 2);
    expect(name).toHaveStyle({ fontSize: 12, color: colors.textStrong });
  });

  it('un nom trop long est coupé au milieu, l’extension gardée', async () => {
    jest
      .mocked(pickDocuments)
      .mockResolvedValue([file('releve-de-compte-bancaire-novembre-decembre.pdf')]);
    await renderComposer();

    await addDocument();

    expect(screen.getByText('releve-de-compte-banca…bre.pdf')).toBeOnTheScreen();
  });

  it('la croix retire le document et arrête son envoi', async () => {
    await renderComposer();
    await addDocument();

    await fireEvent.press(screen.getByRole('button', { name: 'Retirer le document 1' }));

    expect(uploads[0]?.signal.aborted).toBe(true);
    expect(screen.queryByText('contrat-location-2026.pdf')).toBeNull();
    expect(announced()).toContain('Document 1 retiré');
    // Its answer, arriving later, brings nothing back.
    await finishUploads();
    expect(screen.queryByText('contrat-location-2026.pdf')).toBeNull();
  });

  it('le compteur compte photos et documents ; la croix d’un document dit sa place', async () => {
    await renderComposer();
    await choose('Choisir dans la galerie');
    await addDocument();
    await finishUploads();

    expect(screen.getByText('2/3')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Retirer la photo 1' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Retirer le document 2' })).toBeOnTheScreen();
  });

  it('envoie photos et documents ensemble', async () => {
    const { onSend } = await renderComposer();
    await choose('Choisir dans la galerie');
    await addDocument();
    await finishUploads();

    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Résume');
    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalledWith(
      'Résume',
      [{ uri: 'file:///cache/reduite-a.jpg', width: 1600, height: 1200 }],
      [stored('contrat-location-2026.pdf')],
    );
  });

  describe('annonce de l’envoi au lecteur d’écran, selon les pièces jointes', () => {
    async function sendWith(names: string[], photo: boolean): Promise<string[]> {
      jest.mocked(pickDocuments).mockResolvedValue(names.map((name) => file(name)));
      await renderComposer();
      if (photo) await choose('Choisir dans la galerie');
      if (names.length > 0) await addDocument();
      await finishUploads();
      await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Lis');
      await fireEvent.press(sendButton());
      return announced().filter((text) => text.startsWith('Envoi'));
    }

    it('un document : « Envoi du document »', async () => {
      await expect(sendWith(['a.pdf'], false)).resolves.toEqual(['Envoi du document']);
    });

    it('plusieurs documents : « Envoi des documents »', async () => {
      await expect(sendWith(['a.pdf', 'b.pdf'], false)).resolves.toEqual(['Envoi des documents']);
    });

    it('photo et document : « Envoi des pièces jointes »', async () => {
      await expect(sendWith(['a.pdf'], true)).resolves.toEqual(['Envoi des pièces jointes']);
    });

    it('du texte seul : rien n’est annoncé', async () => {
      await expect(sendWith([], false)).resolves.toEqual([]);
    });
  });

  it('à 3 pièces jointes : « + » grisé, « 3 pièces jointes au plus. », vignette carrée à l’icône seule', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('a.pdf'), file('b.pdf'), file('c.pdf')]);
    await renderComposer();

    await addDocument();

    expect(screen.getByText('3/3')).toBeOnTheScreen();
    expect(addButton()).toBeDisabled();
    expect(addButton()).toHaveProp('accessibilityHint', '3 pièces jointes au plus');
    expect(screen.getByText('3 pièces jointes au plus.')).toHaveStyle({
      color: colors.textSecondary,
    });
    expect(screen.getByTestId('pending-document-0')).toHaveStyle({ width: 64, height: 64 });
    expect(screen.queryByText('a.pdf')).toBeNull();
    expect(screen.getByLabelText('a.pdf, 1,2 Mo, en cours d’envoi')).toBeOnTheScreen();
  });

  it('plus de documents que de places : les premiers seulement, les autres copies effacées', async () => {
    jest
      .mocked(pickDocuments)
      .mockResolvedValue([file('a.pdf'), file('b.pdf'), file('c.pdf'), file('d.pdf')]);
    await renderComposer();
    await choose('Choisir dans la galerie');

    await addDocument();

    expect(jest.mocked(uploadPickedDocument).mock.calls.map(([picked]) => picked.name)).toEqual([
      'a.pdf',
      'b.pdf',
    ]);
    expect(deletePickedCopy).toHaveBeenCalledWith(file('c.pdf').uri);
    expect(deletePickedCopy).toHaveBeenCalledWith(file('d.pdf').uri);
    expect(screen.getByText('3 pièces jointes au plus.')).toBeOnTheScreen();
  });

  it('un choix annulé n’ajoute rien', async () => {
    jest.mocked(pickDocuments).mockResolvedValue(null);
    await renderComposer();

    await addDocument();

    expect(uploadPickedDocument).not.toHaveBeenCalled();
    expect(screen.queryByText('0/3')).toBeNull();
  });
});

describe('erreurs sous le champ', () => {
  async function expectNotice(text: string) {
    const notice = await screen.findByText(text);
    expect(notice).toHaveStyle({ color: colors.dangerSoft });
    expect(announced()).toContain(text);
  }

  it('trop lourd : rien n’est envoyé, la copie est effacée', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('gros.pdf', MAX_DOCUMENT_BYTES + 1)]);
    await renderComposer();

    await addDocument();

    await expectNotice(DOCUMENT_TOO_LARGE_MESSAGE);
    expect(uploadPickedDocument).not.toHaveBeenCalled();
    expect(deletePickedCopy).toHaveBeenCalledWith(file('gros.pdf').uri);
    expect(screen.queryByText('gros.pdf')).toBeNull();
  });

  it('type refusé', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('photo.heic')]);
    await renderComposer();

    await addDocument();

    await expectNotice(DOCUMENT_UNSUPPORTED_MESSAGE);
  });

  it('PDF protégé, vu par le serveur : la vignette s’en va avec le message', async () => {
    await renderComposer();
    await addDocument();

    await act(async () => {
      uploads[0]?.reject(
        new ApiError({
          kind: 'server',
          status: 400,
          code: 'invalid_request',
          message: PDF_PASSWORD_MESSAGE,
        }),
      );
      await Promise.resolve();
    });

    await expectNotice(PDF_PASSWORD_MESSAGE);
    expect(screen.queryByText('contrat-location-2026.pdf')).toBeNull();
    expect(screen.queryByText('1/3')).toBeNull();
  });

  it('serveur occupé (503) : « Murphy lit déjà plusieurs documents… »', async () => {
    await renderComposer();
    await addDocument();

    await act(async () => {
      uploads[0]?.reject(
        new ApiError({
          kind: 'server',
          status: 503,
          code: 'internal',
          message: DOCUMENTS_BUSY_MESSAGE,
        }),
      );
      await Promise.resolve();
    });

    await expectNotice(DOCUMENTS_BUSY_MESSAGE);
  });

  it('copie illisible : « Ce document n’a pas pu être lu. »', async () => {
    await renderComposer();
    await addDocument();

    await act(async () => {
      uploads[0]?.reject(new Error('absent'));
      await Promise.resolve();
    });

    await expectNotice('Ce document n’a pas pu être lu.');
  });

  it('le message s’en va dès qu’on écrit', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('photo.heic')]);
    await renderComposer();
    await addDocument();
    await screen.findByText(DOCUMENT_UNSUPPORTED_MESSAGE);

    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'a');

    expect(screen.queryByText(DOCUMENT_UNSUPPORTED_MESSAGE)).toBeNull();
  });
});

describe('fichiers partagés vers Murphy', () => {
  function shared(name: string, mimeType: string | null = null): PickedFile {
    return { uri: `content://partage/${name}`, name, mimeType, size: 2048 };
  }

  async function renderWithShare(files: readonly PickedFile[] | null) {
    const onIncomingTaken = jest.fn();
    const onSend = jest.fn<boolean, Parameters<OnSend>>(() => true);
    const tree = (share: Share | null) => (
      <SafeAreaProvider initialMetrics={METRICS}>
        <Composer
          replying={false}
          onSend={onSend}
          onStop={jest.fn()}
          incoming={share}
          onIncomingTaken={onIncomingTaken}
        />
      </SafeAreaProvider>
    );
    const view = await render(tree(files === null ? null : { files }));
    return {
      onIncomingTaken,
      onSend,
      share: async (next: readonly PickedFile[], text?: string) => {
        await view.rerender(tree({ files: next, ...(text !== undefined && { text }) }));
        await act(async () => {
          await Promise.resolve();
        });
      },
    };
  }

  it('les documents partagés arrivent en attente dans le champ, le brouillon gardé', async () => {
    const { share, onIncomingTaken } = await renderWithShare(null);
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Brouillon');

    await share([shared('Bilan.pdf', 'application/pdf')]);

    expect(onIncomingTaken).toHaveBeenCalledTimes(1);
    expect(uploadPickedDocument).toHaveBeenCalledWith(
      shared('Bilan.pdf', 'application/pdf'),
      expect.any(AbortSignal),
    );
    expect(screen.getByText('Bilan.pdf')).toBeOnTheScreen();
    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue('Brouillon');
    // The share's address belongs to the app that shared: it is not deleted.
    expect(deletePickedCopy).not.toHaveBeenCalledWith(shared('Bilan.pdf').uri);
  });

  it('un message prêt (Cuisine, #586) arrive dans le champ vide, sans partir tout seul', async () => {
    const { share, onSend } = await renderWithShare(null);

    await share([], 'Garde cette recette ');

    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue('Garde cette recette ');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('un message prêt s’ajoute après un brouillon, sans l’effacer', async () => {
    const { share } = await renderWithShare(null);
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Brouillon');

    await share([], 'Garde cette recette');

    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue(
      'Brouillon Garde cette recette',
    );
  });

  it('un partage présent au montage est pris aussi', async () => {
    const { onIncomingTaken } = await renderWithShare([shared('Bilan.pdf', 'application/pdf')]);
    await act(async () => {
      await Promise.resolve();
    });

    expect(onIncomingTaken).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Bilan.pdf')).toBeOnTheScreen();
  });

  it('une image partagée devient une photo en attente, à côté des documents', async () => {
    const { share } = await renderWithShare(null);

    await share([shared('photo.jpg', 'image/jpeg'), shared('Bilan.pdf', 'application/pdf')]);

    expect(preparePhoto).toHaveBeenCalledWith('content://partage/photo.jpg');
    expect(jest.mocked(uploadPickedDocument).mock.calls.map(([picked]) => picked.name)).toEqual([
      'Bilan.pdf',
    ]);
    expect(screen.getByText('2/3')).toBeOnTheScreen();
  });

  it('au-delà de 3 fichiers : les 3 premiers, et « 3 pièces jointes au plus. »', async () => {
    const { share } = await renderWithShare(null);

    await share([
      shared('a.pdf'),
      shared('photo.jpg', 'image/jpeg'),
      shared('b.pdf'),
      shared('c.pdf'),
    ]);

    expect(preparePhoto).toHaveBeenCalledTimes(1);
    expect(jest.mocked(uploadPickedDocument).mock.calls.map(([picked]) => picked.name)).toEqual([
      'a.pdf',
      'b.pdf',
    ]);
    expect(screen.getByText('3/3')).toBeOnTheScreen();
    expect(screen.getByText('3 pièces jointes au plus.')).toBeOnTheScreen();
  });

  it('les pièces jointes déjà là gardent leur place', async () => {
    jest.mocked(pickDocuments).mockResolvedValue([file('a.pdf'), file('b.pdf')]);
    const { share } = await renderWithShare(null);
    await addDocument();

    await share([shared('c.pdf'), shared('d.pdf')]);

    expect(jest.mocked(uploadPickedDocument).mock.calls.map(([picked]) => picked.name)).toEqual([
      'a.pdf',
      'b.pdf',
      'c.pdf',
    ]);
  });

  it('un fichier partagé refusé laisse son message sous le champ', async () => {
    const { share } = await renderWithShare(null);

    await share([shared('archive.zip', 'application/zip')]);

    expect(await screen.findByText(DOCUMENT_UNSUPPORTED_MESSAGE)).toBeOnTheScreen();
    expect(uploadPickedDocument).not.toHaveBeenCalled();
  });
});
