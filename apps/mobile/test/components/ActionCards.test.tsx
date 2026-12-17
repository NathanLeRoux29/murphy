import type { Action } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import {
  AccessibilityInfo,
  Linking,
  StyleSheet,
  TextInput,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import type { ActionDecision } from '../../src/state/messages';
import { colors, MIN_TOUCH } from '../../src/theme';
import {
  ACTION_ID,
  calendarAction,
  calendarUpdateAction,
  createdIssue,
  ISSUE_CONTEXT,
  issueAction,
  listDeleteAction,
} from '../fakeServer';

const TITLE = 'fix(mobile): la liste des sources ne défile pas';

function fakeHandlers(outcome: ActionOutcome = { ok: true }) {
  return {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    edit: jest.fn<Promise<ActionOutcome>, Parameters<ActionCardHandlers['edit']>>(() =>
      Promise.resolve(outcome),
    ),
    review: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
  };
}

/** A phone with a status bar and a gesture bar: the panels need their sizes. */
function Phone({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 24, bottom: 16, left: 0, right: 0 },
      }}
    >
      {children}
    </SafeAreaProvider>
  );
}

type Handlers = ReturnType<typeof fakeHandlers>;

type Sending = Readonly<Record<string, ActionDecision>>;

async function renderCards(
  actions: readonly Action[],
  handlers: Handlers = fakeHandlers(),
  sending: Sending = {},
) {
  const view = await render(
    <ActionCards actions={actions} handlers={handlers} sending={sending} />,
    { wrapper: Phone },
  );
  return {
    handlers,
    /** Shows the actions, and what is being sent, as the store would after a change. */
    update: (next: readonly Action[], nextSending: Sending = {}) =>
      view.rerender(<ActionCards actions={next} handlers={handlers} sending={nextSending} />),
  };
}

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  announcePolitely.mockClear();
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

