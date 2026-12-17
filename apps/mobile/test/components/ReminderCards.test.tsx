import { act, fireEvent, render, screen } from '@testing-library/react-native';

import {
  ReminderCards,
  type ReminderCardActions,
  type ReminderCardItem,
} from '../../src/components/ReminderCards';
import { createReminderCardsStore, type ReminderCardsRead } from '../../src/state/reminderCards';
import {
  REMINDER_CARD_ID,
  reminderCard,
  stoppedTimerCard,
  TIMER_CARD_ID,
  timerCard,
} from '../fakeServer';

/** Le jeudi 10 décembre 2026, 13 h à Paris ; le minuteur de la carte finit 12 minutes après. */
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ENDS_AT = '2026-12-10T12:12:00.000Z';

const EMPTY: ReminderCardsRead = { reminders: [], past: [], timers: [] };

function actions(more: Partial<ReminderCardActions> = {}): ReminderCardActions {
  return {
    cancelReminder: jest.fn(() => Promise.resolve({ ok: true as const })),
    stopTimer: jest.fn(() => Promise.resolve({ ok: true as const })),
    openReminders: jest.fn(),
    ...more,
  };
}

/** A store whose read never answers, unless the test gives one. */
function storeOf(read: () => Promise<ReminderCardsRead> = () => new Promise(() => undefined)) {
  return createReminderCardsStore({ read, now: () => Date.now() });
}

async function show(
  cards: ReminderCardItem[],
  given: ReminderCardActions = actions(),
  store = storeOf(),
) {
  await render(<ReminderCards cards={cards} actions={given} store={store} />);
  return { given, store };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('la carte d’un rappel créé par Murphy (#283, maquette section 6)', () => {
  it('le texte, la date et l’heure, la répétition, « Annuler » et « Voir les rappels »', async () => {
    await show([{ reminder: reminderCard() }]);

    expect(screen.getByText('Rappel')).toBeOnTheScreen();
    expect(screen.getByText('Sortir les poubelles')).toBeOnTheScreen();
    expect(screen.getByText('Lun. 14 déc. à 08:00')).toBeOnTheScreen();
    expect(screen.getByText('chaque lundi')).toBeOnTheScreen();
    expect(
      screen.getByRole('button', { name: 'Annuler le rappel Sortir les poubelles' }),
    ).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Voir les rappels' })).toBeOnTheScreen();
  });

  it('un rappel mensuel lit son jour dans la répétition, pas dans la date', async () => {
    await show([
      {
        reminder: reminderCard('created', {
          // Le 31 tombe le 28 février : la carte dit le 31 de la série.
          dueAt: '2027-02-28T07:00:00.000Z',
          repeat: { kind: 'monthly', monthDay: 31 },
        }),
      },
    ]);

    expect(screen.getByText('chaque mois, le 31')).toBeOnTheScreen();
  });

  it('un rappel sans répétition ne montre que sa date', async () => {
    await show([{ reminder: reminderCard('created', { repeat: { kind: 'none' } }) }]);

    expect(screen.getByText('Lun. 14 déc. à 08:00')).toBeOnTheScreen();
    expect(screen.queryByText(/chaque|tous les jours/)).toBeNull();
  });

  it('« Voir les rappels » ouvre la page Rappels', async () => {
    const { given } = await show([{ reminder: reminderCard() }]);

    await fireEvent.press(screen.getByRole('button', { name: 'Voir les rappels' }));

    expect(given.openReminders).toHaveBeenCalledTimes(1);
  });

  it('« Annuler » annule le rappel : la carte le dit et le bouton part', async () => {
    const { given } = await show([{ reminder: reminderCard() }]);

    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: /^Annuler le rappel/ }));
      await Promise.resolve();
    });

    expect(given.cancelReminder).toHaveBeenCalledWith(REMINDER_CARD_ID);
    expect(screen.getByText('Annulé')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Annuler le rappel/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Voir les rappels' })).toBeOnTheScreen();
  });

  it('un échec d’« Annuler » est dit sur la carte, le bouton gardé', async () => {
    const given = actions({
      cancelReminder: jest.fn(() =>
        Promise.resolve({ ok: false as const, message: 'Le serveur est injoignable.' }),
      ),
    });
    await show([{ reminder: reminderCard() }], given);

    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: /^Annuler le rappel/ }));
      await Promise.resolve();
    });

    expect(screen.getByText('Le serveur est injoignable.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Annuler le rappel/ })).toBeOnTheScreen();
  });

  it.each([
    ['annulé', 'cancelled', 'Annulé'],
    ['fait', 'done', 'Fait'],
  ] as const)(
    'un rappel %s ailleurs : la carte le dit, sans « Annuler »',
    async (_c, status, label) => {
      const read = () =>
        Promise.resolve({
          ...EMPTY,
          past: [{ ...reminderCard().reminder, status, doneAt: null }],
        });
      await show([{ reminder: reminderCard() }], actions(), storeOf(read));
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByText(label)).toBeOnTheScreen();
      // Le changement arrive après une relecture : le lecteur d'écran l'annonce (#342).
      expect(screen.getByText(label).props['accessibilityLiveRegion']).toBe('polite');
      expect(screen.queryByRole('button', { name: /^Annuler le rappel/ })).toBeNull();
    },
  );

  it('une discussion restée ouverte passe minuit : « demain » devient « aujourd’hui » (#342)', async () => {
    await show([{ reminder: reminderCard('created', { dueAt: '2026-12-11T07:00:00.000Z' }) }]);
    expect(screen.getByText('Demain à 08:00')).toBeOnTheScreen();

    // Le vendredi 11 décembre, 0 h 01 à Paris.
    await act(async () => {
      jest.advanceTimersByTime(Date.parse('2026-12-10T23:01:00.000Z') - NOW);
      await Promise.resolve();
    });

    expect(screen.getByText('Aujourd’hui à 08:00')).toBeOnTheScreen();
  });

  it('un rappel annulé par Murphy : « Rappel annulé », sans « Annuler »', async () => {
    await show([{ reminder: reminderCard('cancelled') }]);

    expect(screen.getByText('Rappel annulé')).toBeOnTheScreen();
    expect(screen.getByText('Sortir les poubelles')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Annuler le rappel/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Voir les rappels' })).toBeOnTheScreen();
  });
});

