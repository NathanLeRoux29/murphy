import { ApiError } from '../../src/api/errors';
import { act } from '../../src/reminders/respond';
import {
  askReminderPermissions,
  createReminderSync,
  senderOf,
  syncReminders,
  type SyncDeps,
} from '../../src/reminders/sync';

import {
  fakeNotifications,
  fakeReminders,
  memoryStorage,
  sampleReminder,
  sampleTimer,
  type FakeReminders,
  type MemoryStorage,
} from './fakes';
import type { QueueStorage } from '../../src/reminders/queue';

const REMINDER_ID = sampleReminder.id;
const NOW = Date.parse('2026-12-07T10:00:00.000Z');

interface Built {
  scheduleCalls: {
    identifier?: string | undefined;
    content: unknown;
    trigger: unknown;
  }[];
  calls: { method: string; path: string; body: unknown }[];
  queue: QueueStorage & MemoryStorage;
  marks: QueueStorage & MemoryStorage;
  seen: string[];
  deps: SyncDeps;
}

function build(overrides: Partial<SyncDeps> = {}): Built {
  const notifications = fakeNotifications();
  const reminders = fakeReminders();
  const queue = memoryStorage();
  const marks = memoryStorage();
  const seen: string[] = [];
  const deps: SyncDeps = {
    reminders,
    notifications,
    queueStorage: queue,
    markStorage: marks,
    permissions: {
      getPermissionsAsync: () =>
        Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      requestPermissionsAsync: () => {
        seen.push('request');
        return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
      },
    },
    now: () => NOW,
    isForeground: () => true,
    explain: () => {
      seen.push('explain');
      return Promise.resolve(true);
    },
    onPermission: (state, canAskAgain) => {
      seen.push(`${state}${canAskAgain ? '/redemandable' : ''}`);
    },
    onExactAlarm: (state) => {
      seen.push(`alarme:${state}`);
    },
    ...overrides,
  };
  return {
    scheduleCalls: notifications.scheduleCalls,
    calls: reminders.calls,
    queue,
    marks,
    seen,
    deps,
  };
}

function queuedDone(dueAt: string): string {
  return JSON.stringify([{ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt }]);
}

/** Laisse les microtâches de la demande (que la synchronisation n'attend plus) se dérouler. */
async function drain(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
}