describe('carte d’une issue proposée', () => {
  it('ne montre rien sans action', async () => {
    await renderCards([]);

    expect(screen.queryByTestId('action-card')).toBeNull();
  });

  it('est nommée par son en-tête : genre et titre, étiquettes écrites, texte, rappel du dépôt public', async () => {
    await renderCards([issueAction()]);

    const card = screen.getByTestId('action-card');
    // Android ignore le nom d’une région : c’est l’en-tête qui nomme la carte.
    expect(card.props['role']).toBeUndefined();
    const header = screen.getByRole('header', {
      name: `Nouvelle issue sur le dépôt : bug, ${TITLE}`,
    });
    expect(within(header).getByText('Nouvelle issue sur le dépôt')).toBeOnTheScreen();
    // Le titre est dit par l’en-tête, pas une seconde fois.
    expect(within(card).queryByText(TITLE)).toBeNull();
    expect(within(card).getByText(TITLE, { includeHiddenElements: true })).toBeOnTheScreen();
    const labels = screen.getByTestId('action-card-labels');
    expect(labels.props['accessibilityLabel']).toBe('Étiquettes : bug, à discuter, mobile');
    for (const text of ['bug', 'à discuter', 'mobile']) {
      expect(within(labels).getByText(text)).toBeOnTheScreen();
    }
    expect(
      within(card).getByText('Le dépôt est public : tout le monde pourra lire cette issue.'),
    ).toBeOnTheScreen();
  });

  it('montre le texte du serveur sur trois lignes, puis en entier avec « Lire tout »', async () => {
    await renderCards([issueAction()]);

    const detail = screen.getByTestId('action-card-detail');
    expect(detail).toHaveTextContent(issueAction().proposal.detail);
    expect(detail.props['numberOfLines']).toBe(3);
    await fireEvent.press(button('Lire tout'));
    expect(screen.getByTestId('action-card-detail').props['numberOfLines']).toBeUndefined();
    await fireEvent.press(button('Réduire'));
    expect(screen.getByTestId('action-card-detail').props['numberOfLines']).toBe(3);
  });

  it('propose « Créer l’issue », « Modifier » et « Annuler », de 44 px au moins', async () => {
    await renderCards([issueAction()]);

    for (const [name, id] of [
      ['Créer l’issue', 'action-card-confirm'],
      ['Modifier', 'action-card-edit'],
      ['Annuler', 'action-card-cancel'],
      ['Lire tout', 'action-card-more'],
    ] as const) {
      const element = button(name);
      expect(element.props['testID']).toBe(id);
      expect(flatStyle(element).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });
});

describe('créer l’issue', () => {
  it('envoie la confirmation de l’action', async () => {
    const handlers = fakeHandlers();
    await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Créer l’issue'));

    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('pendant l’envoi, tenu par le store : « Création sur GitHub… », boutons désactivés', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards([issueAction()], handlers, { [ACTION_ID]: 'confirm' });

    const status = screen.getByTestId('action-card-status');
    expect(status).toHaveTextContent('Création sur GitHub…');
    // Une seule source d’annonce : la ligne d’état n’est pas une région vivante.
    expect(status.props['accessibilityLiveRegion']).toBeUndefined();
    for (const name of ['Créer l’issue', 'Modifier', 'Annuler']) {
      expect(button(name)).toBeDisabled();
    }
    await update([issueAction()]);
    expect(screen.queryByTestId('action-card-status')).toBeNull();
    expect(button('Créer l’issue')).toBeEnabled();
  });

  it('pendant l’envoi d’une annulation : boutons désactivés, sans « Création sur GitHub… »', async () => {
    await renderCards([issueAction()], fakeHandlers(), { [ACTION_ID]: 'cancel' });

    expect(screen.queryByTestId('action-card-status')).toBeNull();
    expect(button('Annuler')).toBeDisabled();
  });

  it('montre une action en cours (reçue du serveur) comme un envoi, boutons désactivés', async () => {
    const handlers = fakeHandlers();
    await renderCards([issueAction({ state: 'running' })], handlers);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    await fireEvent.press(button('Créer l’issue'));
    expect(handlers.confirm).not.toHaveBeenCalled();
    expect(button('Annuler')).toBeDisabled();
  });

  it('créée : la carte se réduit à une ligne, et le résultat est annoncé poliment', async () => {
    const { update } = await renderCards([issueAction()]);
    await fireEvent.press(button('Créer l’issue'));

    await update([createdIssue()]);

    expect(screen.queryByTestId('action-card')).toBeNull();
    const line = screen.getByTestId('action-line');
    // « # » à l’écran, pas à voix haute.
    expect(line.props['accessibilityLabel']).toBe(`Issue 182 créée : ${TITLE}. Ouvrir le détail`);
    expect(line).toHaveTextContent(`Issue #182 créée· ${TITLE}`);
    expect(flatStyle(line).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(announcePolitely).toHaveBeenCalledWith('Issue 182 créée', { queue: true });
  });

  it('ne dit rien de ce que la carte montrait déjà en arrivant', async () => {
    await renderCards([createdIssue()]);

    expect(screen.getByTestId('action-line')).toBeOnTheScreen();
    expect(announcePolitely).not.toHaveBeenCalled();
  });

  it('la ligne ouvre le détail dans un panneau, avec « Voir sur GitHub »', async () => {
    await renderCards([createdIssue()]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText(TITLE)).toBeOnTheScreen();
    expect(within(panel).getByText('Issue #182 créée')).toBeOnTheScreen();
    expect(within(panel).queryByText('Créer l’issue')).toBeNull();
    expect(within(panel).getByText('Voir sur GitHub')).toBeOnTheScreen();
    await fireEvent.press(within(panel).getByRole('link', { name: 'Voir sur GitHub' }));
    expect(openURL).toHaveBeenCalledWith('https://example.org/depot/issues/182');
  });

  it('le panneau du détail se ferme par le retour système, et par « Fermer »', async () => {
    await renderCards([createdIssue()]);

    await fireEvent.press(screen.getByTestId('action-line'));
    await fireEvent(screen.getByTestId('action-detail'), 'requestClose');
    expect(screen.queryByTestId('action-detail')).toBeNull();

    await fireEvent.press(screen.getByTestId('action-line'));
    await fireEvent.press(screen.getByTestId('action-detail-close'));
    expect(screen.queryByTestId('action-detail')).toBeNull();
  });

  it('n’ouvre qu’une adresse https', async () => {
    const result = { label: 'Issue #182', url: 'http://example.org/depot/issues/182' };
    await renderCards([issueAction({ state: 'done', result })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    expect(screen.queryByTestId('action-detail-link')).toBeNull();
  });

  it('en échec : carte entière, message, « Réessayer » et « Annuler » seulement', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards([issueAction()], handlers);

    await update([issueAction({ state: 'failed' })]);

    const status = screen.getByTestId('action-card-status');
    expect(status).toHaveTextContent(
      'GitHub n’a pas confirmé la création. Ta proposition est gardée.',
    );
    // Annoncé une fois : la ligne d’état n’est pas une région vivante.
    expect(status.props['accessibilityLiveRegion']).toBeUndefined();
    expect(announcePolitely).toHaveBeenCalledTimes(1);
    expect(announcePolitely).toHaveBeenCalledWith(
      'GitHub n’a pas confirmé la création, réessaie.',
      { queue: true },
    );
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Créer l’issue' })).toBeNull();
    await fireEvent.press(button('Réessayer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
    expect(button('Réessayer').props['testID']).toBe('action-card-confirm');
  });

  it('pendant un nouvel essai : « Réessayer » désactivé, toujours sans « Modifier »', async () => {
    await renderCards([issueAction({ state: 'failed' })], fakeHandlers(), {
      [ACTION_ID]: 'confirm',
    });

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    expect(button('Réessayer')).toBeDisabled();
    expect(screen.queryByTestId('action-card-edit')).toBeNull();
  });

  it('un nouvel essai qui échoue encore est annoncé de nouveau', async () => {
    const failed = issueAction({ state: 'failed' });
    const { update } = await renderCards([failed]);
    expect(announcePolitely).not.toHaveBeenCalled();

    await update([failed], { [ACTION_ID]: 'confirm' });
    await update([failed]);

    expect(announcePolitely).toHaveBeenCalledTimes(1);
    expect(announcePolitely).toHaveBeenCalledWith(
      'GitHub n’a pas confirmé la création, réessaie.',
      { queue: true },
    );
  });

  it('un refus (409) : message clair, poliment annoncé, et les boutons reviennent', async () => {
    const handlers = fakeHandlers({ ok: false, message: 'Cette action est déjà en cours.' });
    await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Créer l’issue'));
    await settle();

    const error = screen.getByTestId('action-card-error');
    expect(error).toHaveTextContent('Cette action est déjà en cours.');
    expect(error.props['accessibilityLiveRegion']).toBe('polite');
    expect(button('Créer l’issue')).toBeEnabled();
  });
});

describe('message d’échec', () => {
  it('s’en va dès que l’action change d’état', async () => {
    const message = 'Murphy fait dodo : impossible de joindre le serveur.';
    const handlers = fakeHandlers({ ok: false, message, state: 'pending' });
    const { update } = await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Créer l’issue'));
    await settle();
    expect(screen.getByTestId('action-card-error')).toHaveTextContent(message);

    await update([issueAction({ state: 'running' })]);
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('relecture remise à la fin d’une réponse : le message attend l’état relu, puis s’y rapporte', async () => {
    const message = 'Cette action n’attend plus de décision.';
    const handlers = fakeHandlers({ ok: false, message, readLater: true });
    const { update } = await renderCards([issueAction()], handlers);
    await fireEvent.press(button('Modifier'));
    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'fix: autre');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();
    // Pendant la réponse : le panneau reste ouvert avec le message.
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(message);

    // Fin de la réponse : l’état relu ferme le panneau, la carte garde le message.
    await update([issueAction({ state: 'running' })]);
    expect(screen.queryByTestId('action-edit')).toBeNull();
    expect(screen.getByTestId('action-card-error')).toHaveTextContent(message);

    await update([issueAction({ state: 'failed' })]);
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('relecture remise, puis l’action relue créée : aucun message', async () => {
    const message = 'Murphy fait dodo : impossible de joindre le serveur.';
    const handlers = fakeHandlers({ ok: false, message, readLater: true });
    const { update } = await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Créer l’issue'));
    await settle();
    expect(screen.getByTestId('action-card-error')).toHaveTextContent(message);

    await update([createdIssue()]);
    expect(screen.getByTestId('action-line')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('sans état relu, se rapporte à l’état montré quand on a appuyé', async () => {
    const message = 'Murphy fait dodo : impossible de joindre le serveur.';
    const handlers = fakeHandlers({ ok: false, message });
    const { update } = await renderCards([issueAction({ state: 'failed' })], handlers);

    await fireEvent.press(button('Réessayer'));
    await settle();
    expect(screen.getByTestId('action-card-error')).toHaveTextContent(message);

    await update([issueAction({ state: 'cancelled' })]);
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });
});

describe('annuler', () => {
  it('envoie l’annulation ; annulée, la carte devient une ligne grise au titre barré', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Annuler'));
    expect(handlers.cancel).toHaveBeenCalledWith(ACTION_ID);
    await update([issueAction({ state: 'cancelled' })]);

    const line = screen.getByTestId('action-line');
    expect(line.props['accessibilityLabel']).toBe(`Issue annulée : ${TITLE}. Ouvrir le détail`);
    expect(flatStyle(within(line).getByText(`· ${TITLE}`)).textDecorationLine).toBe('line-through');
    expect(announcePolitely).toHaveBeenCalledWith('Issue annulée', { queue: true });
  });

  it('la ligne rouvre le détail, sans bouton ni lien : rien à faire', async () => {
    await renderCards([issueAction({ state: 'cancelled' })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('Tu as annulé cette issue.')).toBeOnTheScreen();
    expect(within(panel).queryByRole('link')).toBeNull();
    expect(
      within(panel)
        .getAllByRole('button')
        .map((b) => b.props['accessibilityLabel'] as unknown),
    ).toEqual(['Lire tout', 'Fermer']);
  });
});

describe('panneau « Modifier »', () => {
  async function openEdit(handlers = fakeHandlers()) {
    await renderCards([issueAction()], handlers);
    await fireEvent.press(button('Modifier'));
    return handlers;
  }

  it('reprend le genre, le titre avec son compteur, et le texte', async () => {
    await openEdit();

    const panel = screen.getByTestId('action-edit-sheet');
    expect(within(panel).getByText('Modifier l’issue')).toBeOnTheScreen();
    expect(screen.getByTestId('action-edit-kind-bug').props['accessibilityState']).toMatchObject({
      checked: true,
    });
    expect(screen.getByTestId('action-edit-title').props['value']).toBe(TITLE);
    expect(screen.getByTestId('action-edit-count')).toHaveTextContent(
      `${String(Array.from(TITLE).length)} / 100`,
    );
    expect(screen.getByTestId('action-edit-body').props['value']).toBe(issueAction().args['body']);
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('un long texte rétrécit avec le panneau : « Enregistrer » reste en vue', async () => {
    await openEdit();

    // Le panneau ne dépasse jamais l'écran (ni le clavier) : le texte, seul à pouvoir grandir,
    // rétrécit et défile en lui-même, les boutons restent sous lui.
    expect(flatStyle(screen.getByTestId('action-edit-sheet')).flexShrink).toBe(1);
    expect(flatStyle(screen.getByTestId('action-edit-body')).flexShrink).toBe(1);
  });

  it('« Enregistrer » envoie les nouveaux arguments, puis le panneau se ferme', async () => {
    const handlers = await openEdit();

    await fireEvent.press(screen.getByTestId('action-edit-kind-feature'));
    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'feat(mobile): défiler');
    await fireEvent.changeText(screen.getByTestId('action-edit-body'), 'Descendre tout seul.');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(ACTION_ID, {
      kind: 'feature',
      title: 'feat(mobile): défiler',
      body: 'Descendre tout seul.',
      scope: 'mobile',
      context: ISSUE_CONTEXT,
    });
    expect(screen.queryByTestId('action-edit')).toBeNull();
    // La carte attend toujours « Créer ».
    expect(button('Créer l’issue')).toBeEnabled();
  });

  it('un titre trop long ne s’enregistre pas, et son compteur le dit', async () => {
    await openEdit();

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'a'.repeat(101));

    expect(screen.getByTestId('action-edit-count')).toHaveTextContent('101 / 100');
    expect(screen.getByTestId('action-edit-save')).toBeDisabled();
  });

  it('un refus 400 du serveur (secret détecté) : son message, le panneau reste ouvert', async () => {
    const message = 'Le texte contient un secret : retire-le avant de proposer l’issue.';
    const handlers = await openEdit(fakeHandlers({ ok: false, message }));

    await fireEvent.changeText(screen.getByTestId('action-edit-body'), 'mot de passe : x');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('action-edit-error')).toHaveTextContent(message);
    expect(screen.getByTestId('action-edit')).toBeOnTheScreen();
    // Dit une fois : par le panneau, pas aussi par la carte derrière lui.
    expect(screen.queryByTestId('action-card-error')).toBeNull();

    // Fermé par la personne, le message s’en va avec le panneau.
    await fireEvent.press(screen.getByTestId('action-edit-cancel'));
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('un refus 409 (décidée ailleurs) : le panneau se ferme et la carte dit pourquoi', async () => {
    const message = 'Cette action n’attend plus de décision.';
    // Read again after the refusal: running.
    const handlers = fakeHandlers({ ok: false, message, state: 'running' });
    const { update } = await renderCards([issueAction()], handlers);
    await fireEvent.press(button('Modifier'));

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'fix: autre');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();
    // Relue après le refus : l’action est en cours.
    await update([issueAction({ state: 'running' })]);

    expect(screen.queryByTestId('action-edit')).toBeNull();
    expect(screen.getByTestId('action-card-error')).toHaveTextContent(message);

    // Créée ensuite : le message ne la concerne plus.
    await update([createdIssue()]);
    expect(screen.getByTestId('action-line')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-error')).toBeNull();
  });

  it('« Suivant » sur le titre passe au texte', async () => {
    await openEdit();
    // Sous Jest, `TextInput` est une doublure : son `focus` est celui de son prototype.
    const inputs = (TextInput as unknown as { prototype: { focus: () => void } }).prototype;
    const focus = jest.spyOn(inputs, 'focus');

    await fireEvent(screen.getByTestId('action-edit-title'), 'submitEditing');

    expect(focus).toHaveBeenCalledTimes(1);
    const [focused] = focus.mock.contexts as { props: { testID?: string } }[];
    expect(focused?.props.testID).toBe('action-edit-body');
    expect(screen.getByTestId('action-edit-title').props['returnKeyType']).toBe('next');
    expect(screen.getByTestId('action-edit-title').props['submitBehavior']).toBe('submit');
    focus.mockRestore();
  });

  it('le retour système et « Annuler » le ferment sans rien changer', async () => {
    const handlers = await openEdit();

    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'fix: autre');
    await fireEvent(screen.getByTestId('action-edit'), 'requestClose');
    expect(screen.queryByTestId('action-edit')).toBeNull();

    await fireEvent.press(button('Modifier'));
    expect(screen.getByTestId('action-edit-title').props['value']).toBe(TITLE);
    await fireEvent.press(screen.getByTestId('action-edit-cancel'));
    expect(screen.queryByTestId('action-edit')).toBeNull();
    expect(handlers.edit).not.toHaveBeenCalled();
  });

  it('se ferme si l’action est décidée ailleurs pendant qu’il est ouvert', async () => {
    const { update } = await renderCards([issueAction()]);
    await fireEvent.press(button('Modifier'));

    await update([issueAction({ state: 'running' })]);

    expect(screen.queryByTestId('action-edit')).toBeNull();
  });
});

describe('outil inconnu', () => {
  const other = issueAction({
    tool: 'agenda_add',
    proposal: { title: 'Dentiste mardi', detail: 'Mardi 10 h.' },
    args: { day: 'mardi' },
  });

  it('montre un contenu générique, sans étiquette ni « Modifier »', async () => {
    const handlers = fakeHandlers();
    await renderCards([other], handlers);

    expect(
      screen.getByRole('header', { name: 'Action proposée par Murphy : Dentiste mardi' }),
    ).toBeOnTheScreen();
    expect(screen.getByText('Action proposée par Murphy')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-labels')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    await fireEvent.press(button('Confirmer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });
});

describe('la carte d’une suppression de liste (#277)', () => {
  const TITLE_DELETE = 'Idées cadeaux · 5 éléments';

  it('nomme la liste et ce qu’elle contient, avec « Supprimer » et « Annuler », sur un cadre rouge', async () => {
    const handlers = fakeHandlers();
    await renderCards([listDeleteAction()], handlers);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', { name: `Supprimer la liste : ${TITLE_DELETE}` }),
    ).toBeOnTheScreen();
    expect(within(card).getByText(TITLE_DELETE, { includeHiddenElements: true })).toBeOnTheScreen();
    expect(
      within(card).getByText(
        'La liste « Idées cadeaux » et ses 5 éléments seront supprimés. Cette action est définitive.',
      ),
    ).toBeOnTheScreen();
    expect(flatStyle(card).borderColor).toBe(colors.dangerBorder);
    expect(button('Supprimer').props['testID']).toBe('action-card-confirm');
    expect(button('Annuler')).toBeOnTheScreen();
    await fireEvent.press(button('Supprimer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('sans rappel ni « Modifier » : le détail du serveur dit déjà que c’est définitif', async () => {
    await renderCards([listDeleteAction()]);

    expect(screen.queryByTestId('action-card-labels')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
  });

  it('confirmée, elle se replie en « Liste supprimée » ; annulée, « Liste gardée »', async () => {
    const { update } = await renderCards([listDeleteAction()]);
    await update([listDeleteAction({ state: 'done', result: { label: 'Liste supprimée' } })]);

    const line = screen.getByTestId('action-line');
    expect(within(line).getByText('Liste supprimée')).toBeOnTheScreen();
    expect(within(line).getByText('· ' + TITLE_DELETE)).toBeOnTheScreen();

    await update([listDeleteAction({ state: 'cancelled' })]);
    expect(within(screen.getByTestId('action-line')).getByText('Liste gardée')).toBeOnTheScreen();
  });

  it('la liste a disparu entre-temps : l’échec se dit sans reproche, et « Réessayer » renvoie', async () => {
    const handlers = fakeHandlers({ ok: false, message: 'Aucune liste ne porte ce nom.' });
    await renderCards([listDeleteAction({ state: 'failed', failure: 'gone' })], handlers);

    expect(
      screen.getByText('La liste n’a pas été supprimée. Ta proposition est gardée.'),
    ).toBeOnTheScreen();
    expect(button('Réessayer')).toBeOnTheScreen();
    await fireEvent.press(button('Réessayer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });
});

/** A creation of the agenda, the `n`-th of a reply that proposed several. */
function creation(n: number, more: Partial<Action> = {}): Action {
  const base = calendarAction();
  const card = base.proposal.calendar;
  if (card === undefined) throw new Error('Aucune carte d’agenda.');
  const title = ['Garagiste', 'Dentiste', 'Sport'][n - 1] ?? `Événement ${String(n)}`;
  return calendarAction({
    id: `9c8b7a6d-5e4f-4a3b-8c2d-1e0f0000010${String(n)}`,
    proposal: {
      title: `Nouvel événement : ${title}`,
      detail: `Créer « ${title} ».`,
      calendar: { ...card, event: { ...card.event, title } },
    },
    ...more,
  });
}

const idOf = (n: number) => creation(n).id;

describe('plusieurs cartes dans une réponse (#314)', () => {
  it('une seule carte s’affiche comme avant, sans carrousel ni « Tout créer »', async () => {
    await renderCards([creation(1)]);

    expect(screen.queryByTestId('action-carousel')).toBeNull();
    expect(screen.getByRole('header', { name: /^Nouvel événement : Garagiste/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Tout créer/ })).toBeNull();
  });

  it('les cartes défilent sur le côté, chacune lue « Proposition N sur M », dans l’ordre', async () => {
    await renderCards([creation(1), creation(2), creation(3)]);

    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
    const headers = screen.getAllByRole('header');
    expect(headers.map((header) => header.props['accessibilityLabel'] as string)).toEqual([
      expect.stringMatching(/^Proposition 1 sur 3, Nouvel événement : Garagiste/),
      expect.stringMatching(/^Proposition 2 sur 3, Nouvel événement : Dentiste/),
      expect.stringMatching(/^Proposition 3 sur 3, Nouvel événement : Sport/),
    ]);
    expect(screen.getByText('Proposition 1 sur 3 · Nouvel événement')).toBeOnTheScreen();
    // Chaque carte garde ses boutons.
    expect(screen.getAllByRole('button', { name: 'Créer' })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: 'Modifier' })).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: 'Annuler' })).toHaveLength(3);
    // Un point par carte, le premier allumé.
    expect(button('Aller à la proposition 1').props['accessibilityState']).toMatchObject({
      selected: true,
    });
    expect(button('Aller à la proposition 3').props['accessibilityState']).toMatchObject({
      selected: false,
    });
  });

  it('« Tout créer (N) » crée les cartes en attente une à une, dans l’ordre', async () => {
    const handlers = fakeHandlers();
    const pending: (() => void)[] = [];
    handlers.confirm.mockImplementation(
      () =>
        new Promise<ActionOutcome>((resolve) => {
          pending.push(() => {
            resolve({ ok: true });
          });
        }),
    );
    await renderCards([creation(1), creation(2), creation(3)], handlers);

    await fireEvent.press(button('Tout créer (3)'));
    // Une à la fois : la suivante attend la réponse de la précédente.
    expect(handlers.confirm.mock.calls).toEqual([[idOf(1)]]);
    await act(async () => {
      pending[0]?.();
      await Promise.resolve();
    });
    await settle();
    expect(handlers.confirm.mock.calls).toEqual([[idOf(1)], [idOf(2)]]);
    await act(async () => {
      pending[1]?.();
      await Promise.resolve();
    });
    await settle();
    expect(handlers.confirm.mock.calls).toEqual([[idOf(1)], [idOf(2)], [idOf(3)]]);
    await act(async () => {
      pending[2]?.();
      await Promise.resolve();
    });
    await settle();
  });

  it('un échec n’arrête pas les suivantes, et sa carte garde « Réessayer »', async () => {
    const handlers = fakeHandlers();
    handlers.confirm.mockImplementation((id) =>
      Promise.resolve(
        id === idOf(1)
          ? { ok: false, message: 'Google Agenda ne répond pas.', state: 'failed' as const }
          : { ok: true },
      ),
    );
    const { update } = await renderCards([creation(1), creation(2)], handlers);

    await fireEvent.press(button('Tout créer (2)'));
    await settle();
    await settle();
    expect(handlers.confirm.mock.calls).toEqual([[idOf(1)], [idOf(2)]]);
    // Le serveur a rendu la première en échec, la seconde créée.
    await update([creation(1, { state: 'failed' }), creation(2, { state: 'done' })]);
    expect(button('Réessayer')).toBeOnTheScreen();
    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
  });

  it('N baisse quand une carte est traitée à la main ; le bouton disparaît sous deux cartes', async () => {
    const { update } = await renderCards([creation(1), creation(2), creation(3)]);
    expect(button('Tout créer (3)')).toBeOnTheScreen();

    await update([creation(1, { state: 'cancelled' }), creation(2), creation(3)]);
    expect(button('Tout créer (2)')).toBeOnTheScreen();

    await update([creation(1, { state: 'cancelled' }), creation(2), creation(3)], {
      [idOf(2)]: 'confirm',
    });
    expect(screen.queryByRole('button', { name: /Tout créer/ })).toBeNull();
  });

  it('pas de « Tout créer » quand une carte en attente n’est pas une création', async () => {
    await renderCards([creation(1), { ...calendarUpdateAction(), id: idOf(2) }]);

    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Tout créer/ })).toBeNull();
  });

  it('une deuxième carte arrivée pendant « Modifier » ne ferme pas le panneau ni ne perd la saisie (#364)', async () => {
    const { handlers, update } = await renderCards([issueAction()]);
    await fireEvent.press(button('Modifier'));
    await fireEvent.changeText(screen.getByTestId('action-edit-title'), 'fix: autre titre');

    // La réponse propose une seconde carte : la première passe dans le carrousel.
    await update([issueAction(), creation(2)]);

    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
    expect(screen.getByTestId('action-edit')).toBeOnTheScreen();
    expect(screen.getByTestId('action-edit-title').props['value']).toBe('fix: autre titre');
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();
    expect(handlers.edit).toHaveBeenCalledWith(
      ACTION_ID,
      expect.objectContaining({ title: 'fix: autre titre' }),
    );
    expect(screen.queryByTestId('action-edit')).toBeNull();
  });

  it('quand plus rien n’attend, le carrousel se replie en lignes « Créé » / « Annulé »', async () => {
    const { update } = await renderCards([creation(1), creation(2)]);

    await update([creation(1, { state: 'done' }), creation(2)]);
    expect(screen.getByTestId('action-carousel')).toBeOnTheScreen();
    announcePolitely.mockClear();
    await update([creation(1, { state: 'done' }), creation(2, { state: 'cancelled' })]);

    expect(screen.queryByTestId('action-carousel')).toBeNull();
    expect(screen.getAllByTestId('action-line')).toHaveLength(2);
    // La dernière carte décidée se dit encore, même repliée.
    expect(announcePolitely).toHaveBeenCalledTimes(1);
  });
});
