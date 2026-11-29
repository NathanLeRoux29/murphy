import { MAX_TITLE_LENGTH } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, DeviceEventEmitter, StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { createApiClient } from '../../src/api/client';
import {
  ConversationActions,
  type ConversationActionsProps,
} from '../../src/components/ConversationActions';
import { createConversationStore, type ConversationStore } from '../../src/state/conversations';
import { colors, MIN_TOUCH, radii, spacing } from '../../src/theme';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  conversation,
  envelope,
  json,
  serve,
  type Request,
} from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { manualTimers } from '../timers';

const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };
const RECETTES = conversation(CONVERSATION_ID, 'Recettes');
const UNTITLED = conversation(OTHER_CONVERSATION_ID, null);
const TITLE_ERROR = `Le titre doit contenir entre 1 et ${String(MAX_TITLE_LENGTH)} caractères.`;

type Answer = Response | Promise<Response> | undefined;

interface Harness {
  store: ConversationStore;
  requests: Request[];
  onClose: jest.Mock;
  onDeleted: jest.Mock;
  rerender: (props: Partial<ConversationActionsProps>) => Promise<void>;
}

/**
 * The panel, wired to a real conversation store and a fake server. `handler` answers first; by
 * default a rename gives the conversation back with its new title, and a deletion succeeds.
 */
async function setup(
  props: Partial<ConversationActionsProps> = {},
  handler?: (request: Request) => Answer,
): Promise<Harness> {
  const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const requests = serve(fetchMock, TEST_SETTINGS.serverUrl, (request) => {
    const answer = handler?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'PATCH') {
      const { title } = request.body as { title: string };
      return json({ ...RECETTES, title });
    }
    if (request.method === 'DELETE') return new Response(null, { status: 204 });
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  const store = createConversationStore({
    api: createApiClient({
      getSettings: () => TEST_SETTINGS,
      fetch: fetchMock,
      timers: manualTimers(),
    }),
  });
  store.setState({ conversations: [RECETTES, UNTITLED], loaded: true });
  const onClose = jest.fn();
  const onDeleted = jest.fn();
  const element = (extra: Partial<ConversationActionsProps>) => (
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: INSETS }}
    >
      <ConversationActions
        conversation={RECETTES}
        rename={(id, title) => store.getState().rename(id, title)}
        remove={(id) => store.getState().remove(id)}
        onClose={onClose}
        onDeleted={onDeleted}
        {...props}
        {...extra}
      />
    </SafeAreaProvider>
  );
  const view = await render(element({}));
  return {
    store,
    requests,
    onClose,
    onDeleted,
    rerender: async (extra) => {
      await view.rerender(element(extra));
    },
  };
}

/** A request answered by hand: `answer` resolves it. */
function manual(): { promise: Promise<Response>; answer: (response: Response) => void } {
  let answer: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

/**
 * The press beside the panel. Screen readers on iOS keep to the panel (`accessibilityViewIsModal`),
 * so the queries see it as hidden; TalkBack, on Android, reaches it.
 */
function backdrop() {
  return screen.getByRole('button', { name: 'Fermer le panneau', includeHiddenElements: true });
}

function sheet() {
  return screen.getByTestId('conversation-actions-sheet');
}

function button(name: string) {
  return within(sheet()).getByRole('button', { name });
}

function titleField() {
  return screen.getByLabelText('Nouveau titre');
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as ViewStyle | undefined) ?? {};
}

interface Fiber {
  memoizedProps: Record<string, unknown> | null;
  return: Fiber | null;
}

/**
 * Two presses in the same frame, before React renders again: the handler `fireEvent` would call
 * (found the same way, up the fibers), called twice in one `act`. Two `fireEvent.press` at once
 * would overlap their `act` calls, which React does not support.
 */
async function pressTwiceAtOnce(element: ReturnType<typeof button>): Promise<void> {
  let fiber = (element as unknown as { unstable_fiber: Fiber | null }).unstable_fiber;
  while (fiber !== null && typeof fiber.memoizedProps?.['onPress'] !== 'function') {
    fiber = fiber.return;
  }
  const onPress = fiber?.memoizedProps?.['onPress'] as (() => void) | undefined;
  if (onPress === undefined) throw new Error('Aucun gestionnaire onPress');
  await act(() => {
    onPress();
    onPress();
  });
}

