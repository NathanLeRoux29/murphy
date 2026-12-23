import type { Action } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AccessibilityInfo, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ActionCards } from '../../src/components/ActionCards';
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import { colors } from '../../src/theme';
import { ACTION_ID } from '../fakeServer';
import {
  CARD_SESSION,
  PAIN_ID,
  phasesCard,
  programCard,
  trainingAction,
  weekCard,
} from '../trainingCardFixtures';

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

const card = () => screen.getByTestId('action-card');

/** The line `n` of the card (from 1), read as a whole by screen readers. */
const line = (n: number) => screen.getByTestId(`action-card-line-${String(n)}`);

/** The Lucide icon the line `n` draws, by its name: `check`, `dot`… */
function iconOf(n: number): string | undefined {
  const svg = screen.getByTestId(`action-card-line-${String(n)}-icon`, {
    includeHiddenElements: true,
  });
  const className = String(svg.props['className'] ?? '');
  return /\blucide-([a-z-]+)/u.exec(className)?.[1];
}

/** The color of the text of the line `n`. */
function lineColor(n: number): unknown {
  return flatStyle(within(line(n)).getByTestId(`action-card-line-${String(n)}-text`)).color;
}

const announcePolitely = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

beforeEach(() => {
  announcePolitely.mockClear();
});

