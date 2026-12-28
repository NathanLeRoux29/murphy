import type { Action } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import { MAX_RAW_LENGTH, MAX_SHOWN_TEXT, mcpRawJson } from '../../src/format/mcpCard';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { colors, fontFamily, MIN_TOUCH } from '../../src/theme';
import { mcpAction, mcpCard, NOTE_BODY, taskUpdateCard } from '../mcpFixtures';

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

async function renderCards(
  actions: readonly Action[],
  handlers: ReturnType<typeof fakeHandlers> = fakeHandlers(),
) {
  const view = await render(<ActionCards actions={actions} handlers={handlers} />, {
    wrapper: Phone,
  });
  return {
    handlers,
    update: (next: readonly Action[], sending: Record<string, 'confirm'> = {}) =>
      view.rerender(<ActionCards actions={next} handlers={handlers} sending={sending} />),
  };
}

function flatStyle(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
  return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

/** The names of the buttons of the card, in order. */
function buttonNames(): string[] {
  return within(screen.getByTestId('action-card'))
    .getAllByRole('button')
    .map((element) => element.props['accessibilityLabel'] as string);
}

const HIDDEN_TOO = { includeHiddenElements: true };

const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

beforeEach(() => {
  announcePolitely.mockClear();
});

describe('carte d’un outil d’un service (maquette MCP, partie 5)', () => {
  it('l’icône de prise, « Utiliser un outil de Notes de test », l’outil et sa description', async () => {
    await renderCards([mcpAction()]);

    const card = screen.getByTestId('action-card');
    expect(
      screen.getByRole('header', { name: 'Utiliser un outil de Notes de test : note_create' }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('Utiliser un outil de Notes de test')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-plug', HIDDEN_TOO)).toBeOnTheScreen();
    const tool = within(card).getByText('note_create', HIDDEN_TOO);
    expect(flatStyle(tool).fontFamily).toBe(fontFamily.mono);
    expect(
      within(card).getByText('Crée une note avec un titre, un texte et des étiquettes.'),
    ).toBeOnTheScreen();
  });

  it('les arguments, clé : valeur, chacun lu d’un bloc', async () => {
    await renderCards([mcpAction()]);

    const rows = screen.getAllByTestId(/^action-card-arg-\w+$/);
    expect(rows.map((row) => row.props['accessibilityLabel'] as string)).toEqual([
      'title : Révision du vélo',
      `body : ${NOTE_BODY}`,
      'tags : vélo, entretien',
      'pinned : non',
    ]);
    for (const row of rows) expect(row.props['accessible']).toBe(true);
    const tags = screen.getByTestId('action-card-arg-tags');
    expect(within(tags).getByText('vélo')).toBeOnTheScreen();
    expect(within(tags).getByText('entretien')).toBeOnTheScreen();
    expect(within(screen.getByTestId('action-card-arg-pinned')).getByText('non')).toBeOnTheScreen();
  });

  it('le service et l’outil, puis les arguments, puis les boutons', async () => {
    await renderCards([mcpAction()]);

    expect(buttonNames()).toEqual(['Lire tout', 'Voir tel quel', 'Valider', 'Annuler']);
    for (const name of buttonNames()) {
      expect(flatStyle(button(name)).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('un texte long replié sur 3 lignes, que « Lire tout » déplie', async () => {
    await renderCards([mcpAction()]);

    const body = () => screen.getByTestId('action-card-arg-body-text');
    expect(body().props['numberOfLines']).toBe(3);
    expect(button('Lire tout').props['accessibilityState']).toMatchObject({ expanded: false });

    await fireEvent.press(button('Lire tout'));
    expect(body().props['numberOfLines']).toBeUndefined();
    expect(button('Réduire').props['accessibilityState']).toMatchObject({ expanded: true });

    await fireEvent.press(button('Réduire'));
    expect(body().props['numberOfLines']).toBe(3);
  });

  it('une valeur longue dans une liste ou un objet imbriqué : « Lire tout » la déplie (#493)', async () => {
    const long = `${'Une ligne de la liste, assez longue pour être repliée. '.repeat(4)}Fin.`;
    await renderCards([
      mcpAction(mcpCard({ args: { steps: [long, 'court'], blocks: [{ text: long }] } })),
    ]);

    const folded = (): unknown[] =>
      screen
        .getAllByText(new RegExp(long.slice(0, 30)))
        .map((text): unknown => text.props['numberOfLines']);
    expect(folded()).toEqual([3, 3]);
    // Un « Lire tout » par ligne d'argument, sous la ligne : la ligne se lit toujours d'un bloc.
    const readAll = screen.getAllByRole('button', { name: 'Lire tout' });
    expect(readAll).toHaveLength(2);
    expect(
      within(screen.getByTestId('action-card-arg-steps')).queryByRole('button', {
        name: 'Lire tout',
      }),
    ).toBeNull();

    await fireEvent.press(readAll[0] as never);
    expect(folded()).toEqual([undefined, 3]);
    await fireEvent.press(button('Réduire'));
    expect(folded()).toEqual([3, 3]);
  });

  it('un texte court n’a pas de « Lire tout »', async () => {
    await renderCards([mcpAction(mcpCard({ args: { title: 'Révision du vélo' } }))]);

    expect(screen.queryByRole('button', { name: 'Lire tout' })).toBeNull();
  });

  it('« Voir tel quel » montre le JSON exact, à chasse fixe', async () => {
    await renderCards([mcpAction(taskUpdateCard())]);

    expect(screen.queryByTestId('action-card-raw')).toBeNull();
    expect(button('Voir tel quel').props['accessibilityState']).toMatchObject({ expanded: false });

    await fireEvent.press(button('Voir tel quel'));
    const raw = screen.getByTestId('action-card-raw');
    expect(raw.props['children']).toBe(mcpRawJson(taskUpdateCard().args));
    expect(flatStyle(raw).fontFamily).toBe(fontFamily.mono);
    expect(raw.props['selectable']).toBe(true);
    expect(button('Voir tel quel').props['accessibilityState']).toMatchObject({ expanded: true });

    await fireEvent.press(button('Voir tel quel'));
    expect(screen.queryByTestId('action-card-raw')).toBeNull();
  });

  it('un objet dans un objet : ses clés en retrait, sous un filet ; oui pour un booléen', async () => {
    await renderCards([mcpAction(taskUpdateCard())]);

    expect(screen.getByRole('header').props['accessibilityLabel']).toBe(
      'Utiliser un outil de Tâches de test : task_update',
    );
    const nested = screen.getByTestId('action-card-arg-changes-rows');
    expect(flatStyle(nested)).toMatchObject({
      borderLeftWidth: 2,
      borderLeftColor: colors.borderStrong,
    });
    expect(
      within(nested).getByTestId('action-card-arg-changes.due').props['accessibilityLabel'],
    ).toBe('due : 2027-02-28');
    expect(
      within(nested).getByTestId('action-card-arg-changes.checklist').props['accessibilityLabel'],
    ).toBe('checklist : chaîne, plaquettes, pneu arrière');
    expect(screen.getByTestId('action-card-arg-notify').props['accessibilityLabel']).toBe(
      'notify : oui',
    );
  });

  it('une liste longue : une puce par ligne', async () => {
    const items = ['chaîne', 'plaquettes', 'pneu arrière', 'câbles', 'gaines', 'guidoline'];
    await renderCards([mcpAction(mcpCard({ args: { checklist: items } }))]);

    const row = screen.getByTestId('action-card-arg-checklist');
    expect(row.props['accessibilityLabel']).toBe(`checklist : ${items.join(', ')}`);
    expect(within(row).getAllByText(/^• /)).toHaveLength(6);
  });

  it('le titre du schéma à la place de la clé', async () => {
    await renderCards([
      mcpAction(mcpCard({ args: { title: 'Révision' }, titles: { title: 'Titre de la note' } })),
    ]);

    expect(screen.getByTestId('action-card-arg-title').props['accessibilityLabel']).toBe(
      'Titre de la note : Révision',
    );
  });

  it('les textes du service sont du texte brut : ni markdown ni lien', async () => {
    const description = 'Voir **ici** : [lien](https://exemple.test) <b>gras</b>';
    await renderCards([
      mcpAction(mcpCard({ description, args: { url: 'https://exemple.test/a' } })),
    ]);

    expect(screen.getByText(description)).toBeOnTheScreen();
    expect(screen.getByText('https://exemple.test/a')).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('la description se replie d’après ses points de code, comme le reste (#493)', async () => {
    // 100 émojis : 200 unités UTF-16, mais 100 points de code, sous le seuil de 160.
    const description = '🚲'.repeat(100);
    await renderCards([mcpAction(mcpCard({ description, args: { a: 1 } }))]);

    expect(screen.getByTestId('action-card-description').props['numberOfLines']).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Lire tout' })).toBeNull();
  });

  it('une description longue est repliée, elle aussi', async () => {
    const description = `${'Une description très longue. '.repeat(30)}Fin.`;
    await renderCards([mcpAction(mcpCard({ description, args: { a: 1 } }))]);

    expect(screen.getByTestId('action-card-description').props['numberOfLines']).toBe(3);
    await fireEvent.press(button('Lire tout'));
    expect(screen.getByTestId('action-card-description').props['numberOfLines']).toBeUndefined();
  });

  it('un argument de 100 Ko ne fige rien : replié, et coupé avant d’être dessiné', async () => {
    const huge = 'x'.repeat(100_000);
    await renderCards([mcpAction(mcpCard({ args: { body: huge } }))]);

    // Mesuré sans chrono : ce qui est dessiné est borné, quelle que soit la machine.
    const body = screen.getByTestId('action-card-arg-body-text');
    expect(body.props['numberOfLines']).toBe(3);
    expect(String(body.props['children']).length).toBeLessThanOrEqual(MAX_SHOWN_TEXT + 40);
    await fireEvent.press(button('Voir tel quel'));
    const raw = String(screen.getByTestId('action-card-raw').props['children']);
    expect(raw.length).toBeLessThanOrEqual(MAX_RAW_LENGTH + 40);
  });

  it('« Valider » confirme, « Annuler » annule', async () => {
    const { handlers } = await renderCards([mcpAction()]);

    await fireEvent.press(button('Valider'));
    expect(handlers.confirm).toHaveBeenCalledWith(mcpAction().id);
    await fireEvent.press(button('Annuler'));
    expect(handlers.cancel).toHaveBeenCalledWith(mcpAction().id);
  });

  it('pendant : « Notes de test travaille… », les boutons éteints', async () => {
    const { update } = await renderCards([mcpAction()]);

    await update([mcpAction()], { [mcpAction().id]: 'confirm' });

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Notes de test travaille…');
    expect(button('Valider').props['accessibilityState']).toMatchObject({ disabled: true });
    expect(button('Annuler').props['accessibilityState']).toMatchObject({ disabled: true });
  });

  it('carte périmée (409) : le message du serveur sur la carte, lu à son arrivée', async () => {
    const message =
      'L’outil a changé depuis la carte. Va voir Réglages › Services, puis demande une nouvelle carte.';
    await renderCards([mcpAction()], fakeHandlers({ ok: false, message, state: 'pending' }));

    await fireEvent.press(button('Valider'));

    const error = screen.getByTestId('action-card-error');
    expect(error).toHaveTextContent(message);
    expect(error.props['accessibilityLiveRegion']).toBe('polite');
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});

describe('carte d’un outil d’un service, une fois décidée', () => {
  it('faite : « Fait · note_create · Révision du vélo », annoncée, qui rouvre le détail', async () => {
    const { update } = await renderCards([mcpAction()]);

    await update([mcpAction(mcpCard(), { state: 'done', result: { label: 'Révision du vélo' } })]);

    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Fait· note_create · Révision du vélo');
    expect(line.props['accessibilityLabel']).toBe(
      'Fait : note_create · Révision du vélo. Ouvrir le détail',
    );
    expect(flatStyle(screen.getByTestId('action-line-title')).textDecorationLine).toBeUndefined();
    expect(announcePolitely).toHaveBeenCalledWith('Fait : note_create · Révision du vélo', {
      queue: true,
    });

    await fireEvent.press(line);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByRole('header', { name: 'Fait · Notes de test' })).toBeOnTheScreen();
    expect(within(panel).getByText('note_create')).toBeOnTheScreen();
    expect(within(panel).getByTestId('action-detail-arg-title')).toBeOnTheScreen();
    expect(within(panel).getByTestId('action-detail-done')).toHaveTextContent(
      'Fait : note_create · Révision du vélo',
    );
    expect(within(panel).queryByRole('button', { name: /Réessayer|Valider/ })).toBeNull();
  });

  it('en échec : la ligne rouge « Échec · … », sans « Réessayer », l’erreur entre guillemets au détail', async () => {
    const failed = mcpAction(mcpCard(), {
      state: 'failed',
      failure: 'refused',
      serviceError: 'Étiquette inconnue : entretien',
    });
    const { update } = await renderCards([mcpAction()]);

    await update([failed]);

    expect(screen.queryByTestId('action-card')).toBeNull();
    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Échec· note_create · Révision du vélo');
    expect(line.props['accessibilityLabel']).toBe(
      'Échec : note_create · Révision du vélo. Ouvrir le détail',
    );
    expect(flatStyle(within(line).getByText('Échec')).color).toBe(colors.danger);
    expect(screen.getByTestId('action-line-failed', HIDDEN_TOO)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(announcePolitely).toHaveBeenCalledWith(
      'Échec : Notes de test a répondu par une erreur : « Étiquette inconnue : entretien ».',
      { queue: true },
    );

    await fireEvent.press(line);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByRole('header', { name: 'Échec · Notes de test' })).toBeOnTheScreen();
    const error = within(panel).getByTestId('action-detail-failed');
    expect(error).toHaveTextContent(
      'Notes de test a répondu par une erreur : « Étiquette inconnue : entretien ».',
    );
    expect(flatStyle(error).color).toBe(colors.danger);
    expect(within(panel).queryByRole('button', { name: /Réessayer|Valider|Revoir/ })).toBeNull();
  });

  it('en échec sans réponse lisible : « Notes de test n’a pas répondu à temps, ou pas comme attendu. »', async () => {
    await renderCards([mcpAction(mcpCard(), { state: 'failed', failure: 'outage' })]);

    await fireEvent.press(screen.getByTestId('action-line'));
    expect(screen.getByTestId('action-detail-failed')).toHaveTextContent(
      'Notes de test n’a pas répondu à temps, ou pas comme attendu.',
    );
  });

  it('annulée : « Annulé · note_create · Révision du vélo », non barrée', async () => {
    await renderCards([mcpAction(mcpCard(), { state: 'cancelled' })]);

    const line = screen.getByTestId('action-line');
    expect(line).toHaveTextContent('Annulé· note_create · Révision du vélo');
    expect(flatStyle(screen.getByTestId('action-line-title')).textDecorationLine).toBeUndefined();
    await fireEvent.press(line);
    expect(screen.getByText('Annulé : rien n’est parti vers Notes de test.')).toBeOnTheScreen();
  });

  it('une carte d’un service que cette version ne sait pas lire : jamais « Réessayer » non plus', async () => {
    const proposal = { ...mcpAction().proposal };
    delete proposal.mcp;
    await renderCards([{ ...mcpAction(), proposal, state: 'failed', failure: 'outage' }]);

    expect(screen.getByTestId('action-card')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(buttonNames()).toEqual(['Lire tout', 'Annuler']);
  });
});