describe('la synchronisation', () => {
  it('rejoue la file d’abord, puis lit le serveur et programme le rappel', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    await syncReminders(built.deps);
    expect(built.calls[0]).toEqual({
      method: 'POST',
      path: `/reminders/${REMINDER_ID}/done`,
      body: { dueAt: '2026-12-06T17:30:00.000Z' },
    });
    // La file est vidée après le succès, et le rappel lu (la réponse du faux) est programmé.
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([]);
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('garde en file une action que le serveur n’a pas pu prendre (hors ligne)', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    built.deps.reminders.doneReminder = () => Promise.reject(new ApiError({ kind: 'offline' }));
    await syncReminders(built.deps);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
    ]);
  });

  it('un refus du serveur date l’action : l’abandon des sept jours part de là, pas de la presse', async () => {
    const built = build();
    built.queue.value = JSON.stringify([
      {
        kind: 'reminder-done',
        reminderId: REMINDER_ID,
        dueAt: '2026-12-06T17:30:00.000Z',
        queuedAt: NOW - 8 * 24 * 60 * 60 * 1000,
      },
    ]);
    built.deps.reminders.doneReminder = () =>
      Promise.reject(new ApiError({ kind: 'unauthorized' }));
    await syncReminders(built.deps);
    // Pressée il y a huit jours mais jamais refusée : elle reste, datée du premier refus.
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      {
        kind: 'reminder-done',
        reminderId: REMINDER_ID,
        dueAt: '2026-12-06T17:30:00.000Z',
        queuedAt: NOW - 8 * 24 * 60 * 60 * 1000,
        refusedAt: NOW,
      },
    ]);
  });

  it.each([
    [
      'rappel disparu (404)',
      new ApiError({
        kind: 'server',
        status: 404,
        code: 'not_found',
        message: 'Rappel introuvable.',
      }),
      [],
    ],
    [
      'demande invalide (400)',
      new ApiError({
        kind: 'server',
        status: 400,
        code: 'invalid_request',
        message: 'Occurrence passée.',
      }),
      [],
    ],
    [
      'conflit (409)',
      new ApiError({
        kind: 'server',
        status: 409,
        code: 'conflict',
        message: 'Conflit.',
      }),
      [],
    ],
  ])(
    'abandonne une action que le serveur refuse définitivement : %s',
    async (_nom, erreur, reste) => {
      const built = build();
      built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
      built.deps.reminders.doneReminder = () => Promise.reject(erreur);
      await syncReminders(built.deps);
      expect(JSON.parse(built.queue.get() ?? '[]')).toEqual(reste);
    },
  );

  it.each([
    ['code d’accès refusé (401)', new ApiError({ kind: 'unauthorized' }), true],
    [
      'trop de demandes (429)',
      new ApiError({
        kind: 'server',
        status: 429,
        code: 'rate_limited',
        message: 'Trop de demandes.',
      }),
      true,
    ],
    [
      'panne du serveur (500)',
      new ApiError({
        kind: 'server',
        status: 500,
        code: 'internal',
        message: 'Panne.',
      }),
      true,
    ],
    ['réponse illisible', new ApiError({ kind: 'invalid-response' }), true],
    ['serveur injoignable', new ApiError({ kind: 'offline' }), false],
  ])(
    'garde une action que le serveur n’a pas pu prendre, même définitivement : %s',
    async (_nom, erreur, leServeurAParlé) => {
      const built = build();
      built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
      built.deps.reminders.doneReminder = () => Promise.reject(erreur);
      await syncReminders(built.deps);
      // Quand le serveur a parlé sans prendre l'action, le premier refus date l'action : le
      // délai des sept jours part de là. Injoignable, il ne dit rien : pas de date. (La panne
      // 500 arrive ici en erreur « serveur » ; le vrai client la lit « hors ligne », donc non
      // datée — c'est la règle sur l'erreur reçue que ce test épingle.)
      expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
        leServeurAParlé
          ? {
              kind: 'reminder-done',
              reminderId: REMINDER_ID,
              dueAt: '2026-12-06T17:30:00.000Z',
              refusedAt: NOW,
            }
          : { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
      ]);
    },
  );

  it('ne crée pas la file au repos : une synchronisation sans action n’écrit rien', async () => {
    const built = build();
    built.queue.value = null;
    await syncReminders(built.deps);
    // La file vide n'a pas de raison d'exister sur le téléphone : aucune écriture.
    expect(built.queue.get()).toBeNull();
  });

  it('plafonne la file à 50 actions : les plus anciennes partent les premières', async () => {
    const built = build();
    built.deps.reminders.doneReminder = () => Promise.reject(new ApiError({ kind: 'offline' }));
    const occurrences = Array.from({ length: 51 }, (_, index) =>
      new Date(
        Date.parse(
          `2026-12-0${String(1 + Math.floor(index / 9))}T${String(index % 9).padStart(2, '0')}:00:00.000Z`,
        ),
      ).toISOString(),
    );
    built.queue.value = JSON.stringify(
      occurrences.map((dueAt) => ({ kind: 'reminder-done', reminderId: REMINDER_ID, dueAt })),
    );
    await syncReminders(built.deps);
    const restée = JSON.parse(built.queue.get() ?? '[]') as { dueAt: string }[];
    expect(restée).toHaveLength(50);
    // La plus ancienne (la première de la file) est la première retirée.
    expect(restée[0]?.dueAt).toBe(occurrences[1]);
    expect(restée[49]?.dueAt).toBe(occurrences[50]);
  });

  it('n’applique rien quand le serveur est injoignable, sans lever', async () => {
    const built = build();
    built.deps.reminders.listReminders = () => Promise.reject(new ApiError({ kind: 'offline' }));
    await expect(syncReminders(built.deps)).resolves.toBeUndefined();
    expect(built.scheduleCalls).toEqual([]);
  });
});

