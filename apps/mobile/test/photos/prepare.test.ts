import { MAX_PHOTO_BYTES } from '@murphy/shared';
import { File } from 'expo-file-system';
import { SaveFormat } from 'expo-image-manipulator';

import {
  PHOTO_LONG_SIDE,
  PHOTO_QUALITY,
  PhotoPreparationError,
  preparePhoto,
} from '../../src/photos/prepare';

const mockManipulate = jest.fn();

jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: {
    manipulate: (...args: unknown[]): unknown => mockManipulate(...args),
  },
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
}));

const CACHE = 'file:///data/user/0/dev.murphy.app/cache/';

/** The files of the fake disk, by address: their size, or `null` for an unreadable one. */
const mockSizes = new Map<string, number | null>();
const mockDeleted: string[] = [];
/** The files whose size cannot be read: reading it throws. */
const mockUnreadable = new Set<string>();

jest.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///data/user/0/dev.murphy.app/cache/' } },
  File: jest.fn().mockImplementation((uri: string) => ({
    uri,
    get exists() {
      return mockSizes.has(uri);
    },
    get size() {
      if (mockUnreadable.has(uri)) throw new Error('illisible');
      return mockSizes.get(uri) ?? null;
    },
    delete() {
      if (!mockSizes.has(uri)) throw new Error('absent');
      mockSizes.delete(uri);
      mockDeleted.push(uri);
    },
  })),
}));

interface Rendered {
  width: number;
  height: number;
  /** The size of the saved JPEG; `null` when its size cannot be read. */
  bytes?: number | null;
  /** The save fails. */
  failSave?: boolean;
}

const SAVED = `${CACHE}ImageManipulator/reduite.jpg`;
const releases: string[] = [];

/** The manipulator renders an image of this size, already turned upright by its loader. */
function renders({ width, height, bytes = 400_000, failSave = false }: Rendered) {
  const image = {
    width,
    height,
    saveAsync: jest.fn(() => {
      if (failSave) return Promise.reject(new Error('disque plein'));
      mockSizes.set(SAVED, bytes);
      return Promise.resolve({ uri: SAVED, width, height });
    }),
    release: jest.fn(() => releases.push('image')),
  };
  const context = {
    renderAsync: jest.fn(() => Promise.resolve(image)),
    release: jest.fn(() => releases.push('context')),
  };
  mockManipulate.mockReturnValue(context);
  return { image, context };
}

beforeEach(() => {
  mockSizes.clear();
  mockDeleted.length = 0;
  mockUnreadable.clear();
  releases.length = 0;
  jest.mocked(File).mockClear();
});

describe('préparation d’une photo', () => {
  it('la charge bornée à 1600 px des deux côtés, et l’enregistre en JPEG de qualité 0,8', async () => {
    const { image } = renders({ width: 1200, height: 1600 });

    await expect(preparePhoto('file:///photo.jpg')).resolves.toEqual({
      uri: SAVED,
      width: 1200,
      height: 1600,
    });
    expect(mockManipulate).toHaveBeenCalledWith('file:///photo.jpg', {
      maxWidth: PHOTO_LONG_SIDE,
      maxHeight: PHOTO_LONG_SIDE,
    });
    expect(PHOTO_LONG_SIDE).toBe(1600);
    expect(PHOTO_QUALITY).toBe(0.8);
    expect(image.saveAsync).toHaveBeenCalledWith({ compress: 0.8, format: SaveFormat.JPEG });
  });

  it('libère l’image et le contexte natifs, réussite comme échec', async () => {
    renders({ width: 800, height: 600 });
    await preparePhoto('file:///photo.jpg');
    expect(releases.sort()).toEqual(['context', 'image']);

    releases.length = 0;
    renders({ width: 800, height: 600, failSave: true });
    await expect(preparePhoto('file:///photo.jpg')).rejects.toBeInstanceOf(PhotoPreparationError);
    expect(releases.sort()).toEqual(['context', 'image']);
  });

  it('efface la copie d’origine que le sélecteur a laissée dans le cache de l’appli', async () => {
    const copy = `${CACHE}ImagePicker/origine.jpg`;
    mockSizes.set(copy, 6_000_000);
    renders({ width: 1600, height: 1200 });

    await preparePhoto(copy);

    expect(mockDeleted).toEqual([copy]);
  });

  it('efface aussi la copie d’origine quand la préparation échoue', async () => {
    const copy = `${CACHE}ImagePicker/origine.jpg`;
    mockSizes.set(copy, 6_000_000);
    renders({ width: 1600, height: 1200, failSave: true });

    await expect(preparePhoto(copy)).rejects.toBeInstanceOf(PhotoPreparationError);

    expect(mockDeleted).toEqual([copy]);
  });

  it('efface la copie réduite quand sa taille ne se lit pas', async () => {
    renders({ width: 1600, height: 1200 });
    mockUnreadable.add(SAVED);

    await expect(preparePhoto('file:///photo.jpg')).rejects.toBeInstanceOf(PhotoPreparationError);

    expect(mockDeleted).toEqual([SAVED]);
  });

  it('ne touche jamais à un fichier hors du cache de l’appli', async () => {
    const outside = 'file:///storage/emulated/0/DCIM/photo.jpg';
    mockSizes.set(outside, 6_000_000);
    renders({ width: 1600, height: 1200 });

    await preparePhoto(outside);

    expect(mockDeleted).toEqual([]);
  });

  it.each([
    ['trop lourde', { width: 1600, height: 1200, bytes: MAX_PHOTO_BYTES + 1 }],
    ['de taille illisible', { width: 1600, height: 1200, bytes: null }],
    ['trop grande', { width: 4097, height: 1200 }],
    ['vide', { width: 0, height: 1200 }],
  ])('refuse une photo %s après réduction, et efface sa copie', async (_case, rendered) => {
    renders(rendered);

    await expect(preparePhoto('file:///photo.jpg')).rejects.toBeInstanceOf(PhotoPreparationError);
    expect(mockSizes.has(SAVED)).toBe(false);
  });

  it('accepte une photo de 2 Mio tout juste', async () => {
    renders({ width: 1600, height: 1200, bytes: MAX_PHOTO_BYTES });

    await expect(preparePhoto('file:///photo.jpg')).resolves.toMatchObject({ uri: SAVED });
  });

  it('donne une PhotoPreparationError pour une image illisible', async () => {
    mockManipulate.mockReturnValue({
      renderAsync: () => Promise.reject(new Error('pas une image')),
      release: jest.fn(),
    });

    await expect(preparePhoto('file:///texte.txt')).rejects.toBeInstanceOf(PhotoPreparationError);
  });

  it('donne une PhotoPreparationError quand le manipulateur refuse l’adresse', async () => {
    mockManipulate.mockImplementation(() => {
      throw new Error('adresse refusée');
    });

    await expect(preparePhoto('content://x')).rejects.toBeInstanceOf(PhotoPreparationError);
  });
});
