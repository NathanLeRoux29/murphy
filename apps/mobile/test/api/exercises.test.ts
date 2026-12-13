import { ApiError, type ApiFailure } from '../../src/api/errors';
import {
  createExercisesClient,
  MAX_CACHED_DRAWINGS,
  type ExercisesClient,
} from '../../src/api/exercises';
import { drawing, EXERCISE_ID, squat, svgResponse } from '../exerciseFixtures';
import { manualTimers } from '../timers';

const TOKEN = 'code-secret-de-test-0123456789';
const BASE = 'http://h:3000';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

interface Call {
  url: string;
  headers: Headers;
}

function setup(respond: (call: Call) => Response): { client: ExercisesClient; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init = {}) => {
    const call = { url: input as string, headers: new Headers(init.headers) };
    calls.push(call);
    await Promise.resolve();
    return respond(call);
  };
  const client = createExercisesClient({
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
}

describe('createExercisesClient : la fiche', () => {
  it('lit une entrée du catalogue, avec le code d’accès', async () => {
    const { client, calls } = setup(() => json(squat()));
    await expect(client.getExercise(EXERCISE_ID)).resolves.toEqual(squat());
    expect(calls[0]?.url).toBe(`${BASE}/exercises/${EXERCISE_ID}`);
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('encode l’identifiant dans le chemin', async () => {
    const { client, calls } = setup(() => json(squat()));
    await client.getExercise('a/b?c').catch(() => undefined);
    expect(calls[0]?.url).toBe(`${BASE}/exercises/a%2Fb%3Fc`);
  });

  it('refuse une fiche qui ne suit pas le contrat', async () => {
    const { client } = setup(() => json({ ...squat(), steps: 'Descends.' }));
    await expectFailure(client.getExercise(EXERCISE_ID), { kind: 'invalid-response' });
  });

  it('rend le message du serveur pour un exercice disparu', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'not_found', message: 'Exercice introuvable.' } }, 404),
    );
    await expectFailure(client.getExercise(EXERCISE_ID), {
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Exercice introuvable.',
    });
  });
});

describe('createExercisesClient : les dessins', () => {
  it('lit le dessin du départ (0) ou de la fin (1) comme du texte SVG', async () => {
    const { client, calls } = setup((call) =>
      svgResponse(drawing(call.url.endsWith('/0') ? 100 : 150)),
    );
    await expect(client.getDrawing(EXERCISE_ID, 0)).resolves.toBe(drawing(100));
    await expect(client.getDrawing(EXERCISE_ID, 1)).resolves.toBe(drawing(150));
    expect(calls.map((call) => call.url)).toEqual([
      `${BASE}/exercises/${EXERCISE_ID}/images/0`,
      `${BASE}/exercises/${EXERCISE_ID}/images/1`,
    ]);
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]?.headers.has('if-none-match')).toBe(false);
  });

  it('redemande avec l’étiquette du dessin gardé, et le reprend sur un 304', async () => {
    let answer: Response = svgResponse(drawing(100), '"v1"');
    const { client, calls } = setup(() => answer);
    await client.getDrawing(EXERCISE_ID, 0);
    answer = new Response(null, { status: 304, headers: { etag: '"v1"' } });
    await expect(client.getDrawing(EXERCISE_ID, 0)).resolves.toBe(drawing(100));
    expect(calls[1]?.headers.get('if-none-match')).toBe('"v1"');
  });

  it('remplace le dessin gardé quand le serveur en sert un nouveau', async () => {
    let answer: Response = svgResponse(drawing(100), '"v1"');
    const { client, calls } = setup(() => answer);
    await client.getDrawing(EXERCISE_ID, 0);
    answer = svgResponse(drawing(120), '"v2"');
    await expect(client.getDrawing(EXERCISE_ID, 0)).resolves.toBe(drawing(120));
    answer = new Response(null, { status: 304 });
    await expect(client.getDrawing(EXERCISE_ID, 0)).resolves.toBe(drawing(120));
    expect(calls[2]?.headers.get('if-none-match')).toBe('"v2"');
  });

  it('ne garde rien d’un dessin servi sans étiquette', async () => {
    const { client, calls } = setup(() => svgResponse(drawing(100)));
    await client.getDrawing(EXERCISE_ID, 0);
    await client.getDrawing(EXERCISE_ID, 0);
    expect(calls[1]?.headers.has('if-none-match')).toBe(false);
  });

  it('refuse un 304 sans dessin gardé', async () => {
    const { client } = setup(() => new Response(null, { status: 304 }));
    await expectFailure(client.getDrawing(EXERCISE_ID, 0), { kind: 'invalid-response' });
  });

  it.each([
    ['servi comme autre chose qu’un SVG', new Response(drawing(100), { status: 200 })],
    ['qui n’est pas un SVG', svgResponse('<html><body>Bonjour</body></html>')],
    [
      'qui charge une image extérieure',
      svgResponse('<svg viewBox="0 0 1 1"><image href="http://ailleurs.example/x.png"/></svg>'),
    ],
    [
      'qui renvoie ailleurs',
      svgResponse('<svg viewBox="0 0 1 1"><use xlink:href="http://ailleurs.example/#a"/></svg>'),
    ],
    ['trop lourd', svgResponse(`<svg>${' '.repeat(256 * 1024)}</svg>`)],
  ])('refuse un dessin %s', async (_case, response) => {
    const { client } = setup(() => response);
    await expectFailure(client.getDrawing(EXERCISE_ID, 0), { kind: 'invalid-response' });
  });

  it('accepte un lien vers un élément du dessin lui-même', async () => {
    const internal = '<svg viewBox="0 0 1 1"><use href="#a"/></svg>';
    const { client } = setup(() => svgResponse(internal));
    await expect(client.getDrawing(EXERCISE_ID, 0)).resolves.toBe(internal);
  });

  it('rend l’échec du serveur pour un dessin absent', async () => {
    const { client } = setup(() =>
      json({ error: { code: 'not_found', message: 'Dessin introuvable.' } }, 404),
    );
    await expectFailure(client.getDrawing(EXERCISE_ID, 1), {
      kind: 'server',
      status: 404,
      code: 'not_found',
      message: 'Dessin introuvable.',
    });
  });

  it(`ne garde que les ${String(MAX_CACHED_DRAWINGS)} derniers dessins`, async () => {
    const { client, calls } = setup((call) => svgResponse(drawing(100), `"${call.url}"`));
    await client.getDrawing(EXERCISE_ID, 0);
    for (let n = 0; n < MAX_CACHED_DRAWINGS; n += 1) {
      await client.getDrawing(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, 1);
    }
    await client.getDrawing(EXERCISE_ID, 0);
    expect(calls.at(-1)?.headers.has('if-none-match')).toBe(false);
  });
});