describe('le mode d’alarme du minuteur, dans sa clé', () => {
  it('les alarmes exactes accordées après coup : le minuteur est reprogrammé en exact', async () => {
    let accordées = false;
    const built = build({
      exactAlarm: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: accordées, status: 'denied', canAskAgain: true }),
        requestPermissionsAsync: () => {
          accordées = true;
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    built.deps.reminders.listTimers = () => Promise.resolve([sampleTimer]);
    await syncReminders(built.deps);
    // Sans l'autorisation, le minuteur est programmé sans le mode exact : le système dégrade
    // sa sonnerie, qui peut glisser.
    const première = built.scheduleCalls.find(
      (one) => one.identifier === `timer:2:${sampleTimer.id}`,
    );
    expect(
      ((première?.content as { data?: unknown }).data as Record<string, unknown>)['x'],
    ).toBeUndefined();
    // L'autorisation est accordée entre deux : la clé du minuteur change, la synchronisation
    // suivante le reprogramme, et sa sonnerie redevient exacte.
    built.scheduleCalls.length = 0;
    accordées = true;
    await syncReminders(built.deps);
    const reprogrammé = built.scheduleCalls.find(
      (one) => one.identifier === `timer:2x:${sampleTimer.id}`,
    );
    expect(reprogrammé).toBeDefined();
    expect(
      ((reprogrammé?.content as { data?: unknown }).data as Record<string, unknown>)['x'],
    ).toBe('1');
  });
});

describe('la sortie de l’émetteur', () => {
  const OCCURRENCE = '2026-12-06T17:30:00.000Z';
  const report = {
    kind: 'reminder-snooze' as const,
    reminderId: REMINDER_ID,
    minutes: 10 as const,
    dueAt: OCCURRENCE,
  };

  it.each([
    ['rappel disparu (404)', 404, 'not_found'],
    ['conflit (409)', 409, 'conflict'],
    ['demande invalide (400)', 400, 'invalid_request'],
  ] as const)(
    '%s : sortie « gone », l’action quitte la file sans sonnerie de secours',
    async (_nom, status, code) => {
      const built = build();
      built.deps.reminders.snoozeReminder = () =>
        Promise.reject(new ApiError({ kind: 'server', status, code, message: 'Non.' }));
      await expect(senderOf(built.deps)(report)).resolves.toBe('gone');
    },
  );
});

describe('l’émetteur des séries d’entraînement (#331)', () => {
  const action = {
    kind: 'training-set' as const,
    sessionId: '44444444-4444-4444-8444-444444444444',
    sessionExerciseId: '55555555-5555-4555-8555-555555555555',
    setNumber: 2,
    reps: 8,
    loadKg: 16,
    durationSeconds: null,
    at: '2026-12-30T17:40:00.000Z',
  };

  it('envoie la série avec le moment où elle a été cochée', async () => {
    const sent: unknown[] = [];
    const built = build({
      training: {
        logSet: (sessionId, set) => {
          sent.push([sessionId, set]);
          return Promise.resolve({} as never);
        },
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('done');
    expect(sent).toEqual([
      [
        action.sessionId,
        {
          sessionExerciseId: action.sessionExerciseId,
          setNumber: 2,
          reps: 8,
          loadKg: 16,
          durationSeconds: null,
          at: action.at,
        },
      ],
    ]);
  });

  it('un refus définitif la retire et le dit ; hors ligne, elle attend', async () => {
    const gone: unknown[] = [];
    const refusal = new ApiError({
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Cette séance a été sautée.',
    });
    const built = build({
      training: { logSet: () => Promise.reject(refusal) },
      onTrainingSetGone: (queued, message) => {
        gone.push([queued, message]);
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('gone');
    expect(gone).toEqual([[action, 'Cette séance a été sautée.']]);

    const offline = build({
      training: { logSet: () => Promise.reject(new ApiError({ kind: 'offline' })) },
    });
    await expect(senderOf(offline.deps)(action)).resolves.toBe('unreachable');
  });
});

describe('l’émetteur des sorties de course (#332)', () => {
  const action = {
    kind: 'training-run' as const,
    sessionId: '44444444-4444-4444-8444-444444444444',
    distanceMeters: 7_400,
    durationSeconds: 2_780,
    elevationGainMeters: 40,
    intervalsDone: 10,
    note: 'genou ok',
  };

  it('envoie la sortie notée', async () => {
    const sent: unknown[] = [];
    const built = build({
      training: {
        logRun: (sessionId, run) => {
          sent.push([sessionId, run]);
          return Promise.resolve({} as never);
        },
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('done');
    expect(sent).toEqual([
      [
        action.sessionId,
        {
          distanceMeters: 7_400,
          durationSeconds: 2_780,
          elevationGainMeters: 40,
          intervalsDone: 10,
          note: 'genou ok',
        },
      ],
    ]);
  });

  it('un refus définitif la retire et le dit ; hors ligne, elle attend', async () => {
    const gone: unknown[] = [];
    const refusal = new ApiError({
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Cette séance est sautée : elle ne se note pas.',
    });
    const built = build({
      training: { logRun: () => Promise.reject(refusal) },
      onTrainingRunGone: (queued, message) => {
        gone.push([queued, message]);
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('gone');
    expect(gone).toEqual([[action, 'Cette séance est sautée : elle ne se note pas.']]);

    const offline = build({
      training: { logRun: () => Promise.reject(new ApiError({ kind: 'offline' })) },
    });
    await expect(senderOf(offline.deps)(action)).resolves.toBe('unreachable');
  });
});

describe('l’émetteur des réponses du lendemain matin (#335)', () => {
  const action = {
    kind: 'training-morning' as const,
    painId: '77777777-7777-4777-8777-777777777777',
    sessionId: '44444444-4444-4444-8444-444444444444',
    value: 'worse' as const,
    at: '2026-12-31T07:20:00.000Z',
    queuedAt: 1,
  };

  it('envoie la réponse, avec le moment où elle a été donnée', async () => {
    const sent: unknown[] = [];
    const built = build({
      training: {
        answerNextMorning: (answer) => {
          sent.push(answer);
          return Promise.resolve({} as never);
        },
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('done');
    expect(sent).toEqual([
      {
        painId: action.painId,
        sessionId: action.sessionId,
        value: 'worse',
        at: '2026-12-31T07:20:00.000Z',
      },
    ]);
  });

  it('un 409 (séance pas faite, douleur pas notée) la retire ; hors ligne, elle attend', async () => {
    const refusal = new ApiError({
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Cette douleur n’a pas été notée pendant la séance.',
    });
    const built = build({ training: { answerNextMorning: () => Promise.reject(refusal) } });
    await expect(senderOf(built.deps)(action)).resolves.toBe('gone');

    const offline = build({
      training: { answerNextMorning: () => Promise.reject(new ApiError({ kind: 'offline' })) },
    });
    await expect(senderOf(offline.deps)(action)).resolves.toBe('unreachable');
    await expect(senderOf(build({}).deps)(action)).resolves.toBe('unreachable');
  });
});

describe('ce que le serveur a pris, reporté dans la copie de la semaine (#463)', () => {
  const SESSION_ID = '44444444-4444-4444-8444-444444444444';

  it('une série prise donne la série notée par le serveur', async () => {
    const log = { id: 'log', setNumber: 2 };
    const done: unknown[] = [];
    const built = build({
      training: { logSet: () => Promise.resolve(log as never) },
      onTrainingSetDone: (action, noted) => {
        done.push([action.setNumber, noted]);
      },
    });
    await senderOf(built.deps)({
      kind: 'training-set',
      sessionId: SESSION_ID,
      sessionExerciseId: '55555555-5555-4555-8555-555555555555',
      setNumber: 2,
      reps: 8,
      loadKg: 16,
      durationSeconds: null,
      at: '2026-12-30T17:40:00.000Z',
    });
    expect(done).toEqual([[2, log]]);
  });

  it('une sortie prise donne la séance, désormais faite', async () => {
    const session = { id: SESSION_ID, status: 'done' };
    const done: unknown[] = [];
    const built = build({
      training: { logRun: () => Promise.resolve(session as never) },
      onTrainingRunDone: (_action, answered) => {
        done.push(answered);
      },
    });
    await senderOf(built.deps)({
      kind: 'training-run',
      sessionId: SESSION_ID,
      distanceMeters: null,
      durationSeconds: 1_800,
      elevationGainMeters: null,
      intervalsDone: null,
      note: null,
    });
    expect(done).toEqual([session]);
  });
});

describe('l’émetteur des ressentis (#463)', () => {
  const action = {
    kind: 'training-feedback' as const,
    sessionId: '44444444-4444-4444-8444-444444444444',
    difficulty: 7,
    form: 'tired' as const,
    note: 'dur',
    pains: [{ painId: '77777777-7777-4777-8777-777777777777', value: 3 }],
    at: '2026-12-30T18:40:00.000Z',
    queuedAt: 1,
  };

  it('envoie le ressenti avec l’heure où il a été donné, et dit la séance répondue', async () => {
    const sent: unknown[] = [];
    const answered: unknown[] = [];
    const session = { id: action.sessionId, status: 'done' };
    const built = build({
      training: {
        giveFeedback: (sessionId, feedback) => {
          sent.push([sessionId, feedback]);
          return Promise.resolve(session as never);
        },
      },
      onTrainingFeedbackDone: (queued, detail) => {
        answered.push([queued.sessionId, detail]);
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('done');
    expect(sent).toEqual([
      [
        action.sessionId,
        {
          difficulty: 7,
          form: 'tired',
          note: 'dur',
          pains: action.pains,
          at: '2026-12-30T18:40:00.000Z',
        },
      ],
    ]);
    expect(answered).toEqual([[action.sessionId, session]]);
  });

  it('un refus définitif le retire et le dit ; hors ligne, il attend', async () => {
    const gone: unknown[] = [];
    const refusal = new ApiError({
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Séance introuvable.',
    });
    const built = build({
      training: { giveFeedback: () => Promise.reject(refusal) },
      onTrainingFeedbackGone: (queued, message) => {
        gone.push([queued.sessionId, message]);
      },
    });
    await expect(senderOf(built.deps)(action)).resolves.toBe('gone');
    expect(gone).toEqual([[action.sessionId, 'Séance introuvable.']]);

    const offline = build({
      training: { giveFeedback: () => Promise.reject(new ApiError({ kind: 'offline' })) },
    });
    await expect(senderOf(offline.deps)(action)).resolves.toBe('unreachable');
    await expect(senderOf(build({}).deps)(action)).resolves.toBe('unreachable');
  });

  it('rejouée, la file garde l’ordre : les séries d’abord, puis le ressenti', async () => {
    const order: string[] = [];
    const built = build({
      training: {
        logSet: () => {
          order.push('série');
          return Promise.resolve({} as never);
        },
        giveFeedback: () => {
          order.push('ressenti');
          return Promise.resolve({} as never);
        },
      },
    });
    built.queue.value = JSON.stringify([
      {
        kind: 'training-set',
        sessionId: action.sessionId,
        sessionExerciseId: '55555555-5555-4555-8555-555555555555',
        setNumber: 1,
        reps: 8,
        loadKg: 16,
        durationSeconds: null,
        at: '2026-12-30T17:40:00.000Z',
      },
      action,
    ]);
    await syncReminders(built.deps);
    expect(order).toEqual(['série', 'ressenti']);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([]);
  });
});

describe('l’autorisation des notifications', () => {
  it('est dite accordée à qui suit l’état', async () => {
    const built = build();
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['granted/redemandable']);
  });

  it('est demandée quand rien n’a encore été répondu et qu’un rappel attend', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    await syncReminders(built.deps);
    // La phrase d'explication d'abord, puis la boîte du système, puis la marque.
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
    ]);
    expect(built.marks.value).toContain('true');
  });

  it('la marque « déjà demandé » ne se pose qu’après la réponse', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          // Lu au moment de la demande : la marque ne doit pas encore être posée.
          built.seen.push(
            `marque-pendant-la-demande:${built.marks.get() === null ? 'absente' : 'posée'}`,
          );
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toContain('marque-pendant-la-demande:absente');
    expect(built.marks.value).toContain('true');
  });

  it('l’appli dit sa phrase avant la boîte du système, et n’y va pas si l’utilisateur décline', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
      explain: () => {
        built.seen.push('explain');
        return Promise.resolve(false);
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable', 'explain']);
    expect(built.seen).not.toContain('request');
  });

  it('« Plus tard » pose aussi la marque : l’explication ne revient pas à chaque retour', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: false, status: 'denied', canAskAgain: true });
        },
      },
      explain: () => {
        built.seen.push('explain');
        return Promise.resolve(false);
      },
    });
    await syncReminders(built.deps);
    await drain();
    expect(built.seen).not.toContain('request');
    // La marque est posée dès le « Plus tard » : la synchronisation suivante ne rouvre ni la
    // phrase d'appli ni la boîte du système. Le bouton de la page Rappels redemande, lui.
    expect(built.marks.get()).toBe('true');
    await syncReminders(built.deps);
    await drain();
    expect(built.seen.filter((one) => one === 'explain')).toHaveLength(1);
    expect(built.seen.filter((one) => one === 'request')).toHaveLength(0);
  });

  it('l’alerte et la boîte du système ne retiennent pas les actions pressées', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    let releaseExplain!: (answer: boolean) => void;
    const dialog = new Promise<boolean>((resolve) => {
      releaseExplain = resolve;
    });
    built.deps.explain = () => dialog;
    const runner = createReminderSync(built.deps);
    const sync = runner.sync();
    // La demande est en cours : la phrase d'appli attend l'utilisateur.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(built.seen).toContain('unknown/redemandable');
    // Un bouton pressé pendant la boîte ouverte n'attend pas la réponse.
    const pressed = runner.locked(() =>
      act(
        { kind: 'timer-cancel', timerId: '22222222-2222-4222-8222-222222222222' },
        { queueStorage: built.queue, send: () => Promise.resolve('done') },
      ),
    );
    await pressed;
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([]);
    releaseExplain(true);
    await sync;
    await drain();
    expect(built.seen).toContain('request');
  });

  it('une lecture d’autorisation qui échoue ne laisse aucune promesse rejetée sans fin', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () => Promise.reject(new Error('panne de la lecture')),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    const unhandled = jest.fn();
    const listener = (): void => {
      unhandled();
    };
    process.on('unhandledRejection', listener);
    try {
      // La synchronisation ne lève pas, et continue : le rappel est programmé quand même.
      await expect(syncReminders(built.deps)).resolves.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
      expect(built.scheduleCalls).toHaveLength(1);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  it('n’est plus demandée une fois la marque posée', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
      },
    });
    built.marks.value = 'true';
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable']);
  });

  it('un refus définitif n’est plus demandé et est dit à qui suit l’état', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['denied']);
  });

  it('un refus provisoire passe à « denied » dès la réponse du système, même redemandable', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
      },
    });
    await syncReminders(built.deps);
    expect(built.seen).toContain('denied/redemandable');
  });

  it('n’est pas demandée quand rien ne sonne : aucun rappel, aucun minuteur', async () => {
    const quiet: FakeReminders = fakeReminders();
    quiet.listReminders = () => Promise.resolve([]);
    const built = build({
      reminders: quiet,
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    await syncReminders(built.deps);
    // L'état est lu, mais rien n'est demandé : aucun rappel ne l'exige encore.
    expect(built.seen).toEqual(['unknown/redemandable']);
  });

  it('n’est jamais demandée depuis une synchronisation en arrière-plan', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
      isForeground: () => false,
    });
    await syncReminders(built.deps);
    expect(built.seen).toEqual(['unknown/redemandable']);
    expect(built.seen).not.toContain('request');
  });
});

