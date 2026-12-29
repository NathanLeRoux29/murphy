import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { useSharedFilesStore } from '../../src/share/store';
import { useShareReceiver } from '../../src/share/useShareReceiver';

type ChangeListener = (event: { value: unknown }) => void;

const mockAddListener = jest.fn<{ remove: () => void }, [string, ChangeListener]>();
const mockGetShareIntent = jest.fn<Promise<undefined>, [string]>();
const mockClearShareIntent = jest.fn<undefined, [string]>();
const mockNavigate = jest.fn<undefined, [string]>();

jest.mock('expo-share-intent', () => ({
  ShareIntentModule: {
    addListener: (event: string, listener: ChangeListener) => mockAddListener(event, listener),
    getShareIntent: (url: string) => mockGetShareIntent(url),
    clearShareIntent: (key: string) => {
      mockClearShareIntent(key);
    },
  },
}));
jest.mock('expo-router', () => ({
  router: {
    navigate: (href: string) => {
      mockNavigate(href);
    },
  },
}));

let changeListeners: ChangeListener[];
let removeChange: jest.Mock;
let appStateListeners: ((state: AppStateStatus) => void)[];

beforeEach(() => {
  jest.clearAllMocks();
  useSharedFilesStore.setState({ pending: null });
  changeListeners = [];
  removeChange = jest.fn();
  mockAddListener.mockImplementation((_event, listener) => {
    changeListeners.push(listener);
    return { remove: removeChange };
  });
  mockGetShareIntent.mockResolvedValue(undefined);
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListeners.push(listener);
    return { remove: jest.fn() };
  });
});

const PDF = {
  contentUri: 'content://fichiers/1',
  filePath: '/storage/emulated/0/Download/Bilan.pdf',
  fileName: 'Bilan.pdf',
  fileSize: '2048',
  mimeType: 'application/pdf',
};

async function share(value: unknown) {
  await act(() => {
    for (const listener of changeListeners) listener({ value });
  });
}

describe('useShareReceiver', () => {
  it('écoute le module, puis lui demande le partage qui a ouvert l’appli', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    expect(mockAddListener).toHaveBeenCalledWith('onChange', expect.any(Function));
    expect(mockGetShareIntent).toHaveBeenCalledWith('');
    // The listener is in place before the question: its answer is not lost.
    expect(mockAddListener.mock.invocationCallOrder[0]).toBeLessThan(
      mockGetShareIntent.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('un partage met ses fichiers en attente et ouvre « Nouvelle discussion »', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    await share({ type: 'file', files: [PDF] });
    expect(useSharedFilesStore.getState().pending?.files).toEqual([
      { uri: 'content://fichiers/1', name: 'Bilan.pdf', mimeType: 'application/pdf', size: 2048 },
    ]);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('attend que les écrans soient prêts pour y mener', async () => {
    const { rerender } = await renderHook(
      ({ ready }: { ready: boolean }) => {
        useShareReceiver(ready);
      },
      { initialProps: { ready: false } },
    );
    await share({ type: 'file', files: [PDF] });
    expect(mockNavigate).not.toHaveBeenCalled();
    await rerender({ ready: true });
    expect(mockNavigate).toHaveBeenCalledWith('/');
    await rerender({ ready: true });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('le même partage rendu de nouveau par le module (retour au premier plan) est ignoré', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    await share({ type: 'file', files: [PDF] });
    expect(mockClearShareIntent).toHaveBeenCalledWith('');
    await act(() => {
      useSharedFilesStore.getState().take();
    });

    await act(() => {
      for (const listener of appStateListeners) listener('active');
    });
    await share({ type: 'file', files: [PDF] });

    expect(useSharedFilesStore.getState().pending).toBeNull();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('un partage d’autres fichiers ensuite est bien reçu', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    await share({ type: 'file', files: [PDF] });
    await act(() => {
      useSharedFilesStore.getState().take();
    });

    await share({ type: 'file', files: [{ ...PDF, contentUri: 'content://fichiers/2' }] });

    expect(useSharedFilesStore.getState().pending?.files[0]?.uri).toBe('content://fichiers/2');
    expect(mockNavigate).toHaveBeenCalledTimes(2);
  });

  it('un texte partagé sans adresse ne fait rien', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    await share({ type: 'text', text: 'Bonjour' });
    expect(useSharedFilesStore.getState().pending).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('une adresse partagée depuis le navigateur ouvre une discussion, le message prêt, non envoyé (#587)', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    await share({
      type: 'text',
      text: 'Gratin dauphinois https://exemple-recettes.fr/gratin-dauphinois',
    });

    expect(useSharedFilesStore.getState().pending).toEqual({
      files: [],
      text: 'Garde cette recette https://exemple-recettes.fr/gratin-dauphinois',
    });
    expect(mockClearShareIntent).toHaveBeenCalledWith('');
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('la même adresse rendue de nouveau au retour au premier plan est ignorée (#587)', async () => {
    await renderHook(() => {
      useShareReceiver(true);
    });
    const value = { type: 'text', text: 'https://exemple-recettes.fr/gratin' };
    await share(value);
    await act(() => {
      useSharedFilesStore.getState().take();
    });

    await share(value);

    expect(useSharedFilesStore.getState().pending).toBeNull();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  });

  it('redemande le partage au retour au premier plan, et se retire au démontage', async () => {
    const { unmount } = await renderHook(() => {
      useShareReceiver(true);
    });
    await act(() => {
      for (const listener of appStateListeners) listener('active');
    });
    expect(mockGetShareIntent).toHaveBeenCalledTimes(2);
    await unmount();
    expect(removeChange).toHaveBeenCalled();
  });
});

describe('useSharedFilesStore', () => {
  it('take rend le partage en attente une seule fois', () => {
    useSharedFilesStore
      .getState()
      .receive([{ uri: 'content://a', name: 'a.pdf', mimeType: null, size: null }]);
    expect(useSharedFilesStore.getState().take()?.files).toHaveLength(1);
    expect(useSharedFilesStore.getState().take()).toBeNull();
    expect(useSharedFilesStore.getState().pending).toBeNull();
  });

  it('garde le message prêt qui accompagne les fichiers (Cuisine, #586)', () => {
    useSharedFilesStore.getState().receive([], 'Garde cette recette');

    expect(useSharedFilesStore.getState().take()).toEqual({
      files: [],
      text: 'Garde cette recette',
    });
  });
});
