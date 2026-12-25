import {
  capQueue,
  mergeAction,
  parseQueue,
  replayActions,
  stringifyQueue,
  type QueuedAction,
  type QueueStorage,
} from '../../src/reminders/queue';

const REMINDER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const TIMER_ID = '22222222-2222-4222-8222-222222222222';
const OCCURRENCE = '2026-12-07T17:30:00.000Z';

function memoryStorage(initial: string | null = null): QueueStorage & { value: string | null } {
  const box = { value: initial };
  return {
    get value() {
      return box.value;
    },
    get: () => box.value,
    set: (value) => {
      box.value = value;
      return Promise.resolve();
    },
  };
}

function snooze(minutes: 10 | 60, dueAt = OCCURRENCE): QueuedAction {
  return { kind: 'reminder-snooze', reminderId: REMINDER_ID, minutes, dueAt };
}

describe('la file d’attente : une seule action par occurrence', () => {
  it('garde la dernière action d’une occurrence : « Fait » remplace un report', () => {
    const queue = mergeAction([snooze(10)], {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    });
    expect(queue).toEqual([{ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE }]);
  });

  it('« Fait » retire aussi les reports en attente du même rappel, occurrence passée comprise', () => {
    // Le report d'hier attend encore, le « Fait » porte sur l'occurrence d'aujourd'hui : le
    // rappel est fait, ses reports en attente n'ont plus de raison de sonner.
    const queue = mergeAction([snooze(10), snooze(60, '2026-12-06T17:30:00.000Z')], {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    });
    expect(queue).toEqual([{ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: OCCURRENCE }]);
  });

  it('« Fait » garde les actions des autres rappels', () => {
    const queue = mergeAction([snooze(10), { kind: 'timer-cancel', timerId: TIMER_ID }], {
      kind: 'reminder-done',
      reminderId: OTHER_ID,
      dueAt: OCCURRENCE,
    });
    expect(queue).toHaveLength(3);
  });

  it('garde la dernière action : « Dans 1 h » remplace « Dans 10 min »', () => {
    const queue = mergeAction([snooze(10)], snooze(60));
    expect(queue).toEqual([snooze(60)]);
  });

  it('garde les occurrences distinctes d’un même rappel entre deux reports', () => {
    const queue = mergeAction([snooze(10)], snooze(60, '2026-12-08T17:30:00.000Z'));
    expect(queue).toHaveLength(2);
  });

  it('garde les actions des autres rappels', () => {
    const queue = mergeAction([snooze(10)], {
      kind: 'reminder-done',
      reminderId: OTHER_ID,
      dueAt: OCCURRENCE,
    });
    expect(queue).toHaveLength(2);
  });

  it('ne garde qu’un « Arrêter » par minuteur', () => {
    const queue = mergeAction([{ kind: 'timer-cancel', timerId: TIMER_ID }], {
      kind: 'timer-cancel',
      timerId: TIMER_ID,
    });
    expect(queue).toEqual([{ kind: 'timer-cancel', timerId: TIMER_ID }]);
  });
});

describe('le rejeu de la file', () => {
  it('renvoie chaque action à l’émetteur, dans l’ordre', async () => {
    const sent: QueuedAction[] = [];
    const remaining = await replayActions(
      [snooze(10), { kind: 'timer-cancel', timerId: TIMER_ID }],
      (action) => {
        sent.push(action);
        return Promise.resolve('done');
      },
    );
    expect(sent).toEqual([snooze(10), { kind: 'timer-cancel', timerId: TIMER_ID }]);
    expect(remaining).toEqual([]);
  });

  it('garde les actions que le serveur a refusées, et date le premier refus', async () => {
    const NOW = Date.parse('2026-12-07T10:00:00.000Z');
    const remaining = await replayActions(
      [snooze(10), snooze(60)],
      () => Promise.resolve('refused'),
      () => NOW,
    );
    expect(remaining).toEqual([
      { ...snooze(10), refusedAt: NOW },
      { ...snooze(60), refusedAt: NOW },
    ]);
  });

  it('quitte la file pour une action que le serveur refuse pour de bon (« gone »), comme un succès', async () => {
    const sent: QueuedAction[] = [];
    const remaining = await replayActions([snooze(10)], (action) => {
      sent.push(action);
      return Promise.resolve('gone');
    });
    // L'action est abandonnée sans être renvoyée : elle ne reviendra pas à la synchronisation
    // suivante.
    expect(sent).toEqual([snooze(10)]);
    expect(remaining).toEqual([]);
  });

  it('garde les actions quand le serveur est injoignable, sans dater de refus', async () => {
    const remaining = await replayActions([snooze(10), snooze(60)], () =>
      Promise.resolve('unreachable'),
    );
    expect(remaining).toEqual([snooze(10), snooze(60)]);
  });

  it('garde aussi celles dont l’envoi a lancé', async () => {
    const remaining = await replayActions([snooze(10)], () =>
      Promise.reject(new Error('réseau coupé')),
    );
    expect(remaining).toEqual([snooze(10)]);
  });

  it('ne renvoie rien pour une file vide', async () => {
    let calls = 0;
    await replayActions([], () => {
      calls += 1;
      return Promise.resolve('done');
    });
    expect(calls).toBe(0);
  });
});