describe('le mot de l’appli donné par l’appelant (#443)', () => {
  it('montre le texte donné, et la question ne revient pas pour un autre texte', async () => {
    const said: (string | undefined)[] = [];
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
      },
      explain: (message) => {
        said.push(message);
        return Promise.resolve(true);
      },
    });

    await askReminderPermissions(built.deps, { explanation: 'Pour tes mails importants.' });
    await askReminderPermissions(built.deps);

    expect(said).toEqual(['Pour tes mails importants.']);
    expect(built.marks.value).toContain('true');
  });

  it('sans texte donné, laisse le mot par défaut à l’appli', async () => {
    const said: (string | undefined)[] = [];
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
      explain: (message) => {
        said.push(message);
        return Promise.resolve(true);
      },
    });

    await askReminderPermissions(built.deps);

    expect(said).toEqual([undefined]);
  });
});

describe('la demande explicite, depuis la page Rappels', () => {
  it('redemande sans tenir compte de la marque, au premier plan', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    built.marks.value = 'true';
    await askReminderPermissions(built.deps, { explicit: true });
    expect(built.seen).toContain('request');
    expect(built.seen).toContain('granted/redemandable');
  });

  it('attend la fin d’une demande lancée par la synchronisation, puis lance la sienne', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
        requestPermissionsAsync: () => {
          built.seen.push('request');
          return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
        },
      },
    });
    let releaseExplain!: (answer: boolean) => void;
    const dialog = new Promise<boolean>((resolve) => {
      releaseExplain = resolve;
    });
    let explainCalls = 0;
    built.deps.explain = () => {
      explainCalls += 1;
      built.seen.push('explain');
      // La première demande attend l'utilisateur ; la seconde passe tout de suite.
      return explainCalls === 1 ? dialog : Promise.resolve(true);
    };
    const sync = syncReminders(built.deps);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // La demande de la synchronisation est ouverte sur la phrase de l'appli.
    expect(built.seen).toContain('explain');
    const explicit = askReminderPermissions(built.deps, { explicit: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Elle n'ouvre pas la sienne par-dessus : elle attend la fin de la première.
    expect(explainCalls).toBe(1);
    releaseExplain(true);
    await explicit;
    await drain();
    // La demande explicite a bien lancé la sienne après coup : une seconde boîte du système.
    expect(built.seen.filter((one) => one === 'request')).toHaveLength(2);
    await sync;
  });

  it('ne redemande pas quand le système ne le permet plus', async () => {
    const built = build({
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: false, status: 'denied', canAskAgain: false }),
      },
    });
    await askReminderPermissions(built.deps, { explicit: true });
    expect(built.seen).toEqual(['denied']);
  });
});