describe('la carte d’un minuteur lancé par Murphy (#283)', () => {
  it('son nom et son compte à rebours, qui avance ; « Arrêter »', async () => {
    await show([{ timer: timerCard({ endsAt: ENDS_AT }) }]);

    expect(screen.getByText('Minuteur')).toBeOnTheScreen();
    expect(screen.getByText('Pâtes · 12:00')).toBeOnTheScreen();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(3_000);
    });
    expect(screen.getByText('Pâtes · 11:57')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Arrêter le minuteur Pâtes' })).toBeOnTheScreen();
  });

  it('« Arrêter » l’arrête : la carte dit « arrêté », le bouton part', async () => {
    const { given } = await show([{ timer: timerCard({ endsAt: ENDS_AT }) }]);

    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: /^Arrêter le minuteur/ }));
      await Promise.resolve();
    });

    expect(given.stopTimer).toHaveBeenCalledWith(TIMER_CARD_ID);
    expect(screen.getByText('Pâtes · arrêté')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Arrêter le minuteur/ })).toBeNull();
  });

  it('arrêté hors ligne : la carte le dit arrêté, et que le serveur le saura', async () => {
    const notice =
      'Minuteur arrêté sur le téléphone. Le serveur le saura dès qu’il sera joignable.';
    const given = actions({
      stopTimer: jest.fn(() => Promise.resolve({ ok: true as const, notice })),
    });
    await show([{ timer: timerCard({ endsAt: ENDS_AT }) }], given);

    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: /^Arrêter le minuteur/ }));
      await Promise.resolve();
    });

    expect(screen.getByText('Pâtes · arrêté')).toBeOnTheScreen();
    expect(screen.getByText(notice)).toBeOnTheScreen();
  });

  it('à la fin du compte, « terminé », sans « Arrêter »', async () => {
    await show([{ timer: timerCard({ endsAt: ENDS_AT }) }]);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(12 * 60_000);
    });

    expect(screen.getByText('Pâtes · terminé')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Arrêter le minuteur/ })).toBeNull();
  });

  it('arrêté ailleurs (page, notification) : la carte le dit, sans planter', async () => {
    await show(
      [{ timer: timerCard({ endsAt: ENDS_AT }) }],
      actions(),
      storeOf(() => Promise.resolve(EMPTY)),
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Pâtes · arrêté')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Arrêter le minuteur/ })).toBeNull();
  });

  it('un minuteur sans nom : le compte seul, et « Arrêter le minuteur »', async () => {
    await show([{ timer: timerCard({ label: null, endsAt: ENDS_AT }) }]);

    expect(screen.getByText('12:00')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Arrêter le minuteur' })).toBeOnTheScreen();
  });

  it('un minuteur arrêté par Murphy : « Minuteur arrêté » et son nom, sans bouton', async () => {
    await show([{ timer: stoppedTimerCard() }]);

    expect(screen.getByText('Minuteur arrêté')).toBeOnTheScreen();
    expect(screen.getByText('Pâtes')).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('plusieurs cartes', () => {
  it('se montrent dans l’ordre des outils, et ne lisent le serveur qu’une fois', async () => {
    const read = jest.fn(() => new Promise<ReminderCardsRead>(() => undefined));
    await show(
      [{ reminder: reminderCard() }, { timer: timerCard({ endsAt: ENDS_AT }) }],
      actions(),
      storeOf(read),
    );

    expect(screen.getAllByTestId(/^reminder-card-\d$/).length).toBe(2);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
