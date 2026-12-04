import { array, number, object, string, unknown, url } from 'zod';

import { systemTimers, type Timers } from '../timers.js';
import { readAtMost } from '../web/boundedBody.js';

/** GitHub's API, unless a test gives its fake (`startFakeGithub`). */
const GITHUB_API_URL = 'https://api.github.com';

/** How long one request may take, answer read included. */
export const GITHUB_TIMEOUT_MS = 10_000;

/** The largest answer read: 50 issues of a few kilobytes each, the rest is margin. */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** How many of the latest issues of the repository are read back, to find an earlier attempt. */
export const RECENT_ISSUES = 50;

/** The version of the API the client speaks. */
const API_VERSION = '2022-11-28';

/** An issue to create. */
interface NewIssue {
  title: string;
  body: string;
  labels: readonly string[];
}

/** An issue of the repository: its number and its https address. */
interface CreatedIssue {
  number: number;
  url: string;
}

/** An issue read back, with its text. */
interface ListedIssue extends CreatedIssue {
  body: string | null;
}

/** The issues of the repository Murphy reports to: injected, so that tests never reach GitHub. */
export interface IssueTracker {
  /** The repository, `proprietaire/depot`: its own references stay links in an issue. */
  readonly repo: string;
  /** Creates the issue. Rejects with a `GithubError`, or the signal's reason once it aborts. */
  create(issue: NewIssue, signal: AbortSignal): Promise<CreatedIssue>;
  /**
   * The `RECENT_ISSUES` latest issues of the repository, open or closed, whatever their labels,
   * newest first, read from the issues themselves: up to date, unlike the search API. Rejects
   * like `create`.
   */
  recentIssues(signal: AbortSignal): Promise<ListedIssue[]>;
}

type GithubFailure = 'unavailable' | 'unreadable';

/** Fixed messages: neither the token, nor the repository, nor the answer ever end up in them. */
const FAILURE_MESSAGES: Readonly<Record<GithubFailure, string>> = {
  unavailable: 'GitHub unavailable.',
  unreadable: 'GitHub answer unreadable.',
};

/**
 * A failed request. `unavailable`: GitHub cannot be reached, takes too long, or answers an error
 * (the token refused included). `unreadable`: its answer is too large or not the JSON expected.
 */
export class GithubError extends Error {
  constructor(readonly reason: GithubFailure) {
    super(FAILURE_MESSAGES[reason]);
    this.name = 'GithubError';
  }
}

/** An issue as the API gives it: its address on GitHub itself, in https. */
const issueSchema = object({
  number: number().int().positive(),
  html_url: url({ protocol: /^https$/, hostname: /^github\.com$/ }),
  body: string().nullable().optional(),
  pull_request: unknown().optional(),
});

async function readJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new GithubError('unreadable');
  }
  const bytes = await readAtMost(response.body?.getReader(), MAX_RESPONSE_BYTES);
  if (bytes === null) throw new GithubError('unreadable');
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new GithubError('unreadable');
  }
}

/** The issue of an answer; never a pull request. */
function readIssue(raw: unknown): ListedIssue | undefined {
  const parsed = issueSchema.safeParse(raw);
  if (!parsed.success || parsed.data.pull_request !== undefined) return undefined;
  const { number: issueNumber, html_url: address, body } = parsed.data;
  return { number: issueNumber, url: address, body: body ?? null };
}

/**
 * The client of the issues of `repo` (`proprietaire/depot`), with a fine-grained `token` (from the
 * config). The token goes in the `authorization` header only: no error, no log line ever holds it.
 * A redirect is never followed.
 */
export function createGithubClient({
  token,
  repo,
  apiUrl = GITHUB_API_URL,
  timers = systemTimers,
}: {
  token: string;
  repo: string;
  apiUrl?: string;
  timers?: Timers;
}): IssueTracker {
  const issuesUrl = `${apiUrl}/repos/${repo}/issues`;

  /** One request, its answer as JSON: a 2xx answer, or a `GithubError`. */
  async function request(
    address: string,
    init: { method: 'GET' } | { method: 'POST'; body: string },
    signal: AbortSignal,
  ): Promise<unknown> {
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, GITHUB_TIMEOUT_MS);
    try {
      const response = await fetch(address, {
        ...init,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': API_VERSION,
          'user-agent': 'murphy-server',
          ...(init.method === 'POST' ? { 'content-type': 'application/json' } : {}),
        },
        redirect: 'error',
        signal: AbortSignal.any([signal, timeout.signal]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new GithubError('unavailable');
      }
      return await readJson(response);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof GithubError) throw error;
      // Network failure, refused redirect, timeout: never the original error, nor its cause.
      throw new GithubError('unavailable');
    } finally {
      timers.clearTimeout(timer);
    }
  }

  return {
    repo,
    async create(issue, signal) {
      const answer = await request(
        issuesUrl,
        { method: 'POST', body: JSON.stringify(issue) },
        signal,
      );
      const created = readIssue(answer);
      if (created === undefined) throw new GithubError('unreadable');
      return { number: created.number, url: created.url };
    },
    async recentIssues(signal) {
      const query = [
        'state=all',
        'sort=created',
        'direction=desc',
        `per_page=${String(RECENT_ISSUES)}`,
      ].join('&');
      const answer = array(unknown()).safeParse(
        await request(`${issuesUrl}?${query}`, { method: 'GET' }, signal),
      );
      if (!answer.success) throw new GithubError('unreadable');
      return answer.data.flatMap((raw) => readIssue(raw) ?? []);
    },
  };
}
