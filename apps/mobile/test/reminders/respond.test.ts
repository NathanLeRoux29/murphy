import {
  act,
  respondToData,
  respondToResponse,
  type RespondDeps,
} from '../../src/reminders/respond';
import { parseQueue, type QueuedAction, type QueueStorage } from '../../src/reminders/queue';

const REMINDER_ID = '11111111-1111-4111-8111-111111111111';
const TIMER_ID = '22222222-2222-4222-8222-222222222222';
const NOTIFICATION_ID = 'scheduled-1';
const OCCURRENCE = '2026-12-07T17:30:00.000Z';

const reminderData = {
  murphy: 'reminder',
  reminderId: REMINDER_ID,
  dueAt: OCCURRENCE,
};

function deps(): RespondDeps & {
  readonly opened: number;
  readonly actions: QueuedAction[];
  readonly dismissed: string[];
} {
  const state = { opened: 0, actions: [] as QueuedAction[], dismissed: [] as string[] };
  return {
    get opened() {
      return state.opened;
    },
    get actions() {
      return state.actions;
    },
    get dismissed() {
      return state.dismissed;
    },
    openPage: () => {
      state.opened += 1;
    },
    act: (action) => {
      state.actions.push(action);
      return Promise.resolve();
    },
    dismiss: (id) => {
      state.dismissed.push(id);
      return Promise.resolve();
    },
  };
}

describe('toucher une notification de rappel', () => {
  it('ouvre la page Rappels, sans action à envoyer', async () => {
    const built = deps();
    await respondToData(reminderData, null, built);
    await respondToData(reminderData, undefined, built);
    expect(built.opened).toBe(2);
    expect(built.actions).toEqual([]);
  });

  it('« Fait » envoie l’occurrence de la notification, puis la referme', async () => {
    const built = deps();
    await respondToData(reminderData, 'done', built, NOTIFICATION_ID);
    expect(built.actions).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
    ]);
    expect(built.dismissed).toEqual([NOTIFICATION_ID]);
    expect(built.opened).toBe(0);
  });

  it('« Dans 10 min » et « Dans 1 h » reportent l’occurrence de la notification', async () => {
    const ten = deps();
    await respondToData(reminderData, 'snooze10', ten, NOTIFICATION_ID);
    expect(ten.actions).toEqual([
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 10, dueAt: OCCURRENCE },
    ]);
    const hour = deps();
    await respondToData(reminderData, 'snooze60', hour, NOTIFICATION_ID);
    expect(hour.actions).toEqual([
      { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes: 60, dueAt: OCCURRENCE },
    ]);
  });

  it('laisse les données étrangères ou abîmées sans rien faire', async () => {
    const built = deps();
    await respondToData({ autre: 'chose' }, 'done', built);
    await respondToData({ murphy: 'reminder', reminderId: REMINDER_ID }, 'done', built);
    await respondToData(undefined, 'done', built);
    expect(built.opened).toBe(0);
    expect(built.actions).toEqual([]);
    expect(built.dismissed).toEqual([]);
  });
});

describe('toucher une notification de minuteur', () => {
  const timerData = { murphy: 'timer', timerId: TIMER_ID };

  it('« Arrêter » arrête le minuteur, sans ouvrir l’appli', async () => {
    const built = deps();
    await respondToData(timerData, 'stop', built, NOTIFICATION_ID);
    expect(built.actions).toEqual([{ kind: 'timer-cancel', timerId: TIMER_ID }]);
    expect(built.opened).toBe(0);
  });

  it('toucher le corps ouvre la page Rappels', async () => {
    const built = deps();
    await respondToData(timerData, null, built);
    expect(built.opened).toBe(1);
  });
});

describe('la réponse lue depuis la notification', () => {
  it('lit l’identifiant de l’action et les données du contenu', async () => {
    const built = deps();
    await respondToResponse(
      {
        actionIdentifier: 'done',
        notification: { request: { identifier: NOTIFICATION_ID, content: { data: reminderData } } },
      },
      built,
    );
    expect(built.actions).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
    ]);
  });
});

describe('l’action pressée : envoyée maintenant, ou mise en file', () => {
  function storage(): QueueStorage & { value: string | null } {
    const box = { value: null as string | null };
    return { get: () => box.value, set: (value) => ((box.value = value), Promise.resolve()) };
  }

  it('l’envoi réussi ne laisse rien en file', async () => {
    const storageBox = storage();
    const sent: QueuedAction[] = [];
    await act(
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE },
      { queueStorage: storageBox, send: (action) => (sent.push(action), Promise.resolve(true)) },
    );
    expect(sent).toEqual([{ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE }]);
    expect(parseQueue(storageBox)).toEqual([]);
  });

  it('l’envoi raté laisse l’action en file, prête pour la synchronisation', async () => {
    const storageBox = storage();
    await act(
      { kind: 'timer-cancel', timerId: TIMER_ID },
      { queueStorage: storageBox, send: () => Promise.resolve(false) },
    );
    expect(parseQueue(storageBox)).toEqual([{ kind: 'timer-cancel', timerId: TIMER_ID }]);
  });
});