describe('la péremption de la file', () => {
  const NOW = Date.parse('2026-12-07T10:00:00.000Z');
  const JOUR = 24 * 60 * 60 * 1000;

  it('abandonne une action refusée par le serveur depuis plus de 7 jours, sans la renvoyer', async () => {
    const vieille: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
      refusedAt: NOW - 8 * JOUR,
    };
    const fraîche: QueuedAction = {
      kind: 'reminder-done',
      reminderId: OTHER_ID,
      dueAt: OCCURRENCE,
      refusedAt: NOW - 1_000,
    };
    const sent: QueuedAction[] = [];
    const restée = await replayActions(
      [vieille, fraîche],
      (action) => {
        sent.push(action);
        return Promise.resolve('unreachable');
      },
      () => NOW,
    );
    // La vieille n'a pas été renvoyée : elle est abandonnée, pas gardée pour toujours.
    expect(sent).toEqual([fraîche]);
    expect(restée).toEqual([fraîche]);
  });

  it('ne compte le délai que depuis le premier refus : une action jamais refusée reste en file', async () => {
    // Un « Fait » pressé, puis sept jours sans réseau : le serveur n'a jamais répondu, l'action
    // reste — le plafond de 50 la borne, pas le délai.
    const vieille: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
      queuedAt: NOW - 8 * JOUR,
    };
    const sent: QueuedAction[] = [];
    const restée = await replayActions(
      [vieille],
      (action) => {
        sent.push(action);
        return Promise.resolve('unreachable');
      },
      () => NOW,
    );
    expect(sent).toEqual([vieille]);
    expect(restée).toEqual([vieille]);
  });

  it('garde une action refusée exactement à la limite des 7 jours', async () => {
    const limite: QueuedAction = {
      kind: 'timer-cancel',
      timerId: TIMER_ID,
      refusedAt: NOW - 7 * JOUR,
    };
    const sent: QueuedAction[] = [];
    const restée = await replayActions(
      [limite],
      (action) => {
        sent.push(action);
        return Promise.resolve('unreachable');
      },
      () => NOW,
    );
    expect(sent).toEqual([limite]);
    expect(restée).toEqual([limite]);
  });

  it('garde une action sans horodatage : file écrite par une version précédente de l’appli', async () => {
    const ancienne: QueuedAction = {
      kind: 'reminder-snooze',
      reminderId: REMINDER_ID,
      minutes: 10,
      dueAt: OCCURRENCE,
    };
    const sent: QueuedAction[] = [];
    const restée = await replayActions(
      [ancienne],
      (action) => {
        sent.push(action);
        return Promise.resolve('unreachable');
      },
      () => NOW,
    );
    expect(sent).toEqual([ancienne]);
    expect(restée).toEqual([ancienne]);
  });

  it('un refus déjà daté n’est pas écrasé par un nouveau, et l’injoignable ne le touche pas', async () => {
    const REFUS = NOW - 2 * JOUR;
    const datée: QueuedAction = {
      kind: 'reminder-snooze',
      reminderId: REMINDER_ID,
      minutes: 10,
      dueAt: OCCURRENCE,
      refusedAt: REFUS,
    };
    const restéeRefus = await replayActions(
      [datée],
      () => Promise.resolve('refused'),
      () => NOW,
    );
    expect(restéeRefus).toEqual([datée]);
    const restéeHorsLigne = await replayActions(
      [datée],
      () => Promise.resolve('unreachable'),
      () => NOW,
    );
    expect(restéeHorsLigne).toEqual([datée]);
  });
});