describe('l’autorisation des alarmes exactes, Android', () => {
  /** Des notifications à demander, et un module des alarmes exactes qui répond ce qu'on lui donne. */
  function undetermined(
    seen: string[],
    exactAlarm: { granted: boolean; canAskAgain: boolean },
  ): { overrides: Partial<SyncDeps>; exactRequests: () => number } {
    let exactRequests = 0;
    return {
      overrides: {
        permissions: {
          getPermissionsAsync: () =>
            Promise.resolve({ granted: false, status: 'undetermined', canAskAgain: true }),
          requestPermissionsAsync: () => {
            seen.push('request');
            return Promise.resolve({ granted: true, status: 'granted', canAskAgain: true });
          },
        },
        exactAlarm: {
          getPermissionsAsync: () =>
            Promise.resolve({
              granted: exactAlarm.granted,
              status: 'denied',
              canAskAgain: exactAlarm.canAskAgain,
            }),
          requestPermissionsAsync: () => {
            exactRequests += 1;
            return Promise.resolve({
              granted: exactAlarm.granted,
              status: 'denied',
              canAskAgain: exactAlarm.canAskAgain,
            });
          },
        },
      },
      exactRequests: () => exactRequests,
    };
  }

  it('ne sont pas demandées par une synchronisation : la page Rappels mène la demande', async () => {
    const built = build();
    const { overrides, exactRequests } = undetermined(built.seen, {
      granted: false,
      canAskAgain: true,
    });
    await syncReminders({ ...built.deps, ...overrides });
    // L'état est lu pour la page, mais la boîte du système n'est pas ouverte au démarrage :
    // elle ne l'est que depuis la page des réglages des notifications.
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:askable',
    ]);
    expect(exactRequests()).toBe(0);
    // Le rappel est programmé malgré l'état des alarmes exactes.
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('des notifications refusées : les alarmes exactes ne sont jamais demandées', async () => {
    const built = build();
    let notificationRequests = 0;
    const { overrides, exactRequests } = undetermined(built.seen, {
      granted: false,
      canAskAgain: true,
    });
    await syncReminders({
      ...built.deps,
      ...overrides,
      permissions: {
        getPermissionsAsync: () =>
          Promise.resolve({
            granted: false,
            status: notificationRequests === 0 ? 'undetermined' : 'denied',
            canAskAgain: true,
          }),
        requestPermissionsAsync: () => {
          notificationRequests += 1;
          return Promise.resolve({ granted: false, status: 'denied', canAskAgain: true });
        },
      },
    });
    // Un seul passage par la boîte des notifications ; jamais celle des alarmes exactes.
    expect(notificationRequests).toBe(1);
    expect(exactRequests()).toBe(0);
    // La question reste possible : la page la mène, la synchronisation la dit « askable ».
    expect(built.seen).toContain('alarme:askable');
  });

  it('la demande explicite de la page ouvre celle des alarmes exactes, notifications accordées', async () => {
    const built = build();
    const { overrides, exactRequests } = undetermined(built.seen, {
      granted: false,
      canAskAgain: true,
    });
    await askReminderPermissions({ ...built.deps, ...overrides }, { explicit: true });
    expect(exactRequests()).toBe(1);
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
    ]);
  });

  it('la demande explicite ne demande pas les alarmes exactes quand les notifications restent refusées', async () => {
    const built = build();
    const { overrides, exactRequests } = undetermined(built.seen, {
      granted: false,
      canAskAgain: true,
    });
    await askReminderPermissions(
      {
        ...built.deps,
        ...overrides,
        permissions: {
          getPermissionsAsync: () =>
            Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
          requestPermissionsAsync: () =>
            Promise.resolve({ granted: false, status: 'denied', canAskAgain: true }),
        },
      },
      { explicit: true },
    );
    expect(exactRequests()).toBe(0);
    // La demande des notifications suit son cours (phrase, boîte, refus), sans toucher aux
    // alarmes exactes.
    expect(built.seen).toEqual([
      'denied/redemandable',
      'explain',
      'denied/redemandable',
      'alarme:askable',
    ]);
  });

  it('accordée sans demande quand Android l’accorde d’emblée', async () => {
    const built = build();
    const { overrides } = undetermined(built.seen, { granted: false, canAskAgain: true });
    await syncReminders({
      ...built.deps,
      ...overrides,
      exactAlarm: {
        getPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
        requestPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: 'granted', canAskAgain: true }),
      },
    });
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:granted',
    ]);
  });

  it('ne peut plus être demandée : dite refusée, jamais rouverte par une synchronisation', async () => {
    const built = build();
    const { overrides } = undetermined(built.seen, { granted: false, canAskAgain: false });
    await syncReminders({ ...built.deps, ...overrides });
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
    ]);
    await syncReminders({ ...built.deps, ...overrides });
    // La seconde synchronisation lit l'état sans rien rouvrir : la marque est posée, et
    // l'alarme exacte ne peut plus être demandée.
    expect(built.seen).toEqual([
      'unknown/redemandable',
      'explain',
      'request',
      'granted/redemandable',
      'alarme:refused',
      'unknown/redemandable',
      'alarme:refused',
    ]);
  });
});

