import type { IncomingMessage, ServerResponse } from 'node:http';
import { startLocalHttpServer, type RecordedRequest } from './httpServer.js';

/** The token of the fake GitHub: a test value, never a real token. */
export const FAKE_GITHUB_TOKEN = 'jeton-de-test-github';

/** The repository of the fake GitHub: a made-up one. */
export const FAKE_GITHUB_REPO = 'proprietaire/depot';

/**
 * A title holding this word makes the creation of its issue break down once, as GitHub out for a
 * moment would: the first attempt of the action fails, nothing created, and the next one creates
 * it. The same word as the test write tool's (`TEST_OUTAGE_WORD`).
 */
export const FAKE_GITHUB_OUTAGE_WORD = 'panne';

/** An issue of the fake GitHub, as its API gives it, but for the labels: their names only. */
interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  labels: string[];
  html_url: string;
}

/**
 * How the next request goes wrong, whatever it is: an error answer, no answer at all, the request
 * carried out but its answer lost (an error answer once the issue is created, or the listing
 * made), or an answer that is no JSON.
 */
type FakeGithubFailure = 'error' | 'hang' | 'lost-answer' | 'unreadable';

export interface FakeGithub {
  /** The base of its API, without a final slash: what the client gets instead of GitHub's. */
  url: string;
  /** Its issues, the oldest first. */
  issues: FakeIssue[];
  /** Every request, in the order received. */
  requests: RecordedRequest[];
  /** The failures of the next requests, one per request, in order: `undefined` lets one through. */
  failures: (FakeGithubFailure | undefined)[];
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
      } catch {
        resolve(undefined);
      }
    });
  });
}

/** The issue as the API gives it. */
function shown(issue: FakeIssue): unknown {
  return { ...issue, state: 'open', labels: issue.labels.map((name) => ({ name })) };
}

/**
 * A GitHub that runs on a local port, for the tests and the end-to-end server: the CI never
 * reaches the real one. It knows the two routes Murphy uses, on `repo` only, and answers 401
 * without `token`:
 * - `GET /repos/{repo}/issues`: the issues bearing every label of `labels`, the newest first,
 *   `per_page` at most (`state`, `sort` and `direction` as Murphy sends them);
 * - `POST /repos/{repo}/issues`: creates the issue, numbered from 1.
 *
 * Plain code, without vitest: the e2e server runs outside.
 */
export async function startFakeGithub({
  token = FAKE_GITHUB_TOKEN,
  repo = FAKE_GITHUB_REPO,
}: { token?: string; repo?: string } = {}): Promise<FakeGithub> {
  const issues: FakeIssue[] = [];
  const failures: (FakeGithubFailure | undefined)[] = [];
  // The texts whose creation already broke down once (`FAKE_GITHUB_OUTAGE_WORD`).
  const brokenDown = new Set<string>();
  const path = `/repos/${repo}/issues`;

  async function create(req: IncomingMessage): Promise<FakeIssue | undefined> {
    const input = (await readBody(req)) as
      { title?: unknown; body?: unknown; labels?: unknown } | undefined;
    if (typeof input?.title !== 'string' || input.title === '') return undefined;
    const body = typeof input.body === 'string' ? input.body : null;
    const labels = Array.isArray(input.labels)
      ? input.labels.filter((label): label is string => typeof label === 'string')
      : [];
    const number = issues.length + 1;
    return {
      number,
      title: input.title,
      body,
      labels,
      html_url: `https://github.com/${repo}/issues/${String(number)}`,
    };
  }

  function list(url: URL): FakeIssue[] {
    const wanted = (url.searchParams.get('labels') ?? '').split(',').filter((name) => name !== '');
    const perPage = Number(url.searchParams.get('per_page') ?? '30');
    return issues
      .filter((issue) => wanted.every((name) => issue.labels.includes(name)))
      .reverse()
      .slice(0, perPage);
  }

  /** What the request does, and the answer it gets when nothing goes wrong. */
  async function carriedOut(req: IncomingMessage): Promise<[status: number, body: unknown]> {
    if (req.headers.authorization !== `Bearer ${token}`) {
      return [401, { message: 'Bad credentials' }];
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== path) return [404, { message: 'Not Found' }];
    if (req.method === 'GET') return [200, list(url).map(shown)];
    if (req.method !== 'POST') return [404, { message: 'Not Found' }];
    const issue = await create(req);
    if (issue === undefined) return [422, { message: 'Validation Failed' }];
    const key = issue.body ?? issue.title;
    if (issue.title.toLowerCase().includes(FAKE_GITHUB_OUTAGE_WORD) && !brokenDown.has(key)) {
      brokenDown.add(key);
      return [503, { message: 'Service Unavailable' }];
    }
    issues.push(issue);
    return [201, shown(issue)];
  }

  const server = await startLocalHttpServer((req, res) => {
    void (async () => {
      const failure = failures.shift();
      if (failure === 'hang') return;
      if (failure === 'error') {
        sendJson(res, 502, { message: 'Server Error' });
        return;
      }
      if (failure === 'unreadable') {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<html>');
        return;
      }
      const [status, body] = await carriedOut(req);
      if (failure === 'lost-answer') {
        sendJson(res, 502, { message: 'Server Error' });
        return;
      }
      sendJson(res, status, body);
    })();
  });
  return {
    url: server.url,
    issues,
    requests: server.requests,
    failures,
    close: () => server.close(),
  };
}
