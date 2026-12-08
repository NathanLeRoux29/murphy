import { MAX_MEMORY_FACT_LENGTH } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { MemoryLines } from '../../src/components/MemoryLines';
import { openMemory } from '../../src/navigation/openMemory';
import type { FactLookup, MemoryLineActions } from '../../src/state/memoryLine';
import type { ChatMemoryEvent } from '../../src/state/messages';
import { colors, MIN_TOUCH } from '../../src/theme';
import { factId, memoryFact } from '../memoryFixtures';

jest.mock('../../src/navigation/openMemory', () => ({ openMemory: jest.fn() }));

const FACT = factId(1);
const NEW_FACT = factId(2);

const saved: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
  kind: 'saved',
  factId: FACT,
  text: 'Habite à Annecy',
  undone: false,
};
const updated: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000002',
  kind: 'updated',
  factId: FACT,
  text: 'Habite à Grenoble',
  previous: 'Habite à Annecy',
  undone: false,
};
const forgotten: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000003',
  kind: 'forgotten',
  factId: NEW_FACT,
  text: 'N’aime pas le poisson',
  undone: false,
};
const third: ChatMemoryEvent = {
  id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000004',
  kind: 'saved',
  factId: factId(3),
  text: 'Aime le thé',
  undone: false,
};

const CURRENT = memoryFact(1, { text: 'Habite à Annecy', origin: 'said' });

function fakeActions(lookup: FactLookup = { status: 'found', fact: CURRENT }) {
  return {
    findFact: jest.fn<Promise<FactLookup>, [string]>(() => Promise.resolve(lookup)),
    correct: jest.fn<ReturnType<MemoryLineActions['correct']>, [string, string]>(() =>
      Promise.resolve({ ok: true }),
    ),
    remove: jest.fn<ReturnType<MemoryLineActions['remove']>, [string, string]>(() =>
      Promise.resolve({ ok: true }),
    ),
    undo: jest.fn<ReturnType<MemoryLineActions['undo']>, [string]>(() =>
      Promise.resolve({ ok: true }),
    ),
  };
}

/** A phone with a status bar and a gesture bar: the panel needs their sizes. */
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

async function renderLines(
  events: readonly ChatMemoryEvent[],
  actions = fakeActions(),
  live = false,
) {
  await render(<MemoryLines events={events} live={live} actions={actions} />, { wrapper: Phone });
  return actions;
}

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