describe('le plafond de la file', () => {
  it('garde au plus 50 actions : les plus anciennes partent les premières', () => {
    const fiftyOne = Array.from({ length: 51 }, (_, index) =>
      snooze(10, `2026-12-${String(10 + index).padStart(2, '0')}T08:00:00.000Z`),
    );
    const capped = capQueue(fiftyOne);
    expect(capped).toHaveLength(50);
    expect(capped[0]).toEqual(fiftyOne[1]);
    expect(capped[49]).toEqual(fiftyOne[50]);
  });

  it('ne change rien sous le plafond', () => {
    const queue = [snooze(10), snooze(60)];
    expect(capQueue(queue)).toEqual(queue);
  });
});

describe('la persistance de la file', () => {
  it('fait le tour : écrite, relue, identique', async () => {
    const storage = memoryStorage();
    const queue: QueuedAction[] = [snooze(60), { kind: 'timer-cancel', timerId: TIMER_ID }];
    await stringifyQueue(storage, queue);
    expect(parseQueue(storage)).toEqual(queue);
  });

  it('lit une file vide quand la valeur stockée est absente ou illisible', () => {
    expect(parseQueue(memoryStorage(null))).toEqual([]);
    expect(parseQueue(memoryStorage('pas-du-json'))).toEqual([]);
    expect(parseQueue(memoryStorage('[{"kind":"bizarre"}]'))).toEqual([]);
  });
});

describe('les séries d’entraînement dans la file (#331)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const ROW_ID = '55555555-5555-4555-8555-555555555555';

  function set(setNumber: number, reps: number): QueuedAction {
    return {
      kind: 'training-set',
      sessionId: SESSION_ID,
      sessionExerciseId: ROW_ID,
      setNumber,
      reps,
      loadKg: 16,
      durationSeconds: null,
      at: '2026-12-30T17:40:00.000Z',
    };
  }

  it('une série renvoyée remplace la précédente ; une autre série reste', () => {
    const queue = mergeAction(mergeAction([set(1, 10), set(2, 10)], snooze(10)), set(1, 8));
    expect(queue).toEqual([set(2, 10), snooze(10), set(1, 8)]);
  });

  it('un « Fait » de rappel ne retire aucune série', () => {
    const done: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    };
    expect(mergeAction([set(1, 10)], done)).toEqual([set(1, 10), done]);
  });

  it('fait le tour du stockage', async () => {
    const storage = memoryStorage();
    await stringifyQueue(storage, [set(1, 10)]);
    expect(parseQueue(storage)).toEqual([set(1, 10)]);
  });
});

describe('la sortie de course dans la file (#332)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const OTHER_SESSION_ID = '66666666-6666-4666-8666-666666666666';

  function run(sessionId: string, durationSeconds: number): QueuedAction {
    return {
      kind: 'training-run',
      sessionId,
      distanceMeters: 7_400,
      durationSeconds,
      elevationGainMeters: null,
      intervalsDone: 10,
      note: 'genou ok',
    };
  }

  it('une sortie renvoyée remplace la précédente de la même séance ; les autres restent', () => {
    const set: QueuedAction = {
      kind: 'training-set',
      sessionId: SESSION_ID,
      sessionExerciseId: '55555555-5555-4555-8555-555555555555',
      setNumber: 1,
      reps: 10,
      loadKg: null,
      durationSeconds: null,
      at: '2026-12-30T17:40:00.000Z',
    };
    const queue = mergeAction(
      mergeAction([run(SESSION_ID, 2_780), run(OTHER_SESSION_ID, 1_800)], set),
      run(SESSION_ID, 2_700),
    );
    expect(queue).toEqual([run(OTHER_SESSION_ID, 1_800), set, run(SESSION_ID, 2_700)]);
  });

  it('un « Fait » de rappel ne retire aucune sortie', () => {
    const done: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    };
    expect(mergeAction([run(SESSION_ID, 2_780)], done)).toEqual([run(SESSION_ID, 2_780), done]);
  });

  it('fait le tour du stockage', async () => {
    const storage = memoryStorage();
    await stringifyQueue(storage, [run(SESSION_ID, 2_780)]);
    expect(parseQueue(storage)).toEqual([run(SESSION_ID, 2_780)]);
  });
});

