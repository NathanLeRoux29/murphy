import { createFeedbackFollowUp } from '../../src/reminders/feedbackFollowUp';

import { memoryStorage } from './fakes';

const SESSION = { id: '44444444-4444-4444-8444-444444444444' };
const OTHER = { id: '66666666-6666-4666-8666-666666666666' };

/** The follow-up wired to fakes: what it did, in order. */
function build(options: { canOpen?: boolean; opened?: { ok: true } | { ok: false } } = {}) {
  const storage = memoryStorage();
  const done: string[] = [];
  const state = { canOpen: options.canOpen ?? true };
  const followUp = createFeedbackFollowUp({
    storage,
    scheduleNextMorning: (session) => {
      done.push(`lendemain:${session.id}`);
      return Promise.resolve();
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

    await followUp.taken(SESSION);

    expect(done).toEqual([`lendemain:${SESSION.id}`, `tour:${SESSION.id}`]);
    expect(JSON.parse(storage.value ?? '[]')).toEqual([]);
  });

  it('appli en arrière-plan : le tour attend, gardé sur le téléphone, puis part au premier plan', async () => {
    const { done, followUp, state, storage } = build({ canOpen: false });

    await followUp.taken(SESSION);
    await followUp.taken(OTHER);

    expect(done).toEqual([`lendemain:${SESSION.id}`, `lendemain:${OTHER.id}`]);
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

    await followUp.taken(SESSION);
    await followUp.flush();

    expect(done).toEqual([
      `lendemain:${SESSION.id}`,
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
});
