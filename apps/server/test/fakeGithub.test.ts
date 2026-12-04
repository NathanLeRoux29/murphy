import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GITHUB_OUTAGE_WORD,
  FAKE_GITHUB_TOKEN,
  startFakeGithub,
  type FakeGithub,
} from './fakeGithub.js';

describe('the fake GitHub', () => {
  let github: FakeGithub;
  const headers = {
    authorization: `Bearer ${FAKE_GITHUB_TOKEN}`,
    'content-type': 'application/json',
  };

  beforeEach(async () => {
    github = await startFakeGithub();
  });
  afterEach(() => github.close());

  const create = (issue: object, auth = headers) =>
    fetch(`${github.url}/repos/proprietaire/depot/issues`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify(issue),
    });

  it('refuses a request without its token', async () => {
    const response = await create(
      { title: 'fix: x' },
      { ...headers, authorization: 'Bearer autre' },
    );
    expect(response.status).toBe(401);
    expect(github.issues).toEqual([]);
  });

  it('answers 404 for another repository', async () => {
    const response = await fetch(`${github.url}/repos/autre/depot/issues`, { headers });
    expect(response.status).toBe(404);
  });

  it('breaks down once on the creation of a title naming a breakdown, then creates it', async () => {
    const issue = { title: `fix: ${FAKE_GITHUB_OUTAGE_WORD} du bouton`, body: 'Texte.' };
    expect((await create(issue)).status).toBe(503);
    expect(github.issues).toEqual([]);
    expect((await create(issue)).status).toBe(201);
    expect(github.issues).toHaveLength(1);
  });

  it('lists the issues bearing every label asked, the newest first, per_page at most', async () => {
    await create({ title: 'fix: a', labels: ['bug', 'à discuter'] });
    await create({ title: 'fix: b', labels: ['bug'] });
    await create({ title: 'fix: c', labels: ['à discuter', 'bug'] });
    const list = async (query: string) =>
      (
        (await (
          await fetch(`${github.url}/repos/proprietaire/depot/issues?${query}`, { headers })
        ).json()) as {
          title: string;
        }[]
      ).map(({ title }) => title);

    expect(await list('labels=%C3%A0%20discuter,bug')).toEqual(['fix: c', 'fix: a']);
    expect(await list('per_page=1')).toEqual(['fix: c']);
  });

  it('carries a request out, then loses its answer, on a lost answer', async () => {
    github.failures.push('lost-answer', 'lost-answer');
    expect((await create({ title: 'fix: a' })).status).toBe(502);
    expect(github.issues).toHaveLength(1);
    const listing = await fetch(`${github.url}/repos/proprietaire/depot/issues`, { headers });
    expect(listing.status).toBe(502);
  });
});
