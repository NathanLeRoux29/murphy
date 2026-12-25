import { createFeedbackFollowUp } from '../../src/reminders/feedbackFollowUp';
import type { QueueStorage } from '../../src/reminders/queue';

import { memoryStorage } from './fakes';

const SESSION = { id: '44444444-4444-4444-8444-444444444444' };
const OTHER = { id: '66666666-6666-4666-8666-666666666666' };

/** The follow-up wired to fakes: what it did, in order. */
function build(
  options: {
    canOpen?: boolean;
    opened?: { ok: true } | { ok: false };
    /** The note of the next morning never answers: the app killed in the meantime. */
    morningHangs?: boolean;
    storage?: QueueStorage & { value: string | null };
  } = {},
) {
  const storage = options.storage ?? memoryStorage();
  const done: string[] = [];
  const state = { canOpen: options.canOpen ?? true };
  const followUp = createFeedbackFollowUp({
    storage,
    scheduleNextMorning: (session, feeling: string) => {
      done.push(`lendemain:${session.id}:${feeling}`);
      return options.morningHangs === true ? new Promise<void>(() => undefined) : Promise.resolve();
    },
    open: (sessionId) => {
      done.push(`tour:${sessionId}`);
      const opened = options.opened ?? { ok: true };
      return Promise.resolve(
        opened.ok
          ? { ok: true, conversationId: 'c' }
          : { ok: false, message: 'Serveur injoignable.' },
      );
    },
    canOpen: () => state.canOpen,
    say: (message) => {
      done.push(`dit:${message}`);
    },
  });
  return { storage, done, state, followUp };
}

describe('la suite d’un ressenti parti de la file (#463)', () => {
  it('programme la note du lendemain, puis lance le tour « séance faite » de Murphy', async () => {
    const { done, followUp, storage } = build();

    await followUp.taken(SESSION, 'genou');

    expect(done).toEqual([`lendemain:${SESSION.id}:genou`, `tour:${SESSION.id}`]);
    expect(JSON.parse(storage.value ?? '[]')).toEqual([]);
  });

  it('appli en arrière-plan : le tour attend, gardé sur le téléphone, puis part au premier plan', async () => {
    const { done, followUp, state, storage } = build({ canOpen: false });

    await followUp.taken(SESSION, 'genou');
    await followUp.taken(OTHER, 'dos');

    expect(done).toEqual([`lendemain:${SESSION.id}:genou`, `lendemain:${OTHER.id}:dos`]);
    expect(JSON.parse(storage.value ?? '[]')).toEqual([SESSION.id, OTHER.id]);

    state.canOpen = true;
    await followUp.flush();

    expect(done.slice(2)).toEqual([`tour:${SESSION.id}`, `tour:${OTHER.id}`]);
    expect(JSON.parse(storage.value ?? '[]')).toEqual([]);
    // Lancé une fois : un second passage n'ouvre rien.
    await followUp.flush();
    expect(done).toHaveLength(4);
  });

  it('un tour qui n’a pas pu être lancé est dit, sans le relancer', async () => {
    const { done, followUp } = build({ opened: { ok: false } });

    await followUp.taken(SESSION, 'genou');
    await followUp.flush();

    expect(done).toEqual([
      `lendemain:${SESSION.id}:genou`,
      `tour:${SESSION.id}`,
      'dit:Ressenti envoyé, mais Murphy n’a pas pu être lancé : Serveur injoignable.',
    ]);
  });

  it('un stockage illisible se lit comme aucun tour en attente', async () => {
    const { done, followUp, storage } = build();
    storage.value = 'abîmé';

    await followUp.flush();

    expect(done).toEqual([]);
  });

  it('le tour est gardé avant la note du lendemain : une appli tuée entre-temps le lance au redémarrage', async () => {
    const { followUp, storage } = build({ canOpen: false, morningHangs: true });

    void followUp.taken(SESSION, 'genou');
    await Promise.resolve();

    expect(JSON.parse(storage.value ?? '[]')).toEqual([SESSION.id]);

    // Au redémarrage, une nouvelle suite relit le téléphone et lance le tour.
    const restarted = build({ storage });
    await restarted.followUp.flush();
    expect(restarted.done).toEqual([`tour:${SESSION.id}`]);
  });

  it('deux passages qui se chevauchent ne lancent le tour qu’une fois', async () => {
    const { done, followUp } = build({ storage: slowStorage([SESSION.id]) });

    const first = followUp.flush();
    const second = followUp.flush();
    await jest.advanceTimersByTimeAsync(1);
    await Promise.all([first, second]);

    expect(done).toEqual([`tour:${SESSION.id}`]);
  });

  it('un ressenti pris pendant un passage n’est pas perdu, ni le tour en cours relancé', async () => {
    const { done, followUp } = build({ storage: slowStorage([SESSION.id]) });

    const pass = followUp.flush();
    const taken = followUp.taken(OTHER, 'dos');
    await jest.advanceTimersByTimeAsync(1);
    await Promise.all([pass, taken]);

    expect(done.filter((one) => one.startsWith('tour:'))).toEqual([
      `tour:${SESSION.id}`,
      `tour:${OTHER.id}`,
    ]);
  });
});

/** A slow storage, as the phone's: a write is done at the next turn of the clock only. */
function slowStorage(ids: string[]): QueueStorage & { value: string | null } {
  const box: { value: string | null } = { value: JSON.stringify(ids) };
  return {
    get value() {
      return box.value;
    },
    set value(value: string | null) {
      box.value = value;
    },
    get: () => box.value,
    set: (value) =>
      new Promise<void>((resolve) => {
        setTimeout(() => {
          box.value = value;
          resolve();
        }, 0);
      }),
  };
}