function line(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

function panel() {
  return screen.getByTestId('memory-line-panel');
}

/** Opens the panel of a line and waits for its fact to be read. */
async function openLine(name: string | RegExp): Promise<void> {
  await fireEvent.press(line(name));
  await act(async () => {
    await Promise.resolve();
  });
}

const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

beforeEach(() => {
  // 15 h de la machine, le 3 décembre 2026 : le fuseau des tests ne doit rien changer.
  jest.useFakeTimers({ now: new Date(2026, 11, 3, 15, 0, 0, 0) });
  announce.mockClear();
  announcePolitely.mockClear();
  jest.mocked(openMemory).mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('ligne sous la réponse', () => {
  it('ne montre rien sans événement', async () => {
    await renderLines([]);

    expect(screen.queryByTestId('memory-lines')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('montre un fait retenu : un bouton de 44 px, son étiquette complète et son indice', async () => {
    await renderLines([saved]);

    const button = line('Murphy a retenu : Habite à Annecy');
    expect(button.props['accessibilityHint']).toBe('Ouvre le panneau pour corriger ou supprimer');
    expect(flatStyle(button).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(within(button).getByText('Murphy a retenu :')).toBeOnTheScreen();
    expect(within(button).getByText('Habite à Annecy')).toBeOnTheScreen();
  });

  it('montre une mise à jour avec l’ancienne valeur', async () => {
    await renderLines([updated]);

    const button = line('Murphy a mis à jour : Habite à Grenoble, avant : Habite à Annecy');
    expect(within(button).getByText('(avant : Habite à Annecy)')).toBeOnTheScreen();
  });

  it('barre un fait oublié, dans les couleurs du thème', async () => {
    await renderLines([forgotten]);

    const button = line('Murphy a oublié : N’aime pas le poisson');
    expect(button.props['accessibilityHint']).toBe('Ouvre le panneau pour annuler');
    expect(flatStyle(within(button).getByText('N’aime pas le poisson'))).toMatchObject({
      textDecorationLine: 'line-through',
      color: colors.textSecondary,
    });
  });

  it('montre une ligne par fait jusqu’à deux', async () => {
    await renderLines([saved, forgotten]);

    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('au-delà de deux, une ligne groupée qui ouvre la liste', async () => {
    await renderLines([saved, { ...third, id: 'x' }, third]);

    expect(screen.getAllByRole('button')).toHaveLength(1);
    const group = line('Murphy a retenu 3 choses');
    expect(group.props['accessibilityHint']).toBe('Ouvre la liste');
    expect(flatStyle(group).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
  });
});

describe('panneau d’une ligne', () => {
  it('est modal, avec le titre en en-tête, le fait tel qu’il est sur la fiche et son origine', async () => {
    const actions = await renderLines([saved]);

    await openLine(/Murphy a retenu/);

    expect(actions.findFact).toHaveBeenCalledWith(FACT);
    const sheet = within(panel());
    expect(sheet.getByRole('header')).toHaveTextContent('Murphy a retenu');
    expect(sheet.getByText('Habite à Annecy')).toBeOnTheScreen();
    expect(sheet.getByText('Dit par toi, le 3 décembre')).toBeOnTheScreen();
    expect(screen.getByTestId('memory-line-panel-sheet')).toHaveProp(
      'accessibilityViewIsModal',
      true,
    );
    for (const name of ['Corriger', 'Annuler : ne pas le retenir', 'Supprimer']) {
      expect(flatStyle(sheet.getByRole('button', { name })).minHeight).toBeGreaterThanOrEqual(
        MIN_TOUCH,
      );
    }
  });

  it('se ferme avec le retour d’Android et avec le geste « retour » des lecteurs d’écran', async () => {
    await renderLines([saved]);
    await openLine(/Murphy a retenu/);

    await fireEvent(panel(), 'requestClose');
    expect(screen.queryByTestId('memory-line-panel')).toBeNull();

    await openLine(/Murphy a retenu/);
    await fireEvent(screen.getByTestId('memory-line-panel-sheet'), 'accessibilityEscape');
    expect(screen.queryByTestId('memory-line-panel')).toBeNull();
  });

  it('montre le fait corrigé depuis, pas celui que Murphy avait retenu', async () => {
    await renderLines(
      [saved],
      fakeActions({ status: 'found', fact: { ...CURRENT, text: 'Habite à Lyon' } }),
    );

    await openLine(/Murphy a retenu/);

    expect(within(panel()).getByText('Habite à Lyon')).toBeOnTheScreen();
  });

  it('montre l’ancienne valeur d’une mise à jour', async () => {
    await renderLines(
      [updated],
      fakeActions({ status: 'found', fact: { ...CURRENT, text: 'Habite à Grenoble' } }),
    );

    await openLine(/Murphy a mis à jour/);

    expect(within(panel()).getByText('Avant : Habite à Annecy')).toBeOnTheScreen();
    expect(
      within(panel()).getByRole('button', { name: 'Annuler : revenir à « Habite à Annecy »' }),
    ).toBeOnTheScreen();
  });

  it('un fait oublié : seulement l’annulation', async () => {
    await renderLines([forgotten], fakeActions({ status: 'absent' }));

    await openLine(/Murphy a oublié/);

    const sheet = within(panel());
    expect(sheet.getByText('N’est plus dans ta mémoire.')).toBeOnTheScreen();
    expect(
      sheet.getByRole('button', { name: 'Annuler : s’en souvenir de nouveau' }),
    ).toBeOnTheScreen();
    expect(sheet.queryByRole('button', { name: 'Corriger' })).toBeNull();
    expect(sheet.queryByRole('button', { name: 'Supprimer' })).toBeNull();
  });

  it('dit la raison d’un oubli fait pour faire de la place', async () => {
    const madeRoom: ChatMemoryEvent = {
      ...forgotten,
      reason: 'make_room',
      replacedBy: FACT,
    };
    await renderLines([madeRoom, saved], fakeActions({ status: 'absent' }));

    await openLine(/Murphy a oublié/);

    const sheet = within(panel());
    expect(sheet.getByText('Oublié pour faire de la place.')).toBeOnTheScreen();
    expect(
      sheet.getByRole('button', {
        name: 'Annuler : le remettre à la place de « Habite à Annecy »',
      }),
    ).toBeOnTheScreen();
  });

  it('une lecture de la fiche qui échoue : son message, l’annulation reste possible', async () => {
    await renderLines(
      [saved],
      fakeActions({
        status: 'failed',
        message: 'Murphy fait dodo : impossible de joindre le serveur.',
      }),
    );

    await openLine(/Murphy a retenu/);

    const sheet = within(panel());
    expect(
      sheet.getByText('Murphy fait dodo : impossible de joindre le serveur.'),
    ).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Annuler : ne pas le retenir' })).toBeOnTheScreen();
    expect(sheet.queryByRole('button', { name: 'Corriger' })).toBeNull();
  });

  it('montre « Chargement… » tant que la fiche n’est pas lue', async () => {
    const actions = fakeActions();
    actions.findFact.mockReturnValue(new Promise(() => undefined));
    await renderLines([saved], actions);

    await fireEvent.press(line(/Murphy a retenu/));

    expect(within(panel()).getByText('Chargement…')).toBeOnTheScreen();
  });

  it('un fait supprimé par toi : rien à faire, ni à lire', async () => {
    const actions = await renderLines([
      { ...saved, trace: { kind: 'deleted', text: 'Habite à Annecy' } },
    ]);

    await openLine('Tu as supprimé : Habite à Annecy');

    expect(actions.findFact).not.toHaveBeenCalled();
    const sheet = within(panel());
    expect(sheet.getByRole('header')).toHaveTextContent('Tu as supprimé');
    expect(sheet.queryByRole('button', { name: /Annuler|Corriger|Supprimer/ })).toBeNull();
  });

  it('« Voir toute la mémoire » ferme le panneau et ouvre l’écran Mémoire', async () => {
    await renderLines([saved]);
    await openLine(/Murphy a retenu/);

    const link = within(panel()).getByRole('link', { name: 'Voir toute la mémoire' });
    expect(flatStyle(link).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    await fireEvent.press(link);

    expect(screen.queryByTestId('memory-line-panel')).toBeNull();
    expect(openMemory).toHaveBeenCalledTimes(1);
  });

  describe('corriger', () => {
    it('part du fait actuel, compte ses caractères et l’envoie', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));

      const field = screen.getByLabelText('Le fait');
      expect(field.props['value']).toBe('Habite à Annecy');
      expect(screen.getByText(`15 / ${String(MAX_MEMORY_FACT_LENGTH)}`)).toBeOnTheScreen();
      await fireEvent.changeText(field, 'Habite à Lyon ');
      expect(screen.getByText(`13 / ${String(MAX_MEMORY_FACT_LENGTH)}`)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

      expect(actions.correct).toHaveBeenCalledWith(FACT, 'Habite à Lyon');
      expect(screen.queryByTestId('memory-line-panel')).toBeNull();
      expect(announce).toHaveBeenCalledWith('Corrigé : Habite à Lyon');
    });

    it('donne au champ un identifiant stable, distinct de son étiquette (parcours Maestro)', async () => {
      await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));

      expect(screen.getByTestId('memory-fact-input')).toBe(screen.getByLabelText('Le fait'));
    });

    it('n’envoie pas un fait inchangé ou trop long', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));

      const save = screen.getByRole('button', { name: 'Enregistrer' });
      expect(save).toBeDisabled();
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'x'.repeat(121));
      expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
      await fireEvent(screen.getByLabelText('Le fait'), 'submitEditing');

      expect(actions.correct).not.toHaveBeenCalled();
    });

    it('garde le panneau ouvert avec le message d’un échec', async () => {
      const actions = fakeActions();
      actions.correct.mockResolvedValue({
        ok: false,
        message: 'Ce fait n’est plus dans ta mémoire.',
      });
      await renderLines([saved], actions);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');
      await fireEvent(screen.getByLabelText('Le fait'), 'submitEditing');

      expect(within(panel()).getByText('Ce fait n’est plus dans ta mémoire.')).toBeOnTheScreen();
    });

    it('Murphy change le fait pendant la correction : relu, la correction est bloquée avec un message clair', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');

      // La réponse continue : Murphy met à jour ce même fait.
      const changed = { ...CURRENT, text: 'Habite à Chambéry' };
      actions.findFact.mockResolvedValue({ status: 'found', fact: changed });
      const update: ChatMemoryEvent = {
        ...updated,
        text: 'Habite à Chambéry',
        previous: 'Habite à Annecy',
      };
      await screen.rerender(<MemoryLines events={[saved, update]} live actions={actions} />);
      await act(async () => {
        await Promise.resolve();
      });

      expect(actions.findFact).toHaveBeenCalledTimes(2);
      const notice = within(panel()).getByText(
        'Murphy vient de changer ce fait : « Habite à Chambéry ». Reprends sa version avant de corriger.',
      );
      expect(notice.props['accessibilityLiveRegion']).toBe('polite');
      expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();

      await fireEvent.press(screen.getByRole('button', { name: 'Reprendre sa version' }));

      expect(screen.getByLabelText('Le fait').props['value']).toBe('Habite à Chambéry');
      expect(within(panel()).queryByText(/Murphy vient de changer ce fait/)).toBeNull();
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');
      await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));
      expect(actions.correct).toHaveBeenCalledWith(FACT, 'Habite à Lyon');
    });

    it('relit le fait juste avant d’enregistrer : un changement venu d’ailleurs n’est pas écrasé', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');

      // Mis à jour par une autre réponse, sans événement sous celle-ci.
      actions.findFact.mockResolvedValue({
        status: 'found',
        fact: { ...CURRENT, text: 'Habite à Chambéry' },
      });
      await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

      expect(actions.correct).not.toHaveBeenCalled();
      expect(within(panel()).getByText(/Murphy vient de changer ce fait/)).toBeOnTheScreen();
    });

    it('un fait parti juste avant d’enregistrer : rien n’est envoyé, le panneau le dit', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');

      actions.findFact.mockResolvedValue({ status: 'absent' });
      await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

      expect(actions.correct).not.toHaveBeenCalled();
      expect(within(panel()).getByText('N’est plus dans ta mémoire.')).toBeOnTheScreen();
    });

    it('la relecture avant d’enregistrer échoue : son message, rien n’est envoyé', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));
      await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Lyon');

      actions.findFact.mockResolvedValue({
        status: 'failed',
        message: 'Murphy fait dodo : impossible de joindre le serveur.',
      });
      await fireEvent.press(screen.getByRole('button', { name: 'Enregistrer' }));

      expect(actions.correct).not.toHaveBeenCalled();
      expect(
        within(panel()).getByText('Murphy fait dodo : impossible de joindre le serveur.'),
      ).toBeOnTheScreen();
    });

    it('« Annuler » revient aux actions de la ligne', async () => {
      await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Corriger' }));

      await fireEvent.press(screen.getByRole('button', { name: 'Annuler' }));

      expect(within(panel()).getByRole('header')).toHaveTextContent('Murphy a retenu');
    });
  });

  describe('supprimer', () => {
    it('demande confirmation, puis supprime le fait tel qu’il est sur la fiche', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Supprimer' }));

      const sheet = within(panel());
      expect(sheet.getByRole('header')).toHaveTextContent('Supprimer ce fait ?');
      expect(
        sheet.getByText("« Habite à Annecy » sera effacé. Murphy ne s'en souviendra plus."),
      ).toBeOnTheScreen();
      expect(announce).toHaveBeenCalledWith(
        "Supprimer ce fait ? « Habite à Annecy » sera effacé. Murphy ne s'en souviendra plus.",
      );
      await fireEvent.press(sheet.getByRole('button', { name: 'Supprimer' }));

      expect(actions.remove).toHaveBeenCalledWith(FACT, 'Habite à Annecy');
      expect(screen.queryByTestId('memory-line-panel')).toBeNull();
      expect(announce).toHaveBeenCalledWith('Supprimé : Habite à Annecy');
    });

    it('« Annuler » ne supprime rien', async () => {
      const actions = await renderLines([saved]);
      await openLine(/Murphy a retenu/);
      await fireEvent.press(screen.getByRole('button', { name: 'Supprimer' }));

      await fireEvent.press(screen.getByRole('button', { name: 'Annuler' }));

      expect(actions.remove).not.toHaveBeenCalled();
      expect(within(panel()).getByRole('header')).toHaveTextContent('Murphy a retenu');
    });
  });

  describe('annuler', () => {
    it('annule une mise à jour, ferme le panneau et le dit', async () => {
      const actions = await renderLines([updated]);
      await openLine(/Murphy a mis à jour/);

      await fireEvent.press(
        screen.getByRole('button', { name: 'Annuler : revenir à « Habite à Annecy »' }),
      );

      expect(actions.undo).toHaveBeenCalledWith(updated.id);
      expect(screen.queryByTestId('memory-line-panel')).toBeNull();
      expect(announce).toHaveBeenCalledWith('Mise à jour annulée : Habite à Annecy');
    });

    it('un refus du serveur (409) : son message clair, le panneau reste', async () => {
      const actions = fakeActions();
      actions.undo.mockResolvedValue({
        ok: false,
        message: 'Ce fait a changé depuis : l’annulation n’est plus possible.',
      });
      await renderLines([saved], actions);
      await openLine(/Murphy a retenu/);

      await fireEvent.press(screen.getByRole('button', { name: 'Annuler : ne pas le retenir' }));

      const message = within(panel()).getByText(
        'Ce fait a changé depuis : l’annulation n’est plus possible.',
      );
      expect(message.props['accessibilityLiveRegion']).toBe('polite');
    });

    it('ne propose plus d’annuler une ligne déjà annulée', async () => {
      await renderLines([{ ...updated, undone: true }]);

      await openLine('Mise à jour annulée : Habite à Annecy');

      expect(within(panel()).queryByRole('button', { name: /^Annuler/ })).toBeNull();
      expect(within(panel()).getByRole('button', { name: 'Corriger' })).toBeOnTheScreen();
    });
  });

  describe('liste d’une ligne groupée', () => {
    it('« Voir toute la mémoire » ferme la liste et ouvre l’écran Mémoire', async () => {
      await renderLines([saved, forgotten, third]);
      await fireEvent.press(line('Murphy a changé 3 choses dans sa mémoire'));

      await fireEvent.press(within(panel()).getByRole('link', { name: 'Voir toute la mémoire' }));

      expect(screen.queryByTestId('memory-line-panel')).toBeNull();
      expect(openMemory).toHaveBeenCalledTimes(1);
    });

    it('montre chaque ligne, puis le panneau de celle touchée, et revient à la liste', async () => {
      const actions = await renderLines([saved, forgotten, third]);

      await fireEvent.press(line('Murphy a changé 3 choses dans sa mémoire'));
      const sheet = within(panel());
      expect(sheet.getByRole('header')).toHaveTextContent(
        'Murphy a changé 3 choses dans sa mémoire',
      );
      expect(sheet.getByRole('link', { name: 'Voir toute la mémoire' })).toBeOnTheScreen();

      await openLine('Murphy a retenu : Aime le thé');
      expect(actions.findFact).toHaveBeenCalledWith(factId(3));
      expect(within(panel()).getByRole('header')).toHaveTextContent('Murphy a retenu');

      await fireEvent.press(screen.getByRole('button', { name: 'Retour à la liste' }));
      expect(within(panel()).getAllByRole('button', { name: /^Murphy a/ })).toHaveLength(3);
    });
  });
});