describe('les plafonds de la file : un pour les rappels, un pour l’entraînement (#350)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';

  /** The set `setNumber` of the exercise row `row`: each one a distinct set of the session. */
  function set(setNumber: number, row = 0): QueuedAction {
    return {
      kind: 'training-set',
      sessionId: SESSION_ID,
      sessionExerciseId: `55555555-5555-4555-8555-${String(row).padStart(12, '0')}`,
      setNumber,
      reps: 10,
      loadKg: 16,
      durationSeconds: null,
      at: '2026-12-30T17:40:00.000Z',
    };
  }

  /** The report of the occurrence `index` of the reminder: each one a distinct occurrence. */
  function reminder(index: number): QueuedAction {
    return snooze(10, new Date(Date.UTC(2026, 11, 1, 8) + index * 3_600_000).toISOString());
  }

  /** Presses the actions one by one while offline, as `respond.ts` and the session's screen do. */
  function pressAll(actions: readonly QueuedAction[], start: QueuedAction[] = []): QueuedAction[] {
    return actions.reduce((queue, action) => capQueue(mergeAction(queue, action)), start);
  }

  it('60 séries cochées hors ligne : aucune ne se perd', () => {
    const sixty = Array.from({ length: 60 }, (_, index) => set(index + 1));
    expect(pressAll(sixty)).toEqual(sixty);
  });

  it('une séance complète de 20 exercices × 20 séries tient entière', () => {
    const session = Array.from({ length: 400 }, (_, index) =>
      set((index % 20) + 1, Math.floor(index / 20)),
    );
    expect(pressAll(session)).toEqual(session);
  });

  it('401 séries : seule la plus ancienne sort de la file', () => {
    const sets = Array.from({ length: 401 }, (_, index) => set(index + 1));
    const queue = pressAll(sets);
    expect(queue).toHaveLength(400);
    expect(queue).toEqual(sets.slice(1));
  });

  it('50 rappels puis 100 séries : aucun rappel ne sort', () => {
    const reminders = Array.from({ length: 50 }, (_, index) => reminder(index));
    const sets = Array.from({ length: 100 }, (_, index) => set(index + 1));
    expect(pressAll([...reminders, ...sets])).toEqual([...reminders, ...sets]);
  });

  it('400 séries puis des rappels : aucune série ne sort, les rappels gardent leur plafond de 50', () => {
    const sets = Array.from({ length: 400 }, (_, index) => set(index + 1));
    const reminders = Array.from({ length: 51 }, (_, index) => reminder(index));
    const queue = pressAll([...sets, ...reminders]);
    expect(queue).toEqual([...sets, ...reminders.slice(1)]);
  });

  it('rappels et séries mêlés : chacun garde son plafond, l’ordre des presses est gardé', () => {
    const mixed = Array.from({ length: 460 }, (_, index) =>
      index % 9 === 0 ? reminder(index) : set(index + 1),
    );
    const queue = pressAll(mixed);
    const reminders = mixed.filter((action) => action.kind === 'reminder-snooze');
    const sets = mixed.filter((action) => action.kind === 'training-set');
    expect(reminders).toHaveLength(52);
    expect(sets).toHaveLength(408);
    const kept = new Set<QueuedAction>([...reminders.slice(-50), ...sets.slice(-400)]);
    expect(queue).toEqual(mixed.filter((action) => kept.has(action)));
  });

  it('une sortie de course compte avec les séries, pas avec les rappels', () => {
    const run: QueuedAction = {
      kind: 'training-run',
      sessionId: SESSION_ID,
      distanceMeters: 7_400,
      durationSeconds: 2_780,
      elevationGainMeters: null,
      intervalsDone: null,
      note: null,
    };
    const reminders = Array.from({ length: 50 }, (_, index) => reminder(index));
    const sets = Array.from({ length: 400 }, (_, index) => set(index + 1));
    const queue = pressAll([run, ...reminders, ...sets]);
    expect(queue).toEqual([...reminders, ...sets]);
  });

  it('relit sans perte une file écrite par la version précédente de l’appli', async () => {
    // L'ancienne file : un seul plafond de 50, rappels, minuteur et séries mêlés, sans date.
    const stored: QueuedAction[] = [
      ...Array.from({ length: 30 }, (_, index) => reminder(index)),
      { kind: 'timer-cancel', timerId: TIMER_ID },
      ...Array.from({ length: 19 }, (_, index) => set(index + 1)),
    ];
    const storage = memoryStorage(JSON.stringify(stored));
    expect(capQueue(parseQueue(storage))).toEqual(stored);
    const next = pressAll([set(20)], parseQueue(storage));
    await stringifyQueue(storage, next);
    expect(parseQueue(storage)).toEqual([...stored, set(20)]);
  });
});

