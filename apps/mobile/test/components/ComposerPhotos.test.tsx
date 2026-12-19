import type { DocumentFile } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Composer } from '../../src/components/Composer';
import { deletePhotoFile, deletePickedCopy, type LocalPhoto } from '../../src/photos/files';
import { pickFromGallery, takePhoto } from '../../src/photos/picker';
import { PhotoPreparationError, preparePhoto } from '../../src/photos/prepare';
import { MIN_TOUCH } from '../../src/theme';

jest.mock('../../src/photos/picker', () => ({
  takePhoto: jest.fn(),
  pickFromGallery: jest.fn(),
}));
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

/** A preparation the test ends by hand. */
interface Pending {
  uri: string;
  resolve(photo: LocalPhoto): void;
  reject(error: unknown): void;
}

let preparations: Pending[] = [];

function prepared(uri: string): LocalPhoto {
  return { uri: uri.replace('origine', 'reduite'), width: 1600, height: 1200 };
}

/** Ends every preparation under way, each with its reduced copy. */
async function finishPreparations(): Promise<void> {
  const pending = preparations;
  preparations = [];
  await act(async () => {
    for (const item of pending) item.resolve(prepared(item.uri));
    await Promise.resolve();
  });
}

function picked(...names: string[]) {
  return {
    kind: 'picked' as const,
    uris: names.map((name) => `file:///cache/origine-${name}.jpg`),
  };
}

let announce: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  preparations = [];
  jest.mocked(preparePhoto).mockImplementation(
    (uri) =>
      new Promise((resolve, reject) => {
        preparations.push({ uri, resolve, reject });
      }),
  );
  jest.mocked(pickFromGallery).mockResolvedValue(picked('a'));
  jest.mocked(takePhoto).mockResolvedValue(picked('camera'));
  announce = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => undefined);
});

async function renderComposer(
  onSend = jest.fn<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>(() => true),
) {
  const view = await render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <Composer replying={false} onSend={onSend} onStop={jest.fn()} />
    </SafeAreaProvider>,
  );
  return { onSend, ...view };
}

function addButton() {
  return screen.getByRole('button', { name: 'Ajouter une pièce jointe' });
}

function thumbnail(name: string) {
  return screen.getByRole('button', { name: `${name}, la voir en grand` });
}

function sendButton() {
  return screen.getByRole('button', { name: 'Envoyer' });
}

/** Opens the panel, then touches one of its two choices. */
async function add(choice: 'Prendre une photo' | 'Choisir dans la galerie'): Promise<void> {
  await fireEvent.press(addButton());
  await fireEvent.press(screen.getByRole('button', { name: choice }));
  await act(async () => {
    await Promise.resolve();
  });
}

function announced(): string[] {
  return announce.mock.calls.map(([text]) => text as string);
}

