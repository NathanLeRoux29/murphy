import { router } from 'expo-router';

import { remindersApi } from '../../src/api';
import { ApiError } from '../../src/api/errors';
import { appReminderCardActions } from '../../src/components/ReminderCards';
import { QUEUED_TIMER_STOP } from '../../src/format/reminders';
import { stopTimer, syncAppReminders } from '../../src/reminders/app';
import { reminderCardsStore } from '../../src/state/reminderCards';
import { REMINDER_CARD_ID, reminderCard, TIMER_CARD_ID } from '../fakeServer';

jest.mock('../../src/reminders/app', () => ({
  stopTimer: jest.fn(),
  syncAppReminders: jest.fn(() => Promise.resolve()),
}));

const stop = jest.mocked(stopTimer);
const sync = jest.mocked(syncAppReminders);

function refused(status: number): ApiError {
  return new ApiError({ kind: 'server', status, code: 'conflict', message: 'Refusé.' });
}

afterEach(() => {
  jest.restoreAllMocks();
  stop.mockReset();
  sync.mockClear();
});

describe('les boutons des cartes des rappels, reliés à l’appli (#283)', () => {
  it('« Annuler » annule sur le serveur, puis les notifications suivent', async () => {
    const cancel = jest
      .spyOn(remindersApi, 'cancelReminder')
      .mockResolvedValue({ ...reminderCard().reminder, status: 'cancelled', doneAt: null });

    await expect(appReminderCardActions.cancelReminder(REMINDER_CARD_ID)).resolves.toEqual({
      ok: true,
    });
    expect(cancel).toHaveBeenCalledWith(REMINDER_CARD_ID);
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('un rappel que le serveur ne connaît plus : la carte le dit disparu', async () => {
    jest.spyOn(remindersApi, 'cancelReminder').mockRejectedValue(refused(404));

    await expect(appReminderCardActions.cancelReminder(REMINDER_CARD_ID)).resolves.toEqual({
      ok: true,
      gone: true,
    });
  });

  it('un rappel déjà fait ou annulé : la carte le dit, et relit où il en est', async () => {
    jest.spyOn(remindersApi, 'cancelReminder').mockRejectedValue(refused(409));
    const refresh = jest.fn();
    reminderCardsStore.setState({ refresh });

    await expect(appReminderCardActions.cancelReminder(REMINDER_CARD_ID)).resolves.toEqual({
      ok: false,
      message: 'Ce rappel n’était plus actif.',
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('hors ligne : l’échec est dit, rien n’est synchronisé', async () => {
    jest.spyOn(remindersApi, 'cancelReminder').mockRejectedValue(new ApiError({ kind: 'offline' }));

    const outcome = await appReminderCardActions.cancelReminder(REMINDER_CARD_ID);

    expect(outcome.ok).toBe(false);
    expect(sync).not.toHaveBeenCalled();
  });

  it('« Arrêter » passe par la file de la page Rappels', async () => {
    stop.mockResolvedValue('sent');

    await expect(appReminderCardActions.stopTimer(TIMER_CARD_ID)).resolves.toEqual({ ok: true });
    expect(stop).toHaveBeenCalledWith(TIMER_CARD_ID);
  });

  it('« Arrêter » hors ligne : arrêté sur le téléphone, le serveur le saura', async () => {
    stop.mockResolvedValue('queued');

    await expect(appReminderCardActions.stopTimer(TIMER_CARD_ID)).resolves.toEqual({
      ok: true,
      notice: QUEUED_TIMER_STOP,
    });
  });

  it('« Voir les rappels » ouvre la page Rappels', () => {
    const push = jest.spyOn(router, 'push').mockImplementation(() => undefined);

    appReminderCardActions.openReminders();

    expect(push).toHaveBeenCalledWith('/reminders');
  });
});
