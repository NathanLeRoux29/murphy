import { MAX_PAST_REMINDER_IDS, type Reminder, type Timer } from '@murphy/shared';

import {
  createReminderCardsStore,
  reminderCardStatus,
  timerCardStatus,
  type ReminderCardsRead,
} from '../../src/state/reminderCards';
import { REMINDER_CARD_ID, TIMER_CARD_ID } from '../fakeServer';

const NOW = Date.parse('2026-12-14T12:00:00.000Z');
const ENDS_AT = '2026-12-14T12:12:00.000Z';

function reminder(status: Reminder['status'], id = REMINDER_CARD_ID): Reminder {
  return {
    id,
    text: 'Sortir les poubelles',
    dueAt: '2026-12-14T07:00:00.000Z',
    timeZone: 'Europe/Paris',
    repeat: { kind: 'weekly', weekdays: [1] },
    seriesTime: '08:00',
    status,
    doneAt: null,
  };
}

function timer(status: Timer['status'], endsAt = ENDS_AT): Timer {
  return {
    id: TIMER_CARD_ID,
    label: 'Pâtes',
    endsAt,
    status,
  };
}

const EMPTY: ReminderCardsRead = { reminders: [], past: [], timers: [] };

/** A store over a read the test answers by hand, on a clock it moves. */
function setup() {
  const clock = { now: NOW };
  const answers: ((read: ReminderCardsRead) => void)[] = [];
  const fails: ((error: Error) => void)[] = [];
  const read = jest.fn<Promise<ReminderCardsRead>, [readonly string[]]>(
    () =>
      new Promise<ReminderCardsRead>((resolve, reject) => {
        answers.push(resolve);
        fails.push(reject);
      }),
  );
  const store = createReminderCardsStore({ read, now: () => clock.now });
  /** Answers the oldest read still waiting. */
  async function answer(value: ReminderCardsRead): Promise<void> {
    fails.shift();
    answers.shift()?.(value);
    await Promise.resolve();
    await Promise.resolve();
  }
  return { store, read, clock, answer, fails };
}

