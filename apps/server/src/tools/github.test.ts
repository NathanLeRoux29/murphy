import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GITHUB_REPO,
  FAKE_GITHUB_TOKEN,
  startFakeGithub,
  type FakeGithub,
} from '../../test/fakeGithub.js';
import { closedPortUrl } from '../../test/fakeLlm.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import {
  createGithubClient,
  GITHUB_TIMEOUT_MS,
  GithubError,
  RECENT_ISSUES,
  type IssueTracker,
} from './github.js';

const ISSUE = { title: 'fix(mobile): le bouton', body: 'Texte.', labels: ['bug', 'à discuter'] };

describe('the GitHub client', () => {
  let github: FakeGithub;
  let client: IssueTracker;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    github = await startFakeGithub();
    client = createGithubClient({
      token: FAKE_GITHUB_TOKEN,
      repo: FAKE_GITHUB_REPO,
      apiUrl: github.url,
    });
  });
  afterEach(() => github.close());

  it('creates an issue in the repository, with the token', async () => {
    await expect(client.create(ISSUE, signal)).resolves.toEqual({
      number: 1,
      url: 'https://github.com/proprietaire/depot/issues/1',
    });
    expect(github.issues).toEqual([
      { number: 1, ...ISSUE, html_url: 'https://github.com/proprietaire/depot/issues/1' },
    ]);
    const [request] = github.requests;
    expect(request?.method).toBe('POST');
    expect(request?.path).toBe('/repos/proprietaire/depot/issues');
    expect(request?.headers).toMatchObject({
      authorization: `Bearer ${FAKE_GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
    });
    expect(request?.headers['user-agent']).toBeTypeOf('string');
  });

  it('lists the recent issues of the repository, whatever their labels, newest first, in an up-to-date way', async () => {
    await client.create(ISSUE, signal);
    await client.create({ ...ISSUE, labels: [], body: 'Sans étiquette.' }, signal);
    await client.create({ ...ISSUE, body: 'Autre.' }, signal);

    await expect(client.recentIssues(signal)).resolves.toEqual([
      { number: 3, url: 'https://github.com/proprietaire/depot/issues/3', body: 'Autre.' },
      {
        number: 2,
        url: 'https://github.com/proprietaire/depot/issues/2',
        body: 'Sans étiquette.',
      },
      { number: 1, url: 'https://github.com/proprietaire/depot/issues/1', body: 'Texte.' },
    ]);
    const request = github.requests.at(-1);
    expect(request?.method).toBe('GET');
    // The issues API itself, never the search API, which lags behind; no label filter, the
    // owner may have taken one off.
    expect(request?.path).toBe(
      `/repos/proprietaire/depot/issues?state=all&sort=created&direction=desc&per_page=${String(RECENT_ISSUES)}`,
    );
    expect(RECENT_ISSUES).toBe(50);
  });

  it('leaves out the pull requests and the entries it cannot read', async () => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify([
          {
            number: 4,
            html_url: 'https://github.com/proprietaire/depot/pull/4',
            body: 'x',
            pull_request: {},
          },
          { number: 3, html_url: 'http://github.com/proprietaire/depot/issues/3', body: 'x' },
          { number: 'deux', html_url: 'https://github.com/proprietaire/depot/issues/2' },
          { number: 7, html_url: 'https://exemple.test/proprietaire/depot/issues/7', body: 'x' },
          { number: 6, html_url: 'https://github.com.exemple.test/issues/6', body: 'x' },
          { number: 5, html_url: 'https://gist.github.com/proprietaire/5', body: 'x' },
          { number: 1, html_url: 'https://github.com/proprietaire/depot/issues/1', body: null },
        ]),
      );
    });
    try {
      const listing = createGithubClient({
        token: FAKE_GITHUB_TOKEN,
        repo: FAKE_GITHUB_REPO,
        apiUrl: server.url,
      });
      await expect(listing.recentIssues(signal)).resolves.toEqual([
        { number: 1, url: 'https://github.com/proprietaire/depot/issues/1', body: null },
      ]);
    } finally {
      await server.close();
    }
  });

  it.each([
    ['an error answer', 'error'],
    ['an answer that is no JSON', 'unreadable'],
  ] as const)('fails on %s, without the token', async (_, failure) => {
    github.failures.push(failure, failure);
    for (const attempt of [() => client.create(ISSUE, signal), () => client.recentIssues(signal)]) {
      const error: unknown = await attempt().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GithubError);
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(
        FAKE_GITHUB_TOKEN,
      );
    }
    expect(github.issues).toEqual([]);
  });

  it.each([
    ['http', 'http://github.com/proprietaire/depot/issues/1'],
    ['another host', 'https://exemple.test/proprietaire/depot/issues/1'],
  ])('fails when the address of a created issue is on %s', async (_, address) => {
    const server = await startLocalHttpServer((_req, res) => {
      res
        .writeHead(201, { 'content-type': 'application/json' })
        .end(JSON.stringify({ number: 1, html_url: address }));
    });
    try {
      const creating = createGithubClient({
        token: FAKE_GITHUB_TOKEN,
        repo: FAKE_GITHUB_REPO,
        apiUrl: server.url,
      });
      await expect(creating.create(ISSUE, signal)).rejects.toThrow(GithubError);
    } finally {
      await server.close();
    }
  });

  it('fails when its token is refused', async () => {
    const refused = createGithubClient({
      token: 'un-autre-jeton',
      repo: FAKE_GITHUB_REPO,
      apiUrl: github.url,
    });
    await expect(refused.create(ISSUE, signal)).rejects.toThrow(GithubError);
  });

  it('fails when GitHub cannot be reached, without the token', async () => {
    const unreachable = createGithubClient({
      token: FAKE_GITHUB_TOKEN,
      repo: FAKE_GITHUB_REPO,
      apiUrl: (await closedPortUrl()).replace(/\/v1$/, ''),
    });
    const error: unknown = await unreachable
      .create(ISSUE, signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as Error).message).not.toContain(FAKE_GITHUB_TOKEN);
    expect((error as Error).cause).toBeUndefined();
  });

  it('gives up once its delay is over', async () => {
    const timers = manualTimers();
    const slow = createGithubClient({
      token: FAKE_GITHUB_TOKEN,
      repo: FAKE_GITHUB_REPO,
      apiUrl: github.url,
      timers,
    });
    github.failures.push('hang');
    const attempt = slow.create(ISSUE, signal).catch((caught: unknown) => caught);
    await expect.poll(() => github.requests.length).toBe(1);
    timers.advance(GITHUB_TIMEOUT_MS);
    expect(await attempt).toBeInstanceOf(GithubError);
    expect(timers.pending()).toBe(0);
  });

  it('stops with the signal of the run', async () => {
    const controller = new AbortController();
    github.failures.push('hang');
    const attempt = client.create(ISSUE, controller.signal).catch((caught: unknown) => caught);
    await expect.poll(() => github.requests.length).toBe(1);
    const reason = new Error('arrêt');
    controller.abort(reason);
    expect(await attempt).toBe(reason);
  });
});