describe('les synchronisations concurrentes', () => {
  function runnerWithGatedReads() {
    const built = build();
    let active = 0;
    let maxActive = 0;
    let reads = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    built.deps.reminders.listReminders = () => {
      reads += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return gate.then(() => {
        active -= 1;
        return [sampleReminder];
      });
    };
    return {
      built,
      runner: createReminderSync(built.deps),
      maxActiveOf: () => maxActive,
      release,
      readsOf: () => reads,
    };
  }

  it('ne tournent jamais en même temps : une demande pendant une course n’en relance qu’une seule, après', async () => {
    const { runner, release, maxActiveOf, readsOf } = runnerWithGatedReads();
    const first = runner.sync();
    const second = runner.sync();
    const third = runner.sync();
    release();
    await Promise.all([first, second, third]);
    // Trois demandes, deux lectures : la première course, puis une seule relance. Jamais deux
    // synchronisations en même temps.
    expect(readsOf()).toBe(2);
    expect(maxActiveOf()).toBe(1);
  });

  it('ne programment rien en double : la relance retrouve la notification déjà en place', async () => {
    const built = build();
    const runner = createReminderSync(built.deps);
    await Promise.all([runner.sync(), runner.sync()]);
    // Une seule notification pour l'occurrence, malgré les deux synchronisations.
    expect(built.scheduleCalls).toHaveLength(1);
  });

  it('une synchronisation demandée pendant une action attend la fin de l’action', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const order: string[] = [];
    // L'action pressée est suspendue sur le serveur.
    built.deps.reminders.doneReminder = () => {
      order.push('rejeu:done');
      return gate.then(() => Promise.resolve(sampleReminder));
    };
    built.deps.reminders.listReminders = () => {
      order.push('lecture:rappels');
      return Promise.resolve([sampleReminder]);
    };
    const runner = createReminderSync(built.deps);
    const pressed = runner.locked(() =>
      act(
        {
          kind: 'reminder-snooze',
          reminderId: REMINDER_ID,
          minutes: 10,
          dueAt: '2026-12-08T17:30:00.000Z',
        },
        {
          queueStorage: built.queue,
          send: async () => {
            order.push('envoi:début');
            await gate;
            order.push('envoi:fin');
            return 'unreachable';
          },
        },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    const sync = runner.sync();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // La synchronisation attend l'action : rien ne part pendant son envoi.
    expect(order).toEqual(['envoi:début']);
    release();
    await Promise.all([pressed, sync]);
    // L'action pressée n'envoie qu'elle-même (le « Fait » en attente reste en file), puis la
    // synchronisation a rejoué la file et lu le serveur — jamais en même temps.
    expect(order).toEqual(['envoi:début', 'envoi:fin', 'rejeu:done', 'lecture:rappels']);
  });

  it('une action pressée pendant une autre attend son tour : la file ne perd rien', async () => {
    const built = build();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sends: string[] = [];
    const runner = createReminderSync(built.deps);
    // La première action est suspendue sur le serveur ; la seconde est pressée pendant.
    const first = runner.locked(() =>
      act(
        { kind: 'timer-cancel', timerId: '22222222-2222-4222-8222-222222222222' },
        {
          queueStorage: built.queue,
          send: async () => {
            sends.push('arrêt-1:2222');
            await gate;
            return 'unreachable';
          },
          now: () => NOW,
        },
      ),
    );
    const second = runner.locked(() =>
      act(
        { kind: 'timer-cancel', timerId: '33333333-3333-4333-8333-333333333333' },
        {
          queueStorage: built.queue,
          send: (action) => {
            // Le minuteur arrêté se lit dans le libellé : l'action est typée `QueuedAction`.
            const id = action.kind === 'timer-cancel' ? action.timerId.slice(0, 4) : '?';
            sends.push(`arrêt-2:${id}`);
            return Promise.resolve('unreachable');
          },
          now: () => NOW,
        },
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    // La seconde attend : rien d'autre n'est envoyé pendant que la première est en vol.
    expect(sends).toEqual(['arrêt-1:2222']);
    release();
    await Promise.all([first, second]);
    // Les deux actions sont dans la file : la seconde n'a pas écrasé la première. Chaque action
    // n'envoie qu'elle-même : le rejeu de l'autre appartient à la synchronisation.
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      { kind: 'timer-cancel', timerId: '22222222-2222-4222-8222-222222222222', queuedAt: NOW },
      { kind: 'timer-cancel', timerId: '33333333-3333-4333-8333-333333333333', queuedAt: NOW },
    ]);
    expect(sends).toEqual(['arrêt-1:2222', 'arrêt-2:3333']);
  });

  it('une action pressée pendant un rejeu reste dans la file', async () => {
    const built = build();
    built.queue.value = queuedDone('2026-12-06T17:30:00.000Z');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Le rejeu de la file est suspendu sur le serveur : l'action pressée arrive pendant.
    built.deps.reminders.doneReminder = () =>
      gate.then(() => Promise.reject(new ApiError({ kind: 'offline' })));
    const runner = createReminderSync(built.deps);
    const sync = runner.sync();
    const pressed = runner.locked(() =>
      act(
        {
          kind: 'reminder-snooze',
          reminderId: REMINDER_ID,
          minutes: 10,
          dueAt: '2026-12-08T17:30:00.000Z',
        },
        {
          queueStorage: built.queue,
          send: () => Promise.resolve('unreachable'),
          now: () => NOW,
        },
      ),
    );
    release();
    await Promise.all([sync, pressed]);
    expect(JSON.parse(built.queue.get() ?? '[]')).toEqual([
      { kind: 'reminder-done', reminderId: REMINDER_ID, dueAt: '2026-12-06T17:30:00.000Z' },
      {
        kind: 'reminder-snooze',
        reminderId: REMINDER_ID,
        minutes: 10,
        dueAt: '2026-12-08T17:30:00.000Z',
        queuedAt: NOW,
      },
    ]);
  });
});
