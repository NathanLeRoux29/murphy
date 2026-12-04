import type { Action } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import {
  AccessibilityInfo,
  Linking,
  StyleSheet,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { MIN_TOUCH } from '../../src/theme';
import { ACTION_ID, createdIssue, issueAction } from '../fakeServer';

const TITLE = 'fix(mobile): la liste des sources ne défile pas';

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeHandlers(outcome: ActionOutcome = { ok: true }) {
  return {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    edit: jest.fn<Promise<ActionOutcome>, Parameters<ActionCardHandlers['edit']>>(() =>
      Promise.resolve(outcome),
    ),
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

async function renderCards(actions: readonly Action[], handlers: Handlers = fakeHandlers()) {
  const view = await render(<ActionCards actions={actions} handlers={handlers} />, {
    wrapper: Phone,
  });
  return {
    handlers,
    /** Shows the actions as the store would after a change. */
    update: (next: readonly Action[]) =>
      view.rerender(<ActionCards actions={next} handlers={handlers} />),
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

  it('est une région nommée : en-tête, titre, étiquettes écrites, texte, rappel du dépôt public', async () => {
    await renderCards([issueAction()]);

    const card = screen.getByTestId('action-card');
    expect(card.props['role']).toBe('region');
    expect(card.props['accessibilityLabel']).toBe(`Proposition d’issue : bug, ${TITLE}`);
    expect(within(card).getByText('Nouvelle issue sur le dépôt')).toBeOnTheScreen();
    expect(within(card).getByText(TITLE)).toBeOnTheScreen();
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
  it('envoie la confirmation une seule fois, boutons désactivés pendant l’envoi', async () => {
    const answer = deferred<ActionOutcome>();
    const handlers = fakeHandlers();
    handlers.confirm.mockReturnValue(answer.promise);
    await renderCards([issueAction()], handlers);

    await fireEvent.press(button('Créer l’issue'));
    await fireEvent.press(button('Créer l’issue'));

    expect(handlers.confirm).toHaveBeenCalledTimes(1);
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    for (const name of ['Créer l’issue', 'Modifier', 'Annuler']) {
      expect(button(name)).toBeDisabled();
    }
    await act(async () => {
      answer.resolve({ ok: true });
      await Promise.resolve();
    });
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
    expect(line.props['accessibilityLabel']).toBe(`Issue #182 créée : ${TITLE}. Ouvrir le détail`);
    expect(line).toHaveTextContent(`✓Issue #182 créée· ${TITLE}›`);
    expect(flatStyle(line).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(announcePolitely).toHaveBeenCalledWith('Issue #182 créée', { queue: true });
  });

  it('ne dit rien de ce que la carte montrait déjà en arrivant', async () => {
    await renderCards([createdIssue()]);

    expect(screen.getByTestId('action-line')).toBeOnTheScreen();
    expect(announcePolitely).not.toHaveBeenCalled();
  });

  it('la ligne ouvre le détail dans un panneau, avec « Voir sur GitHub ↗ »', async () => {
    await renderCards([createdIssue()]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText(TITLE)).toBeOnTheScreen();
    expect(within(panel).getByText('✓ Issue #182 créée')).toBeOnTheScreen();
    expect(within(panel).queryByText('Créer l’issue')).toBeNull();
    await fireEvent.press(within(panel).getByRole('link', { name: 'Voir sur GitHub ↗' }));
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

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'GitHub n’a pas confirmé la création. Ta proposition est gardée.',
    );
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
    const answer = deferred<ActionOutcome>();
    const handlers = fakeHandlers();
    handlers.confirm.mockReturnValue(answer.promise);
    await renderCards([issueAction({ state: 'failed' })], handlers);

    await fireEvent.press(button('Réessayer'));

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    expect(button('Réessayer')).toBeDisabled();
    expect(screen.queryByTestId('action-card-edit')).toBeNull();
    await act(async () => {
      answer.resolve({ ok: true });
      await Promise.resolve();
    });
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

    expect(screen.getByTestId('action-card').props['accessibilityLabel']).toBe(
      'Proposition : Dentiste mardi',
    );
    expect(screen.getByText('Action proposée par Murphy')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-labels')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    await fireEvent.press(button('Confirmer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });
});
