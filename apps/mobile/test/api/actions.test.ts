import { ACTION_TIMEOUT_MS, createActionClient, type ActionClient } from '../../src/api/actions';
import { ApiError, type ApiFailure } from '../../src/api/errors';
import { ACTION_ID, createdIssue, envelope, issueAction, json } from '../fakeServer';
import { manualTimers, type ManualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response | Promise<Response>): {
  client: ActionClient;
  calls: Call[];
  timers: ManualTimers;
} {
  const calls: Call[] = [];
  const timers = manualTimers();
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, init };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createActionClient({
    getSettings: () => ({ serverUrl: BASE, accessToken: TOKEN }),
    fetch: fakeFetch,
    timers,
  });
  return { client, calls, timers };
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

const NEW_ARGS = { kind: 'feature', title: 'feat(server): rappel du matin', body: 'Chaque matin.' };

interface RouteCase {
  name: string;
  call: (client: ActionClient) => Promise<unknown>;
  method: string;
  path: string;
  body: unknown;
  answer: () => ReturnType<typeof issueAction>;
}

const routes: RouteCase[] = [
  {
    name: 'editAction',
    call: (client) => client.editAction(ACTION_ID, NEW_ARGS),
    method: 'PATCH',
    path: `/actions/${ACTION_ID}`,
    body: { args: NEW_ARGS },
    answer: () => issueAction({ args: NEW_ARGS }),
  },
  {
    name: 'decideAction (confirm)',
    call: (client) => client.decideAction(ACTION_ID, 'confirm'),
    method: 'POST',
    path: `/actions/${ACTION_ID}/decision`,
    body: { decision: 'confirm' },
    answer: createdIssue,
  },
  {
    name: 'decideAction (cancel)',
    call: (client) => client.decideAction(ACTION_ID, 'cancel'),
    method: 'POST',
    path: `/actions/${ACTION_ID}/decision`,
    body: { decision: 'cancel' },
    answer: () => issueAction({ state: 'cancelled' }),
  },
];

describe.each(routes)('$name', (route) => {
  it(`envoie ${route.method} ${route.path} avec le code d’accès, et rend l’action`, async () => {
    const { client, calls } = setup(() => json(route.answer()));

    await expect(route.call(client)).resolves.toEqual(route.answer());

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(BASE + route.path);
    expect(calls[0]?.init.method).toBe(route.method);
    expect(calls[0]?.init.redirect).toBe('error');
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual(route.body);
  });

  it('garde le message du serveur d’un refus (409, 404, 400)', async () => {
    const { client } = setup(() => envelope(409, 'conflict', 'Cette action est déjà faite.'));

    await expectFailure(route.call(client), {
      kind: 'server',
      status: 409,
      code: 'conflict',
      message: 'Cette action est déjà faite.',
    });
  });

  it('refuse une action qu’il ne sait pas lire, d’un état inconnu compris', async () => {
    const { client } = setup(() => json({ ...route.answer(), state: 'scheduled' }));

    await expectFailure(route.call(client), { kind: 'invalid-response' });
  });
});

describe('délai', () => {
  it('attend la création sur GitHub plus longtemps qu’une requête ordinaire', async () => {
    const { client, timers } = setup(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );

    const decision = client.decideAction(ACTION_ID, 'confirm');
    await Promise.resolve();
    timers.advance(ACTION_TIMEOUT_MS - 1);
    expect(timers.pending()).toBe(1);
    timers.advance(1);

    expect(ACTION_TIMEOUT_MS).toBeGreaterThan(15_000);
    await expectFailure(decision, { kind: 'offline' });
  });

  it('encode l’identifiant de l’action dans l’adresse', async () => {
    const { client, calls } = setup(() => json(createdIssue()));

    await expect(client.decideAction('a/b', 'confirm')).resolves.toEqual(createdIssue());

    expect(calls[0]?.url).toBe(`${BASE}/actions/a%2Fb/decision`);
  });
});