describe('l’état des cartes des rappels et des minuteurs (#283)', () => {
  it('lit les rappels et les minuteurs quand une carte se montre, une seule fois pour plusieurs', async () => {
    const { store, read, answer } = setup();

    store.getState().watch([REMINDER_CARD_ID]);
    store.getState().watch([TIMER_CARD_ID]);
    expect(read).toHaveBeenCalledTimes(1);
    await answer({ reminders: [reminder('active')], past: [], timers: [timer('running')] });

    const state = store.getState();
    expect(reminderCardStatus(state, REMINDER_CARD_ID)).toBe('active');
    expect(timerCardStatus(state, { id: TIMER_CARD_ID, endsAt: ENDS_AT }, NOW)).toBe('running');
  });

  it('lit les rappels passés des cartes par leurs ids, les plus récemment montrées d’abord (#527)', async () => {
    const { store, read, answer, clock } = setup();

    store.getState().watch([REMINDER_CARD_ID]);
    expect(read).toHaveBeenLastCalledWith([REMINDER_CARD_ID]);
    await answer(EMPTY);
    clock.now += 60_000;
    store.getState().watch([TIMER_CARD_ID]);
    expect(read).toHaveBeenLastCalledWith([TIMER_CARD_ID, REMINDER_CARD_ID]);
  });

  it(`ne demande que les ${String(MAX_PAST_REMINDER_IDS)} ids les plus récemment montrés`, async () => {
    const { store, read, clock, answer } = setup();
    const ids = Array.from(
      { length: MAX_PAST_REMINDER_IDS + 5 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    for (const id of ids) {
      clock.now += 1;
      store.getState().watch([id]);
    }
    // The cards come during the first read: the next one asks for them all.
    await answer(EMPTY);
    const asked = read.mock.calls.at(-1)?.[0] ?? [];
    expect(asked).toHaveLength(MAX_PAST_REMINDER_IDS);
    expect(asked[0]).toBe(ids.at(-1));
  });

  it('un rappel annulé ou fait ailleurs : la carte le dit', async () => {
    const { store, answer } = setup();
    const other = '00000002-4444-4444-8444-444444444444';

    store.getState().watch([REMINDER_CARD_ID, other]);
    await answer({
      ...EMPTY,
      past: [reminder('cancelled'), reminder('done', other)],
    });

    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('cancelled');
    expect(reminderCardStatus(store.getState(), other)).toBe('done');
  });

  it('un rappel que le serveur ne connaît plus : « gone », sans planter', async () => {
    const { store, answer } = setup();

    store.getState().watch([REMINDER_CARD_ID]);
    await answer(EMPTY);

    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('gone');
  });

  it('avant toute lecture, ou si elle échoue : le rappel est tenu pour actif', async () => {
    const { store, fails } = setup();

    store.getState().watch([REMINDER_CARD_ID]);
    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('active');
    fails.shift()?.(new Error('hors ligne'));
    await Promise.resolve();

    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('active');
  });

  it('une carte venue pendant une lecture déjà partie la fait relire : son rappel est tout neuf', async () => {
    const { store, read, clock, answer } = setup();

    store.getState().watch(['00000002-4444-4444-8444-444444444444']);
    clock.now += 1_000;
    store.getState().watch([REMINDER_CARD_ID]);
    // La lecture en cours a pu partir avant la création : son absence ne prouve rien.
    await answer(EMPTY);
    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('active');
    expect(read).toHaveBeenCalledTimes(2);

    await answer({ ...EMPTY, reminders: [reminder('active')] });
    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('active');
  });

  it('une lecture récente sert aux cartes suivantes ; une lecture ancienne est refaite', async () => {
    const { store, read, clock, answer } = setup();

    store.getState().watch([REMINDER_CARD_ID]);
    await answer({ ...EMPTY, reminders: [reminder('active')] });
    store.getState().watch([REMINDER_CARD_ID]);
    expect(read).toHaveBeenCalledTimes(1);

    clock.now += 60_000;
    store.getState().watch([REMINDER_CARD_ID]);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('« refresh » relit si une carte est montrée, et attend sinon la prochaine carte', async () => {
    const { store, read, answer } = setup();

    store.getState().refresh();
    expect(read).not.toHaveBeenCalled();

    const release = store.getState().watch([REMINDER_CARD_ID]);
    await answer({ ...EMPTY, reminders: [reminder('active')] });
    store.getState().refresh();
    expect(read).toHaveBeenCalledTimes(2);
    await answer({ ...EMPTY, past: [reminder('cancelled')] });
    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('cancelled');

    release();
    store.getState().refresh();
    expect(read).toHaveBeenCalledTimes(2);
    // Plus de carte : la prochaine qui se montre relit, la lecture gardée n'étant plus sûre.
    store.getState().watch([REMINDER_CARD_ID]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('ce que la carte a fait elle-même passe avant une lecture plus ancienne', async () => {
    const { store, answer } = setup();

    store.getState().watch([REMINDER_CARD_ID, TIMER_CARD_ID]);
    store.getState().mark({ reminder: REMINDER_CARD_ID, status: 'cancelled' });
    store.getState().mark({ timer: TIMER_CARD_ID, status: 'cancelled' });
    await answer({ ...EMPTY, reminders: [reminder('active')], timers: [timer('running')] });

    expect(reminderCardStatus(store.getState(), REMINDER_CARD_ID)).toBe('cancelled');
    expect(timerCardStatus(store.getState(), { id: TIMER_CARD_ID, endsAt: ENDS_AT }, NOW)).toBe(
      'cancelled',
    );
  });
});

describe('ce que la carte d’un minuteur montre (#283)', () => {
  const card = { id: TIMER_CARD_ID, endsAt: ENDS_AT };
  const after = Date.parse(ENDS_AT) + 1_000;

  it('sans lecture : il tourne jusqu’à sa fin, puis il est fini', () => {
    const { store } = setup();

    expect(timerCardStatus(store.getState(), card, NOW)).toBe('running');
    expect(timerCardStatus(store.getState(), card, after)).toBe('done');
  });

  it('arrêté ailleurs : absent de la lecture avant sa fin', async () => {
    const { store, answer } = setup();

    store.getState().watch([TIMER_CARD_ID]);
    await answer(EMPTY);

    expect(timerCardStatus(store.getState(), card, NOW)).toBe('cancelled');
  });

  it('fini : lu fini, ou lu en marche mais son heure passée', async () => {
    const { store, answer } = setup();

    store.getState().watch([TIMER_CARD_ID]);
    await answer({ ...EMPTY, timers: [timer('running')] });

    expect(timerCardStatus(store.getState(), card, after)).toBe('done');
  });

  it('fini depuis longtemps : absent de la lecture après sa fin', async () => {
    const { store, clock, answer } = setup();
    clock.now = after;

    store.getState().watch([TIMER_CARD_ID]);
    await answer(EMPTY);

    expect(timerCardStatus(store.getState(), card, after)).toBe('done');
  });
});