/** The keyboard opens or closes (iOS listens to `will`, Android to `did`: both are sent). */
async function emitKeyboard(name: 'Show' | 'Hide'): Promise<void> {
  const height = name === 'Show' ? 300 : 0;
  const event = {
    duration: 0,
    easing: 'keyboard',
    endCoordinates: { screenX: 0, screenY: 640 - height, width: 320, height },
    startCoordinates: { screenX: 0, screenY: 640, width: 320, height },
    isEventFromThisApp: true,
  };
  await act(async () => {
    DeviceEventEmitter.emit(`keyboardWill${name}`, event);
    DeviceEventEmitter.emit(`keyboardDid${name}`, event);
    await Promise.resolve();
  });
}

/** The panel's container: its direction puts the panel at the top or at the bottom. */
function veil() {
  return screen.getByTestId('conversation-actions-veil');
}

const QUESTION = 'Supprimer « Recettes » ? Cette discussion sera effacée.';

async function startRename(): Promise<void> {
  await fireEvent.press(button('Renommer'));
}

async function save(title: string): Promise<void> {
  await fireEvent.changeText(titleField(), title);
  await fireEvent.press(button('Enregistrer'));
}

async function startDelete(): Promise<void> {
  await fireEvent.press(button('Supprimer'));
}

function writes(requests: Request[]): Request[] {
  return requests.filter((r) => r.method === 'PATCH' || r.method === 'DELETE');
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('panneau des actions d’une conversation', () => {
  it('reste fermé sans conversation choisie', async () => {
    await setup({ conversation: null });

    expect(screen.queryByTestId('conversation-actions-sheet')).toBeNull();
  });

  it('monte du bas avec le titre, « Renommer » et « Supprimer »', async () => {
    await setup();

    expect(screen.getByTestId('conversation-actions')).toHaveProp('animationType', 'slide');
    expect(screen.getByTestId('conversation-actions')).toHaveProp('transparent', true);
    // Sous les barres du système, comme le reste de l'appli (bord à bord).
    expect(screen.getByTestId('conversation-actions')).toHaveProp('statusBarTranslucent', true);
    expect(screen.getByTestId('conversation-actions')).toHaveProp('navigationBarTranslucent', true);
    expect(within(sheet()).getByRole('header', { name: 'Recettes' })).toBeOnTheScreen();
    expect(button('Renommer')).toBeOnTheScreen();
    expect(button('Supprimer')).toBeOnTheScreen();
  });

  it('nomme « Nouvelle discussion » une conversation sans titre', async () => {
    await setup({ conversation: UNTITLED });

    expect(within(sheet()).getByRole('header', { name: 'Nouvelle discussion' })).toBeOnTheScreen();
  });

  it('écrit « Supprimer » en rouge, sur un panneau arrondi en haut, couleur des surfaces', async () => {
    await setup();

    expect(within(button('Supprimer')).getByText('Supprimer')).toHaveStyle({
      color: colors.danger,
    });
    expect(sheet()).toHaveStyle({
      backgroundColor: colors.surface,
      borderTopLeftRadius: radii.sheet,
      borderTopRightRadius: radii.sheet,
    });
  });

  it('se place en bas pour le choix et pour la confirmation de suppression', async () => {
    await setup();
    // In reverse order: the panel comes first for screen readers, but is drawn at the bottom.
    expect(veil()).toHaveStyle({ flexDirection: 'column-reverse' });

    await startDelete();

    expect(veil()).toHaveStyle({ flexDirection: 'column-reverse' });
    expect(sheet()).toHaveStyle({ borderTopLeftRadius: radii.sheet });
  });

  it('pour renommer, se place en haut, sous la barre d’état, là où le clavier ne peut pas le couvrir', async () => {
    await setup();

    await startRename();

    expect(veil()).toHaveStyle({ flexDirection: 'column' });
    expect(flatStyle(sheet()).paddingTop).toBeGreaterThan(INSETS.top);
    expect(sheet()).toHaveStyle({
      borderBottomLeftRadius: radii.sheet,
      borderBottomRightRadius: radii.sheet,
    });
    expect(flatStyle(sheet()).borderTopLeftRadius).toBeUndefined();
    // En haut, la barre de gestes n'a pas à être évitée.
    expect(flatStyle(sheet()).paddingBottom).toBe(spacing[4]);
  });

  it('se lit avant « Fermer le panneau »', async () => {
    await setup();

    const [first] = veil().children;
    expect(first).toBe(sheet());
  });

  it('clavier ouvert, le panneau du bas ne garde pas la place de la barre de gestes', async () => {
    await setup();
    const before = flatStyle(sheet()).paddingBottom as number;

    await emitKeyboard('Show');

    try {
      expect(flatStyle(sheet()).paddingBottom).toBe(before - INSETS.bottom);
    } finally {
      // React Native remembers the keyboard as open for the next tests.
      await emitKeyboard('Hide');
    }
    expect(flatStyle(sheet()).paddingBottom).toBe(before);
  });

  it('laisse la place de la barre de gestes en bas, plus une marge', async () => {
    await setup();

    expect(flatStyle(sheet()).paddingBottom).toBeGreaterThan(INSETS.bottom);
  });

  it('garde le focus des lecteurs d’écran dans le panneau', async () => {
    await setup();

    expect(sheet()).toHaveProp('accessibilityViewIsModal', true);
    expect(screen.queryByRole('button', { name: 'Fermer le panneau' })).toBeNull();
  });

  it('le geste « retour » de VoiceOver ferme le panneau', async () => {
    const { onClose } = await setup();

    await fireEvent(sheet(), 'accessibilityEscape');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('se ferme en touchant à côté, avec un libellé pour les lecteurs d’écran', async () => {
    const { onClose, requests } = await setup();

    await fireEvent.press(backdrop());

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(writes(requests)).toEqual([]);
  });

  it('assombrit l’écran derrière le panneau', async () => {
    await setup();

    expect(screen.getByTestId('conversation-actions-veil')).toHaveStyle({
      backgroundColor: colors.backdrop,
    });
  });

  it('le retour d’Android ferme le panneau', async () => {
    const { onClose } = await setup();

    await fireEvent(screen.getByTestId('conversation-actions'), 'requestClose');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('donne à chaque bouton une zone tactile d’au moins 44 px, à chaque étape', async () => {
    await setup();
    const check = () => {
      for (const element of within(sheet()).getAllByRole('button')) {
        expect(flatStyle(element).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
      }
    };

    check();
    await startRename();
    check();
    expect(flatStyle(titleField()).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('les boutons de la confirmation ont aussi 44 px', async () => {
    await setup();
    await startDelete();

    for (const element of within(sheet()).getAllByRole('button')) {
      expect(flatStyle(element).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('un nouvel appui long repart de la première étape', async () => {
    const { rerender } = await setup();
    await startRename();
    await rerender({ conversation: null });

    await rerender({ conversation: UNTITLED });

    expect(screen.queryByLabelText('Nouveau titre')).toBeNull();
    expect(button('Renommer')).toBeOnTheScreen();
  });

  it('passer directement à une autre conversation repart aussi de la première étape', async () => {
    const { rerender } = await setup();
    await startDelete();

    await rerender({ conversation: UNTITLED });

    expect(within(sheet()).getByRole('header', { name: 'Nouvelle discussion' })).toBeOnTheScreen();
    expect(button('Renommer')).toBeOnTheScreen();
  });
});

describe('renommer', () => {
  it('ouvre un champ prérempli avec le titre, et le clavier', async () => {
    await setup();

    await startRename();

    expect(titleField()).toHaveDisplayValue('Recettes');
    expect(titleField()).toHaveProp('autoFocus', true);
    expect(titleField()).toHaveProp('selectTextOnFocus', true);
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
  });

  it('un champ vide pour une conversation sans titre', async () => {
    await setup({ conversation: UNTITLED });

    await startRename();

    expect(titleField()).toHaveDisplayValue('');
  });

  it.each([
    ['vide', ''],
    ['fait d’espaces', '   '],
    ['trop long', 'a'.repeat(MAX_TITLE_LENGTH + 1)],
  ])('refuse un titre %s, sans rien envoyer', async (_case, title) => {
    const { requests, onClose } = await setup();
    await startRename();

    await save(title);

    expect(within(sheet()).getByText(TITLE_ERROR)).toBeOnTheScreen();
    expect(writes(requests)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('accepte un titre de 120 caractères', async () => {
    const { requests } = await setup();
    await startRename();

    await save('a'.repeat(MAX_TITLE_LENGTH));

    expect(writes(requests)).toHaveLength(1);
  });

  it('envoie le titre sans ses espaces, attend le serveur, puis ferme le panneau', async () => {
    const pending = manual();
    const { requests, onClose, store } = await setup({}, (request) =>
      request.method === 'PATCH' ? pending.promise : undefined,
    );
    await startRename();

    await save('  Crêpes  ');

    expect(writes(requests)).toEqual([
      expect.objectContaining({
        method: 'PATCH',
        path: `/conversations/${CONVERSATION_ID}`,
        body: { title: 'Crêpes' },
      }),
    ]);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      pending.answer(json({ ...RECETTES, title: 'Crêpes' }));
      await Promise.resolve();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(store.getState().conversations.find((c) => c.id === CONVERSATION_ID)?.title).toBe(
      'Crêpes',
    );
  });

  it('pendant l’envoi, « Enregistrer » est occupé et un second appui n’envoie rien', async () => {
    const pending = manual();
    const { requests, onClose } = await setup({}, (request) =>
      request.method === 'PATCH' ? pending.promise : undefined,
    );
    await startRename();
    await save('Crêpes');

    expect(button('Enregistrer')).toBeBusy();
    expect(button('Enregistrer')).toBeDisabled();
    expect(button('Annuler')).toBeDisabled();
    expect(titleField()).toHaveProp('editable', false);
    await fireEvent.press(button('Enregistrer'));
    // Ni le retour d'Android ni un appui à côté ne ferment le panneau pendant l'envoi.
    await fireEvent(screen.getByTestId('conversation-actions'), 'requestClose');
    await fireEvent.press(backdrop());

    expect(writes(requests)).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      pending.answer(json({ ...RECETTES, title: 'Crêpes' }));
      await Promise.resolve();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('deux appuis dans la même image n’envoient qu’une requête', async () => {
    const pending = manual();
    const { requests } = await setup({}, (request) =>
      request.method === 'PATCH' ? pending.promise : undefined,
    );
    await startRename();
    await fireEvent.changeText(titleField(), 'Crêpes');
    const save = button('Enregistrer');

    await pressTwiceAtOnce(save);

    expect(writes(requests)).toHaveLength(1);
    await act(async () => {
      pending.answer(json({ ...RECETTES, title: 'Crêpes' }));
      await Promise.resolve();
    });
  });

  it('l’action « Renommer » d’un lecteur d’écran ouvre directement le champ', async () => {
    await setup({ initialStep: 'rename' });

    expect(titleField()).toHaveDisplayValue('Recettes');
    expect(veil()).toHaveStyle({ flexDirection: 'column' });
  });

  it('un échec garde le panneau, le texte saisi et le message du serveur', async () => {
    const { onClose } = await setup({}, (request) =>
      request.method === 'PATCH'
        ? envelope(400, 'invalid_request', 'Requête invalide.')
        : undefined,
    );
    await startRename();

    await save('Crêpes');

    expect(await within(sheet()).findByText('Requête invalide.')).toBeOnTheScreen();
    expect(titleField()).toHaveDisplayValue('Crêpes');
    expect(titleField()).toHaveProp('editable', true);
    expect(button('Enregistrer')).not.toBeBusy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('annonce le message d’erreur aux lecteurs d’écran', async () => {
    await setup();
    await startRename();

    await save('');

    expect(within(sheet()).getByText(TITLE_ERROR)).toHaveProp('accessibilityLiveRegion', 'polite');
  });

  it('le message disparaît dès que le titre change', async () => {
    await setup();
    await startRename();
    await save('');

    await fireEvent.changeText(titleField(), 'C');

    expect(within(sheet()).queryByText(TITLE_ERROR)).toBeNull();
  });

  it('valide aussi depuis la touche Entrée du clavier', async () => {
    const { requests } = await setup();
    await startRename();
    await fireEvent.changeText(titleField(), 'Crêpes');

    await fireEvent(titleField(), 'submitEditing');

    expect(writes(requests)).toHaveLength(1);
  });

  it('« Annuler » ferme le panneau sans rien envoyer', async () => {
    const { requests, onClose } = await setup();
    await startRename();
    await fireEvent.changeText(titleField(), 'Crêpes');

    await fireEvent.press(button('Annuler'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(writes(requests)).toEqual([]);
  });

  it('un code refusé ferme le panneau : les Réglages s’ouvrent', async () => {
    const { onClose, store } = await setup({}, (request) =>
      request.method === 'PATCH'
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : undefined,
    );
    await startRename();

    await save('Crêpes');

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(store.getState().redirect).toEqual({ kind: 'unauthorized' });
  });
});

describe('supprimer', () => {
  it('demande une confirmation, sans rien envoyer', async () => {
    const { requests, onClose } = await setup();

    await startDelete();

    expect(within(sheet()).getByText(QUESTION)).toBeOnTheScreen();
    expect(within(button('Supprimer')).getByText('Supprimer')).toHaveStyle({
      color: colors.danger,
    });
    expect(button('Annuler')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Renommer' })).toBeNull();
    expect(writes(requests)).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('annonce la question aux lecteurs d’écran', async () => {
    // Already a mock in React Native's Jest setup: its calls from other tests are cleared.
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    await setup();
    expect(announce).not.toHaveBeenCalled();

    await startDelete();

    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(QUESTION);
  });

  it('l’action « Supprimer » d’un lecteur d’écran ouvre directement la confirmation, annoncée', async () => {
    // Already a mock in React Native's Jest setup: its calls from other tests are cleared.
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    announce.mockClear();
    const { requests } = await setup({ initialStep: 'delete' });

    expect(within(sheet()).getByText(QUESTION)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith(QUESTION);
    expect(writes(requests)).toEqual([]);
  });

  it('deux appuis dans la même image ne suppriment qu’une fois', async () => {
    const pending = manual();
    const { requests, onDeleted } = await setup({}, (request) =>
      request.method === 'DELETE' ? pending.promise : undefined,
    );
    await startDelete();
    const confirm = button('Supprimer');

    await pressTwiceAtOnce(confirm);

    expect(writes(requests)).toHaveLength(1);
    await act(async () => {
      pending.answer(new Response(null, { status: 204 }));
      await Promise.resolve();
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('« Annuler » ferme le panneau sans supprimer', async () => {
    const { requests, onClose, onDeleted } = await setup();
    await startDelete();

    await fireEvent.press(button('Annuler'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(writes(requests)).toEqual([]);
  });

  it('la confirmation supprime, attend le serveur, ferme le panneau puis le signale', async () => {
    const pending = manual();
    const { requests, onClose, onDeleted, store } = await setup({}, (request) =>
      request.method === 'DELETE' ? pending.promise : undefined,
    );
    await startDelete();

    await fireEvent.press(button('Supprimer'));

    expect(writes(requests)).toEqual([
      expect.objectContaining({ method: 'DELETE', path: `/conversations/${CONVERSATION_ID}` }),
    ]);
    expect(button('Supprimer')).toBeBusy();
    expect(button('Annuler')).toBeDisabled();
    await fireEvent.press(button('Supprimer'));
    expect(writes(requests)).toHaveLength(1);
    expect(onDeleted).not.toHaveBeenCalled();

    await act(async () => {
      pending.answer(new Response(null, { status: 204 }));
      await Promise.resolve();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      onDeleted.mock.invocationCallOrder[0] ?? 0,
    );
    expect(store.getState().conversations.map((c) => c.id)).toEqual([OTHER_CONVERSATION_ID]);
  });

  it('un échec garde le panneau avec le message, et permet de réessayer', async () => {
    const OFFLINE = 'Murphy fait dodo : impossible de joindre le serveur.';
    const retry = manual();
    let fail = true;
    const { requests, onClose, onDeleted } = await setup({}, (request) => {
      if (request.method !== 'DELETE') return undefined;
      if (!fail) return retry.promise;
      fail = false;
      return Promise.reject(new TypeError('Network request failed'));
    });
    await startDelete();

    await fireEvent.press(button('Supprimer'));

    expect(await within(sheet()).findByText(OFFLINE)).toBeOnTheScreen();
    expect(onClose).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(button('Supprimer')).not.toBeBusy();

    await fireEvent.press(button('Supprimer'));

    // The old message goes while the server is asked again.
    expect(within(sheet()).queryByText(OFFLINE)).toBeNull();
    expect(writes(requests)).toHaveLength(2);
    await act(async () => {
      retry.answer(new Response(null, { status: 204 }));
      await Promise.resolve();
    });
    expect(onDeleted).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it('un code refusé ferme le panneau sans signaler de suppression', async () => {
    const { onClose, onDeleted } = await setup({}, (request) =>
      request.method === 'DELETE'
        ? envelope(401, 'unauthorized', "Code d'accès incorrect.")
        : undefined,
    );
    await startDelete();

    await fireEvent.press(button('Supprimer'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
