import { ApiError, type ApiFailure } from '../../src/api/errors';
import { createTrainingClient, type TrainingClient } from '../../src/api/training';
import { manualTimers } from '../timers';
import {
  KNEE_ID,
  SQUAT_ID,
  SQUAT_ROW_ID,
  activeProgram,
  fridayIntervals,
  history,
  knee,
  kneeHistory,
  noProgram,
  profile,
  squatProgress,
  squatSetDone,
  wednesdayGym,
} from '../trainingFixtures';

const TOKEN = 'code-secret-de-test-0123456789';
const MORNING_AT = '2026-12-31T07:20:00.000Z';
/** The answer of the next morning, as the server holds it. */
const morningAnswer = {
  id: 'a1b2c3d4-0000-4000-b000-000000000009',
  painId: KNEE_ID,
  at: MORNING_AT,
  moment: 'next_morning',
  value: 'same',
  sessionId: wednesdayGym.id,
};
const BASE = 'http://h:3000';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response): { client: TrainingClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createTrainingClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers: manualTimers(),
  });
  return { client, calls };
}

async function expectFailure(promise: Promise<unknown>, failure: ApiFailure): Promise<void> {
  const error: unknown = await promise.then(
    () => {
      throw new Error('la promesse aurait dû échouer');
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ApiError);
  expect((error as ApiError).failure).toEqual(failure);
  expect(String(error)).not.toContain(TOKEN);
}

interface RouteCase {
  name: keyof TrainingClient;
  args: unknown[];
  method: string;
  path: string;
  body?: unknown;
  success: () => Response;
  expected: unknown;
  nonConforming: () => Response;
}

/** Friday's intervals, noted: done, with its run. */
const ranFriday = {
  ...fridayIntervals,
  status: 'done' as const,
  runLog: {
    sessionId: fridayIntervals.id,
    distanceMeters: 7_400,
    durationSeconds: 2_780,
    elevationGainMeters: null,
    intervalsDone: null,
    note: null,
  },
};

/** Wednesday's session, its feeling given: done, with the knee at 2/10. */
const feltWednesday = {
  ...wednesdayGym,
  status: 'done' as const,
  feedback: {
    sessionId: wednesdayGym.id,
    difficulty: 7,
    form: 'normal' as const,
    note: null,
    at: '2026-12-30T19:30:00.000Z',
  },
  painsDuring: [{ painId: KNEE_ID, value: 2 }],
};

const routes: RouteCase[] = [
  {
    name: 'getProgram',
    args: [],
    method: 'GET',
    path: '/training/program',
    success: () => json(activeProgram),
    expected: activeProgram,
    nonConforming: () => json({ ...activeProgram, currentWeek: null }),
  },
  {
    name: 'getProfile',
    args: [],
    method: 'GET',
    path: '/training/profile',
    success: () => json({ profile }),
    expected: profile,
    nonConforming: () => json(profile),
  },
  {
    name: 'getPains',
    args: [],
    method: 'GET',
    path: '/training/pains',
    success: () => json({ pains: [knee] }),
    expected: [knee],
    nonConforming: () => json([knee]),
  },
  {
    name: 'getPainHistory',
    args: [KNEE_ID],
    method: 'GET',
    path: `/training/pains/${KNEE_ID}/history`,
    success: () => json(kneeHistory),
    expected: kneeHistory,
    nonConforming: () => json({ logs: [] }),
  },
  {
    name: 'createPain',
    args: [{ zone: 'Genou droit', since: 'Depuis 6 mois', trigger: null }],
    method: 'POST',
    path: '/training/pains',
    body: { zone: 'Genou droit', since: 'Depuis 6 mois', trigger: null },
    success: () => json(knee, 201),
    expected: knee,
    nonConforming: () => json({ pain: knee }, 201),
  },
  {
    name: 'getHistory',
    args: [],
    method: 'GET',
    path: '/training/history',
    success: () => json(history),
    expected: history,
    nonConforming: () => json({ weeks: 'aucune' }),
  },
  {
    name: 'getProgress',
    args: [SQUAT_ID],
    method: 'GET',
    path: `/training/progress/${SQUAT_ID}`,
    success: () => json(squatProgress),
    expected: squatProgress,
    nonConforming: () => json({ points: [] }),
  },
  {
    name: 'getWeek',
    args: [3],
    method: 'GET',
    path: '/training/weeks/3',
    success: () =>
      json({ program: activeProgram.program, weekNumber: 3, sessions: activeProgram.sessions }),
    expected: { program: activeProgram.program, weekNumber: 3, sessions: activeProgram.sessions },
    nonConforming: () => json({ weekNumber: 3 }),
  },
  {
    name: 'getSession',
    args: [wednesdayGym.id],
    method: 'GET',
    path: `/training/sessions/${wednesdayGym.id}`,
    success: () => json(wednesdayGym),
    expected: wednesdayGym,
    nonConforming: () => json({ session: wednesdayGym }),
  },
  {
    name: 'logSet',
    args: [
      wednesdayGym.id,
      { sessionExerciseId: SQUAT_ROW_ID, setNumber: 1, reps: 8, loadKg: 16, durationSeconds: null },
    ],
    method: 'POST',
    path: `/training/sessions/${wednesdayGym.id}/sets`,
    body: {
      sessionExerciseId: SQUAT_ROW_ID,
      setNumber: 1,
      reps: 8,
      loadKg: 16,
      durationSeconds: null,
    },
    success: () => json(squatSetDone(1, 8, 16)),
    expected: squatSetDone(1, 8, 16),
    nonConforming: () => json({ set: squatSetDone(1, 8, 16) }),
  },
  {
    name: 'turnConversation',
    args: [{ reason: 'session-done', sessionId: wednesdayGym.id }],
    method: 'POST',
    path: '/training/conversation',
    body: { reason: 'session-done', sessionId: wednesdayGym.id },
    success: () => json({ conversationId: KNEE_ID, weekNumber: 3 }),
    expected: { conversationId: KNEE_ID, weekNumber: 3 },
    nonConforming: () => json({ conversationId: KNEE_ID }),
  },
  {
    name: 'logRun',
    args: [fridayIntervals.id, { durationSeconds: 2_780, distanceMeters: 7_400 }],
    method: 'POST',
    path: `/training/sessions/${fridayIntervals.id}/run`,
    body: { durationSeconds: 2_780, distanceMeters: 7_400 },
    success: () => json(ranFriday),
    expected: ranFriday,
    nonConforming: () => json({ session: ranFriday }),
  },
  {
    name: 'giveFeedback',
    args: [
      wednesdayGym.id,
      { difficulty: 7, form: 'normal', note: null, pains: [{ painId: KNEE_ID, value: 2 }] },
    ],
    method: 'POST',
    path: `/training/sessions/${wednesdayGym.id}/feedback`,
    body: { difficulty: 7, form: 'normal', note: null, pains: [{ painId: KNEE_ID, value: 2 }] },
    success: () => json(feltWednesday),
    expected: feltWednesday,
    nonConforming: () => json({ session: feltWednesday }),
  },
  {
    name: 'answerNextMorning',
    args: [{ painId: KNEE_ID, sessionId: wednesdayGym.id, value: 'same', at: MORNING_AT }],
    method: 'POST',
    path: '/training/next-morning',
    body: { painId: KNEE_ID, sessionId: wednesdayGym.id, value: 'same', at: MORNING_AT },
    success: () => json(morningAnswer),
    expected: morningAnswer,
    nonConforming: () => json({ log: morningAnswer }),
  },
  {
    name: 'reschedule',
    args: [wednesdayGym.id, { action: 'move', day: '2027-01-01', time: '18:30' }],
    method: 'POST',
    path: `/training/sessions/${wednesdayGym.id}/reschedule`,
    body: { action: 'move', day: '2027-01-01', time: '18:30' },
    success: () => json({ ...wednesdayGym, day: '2027-01-01', originalDay: '2026-12-30' }),
    expected: { ...wednesdayGym, day: '2027-01-01', originalDay: '2026-12-30' },
    nonConforming: () => json({ ok: true }),
  },
];

describe.each(routes)('$name', (route) => {
  const call = (client: TrainingClient) =>
    (client[route.name] as (...args: unknown[]) => Promise<unknown>)(...route.args);

  it(`envoie ${route.method} ${route.path} avec le code d’accès`, async () => {
    const { client, calls } = setup(() => route.success());

    await expect(call(client)).resolves.toEqual(route.expected);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + route.path);
    expect(calls[0]?.init.method).toBe(route.method);
    expect(calls[0]?.init.redirect).toBe('error');
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    if (route.body === undefined) {
      expect(calls[0]?.init.body).toBeUndefined();
    } else {
      expect(JSON.parse(calls[0]?.init.body as string)).toEqual(route.body);
    }
  });

  it('refuse une réponse non conforme', async () => {
    const { client } = setup(route.nonConforming);
    await expectFailure(call(client), { kind: 'invalid-response' });
  });

  it('rend l’échec du serveur avec son message français', async () => {
    const { client } = setup(() =>
      envelope(409, 'conflict', 'Tu suis déjà 30 douleurs : ferme-en une d’abord.'),
    );
    await expectFailure(call(client), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Tu suis déjà 30 douleurs : ferme-en une d’abord.',
    });
  });

  it('rend le serveur injoignable', async () => {
    const { client } = setup(() => {
      throw new Error('coupé');
    });
    await expectFailure(call(client), { kind: 'offline' });
  });
});

describe('les lectures particulières', () => {
  it('rend le programme vide tel quel : l’état vide de la page', async () => {
    const { client } = setup(() => json(noProgram));
    await expect(client.getProgram()).resolves.toEqual(noProgram);
  });

  it('rend un profil absent comme null', async () => {
    const { client } = setup(() => json({ profile: null }));
    await expect(client.getProfile()).resolves.toBeNull();
  });

  it('encode les identifiants dans le chemin', async () => {
    const { client, calls } = setup(() => json(kneeHistory));
    await client.getPainHistory('a/b').catch(() => undefined);
    expect(calls[0]?.url).toBe(`${BASE}/training/pains/a%2Fb/history`);
  });
});