describe('ajout d’une photo', () => {
  it('« + » de 44 px ouvre le panneau, qui rappelle les places restantes', async () => {
    await renderComposer();

    expect(addButton()).toHaveStyle({ minWidth: MIN_TOUCH, minHeight: MIN_TOUCH });
    await fireEvent.press(addButton());

    const sheet = within(screen.getByTestId('add-photo-sheet'));
    expect(sheet.getByRole('header', { name: 'Ajouter une pièce jointe' })).toBeOnTheScreen();
    expect(sheet.getByText('Encore 3 pièces jointes')).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Prendre une photo' })).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Choisir dans la galerie' })).toBeOnTheScreen();
  });

  it('galerie : ferme le panneau, limite le choix aux places restantes, et prépare la photo', async () => {
    await renderComposer();

    await add('Choisir dans la galerie');

    expect(screen.queryByTestId('add-photo-sheet')).toBeNull();
    expect(pickFromGallery).toHaveBeenCalledWith(3);
    expect(preparePhoto).toHaveBeenCalledWith('file:///cache/origine-a.jpg');
    expect(screen.getByTestId('pending-photo-0-preparing')).toBeOnTheScreen();
    // La photo choisie se voit déjà, voilée, sous la roue.
    expect(screen.getByTestId('pending-photo-0-preview')).toHaveProp('source', {
      uri: 'file:///cache/origine-a.jpg',
    });
    expect(announced()).toContain('Photo ajoutée, 1 sur 3');

    await finishPreparations();
    expect(screen.queryByTestId('pending-photo-0-preparing')).toBeNull();
    expect(thumbnail('Photo 1 sur 1')).toBeOnTheScreen();
    expect(screen.getByTestId('pending-photo-0-image')).toHaveProp('source', {
      uri: 'file:///cache/reduite-a.jpg',
    });

    await add('Choisir dans la galerie');
    expect(pickFromGallery).toHaveBeenLastCalledWith(2);
  });

  it('appareil photo : une photo, préparée de même', async () => {
    await renderComposer();

    await add('Prendre une photo');
    await finishPreparations();

    expect(takePhoto).toHaveBeenCalledTimes(1);
    expect(thumbnail('Photo 1 sur 1')).toBeOnTheScreen();
  });

  it('compte les photos : « 1/3 », lu « 1 pièce jointe sur 3 », puis « 2 pièces jointes sur 3 »', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b'));

    await add('Choisir dans la galerie');

    const counter = screen.getByLabelText('2 pièces jointes sur 3');
    expect(counter).toHaveTextContent('2/3');
    expect(announced()).toEqual(['Photo ajoutée, 1 sur 3', 'Photo ajoutée, 2 sur 3']);
  });

  it('à 3 photos, « + » est grisé et une ligne dit « 3 pièces jointes au plus. »', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b', 'c'));

    await add('Choisir dans la galerie');

    expect(addButton()).toBeDisabled();
    expect(addButton()).toHaveProp('accessibilityHint', '3 pièces jointes au plus');
    expect(screen.getByText('3 pièces jointes au plus.')).toBeOnTheScreen();
  });

  it('un sélecteur qui ignore la limite : garde les premières, efface les copies des autres', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b', 'c', 'd'));

    await add('Choisir dans la galerie');

    expect(jest.mocked(preparePhoto).mock.calls.map(([uri]) => uri)).toEqual([
      'file:///cache/origine-a.jpg',
      'file:///cache/origine-b.jpg',
      'file:///cache/origine-c.jpg',
    ]);
    expect(deletePickedCopy).toHaveBeenCalledWith('file:///cache/origine-d.jpg');
  });

  it('un seul sélecteur à la fois : un second choix pendant le premier est ignoré', async () => {
    let choose: (result: Awaited<ReturnType<typeof pickFromGallery>>) => void = () => undefined;
    jest.mocked(pickFromGallery).mockImplementation(
      () =>
        new Promise((resolve) => {
          choose = resolve;
        }),
    );
    await renderComposer();

    await add('Choisir dans la galerie');
    await add('Choisir dans la galerie');
    await act(async () => {
      choose(picked('a'));
      await Promise.resolve();
    });

    expect(pickFromGallery).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Cette photo n’a pas pu être préparée.')).toBeNull();
    expect(preparePhoto).toHaveBeenCalledTimes(1);
  });

  it('abandon du choix : rien n’est ajouté', async () => {
    jest.mocked(pickFromGallery).mockResolvedValue({ kind: 'cancelled' });
    await renderComposer();

    await add('Choisir dans la galerie');

    expect(preparePhoto).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/photos? sur 3/)).toBeNull();
  });
});

describe('photo en grand', () => {
  it('toucher une vignette ouvre les photos prêtes en plein écran, à sa place', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b'));
    await add('Choisir dans la galerie');
    await finishPreparations();

    await fireEvent.press(thumbnail('Photo 2 sur 2'));

    expect(screen.getByText('2/2')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Fermer la photo' }));
    expect(screen.queryByText('2/2')).toBeNull();
  });
});

describe('retrait d’une photo', () => {
  it('la croix « Retirer la photo 1 » (44 px) la retire, efface sa copie et l’annonce', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b'));
    await add('Choisir dans la galerie');
    await finishPreparations();

    const cross = screen.getByRole('button', { name: 'Retirer la photo 1' });
    expect(cross).toHaveStyle({ width: MIN_TOUCH, height: MIN_TOUCH });
    await fireEvent.press(cross);

    expect(deletePhotoFile).toHaveBeenCalledWith('file:///cache/reduite-a.jpg');
    expect(thumbnail('Photo 1 sur 1')).toBeOnTheScreen();
    expect(screen.getByTestId('pending-photo-0-image')).toHaveProp('source', {
      uri: 'file:///cache/reduite-b.jpg',
    });
    expect(announced()).toContain('Photo 1 retirée');
  });

  it('retirée pendant sa préparation : sa copie est effacée dès qu’elle est prête', async () => {
    await renderComposer();
    await add('Choisir dans la galerie');

    await fireEvent.press(screen.getByRole('button', { name: 'Retirer la photo 1' }));
    await finishPreparations();

    expect(deletePhotoFile).toHaveBeenCalledWith('file:///cache/reduite-a.jpg');
    expect(screen.queryByRole('button', { name: /la voir en grand/ })).toBeNull();
  });
});

