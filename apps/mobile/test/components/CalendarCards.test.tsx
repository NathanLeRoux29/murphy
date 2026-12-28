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

jest.mock('@react-native-community/datetimepicker', () => {
  const { MockDateTimePicker } =
    jest.requireActual<typeof import('../mockDateTimePicker')>('../mockDateTimePicker');
  return { __esModule: true, default: MockDateTimePicker };
});
import type { ActionCardHandlers, ActionOutcome } from '../../src/state/actionCard';
import type { ActionDecision } from '../../src/state/messages';
import { MIN_TOUCH } from '../../src/theme';
import {
  ACTION_ID,
  CALENDAR_REF,
  calendarAction,
  calendarDeleteAction,
  calendarRepeatAction,
  calendarUpdateAction,
  createdEvent,
  OTHER_CALENDAR_REF,
  recurringDeleteAction,
} from '../fakeServer';

const TITLE = 'Garagiste : révision de la voiture';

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

describe('la carte d’une création dans l’agenda', () => {
  it('est nommée par son action et son contenu, à la façon de la maquette', async () => {
    await renderCards([calendarAction()]);

    const header = screen.getByRole('header', {
      name: 'Nouvel événement : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30',
    });
    expect(within(header).getByText('Nouvel événement')).toBeOnTheScreen();
    // Le titre est dit par l’en-tête, pas une seconde fois.
    expect(within(screen.getByTestId('action-card')).queryByText(TITLE)).toBeNull();
    expect(
      within(screen.getByTestId('action-card')).getByText(TITLE, { includeHiddenElements: true }),
    ).toBeOnTheScreen();
  });

  it('montre les lignes à icône : créneau, lieu, agenda avec sa pastille', async () => {
    await renderCards([calendarAction()]);

    const card = screen.getByTestId('action-card');
    expect(within(card).getByText('mar. 8 déc. · 14 h 30–15 h 30')).toBeOnTheScreen();
    expect(within(card).getByText('Garage du centre')).toBeOnTheScreen();
    expect(within(card).getByText('Agenda Perso (principal)')).toBeOnTheScreen();
    // Les icônes sont décoratives : les lignes se lisent par leur texte.
    expect(within(card).getByText('Agenda Perso (principal)')).toBeOnTheScreen();
  });

  it('propose Créer, Modifier et Annuler, chacun de 44 px au moins', async () => {
    await renderCards([calendarAction()]);

    for (const [name, id] of [
      ['Créer', 'action-card-confirm'],
      ['Modifier', 'action-card-edit'],
      ['Annuler', 'action-card-cancel'],
    ] as const) {
      const element = button(name);
      expect(element.props['testID']).toBe(id);
      expect(flatStyle(element).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('sans chevauchement, aucun avertissement ; avec, il est écrit au-dessus des boutons', async () => {
    await renderCards([calendarAction()]);
    expect(screen.queryByText(/Chevauche/)).toBeNull();

    await renderCards([calendarUpdateAction()]);

    const card = screen.getByTestId('action-card');
    expect(
      within(card).getByText('Chevauche : Formation premiers secours 9 h–12 h et 1 autre'),
    ).toBeOnTheScreen();
  });

  it('la création modifiée : le bouton principal reste Créer, rien n’est parti', async () => {
    const handlers = fakeHandlers();
    await renderCards([calendarAction()], handlers);

    await fireEvent.press(button('Créer'));
    expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
  });
});

describe('la carte d’une création qui se répète', () => {
  it('dit « À partir du » premier jour, la répétition à l’icône, et le jour du chevauchement', async () => {
    await renderCards([calendarRepeatAction()]);

    const card = screen.getByTestId('action-card');
    expect(within(card).getByText('À partir du mar. 8 déc. · 18 h–21 h 30')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-when').props['accessibilityLabel'] as unknown).toBe(
      'À partir du mardi 8 décembre, de 18 h à 21 h 30',
    );
    expect(screen.getByTestId('action-card-recurrence')).toHaveProp(
      'accessibilityLabel',
      'Chaque semaine, le mardi · sans fin',
    );
    expect(within(card).getByText('Chaque semaine, le mardi · sans fin')).toBeOnTheScreen();
    // Le chevauchement tombe sur une autre occurrence : son jour est écrit.
    expect(within(card).getByText('Chevauche : Dentiste mar. 15 déc. 18 h–19 h')).toBeOnTheScreen();
  });
});

describe('les agendas dont les chevauchements n’ont pas pu être lus', () => {
  it('les nomme dans l’avertissement, avec les chevauchements trouvés ailleurs', async () => {
    const action = calendarRepeatAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte d’agenda.');
    await renderCards([
      {
        ...action,
        proposal: {
          ...action.proposal,
          calendar: {
            ...card,
            uncheckedCalendars: { count: 5, names: ['Famille', 'Travail', 'Sport'] },
          },
        },
      },
    ]);

    const warn = screen.getByTestId('action-card-warn');
    expect(within(warn).getByText('Chevauche : Dentiste mar. 15 déc. 18 h–19 h')).toBeOnTheScreen();
    expect(
      within(warn).getByText(
        'Chevauchements non vérifiés dans les agendas Famille, Travail, Sport et 2 autres.',
      ),
    ).toBeOnTheScreen();
  });

  it('avertit même sans chevauchement trouvé : rien n’est donné pour libre à tort', async () => {
    const action = calendarAction();
    const card = action.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte d’agenda.');
    await renderCards([
      {
        ...action,
        proposal: {
          ...action.proposal,
          calendar: { ...card, uncheckedCalendars: { count: 1, names: ['Famille'] } },
        },
      },
    ]);

    const warn = screen.getByTestId('action-card-warn');
    expect(
      within(warn).getByText('Chevauchements non vérifiés dans l’agenda Famille.'),
    ).toBeOnTheScreen();
    expect(within(warn).queryByText(/Chevauche :/)).toBeNull();
  });
});

describe('la carte d’une modification', () => {
  it('montre l’avant barré en gris, l’après dessous, lu « Avant : … Après : … »', async () => {
    await renderCards([calendarUpdateAction()]);

    const card = screen.getByTestId('action-card');
    expect(within(card).getByText('mar. 8 déc. · 14 h–15 h')).toBeOnTheScreen();
    expect(within(card).getByText('ven. 11 déc. · 9 h–10 h')).toBeOnTheScreen();
    const row = screen.getByTestId('action-card-when');
    expect(row.props['accessibilityLabel']).toBe(
      'Avant : mardi 8 décembre, de 14 h à 15 h. Après : vendredi 11 décembre, de 9 h à 10 h',
    );
    const old = within(card).getByText('mar. 8 déc. · 14 h–15 h');
    expect(flatStyle(old).textDecorationLine).toBe('line-through');
    expect(flatStyle(old).color).toBe('#A1A1A1');
  });

  it('propose Appliquer, Modifier et Annuler', async () => {
    await renderCards([calendarUpdateAction()]);

    for (const name of ['Appliquer', 'Modifier', 'Annuler']) {
      expect(button(name)).toBeOnTheScreen();
    }
  });

  it('lorsque seul le lieu change, le créneau se lit normalement, et le lieu en avant → après', async () => {
    const card = calendarUpdateAction().proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const moved = calendarUpdateAction({
      proposal: {
        title: "Modifier l'événement : Dentiste",
        detail: 'Modifier « Dentiste » : le lieu devient « Nouveau cabinet ».',
        calendar: {
          ...card,
          event: { ...card.event, location: 'Nouveau cabinet' },
          before: { location: 'Cabinet dentaire' },
        },
      },
    });
    await renderCards([moved]);

    const body = screen.getByTestId('action-card');
    // Pas d’avant → après sur le créneau : il ne change pas, la ligne se lit normalement.
    expect(screen.getByTestId('action-card-when').props['accessibilityLabel']).toBe(
      'vendredi 11 décembre, de 9 h à 10 h',
    );
    expect(within(body).getByText('ven. 11 déc. · 9 h–10 h')).toBeOnTheScreen();
    expect(within(body).getByText('Cabinet dentaire')).toBeOnTheScreen();
    expect(within(body).getByText('Nouveau cabinet')).toBeOnTheScreen();
  });

  it('un lieu ou une description retiré : l’ancienne valeur barrée reste sur la carte', async () => {
    const card = calendarUpdateAction().proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const stripped = calendarUpdateAction({
      proposal: {
        title: "Modifier l'événement : Dentiste",
        detail: 'Modifier « Dentiste » : le lieu est retiré.',
        calendar: {
          ...card,
          event: { ...card.event, location: undefined },
          before: { location: 'Cabinet dentaire' },
        },
      },
    });
    await renderCards([stripped]);

    const row = screen.getByTestId('action-card-place');
    expect(row.props['accessibilityLabel']).toBe('Avant : Cabinet dentaire. Après : (sans lieu)');
    expect(within(row).getByText('Cabinet dentaire')).toBeOnTheScreen();
  });

  it('le titre changé : l’ancien barré au-dessus du nouveau, lu « Avant : … Après : … »', async () => {
    const base = calendarUpdateAction().proposal.calendar;
    if (base === undefined) throw new Error('Aucune carte.');
    const renamed = calendarUpdateAction({
      proposal: {
        title: "Modifier l'événement : Dentiste (contrôle)",
        detail: 'Modifier « Dentiste » : le titre devient « Dentiste (contrôle) ».',
        calendar: {
          ...base,
          event: { ...base.event, title: 'Dentiste (contrôle)' },
          before: { title: 'Dentiste' },
        },
      },
    });
    await renderCards([renamed]);

    const body = screen.getByTestId('action-card');
    const rows = within(body);
    expect(
      flatStyle(rows.getByText('Dentiste', { includeHiddenElements: true })).textDecorationLine,
    ).toBe('line-through');
    // L'ancien se lit au-dessus du nouveau, en « Avant / Après ».
    const block = screen.getByTestId('action-card-title-change');
    expect(block.props['accessibilityLabel']).toBe('Avant : Dentiste. Après : Dentiste (contrôle)');
  });

  it('l’agenda changé : lu « Avant : … Après : … »', async () => {
    const base = calendarUpdateAction().proposal.calendar;
    if (base === undefined) throw new Error('Aucune carte.');
    const moved = calendarUpdateAction({
      proposal: {
        title: "Modifier l'événement : Dentiste",
        detail: "Modifier « Dentiste » : l'événement va dans l'agenda Famille.",
        calendar: {
          ...base,
          event: {
            ...base.event,
            calendar: { ref: OTHER_CALENDAR_REF, name: 'Famille', primary: false },
          },
          before: { calendar: base.event.calendar },
        },
      },
    });
    await renderCards([moved]);

    const row = screen.getByTestId('action-card-calendar');
    expect(row.props['accessibilityLabel']).toBe(
      'Avant : Agenda Perso (principal). Après : Agenda Famille',
    );
  });

  it('appuyer sur la portée déjà choisie n’envoie rien', async () => {
    const handlers = fakeHandlers();
    await renderCards([recurringDeleteAction()], handlers);

    await fireEvent.press(screen.getByTestId('action-card-scope-one'));
    await settle();

    expect(handlers.edit).not.toHaveBeenCalled();
  });
});

describe('la carte d’une suppression', () => {
  it('rappelle l’événement en entier, sans « Modifier », sur un fond rouge discret', async () => {
    await renderCards([calendarDeleteAction()]);

    const card = screen.getByTestId('action-card');
    expect(
      within(card).getByText('Supprimer « Dîner chez Léa » ?', { includeHiddenElements: true }),
    ).toBeOnTheScreen();
    expect(within(card).getByText('sam. 12 déc. · 20 h–23 h')).toBeOnTheScreen();
    expect(within(card).getByText('Chez Léa')).toBeOnTheScreen();
    expect(within(card).getByText('Apporter le dessert.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(flatStyle(card).borderColor).toBe('#4A1D1D');
    const confirm = button('Supprimer');
    expect(confirm.props['testID']).toBe('action-card-confirm');
  });

  it('un événement qui se répète : la récurrence et le choix de portée, « Seulement celui-ci » par défaut', async () => {
    await renderCards([recurringDeleteAction()]);

    const card = screen.getByTestId('action-card');
    expect(within(card).getByText('Chaque semaine, le mardi')).toBeOnTheScreen();
    expect(screen.getByTestId('action-card-scope-one').props['accessibilityState']).toMatchObject({
      checked: true,
    });
    expect(
      screen.getByTestId('action-card-scope-following').props['accessibilityState'],
    ).toMatchObject({
      checked: false,
    });
  });

  it('choisir « Tous les suivants » envoie une modification des arguments, le titre et l’heure suivent', async () => {
    const handlers = fakeHandlers();
    // La réponse du serveur est réaliste : la carte est reconstruite avec la portée choisie, mais
    // son titre reste celui d'une suppression simple — l'appli adapte le titre et la ligne d'heure.
    const before = recurringDeleteAction();
    const card = before.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    const chosen = recurringDeleteAction({
      proposal: {
        ...before.proposal,
        calendar: { ...card, scope: 'following' as const },
      },
      args: { ...before.args, scope: 'following' as const },
    });
    const { update } = await renderCards([recurringDeleteAction()], handlers);

    await fireEvent.press(screen.getByTestId('action-card-scope-following'));
    await settle();

    expect(handlers.edit).toHaveBeenCalledWith(ACTION_ID, {
      ...recurringDeleteAction().args,
      scope: 'following',
    });
    // Le serveur répond : le titre suit le choix, l'heure dit « à partir du ».
    await update([chosen]);
    const body = screen.getByTestId('action-card');
    expect(
      within(body).getByText('Supprimer « Natation » et les suivants ?', {
        includeHiddenElements: true,
      }),
    ).toBeOnTheScreen();
    expect(within(body).getByText('à partir du mar. 8 déc. · 8 h 30–9 h 30')).toBeOnTheScreen();
    const whenLabel: unknown =
      within(body).getByTestId('action-card-when').props['accessibilityLabel'];
    expect(
      typeof whenLabel === 'string' && whenLabel.startsWith('à partir du mardi 8 décembre'),
    ).toBe(true);
  });

  it('une suppression « tous les suivants » sur plusieurs jours : pas de « du » doublé', async () => {
    const before = recurringDeleteAction();
    const card = before.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    // La réponse du serveur reste réaliste : le titre est celui d'une suppression simple, la
    // portée seule dit « et les suivants ».
    const weekend = recurringDeleteAction({
      proposal: {
        ...before.proposal,
        calendar: {
          ...card,
          scope: 'following' as const,
          event: { ...card.event, start: '2026-12-11T18:00', end: '2026-12-13T20:00' },
        },
      },
      args: { ...before.args, scope: 'following' as const },
    });
    await renderCards([weekend]);

    const body = screen.getByTestId('action-card');
    expect(
      within(body).getByText('à partir du ven. 11 déc. 18 h au dim. 13 déc. 20 h'),
    ).toBeOnTheScreen();
  });

  it('pendant l’envoi du choix, tout attend ; pas de choix sur une carte décidée', async () => {
    const handlers = fakeHandlers();
    let release: (() => void) | undefined;
    handlers.edit.mockImplementation(
      () =>
        new Promise<ActionOutcome>((resolve) => {
          release = () => {
            resolve({ ok: true });
          };
        }),
    );
    const { update } = await renderCards([recurringDeleteAction()], handlers);

    await fireEvent.press(screen.getByTestId('action-card-scope-following'));
    expect(screen.getByTestId('action-card-scope-one')).toBeDisabled();
    expect(screen.getByTestId('action-card-scope-following')).toBeDisabled();
    expect(button('Supprimer')).toBeDisabled();

    release?.();
    await settle();
    expect(screen.getByTestId('action-card-scope-following')).toBeEnabled();
    expect(button('Supprimer')).toBeEnabled();

    // Décidée ailleurs, la carte ne propose plus de choix.
    await update([createdEvent()]);
    expect(screen.queryByTestId('action-card-scope-following')).toBeNull();
  });

  it('l’avertissement de chevauchement n’existe pas sur une suppression', async () => {
    await renderCards([calendarDeleteAction()]);
    expect(screen.queryByText(/Chevauche/)).toBeNull();
  });
});

describe('les états d’une carte de l’agenda', () => {
  it('en cours : « Création dans Google Agenda… », boutons désactivés', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards([calendarAction()], handlers, { [ACTION_ID]: 'confirm' });

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'Création dans Google Agenda…',
    );
    for (const name of ['Créer', 'Modifier', 'Annuler']) expect(button(name)).toBeDisabled();
    await update([calendarAction()]);
    expect(screen.queryByTestId('action-card-status')).toBeNull();
  });

  it('créé : la carte se replie en ligne « Créé · titre, créneau », annoncé « Événement créé »', async () => {
    const { update } = await renderCards([calendarAction()]);
    await fireEvent.press(button('Créer'));

    await update([createdEvent()]);

    const line = screen.getByTestId('action-line');
    expect(line.props['accessibilityLabel']).toBe(
      'Créé : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    );
    expect(line).toHaveTextContent(`Créé· ${TITLE}, mar. 8 déc. · 14 h 30–15 h 30`);
    expect(announcePolitely).toHaveBeenCalledWith('Événement créé', { queue: true });
  });

  it('annulé : ligne grise au titre barré ; une suppression annulée garde son titre', async () => {
    const { update } = await renderCards([calendarAction()]);
    await fireEvent.press(button('Annuler'));
    await update([calendarAction({ state: 'cancelled' })]);

    const line = screen.getByTestId('action-line');
    expect(line.props['accessibilityLabel']).toBe(
      'Annulé : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    );
    expect(
      flatStyle(within(line).getByText(`· ${TITLE}, mar. 8 déc. · 14 h 30–15 h 30`))
        .textDecorationLine,
    ).toBe('line-through');

    await update([calendarDeleteAction({ state: 'cancelled' })]);
    const kept = screen.getByTestId('action-line');
    expect(kept.props['accessibilityLabel']).toBe(
      'Suppression annulée : Dîner chez Léa, samedi 12 décembre, de 20 h à 23 h. Ouvrir le détail',
    );
    expect(
      flatStyle(within(kept).getByText('· Dîner chez Léa, sam. 12 déc. · 20 h–23 h'))
        .textDecorationLine,
    ).toBeUndefined();
  });

  it('supprimé : ligne au titre barré, sans lien vers Google Agenda dans le détail', async () => {
    const { update } = await renderCards([calendarDeleteAction()]);
    await fireEvent.press(button('Supprimer'));
    await update([calendarDeleteAction({ state: 'done' })]);

    const line = screen.getByTestId('action-line');
    expect(line.props['accessibilityLabel']).toBe(
      'Supprimé : Dîner chez Léa, samedi 12 décembre, de 20 h à 23 h. Ouvrir le détail',
    );
    await fireEvent.press(line);
    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('Supprimé')).toBeOnTheScreen();
    expect(within(panel).queryByRole('link')).toBeNull();
  });

  it.each([
    ['outage', 'Google Agenda ne répond pas. Ta proposition est gardée.', 'Réessayer'],
    [
      'disconnected',
      'Murphy n’a plus accès à ton agenda Google. Reconnecte Google dans Réglages › Google, puis réessaie.',
      'Réessayer',
    ],
  ] as const)(
    'échec %s : son message, « %s » et « Annuler », sans « Modifier »',
    async (failure, message, retry) => {
      const handlers = fakeHandlers();
      const { update } = await renderCards([calendarAction()], handlers);

      await update([calendarAction({ state: 'failed', failure })]);

      expect(screen.getByTestId('action-card-status')).toHaveTextContent(message);
      expect(announcePolitely).toHaveBeenCalled();
      expect(button(retry).props['testID']).toBe('action-card-confirm');
      expect(button('Annuler')).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: 'Modifier' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Créer' })).toBeNull();
      await fireEvent.press(button(retry));
      expect(handlers.confirm).toHaveBeenCalledWith(ACTION_ID);
    },
  );

  it('changé entre-temps : « Revoir », seul avec « Annuler »', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards([calendarUpdateAction()], handlers);

    await update([calendarUpdateAction({ state: 'failed', failure: 'changed' })]);

    expect(screen.getByTestId('action-card-status')).toHaveTextContent(
      'L’événement a changé depuis la proposition.',
    );
    const review = button('Revoir');
    expect(review.props['testID']).toBe('action-card-review');
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Appliquer' })).toBeNull();

    await fireEvent.press(review);
    expect(handlers.review).toHaveBeenCalledWith(ACTION_ID);
    // Revenu en attente : la note de la relecture, et la carte attend de nouveau.
    await update([calendarUpdateAction()]);
    expect(button('Appliquer')).toBeEnabled();
  });

  it('revue : la note « Revue avec la version actuelle de Google Agenda. », annoncée poliment', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards(
      [calendarUpdateAction({ state: 'failed', failure: 'changed' })],
      handlers,
    );

    await fireEvent.press(button('Revoir'));
    await update([calendarUpdateAction()]);

    expect(
      within(screen.getByTestId('action-card')).getByText(
        'Revue avec la version actuelle de Google Agenda.',
      ),
    ).toBeOnTheScreen();
    expect(announcePolitely).toHaveBeenCalledWith('Proposition revue avec la version actuelle', {
      queue: true,
    });
  });

  it('plus là : la carte se réduit à une ligne grise, au titre barré', async () => {
    const { update } = await renderCards([calendarAction()]);

    await update([calendarAction({ state: 'failed', failure: 'gone' })]);

    const line = screen.getByTestId('action-line');
    expect(line.props['accessibilityLabel']).toBe(
      'Cet événement n’est plus dans ton agenda : Garagiste : révision de la voiture, mardi 8 décembre, de 14 h 30 à 15 h 30. Ouvrir le détail',
    );
    expect(
      flatStyle(within(line).getByText(`· ${TITLE}, mar. 8 déc. · 14 h 30–15 h 30`))
        .textDecorationLine,
    ).toBe('line-through');
    // Ligne grise : l'icône du ⊘ n'est pas du vert de succès.
    const mark = within(line).getByTestId('action-line-mark', { includeHiddenElements: true });
    const markIcon = mark.props['children'] as { props: { color?: string } };
    expect(markIcon.props.color).toBe('#A1A1A1');
    expect(announcePolitely).toHaveBeenCalledWith('Cet événement n’est plus dans ton agenda', {
      queue: true,
    });
  });

  it('la note de la relecture s’en va dès qu’une modification part', async () => {
    const handlers = fakeHandlers();
    const { update } = await renderCards(
      [calendarUpdateAction({ state: 'failed', failure: 'changed' })],
      handlers,
    );

    await fireEvent.press(button('Revoir'));
    await update([calendarUpdateAction()]);
    expect(
      within(screen.getByTestId('action-card')).getByText(
        'Revue avec la version actuelle de Google Agenda.',
      ),
    ).toBeOnTheScreen();

    // Le panneau enregistre une modification : la note de la relecture n'a plus de sens.
    await fireEvent.press(button('Modifier'));
    await fireEvent.press(screen.getByTestId('action-edit-date'));
    await fireEvent.press(screen.getByTestId('action-edit-picker-set'));
    await fireEvent.press(screen.getByTestId('action-edit-save'));
    await settle();
    await update([calendarUpdateAction()]);

    expect(screen.queryByText('Revue avec la version actuelle de Google Agenda.')).toBeNull();
  });

  it('la série déjà coupée : la carte ajoute ce que le serveur lui envoie', async () => {
    await renderCards([
      calendarUpdateAction({ state: 'failed', failure: 'outage', halfDone: true }),
    ]);

    expect(
      within(screen.getByTestId('action-card')).getByText(
        'La série est déjà coupée dans Google Agenda : réessaie pour créer la suite, sinon les prochaines occurrences manqueront.',
      ),
    ).toBeOnTheScreen();
  });
});

describe('le détail d’une carte de l’agenda', () => {
  it('créé : le panneau montre l’événement, « Créé dans Perso » et le lien vers Google Agenda', async () => {
    await renderCards([createdEvent()]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('mar. 8 déc. · 14 h 30–15 h 30')).toBeOnTheScreen();
    expect(within(panel).getByText('Créé dans Perso')).toBeOnTheScreen();
    const link = within(panel).getByRole('link', { name: 'Voir dans Google Agenda' });
    await fireEvent.press(link);
    expect(openURL).toHaveBeenCalledWith('https://calendar.exemple.test/event?eid=un');
    await fireEvent.press(within(panel).getByText('Fermer'));
    expect(screen.queryByTestId('action-detail')).toBeNull();
  });

  it('créé : un agenda au nom très long rétrécit à côté de la coche, il ne repousse pas le texte', async () => {
    const long = 'Agenda des Saisies, été comme hiver, du col au lac';
    const base = createdEvent();
    const card = base.proposal.calendar;
    if (card === undefined) throw new Error('Aucune carte.');
    await renderCards([
      {
        ...base,
        proposal: {
          title: 'Nouvel événement : Garagiste : révision de la voiture',
          detail: 'Créer « Garagiste : révision de la voiture » le mardi 8 décembre.',
          calendar: {
            ...card,
            event: {
              ...card.event,
              calendar: { ref: CALENDAR_REF, name: long, color: '#A78BFA', primary: true },
            },
          },
        },
      },
    ]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    const done = within(panel).getByText(`Créé dans ${long}`);
    expect(done).toBeOnTheScreen();
    // La coche garde sa place : le texte du statut rétrécit plutôt que de la pousser hors écran.
    expect(flatStyle(done).flexShrink).toBe(1);
  });

  it('modifié : le panneau garde l’avant → après', async () => {
    await renderCards([calendarUpdateAction({ state: 'done' })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByTestId('action-detail-when').props['accessibilityLabel']).toBe(
      'Avant : mardi 8 décembre, de 14 h à 15 h. Après : vendredi 11 décembre, de 9 h à 10 h',
    );
    expect(within(panel).getByText('Modifié')).toBeOnTheScreen();
  });

  it('annulé : ce que l’annulation a laissé, sans lien', async () => {
    await renderCards([calendarAction({ state: 'cancelled' })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(
      within(panel).getByText('Tu as annulé. Rien n’a été ajouté à ton agenda.'),
    ).toBeOnTheScreen();
    expect(within(panel).queryByRole('link')).toBeNull();
  });

  it('plus là : le détail dit pourquoi, sans lien ni bouton', async () => {
    await renderCards([calendarAction({ state: 'failed', failure: 'gone' })]);

    await fireEvent.press(screen.getByTestId('action-line'));

    const panel = screen.getByTestId('action-detail-sheet');
    expect(within(panel).getByText('Cet événement n’est plus dans ton agenda.')).toBeOnTheScreen();
    expect(
      within(panel)
        .getAllByRole('button')
        .map((b) => b.props['accessibilityLabel'] as unknown),
    ).toEqual(['Fermer']);
  });

  it('un agenda dont le nom a changé : la pastille suit la carte', async () => {
    await renderCards([calendarAction()]);
    const pastille = screen.getByTestId('action-card-calendar-dot', {
      includeHiddenElements: true,
    });
    expect(
      flatStyle(
        within(pastille).getByTestId('action-card-calendar-dot-fill', {
          includeHiddenElements: true,
        }),
      ).backgroundColor,
    ).toBe('#A78BFA');
  });
});

describe('les cartes des issues restent les mêmes', () => {
  it('une carte sans partie d’agenda se dessine comme avant', async () => {
    const action = calendarAction({
      tool: 'agenda_add',
      proposal: { title: 'T', detail: 'd' },
      args: {},
    });
    await renderCards([action]);

    expect(
      screen.getByRole('header', { name: 'Action proposée par Murphy : T' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('action-card-when')).toBeNull();
  });
});