describe('la carte « Créer le programme »', () => {
  it('est nommée par son en-tête, et dit tout ce que la création écrit', async () => {
    await renderCards([trainingAction(programCard())]);

    expect(
      screen.getByRole('header', {
        name: 'Créer le programme : Remise en forme → trail 25 km',
      }),
    ).toBeOnTheScreen();
    // Le titre est dit par l’en-tête, pas une seconde fois.
    expect(within(card()).queryByText('Remise en forme → trail 25 km')).toBeNull();
    for (const text of [
      'Objectif : Courir un trail de 25 km',
      'Douleurs suivies ajoutées : Bas du dos',
      'Matériel : salle, haltères 4–12 kg',
      'Jours exclus : mercredi, vendredi',
    ]) {
      expect(within(card()).getByText(text)).toBeOnTheScreen();
    }
    // Le texte du serveur n’est pas répété : la carte le dessine.
    expect(within(card()).queryByText('Le détail écrit par le serveur.')).toBeNull();
  });

  it('écrit sous chaque phase ce qu’elle travaille, en discret, dit avec la phase (#470)', async () => {
    await renderCards([trainingAction(programCard())]);

    const reprise = line(3);
    expect(within(reprise).getByText('Phase « Reprise » · semaines 1 à 3')).toBeOnTheScreen();
    const sub = within(reprise).getByTestId('action-card-line-3-sub');
    expect(sub.props['children']).toBe('Courir sans douleur, 3 fois par semaine.');
    expect(flatStyle(sub).color).toBe(colors.textSecondary);
    expect(sub.props['numberOfLines']).toBeUndefined();
    expect(reprise.props['accessibilityLabel']).toBe(
      'Phase « Reprise », semaines 1 à 3 : Courir sans douleur, 3 fois par semaine.',
    );
    expect(
      within(line(4)).getByText('On monte le volume de course d’environ 10 % par semaine.'),
    ).toBeOnTheScreen();
    expect(within(line(5)).getByText('On baisse le volume avant le trail.')).toBeOnTheScreen();
  });

  it('écrit en jaune le profil qu’elle remplace et le programme qu’elle archive, en toutes lettres', async () => {
    await renderCards([trainingAction(programCard())]);

    const warn = screen.getByTestId('action-card-warn');
    const text = 'Ton profil sera remplacé. « Remise en forme » sera archivé.';
    expect(within(warn).getByText(text)).toBeOnTheScreen();
    expect(flatStyle(within(warn).getByText(text)).color).toBe(colors.warning);
  });

  it('d’un serveur d’avant `addedPainZones` : la carte générique, avec le détail du serveur', async () => {
    await renderCards([
      trainingAction(programCard({ archivedTitle: undefined, addedPainZones: undefined })),
    ]);

    expect(within(card()).getByText('Le détail écrit par le serveur.')).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-line-1')).toBeNull();
    expect(screen.queryByTestId('action-card-plan-toggle')).toBeNull();
  });

  it('« Voir la semaine type » déplie les séances, puis « Masquer la semaine type »', async () => {
    await renderCards([trainingAction(programCard())]);

    const squat = 'Squat avec haltères : 3 séries de 10 répétitions à 16 kg, repos 1 min 30';
    expect(within(card()).queryByText(squat)).toBeNull();
    const toggle = button('Voir la semaine type');
    expect(toggle.props['accessibilityState']).toMatchObject({ expanded: false });
    await fireEvent.press(toggle);

    expect(within(card()).getByText(squat)).toBeOnTheScreen();
    // Le conseil pour la douleur, sous l’exercice qu’il concerne.
    const plan = within(screen.getByTestId('action-card-plan'))
      .getAllByTestId('action-card-plan-text')
      .map((text) => text.props['children'] as unknown);
    const chair = plan.indexOf('Chaise contre le mur : 3 séries de 45 s, repos 1 min');
    expect(plan[chair + 1]).toBe('Conseil si douleur : Arrête si le genou dépasse 5 sur 10.');
    expect(screen.getByLabelText('samedi 26 décembre : Sortie longue, 1 h 20')).toBeOnTheScreen();
    expect(button('Masquer la semaine type').props['accessibilityState']).toMatchObject({
      expanded: true,
    });
  });

  it('se confirme par « Créer le programme », sans « Modifier »', async () => {
    const { handlers } = await renderCards([trainingAction(programCard())]);

    expect(
      within(card())
        .getAllByRole('button')
        .map((b) => b.props['accessibilityLabel'] as unknown),
    ).toEqual(['Voir la semaine type', 'Créer le programme', 'Annuler']);
    await fireEvent.press(button('Créer le programme'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('se replie en ligne une fois créée, qui rouvre le détail', async () => {
    const { update } = await renderCards([trainingAction(programCard())]);

    await update([
      trainingAction(programCard(), { state: 'done', result: { label: 'Programme créé' } }),
    ]);

    const folded = screen.getByTestId('action-line');
    expect(folded.props['accessibilityLabel']).toBe(
      'Programme créé : Remise en forme → trail 25 km. Ouvrir le détail',
    );
    expect(announcePolitely).toHaveBeenCalledWith('Programme créé', { queue: true });
    await fireEvent.press(folded);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('Objectif : Courir un trail de 25 km')).toBeOnTheScreen();
    expect(within(panel).getByTestId('action-detail-done')).toHaveTextContent('Programme créé');
  });
});

describe('la carte « Compléter le programme » (#471)', () => {
  it('montre chaque phase, ses semaines et sa phrase, puis ce qui ne change pas', async () => {
    await renderCards([trainingAction(phasesCard())]);

    expect(
      screen.getByRole('header', {
        name: 'Compléter le programme : Reprise course et renfo, 3 phases décrites',
      }),
    ).toBeOnTheScreen();
    expect(within(card()).getByText('Compléter le programme')).toBeOnTheScreen();
    const reprise = line(1);
    expect(within(reprise).getByText('Reprise · semaines 1 à 4')).toBeOnTheScreen();
    expect(within(reprise).getByTestId('action-card-line-1-sub').props['children']).toBe(
      'On réhabitue le corps : course facile avec un peu de marche.',
    );
    expect(reprise.props['accessibilityLabel']).toBe(
      'Reprise, semaines 1 à 4 : On réhabitue le corps : course facile avec un peu de marche.',
    );
    expect(iconOf(1)).toBe('plus');
    expect(lineColor(1)).toBe(colors.textStrong);
    expect(within(line(3)).getByText('Affûtage · semaines 11 à 12')).toBeOnTheScreen();
    expect(
      within(card()).getByText(
        'Seules ces phrases s’ajoutent : les noms, les semaines et les séances ne changent pas.',
      ),
    ).toBeOnTheScreen();
    expect(within(card()).queryByText('Le détail écrit par le serveur.')).toBeNull();
  });

  it('se valide par « Valider », puis « Annuler », sans « Modifier »', async () => {
    const { handlers } = await renderCards([trainingAction(phasesCard())]);

    expect(
      within(card())
        .getAllByRole('button')
        .map((b) => b.props['accessibilityLabel'] as unknown),
    ).toEqual(['Valider', 'Annuler']);
    await fireEvent.press(button('Valider'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });

  it('se replie en « Programme complété » une fois validée, qui rouvre le détail', async () => {
    const { update } = await renderCards([trainingAction(phasesCard())]);

    await update([
      trainingAction(phasesCard(), { state: 'done', result: { label: 'Programme complété' } }),
    ]);

    const folded = screen.getByTestId('action-line');
    expect(folded.props['accessibilityLabel']).toBe(
      'Programme complété : Reprise course et renfo, 3 phases décrites. Ouvrir le détail',
    );
    expect(within(folded).getByText('Programme complété')).toBeOnTheScreen();
    // Its title after the lead, as every folded card: « · Reprise course et renfo · 3 phases… ».
    expect(
      within(folded).getByText('· Reprise course et renfo · 3 phases décrites'),
    ).toBeOnTheScreen();
    expect(announcePolitely).toHaveBeenCalledWith('Programme complété', { queue: true });
    await fireEvent.press(folded);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('Reprise · semaines 1 à 4')).toBeOnTheScreen();
    expect(within(panel).getByTestId('action-detail-done')).toHaveTextContent('Programme complété');
  });
});

describe('la carte « Semaine N »', () => {
  it('liste toutes les listes du serveur, chaque ligne dite en entier', async () => {
    await renderCards([trainingAction(weekCard())]);

    expect(
      screen.getByRole('header', {
        name: 'Semaine 4, du lundi 21 décembre au dimanche 27 décembre : 2 séances · 2 h 20',
      }),
    ).toBeOnTheScreen();
    expect(within(card()).getByText('Semaine 4 · du 21 au 27 déc.')).toBeOnTheScreen();
    expect(line(1).props['accessibilityLabel']).toBe('En hausse : Sortie longue : 1 h 10 → 1 h 20');
    expect(line(4)).toHaveTextContent(
      'Fractionné court (jeu. 24 déc., 18 h 30) : reportée en semaine 5',
    );
    expect(line(5)).toHaveTextContent('Renfo maison (mar. 22 déc.) : retirée');
    expect(line(6)).toHaveTextContent('Squat avec haltères : 3 × 10 à 16 kg → 4 × 8 à 18 kg');
    expect(button('Valider la semaine')).toBeEnabled();
    expect(button('Voir le détail')).toBeOnTheScreen();
  });

  it('la coche pour une séance gardée seulement', async () => {
    await renderCards([trainingAction(weekCard())]);

    expect(line(3).props['accessibilityLabel']).toBe('Sans changement : Salle mercredi : gardée');
    expect(iconOf(3)).toBe('check');
    expect(iconOf(1)).toBe('arrow-up');
  });

  it('aux plafonds du serveur : 20 changements, 14 séances reportées et 14 retirées, toutes là', async () => {
    const session = (n: number) => ({ ...CARD_SESSION, title: `Séance ${String(n)}` });
    await renderCards([
      trainingAction(
        weekCard({
          changes: [
            ...Array.from({ length: 19 }, (_, i) => ({
              tone: 'down' as const,
              text: `Changement ${String(i + 1)}`,
            })),
            { tone: 'same', text: 'Et 4 autres changements' },
          ],
          postponed: Array.from({ length: 14 }, (_, i) => session(i + 1)),
          removed: Array.from({ length: 14 }, (_, i) => session(i + 15)),
          revised: [],
        }),
      ),
    ]);

    expect(line(20)).toHaveTextContent('Et 4 autres changements');
    expect(line(20).props['accessibilityLabel']).toBe('Et 4 autres changements');
    expect(line(34)).toHaveTextContent('Séance 14 (ven. 18 déc., 18 h 30) : reportée en semaine 5');
    expect(line(48)).toHaveTextContent('Séance 28 (ven. 18 déc., 18 h 30) : retirée');
    expect(screen.queryByTestId('action-card-line-49')).toBeNull();
  });

  it('en vert ce qui monte, en jaune ce qui baisse, est reporté ou retiré', async () => {
    await renderCards([trainingAction(weekCard())]);

    expect(lineColor(1)).toBe(colors.success);
    expect(lineColor(2)).toBe(colors.warning);
    expect(lineColor(3)).toBe(colors.text);
    expect(lineColor(4)).toBe(colors.warning);
    expect(lineColor(5)).toBe(colors.warning);
    expect(lineColor(6)).toBe(colors.text);
  });
});

describe('les cartes d’une séance', () => {
  it('« Ajuster une séance » : un changement ni en plus ni en moins, neutre, sans coche', async () => {
    await renderCards([
      trainingAction({
        kind: 'session_adjust',
        session: CARD_SESSION,
        changes: [
          { tone: 'same', text: 'Squat avec haltères → Fente avant' },
          { tone: 'same', text: 'Gainage : conseil revu' },
        ],
      }),
    ]);

    expect(line(1).props['accessibilityLabel']).toBe(
      'Changement : Squat avec haltères → Fente avant',
    );
    for (const n of [1, 2]) {
      expect(iconOf(n)).toBe('dot');
    }
  });

  it('un texte du serveur de 120 caractères passe à la ligne, jamais coupé', async () => {
    const long = `Squat avec haltères : ${'descends plus lentement, '.repeat(4)}`.slice(0, 120);
    expect(long).toHaveLength(120);
    await renderCards([
      trainingAction({
        kind: 'session_adjust',
        session: CARD_SESSION,
        changes: [{ tone: 'up', text: long }],
      }),
    ]);

    const text = within(line(1)).getByTestId('action-card-line-1-text');
    expect(text).toHaveTextContent(long);
    expect(text.props['numberOfLines']).toBeUndefined();
  });

  it('un texte du modèle avec du Markdown ou une adresse reste brut : ni gras, ni lien', async () => {
    const raw = '**Fente avant** : voir https://exemple.fr/fente';
    await renderCards([
      trainingAction({
        kind: 'session_adjust',
        session: CARD_SESSION,
        changes: [{ tone: 'same', text: raw }],
      }),
    ]);

    expect(within(line(1)).getByTestId('action-card-line-1-text')).toHaveTextContent(raw, {
      exact: true,
    });
    expect(within(card()).queryByRole('link')).toBeNull();
  });

  it('« Déplacer une séance » : l’ancien jour barré, le nouveau, l’agenda qui suit', async () => {
    await renderCards([
      trainingAction({
        kind: 'session_move',
        session: CARD_SESSION,
        to: { day: '2026-12-17', time: '18:30' },
        calendarFollows: true,
      }),
    ]);

    expect(line(1).props['accessibilityLabel']).toBe(
      'Avant : vendredi 18 décembre, 18 h 30. Après : jeudi 17 décembre, 18 h 30',
    );
    expect(flatStyle(within(line(1)).getByText('ven. 18 déc., 18 h 30')).textDecorationLine).toBe(
      'line-through',
    );
    expect(within(card()).getByText('L’événement de l’agenda suit.')).toBeOnTheScreen();
    expect(button('Déplacer')).toBeEnabled();
  });

  it('« Enregistrer la séance » : une douleur au-dessus de 5 sur 10 en rouge, et dite', async () => {
    await renderCards([
      trainingAction({
        kind: 'session_log',
        session: CARD_SESSION,
        exercises: [],
        run: null,
        feedback: { difficulty: 7, form: 'tired' },
        pains: [
          { zone: 'Genou droit', value: 2 },
          { zone: 'Bas du dos', value: 6 },
        ],
        note: null,
      }),
    ]);

    expect(lineColor(2)).toBe(colors.text);
    expect(lineColor(3)).toBe(colors.danger);
    expect(line(3).props['accessibilityLabel']).toBe(
      'Bas du dos pendant la séance : 6 sur 10, au-dessus de 5 sur 10',
    );
  });

  it('changée entre-temps : « Revoir », puis la note de l’entraînement relu', async () => {
    const skip = trainingAction({
      kind: 'session_skip',
      session: CARD_SESSION,
      calendarFollows: false,
    });
    const handlers = fakeHandlers();
    const { update } = await renderCards(
      [{ ...skip, state: 'failed', failure: 'changed' }],
      handlers,
    );

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'La séance a changé depuis la proposition.',
    );
    await fireEvent.press(button('Revoir'));
    expect(handlers.review).toHaveBeenCalledWith(ACTION_ID);
    await update([skip]);

    expect(
      within(card()).getByText('Revue avec la version actuelle de ton entraînement.'),
    ).toBeOnTheScreen();
  });

  it('plus là : la carte se réduit à une ligne grise, au titre barré', async () => {
    await renderCards([
      trainingAction(
        { kind: 'session_skip', session: CARD_SESSION, calendarFollows: false },
        { state: 'failed', failure: 'gone' },
      ),
    ]);

    const folded = screen.getByTestId('action-line');
    expect(folded.props['accessibilityLabel']).toBe(
      'Cette séance n’est plus là : Fractionné court, vendredi 18 décembre, 18 h 30. Ouvrir le détail',
    );
    expect(
      flatStyle(within(folded).getByText('· Fractionné court, ven. 18 déc., 18 h 30'))
        .textDecorationLine,
    ).toBe('line-through');
  });
});

describe('la carte « Suivre une douleur »', () => {
  it('une modification : chaque champ avant, barré, puis après', async () => {
    await renderCards([
      trainingAction({
        kind: 'pain',
        operation: 'update',
        pain: {
          id: PAIN_ID,
          zone: 'Genou droit',
          description: null,
          since: 'Depuis 6 mois',
          trigger: null,
        },
        before: { since: 'Depuis 3 mois' },
      }),
    ]);

    expect(
      screen.getByRole('header', { name: 'Suivre une douleur : Genou droit' }),
    ).toBeOnTheScreen();
    expect(flatStyle(within(line(1)).getByText('Depuis : Depuis 3 mois')).textDecorationLine).toBe(
      'line-through',
    );
    expect(within(line(1)).getByText('Depuis : Depuis 6 mois')).toBeOnTheScreen();
    expect(button('Enregistrer')).toBeEnabled();
  });
});

describe('une carte annulée', () => {
  it('se replie en ligne « Annulé », et son détail le dit', async () => {
    await renderCards([trainingAction(weekCard(), { state: 'cancelled' })]);

    const folded = screen.getByTestId('action-line');
    expect(within(folded).getByText('Annulé')).toBeOnTheScreen();
    await fireEvent.press(folded);
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      within(screen.getByTestId('action-detail-sheet')).getByText(
        'Tu as annulé. La semaine reste comme elle était.',
      ),
    ).toBeOnTheScreen();
  });
});