describe('envoi avec des photos', () => {
  it('attend la fin de la préparation, puis envoie les photos sans texte et vide la barre', async () => {
    const { onSend } = await renderComposer();
    await add('Choisir dans la galerie');

    expect(sendButton()).toBeDisabled();
    await finishPreparations();
    expect(sendButton()).toBeEnabled();

    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalledWith('', [prepared('file:///cache/origine-a.jpg')], []);
    expect(announced()).toContain('Envoi de la photo');
    expect(screen.queryByRole('button', { name: /la voir en grand/ })).toBeNull();
    // Le message garde ses photos : leurs copies ne sont pas effacées.
    expect(deletePhotoFile).not.toHaveBeenCalled();
  });

  it('envoi refusé : le texte et les photos restent', async () => {
    const { onSend } = await renderComposer(
      jest.fn<boolean, [string, readonly LocalPhoto[], readonly DocumentFile[]]>(() => false),
    );
    await add('Choisir dans la galerie');
    await finishPreparations();
    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'Regarde');

    await fireEvent.press(sendButton());

    expect(onSend).toHaveBeenCalledWith('Regarde', [prepared('file:///cache/origine-a.jpg')], []);
    expect(announced().filter((text) => text.startsWith('Envoi'))).toEqual([]);
    expect(thumbnail('Photo 1 sur 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Message pour Murphy')).toHaveDisplayValue('Regarde');
  });

  it('la barre quittée pendant le choix : les photos choisies ne sont pas préparées', async () => {
    let choose: (result: Awaited<ReturnType<typeof pickFromGallery>>) => void = () => undefined;
    jest.mocked(pickFromGallery).mockImplementation(
      () =>
        new Promise((resolve) => {
          choose = resolve;
        }),
    );
    const { unmount } = await renderComposer();
    await add('Choisir dans la galerie');

    await unmount();
    await act(async () => {
      choose(picked('a'));
      await Promise.resolve();
    });

    expect(preparePhoto).not.toHaveBeenCalled();
    expect(deletePickedCopy).toHaveBeenCalledWith('file:///cache/origine-a.jpg');
  });

  it.each([
    ['refusé', () => Promise.resolve({ kind: 'denied' as const })],
    ['en échec', () => Promise.reject(new Error('activité introuvable'))],
  ])('la barre quittée pendant l’appareil photo %s : rien n’est annoncé', async (_case, answer) => {
    let choose: () => void = () => undefined;
    jest.mocked(takePhoto).mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          choose = () => {
            answer().then(resolve, reject);
          };
        }),
    );
    const { unmount } = await renderComposer();
    await add('Prendre une photo');

    await unmount();
    await act(async () => {
      choose();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(announced()).toEqual([]);
  });

  it('la barre quittée efface les copies des photos qui n’ont pas été envoyées', async () => {
    const { unmount } = await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b'));
    await add('Choisir dans la galerie');
    const [first, second] = preparations;
    await act(async () => {
      first?.resolve(prepared(first.uri));
      await Promise.resolve();
    });

    await unmount();
    await act(async () => {
      second?.resolve(prepared(second.uri));
      await Promise.resolve();
    });

    expect(deletePhotoFile).toHaveBeenCalledWith('file:///cache/reduite-a.jpg');
    expect(deletePhotoFile).toHaveBeenCalledWith('file:///cache/reduite-b.jpg');
  });
});

describe('quand ça coince', () => {
  it('appareil photo refusé : le dit sous le champ, avec « Ouvrir les réglages »', async () => {
    jest.mocked(takePhoto).mockResolvedValue({ kind: 'denied' });
    const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await renderComposer();

    await add('Prendre une photo');

    expect(
      screen.getByText(
        'Murphy n’a pas accès à l’appareil photo. Autorise-le dans les réglages du téléphone.',
      ),
    ).toBeOnTheScreen();
    expect(announced()).toContain('Murphy n’a pas accès à l’appareil photo.');
    const settings = screen.getByRole('button', { name: 'Ouvrir les réglages' });
    expect(settings).toHaveStyle({ minHeight: MIN_TOUCH });
    await fireEvent.press(settings);
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('le message disparaît à l’action suivante ; la galerie reste utilisable', async () => {
    jest.mocked(takePhoto).mockResolvedValue({ kind: 'denied' });
    await renderComposer();
    await add('Prendre une photo');

    await add('Choisir dans la galerie');

    expect(screen.queryByText(/n’a pas accès/)).toBeNull();
    expect(preparePhoto).toHaveBeenCalledTimes(1);
  });

  it('le message disparaît aussi quand on écrit', async () => {
    jest.mocked(takePhoto).mockResolvedValue({ kind: 'denied' });
    await renderComposer();
    await add('Prendre une photo');

    await fireEvent.changeText(screen.getByLabelText('Message pour Murphy'), 'R');

    expect(screen.queryByText(/n’a pas accès/)).toBeNull();
  });

  it('photo impossible à préparer : « Cette photo n’a pas pu être préparée. », les autres restent', async () => {
    await renderComposer();
    jest.mocked(pickFromGallery).mockResolvedValue(picked('a', 'b'));
    await add('Choisir dans la galerie');
    const [first, second] = preparations;

    await act(async () => {
      first?.resolve(prepared(first.uri));
      second?.reject(new PhotoPreparationError());
      await Promise.resolve();
    });

    expect(screen.getByText('Cette photo n’a pas pu être préparée.')).toBeOnTheScreen();
    expect(announced()).toContain('Cette photo n’a pas pu être préparée.');
    expect(thumbnail('Photo 1 sur 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('1 pièce jointe sur 3')).toBeOnTheScreen();
  });

  it('sélecteur en échec : même message, rien n’est ajouté', async () => {
    jest.mocked(pickFromGallery).mockRejectedValue(new Error('activité introuvable'));
    await renderComposer();

    await add('Choisir dans la galerie');

    expect(screen.getByText('Cette photo n’a pas pu être préparée.')).toBeOnTheScreen();
    expect(preparePhoto).not.toHaveBeenCalled();
  });
});