describe('annonce de la ligne', () => {
  it('ne dit rien pendant la réponse, puis dit poliment ce que Murphy a retenu à la fin', async () => {
    const actions = fakeActions();
    await render(<MemoryLines events={[]} live actions={actions} />);
    await screen.rerender(<MemoryLines events={[saved]} live actions={actions} />);
    expect(announcePolitely).not.toHaveBeenCalled();

    await screen.rerender(<MemoryLines events={[saved]} live={false} actions={actions} />);

    expect(announcePolitely).toHaveBeenCalledTimes(1);
    expect(announcePolitely).toHaveBeenCalledWith('Murphy a retenu : Habite à Annecy', {
      queue: true,
    });
  });

  it('dit la ligne groupée au-delà de deux faits', async () => {
    const actions = fakeActions();
    await render(<MemoryLines events={[]} live actions={actions} />);
    await screen.rerender(
      <MemoryLines events={[saved, forgotten, third]} live={false} actions={actions} />,
    );

    expect(announcePolitely).toHaveBeenCalledWith('Murphy a changé 3 choses dans sa mémoire', {
      queue: true,
    });
  });

  it('après un réessai, ne compte que ce que Murphy vient de faire', async () => {
    const actions = fakeActions();
    // La réponse reprise garde ses deux lignes ; la reprise en ajoute une, puis trois.
    await render(<MemoryLines events={[saved, forgotten]} live actions={actions} />);
    await screen.rerender(
      <MemoryLines events={[saved, forgotten, third]} live={false} actions={actions} />,
    );

    expect(announcePolitely).toHaveBeenCalledWith('Murphy a retenu : Aime le thé', {
      queue: true,
    });

    const more = [1, 2, 3].map((n) => ({ ...third, id: `${third.id}-${String(n)}` }));
    await screen.rerender(
      <MemoryLines events={[saved, forgotten, third]} live actions={actions} />,
    );
    await screen.rerender(
      <MemoryLines events={[saved, forgotten, third, ...more]} live={false} actions={actions} />,
    );

    expect(announcePolitely).toHaveBeenLastCalledWith('Murphy a retenu 3 choses', { queue: true });
  });

  it('ne dit pas ce qui était déjà là, ni une réponse relue', async () => {
    const actions = fakeActions();
    await render(<MemoryLines events={[saved]} live actions={actions} />);
    await screen.rerender(<MemoryLines events={[saved]} live={false} actions={actions} />);
    await screen.rerender(
      <MemoryLines events={[saved, forgotten]} live={false} actions={actions} />,
    );

    expect(announcePolitely).not.toHaveBeenCalled();
  });
});