describe('la réponse du lendemain matin dans la file (#335)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const PAIN_ID = '77777777-7777-4777-8777-777777777777';
  const OTHER_PAIN_ID = '88888888-8888-4888-8888-888888888888';

  function morning(painId: string, value: 'better' | 'same' | 'worse'): QueuedAction {
    return {
      kind: 'training-morning',
      painId,
      sessionId: SESSION_ID,
      value,
      at: '2026-12-31T07:20:00.000Z',
    };
  }

  it('une réponse donnée de nouveau remplace la précédente de la même douleur et de la même séance', () => {
    const queue = mergeAction(
      mergeAction([morning(PAIN_ID, 'worse')], morning(OTHER_PAIN_ID, 'same')),
      morning(PAIN_ID, 'better'),
    );
    expect(queue).toEqual([morning(OTHER_PAIN_ID, 'same'), morning(PAIN_ID, 'better')]);
  });

  it('un « Fait » de rappel ne retire aucune réponse du lendemain', () => {
    const done: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    };
    expect(mergeAction([morning(PAIN_ID, 'same')], done)).toEqual([morning(PAIN_ID, 'same'), done]);
  });

  it('compte avec l’entraînement, pas avec les rappels', () => {
    const reminders = Array.from({ length: 50 }, (_, index) =>
      snooze(10, new Date(Date.UTC(2026, 11, 1, 8) + index * 3_600_000).toISOString()),
    );
    const queue = [morning(PAIN_ID, 'same'), ...reminders].reduce<QueuedAction[]>(
      (kept, action) => capQueue(mergeAction(kept, action)),
      [],
    );
    expect(queue).toEqual([morning(PAIN_ID, 'same'), ...reminders]);
  });

  it('fait le tour du stockage', async () => {
    const storage = memoryStorage();
    await stringifyQueue(storage, [morning(PAIN_ID, 'worse')]);
    expect(parseQueue(storage)).toEqual([morning(PAIN_ID, 'worse')]);
  });
});

describe('le ressenti dans la file (#463)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';
  const OTHER_SESSION_ID = '66666666-6666-4666-8666-666666666666';

  function feeling(sessionId: string, difficulty: number): QueuedAction {
    return {
      kind: 'training-feedback',
      sessionId,
      difficulty,
      form: 'normal',
      note: null,
      pains: [{ painId: '77777777-7777-4777-8777-777777777777', value: 3 }],
      at: '2026-12-30T18:40:00.000Z',
    };
  }

  function set(setNumber: number, reps: number): QueuedAction {
    return {
      kind: 'training-set',
      sessionId: SESSION_ID,
      sessionExerciseId: '55555555-5555-4555-8555-555555555555',
      setNumber,
      reps,
      loadKg: 16,
      durationSeconds: null,
      at: '2026-12-30T17:40:00.000Z',
    };
  }

  function reminder(index: number): QueuedAction {
    return snooze(10, new Date(Date.UTC(2026, 11, 1, 8) + index * 3_600_000).toISOString());
  }

  function pressAll(actions: readonly QueuedAction[]): QueuedAction[] {
    return actions.reduce<QueuedAction[]>(
      (queue, action) => capQueue(mergeAction(queue, action)),
      [],
    );
  }

  it('un ressenti renvoyé remplace le précédent de la même séance ; les autres restent', () => {
    const queue = mergeAction(
      mergeAction([feeling(SESSION_ID, 7), feeling(OTHER_SESSION_ID, 5)], set(1, 10)),
      feeling(SESSION_ID, 6),
    );
    expect(queue).toEqual([feeling(OTHER_SESSION_ID, 5), set(1, 10), feeling(SESSION_ID, 6)]);
  });

  it('compte avec l’entraînement, et fait le tour du stockage', async () => {
    const reminders = Array.from({ length: 50 }, (_, index) => reminder(index));
    expect(pressAll([feeling(SESSION_ID, 7), ...reminders])).toEqual([
      feeling(SESSION_ID, 7),
      ...reminders,
    ]);
    const storage = memoryStorage();
    await stringifyQueue(storage, [set(1, 10), feeling(SESSION_ID, 7)]);
    expect(parseQueue(storage)).toEqual([set(1, 10), feeling(SESSION_ID, 7)]);
  });

  it('un « Fait » de rappel ne retire aucun ressenti', () => {
    const done: QueuedAction = {
      kind: 'reminder-done',
      reminderId: REMINDER_ID,
      dueAt: OCCURRENCE,
    };
    expect(mergeAction([feeling(SESSION_ID, 7)], done)).toEqual([feeling(SESSION_ID, 7), done]);
  });
});
