import { apiErrorSchema, type Action } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_GITHUB_REPO,
  FAKE_GITHUB_TOKEN,
  startFakeGithub,
  type FakeGithub,
} from '../../test/fakeGithub.js';
import { buildTestApp, migrationsFolder } from '../../test/helpers.js';
import { toolContext } from '../../test/toolContext.js';
import { createDb, type Db } from '../db/client.js';
import { createGithubClient } from './github.js';
import { actionMarker, ISSUE_FOOTER, issueBody } from './issueText.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import {
  createToolRegistry,
  toSdkTools,
  type ToolContext,
  type ToolDefinition,
} from './registry.js';
import {
  createReportIssueTool,
  ISSUE_NOT_CREATED,
  REPORT_ISSUE_SECRET,
  REPORT_ISSUE_SECRET_FOR_OWNER,
  REPORT_ISSUE_TOOL_NAME,
} from './reportIssue.js';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

const ACTION_ID = '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f';
/** Noon on the day of the tests, in every time zone close enough. */
const NOW = new Date('2026-12-04T12:00:00Z');

const BUG = {
  kind: 'bug',
  title: 'fix(mobile): la liste des sources ne défile pas',
  body: 'La liste reste hors de l’écran.\nAttendu : elle défile jusqu’à être visible.',
  scope: 'mobile',
};

const CONTEXT = {
  appVersion: '0.4.0',
  platform: 'android 15',
  previousTools: ['web_search'],
  tools: ['datetime'],
  date: '2026-12-04',
};

describe('report_issue', () => {
  let github: FakeGithub;
  let tool: ToolDefinition;
  let db: Db;
  let conversationId: string;
  let messageId: string;
  let proposed: Action[];

  beforeEach(async () => {
    github = await startFakeGithub();
    tool = createReportIssueTool({
      tracker: createGithubClient({
        token: FAKE_GITHUB_TOKEN,
        repo: FAKE_GITHUB_REPO,
        apiUrl: github.url,
      }),
      now: () => NOW,
      timeZone: 'Europe/Paris',
    });
    db = createDb(':memory:', { migrationsFolder });
    conversationId = db.conversations.create().id;
    messageId = db.messages.append({
      conversationId,
      role: 'assistant',
      content: '',
      status: 'interrupted',
    }).id;
    proposed = [];
  });
  afterEach(async () => {
    db.close();
    await github.close();
  });

  /**
   * The model calls the tool, in a reply whose app sent `client`, after a reply of Murphy whose
   * bubbles were `previousTools`, its own bubbles so far `tools`.
   */
  function call(
    input: unknown,
    {
      client = {},
      previousTools = [],
      tools = [],
    }: { client?: object; previousTools?: string[]; tools?: string[] } = {},
  ): Promise<unknown> {
    const sdk = toSdkTools(
      [tool],
      toolContext({
        db,
        conversationId,
        actions: {
          messageId,
          proposed: (action) => proposed.push(action),
          client,
          previousTools,
          toolsUsed: () => tools,
        },
      }),
    );
    return Promise.resolve(sdk[REPORT_ISSUE_TOOL_NAME]?.execute?.(input, NO_OPTIONS));
  }

  /** The action of the reply, once proposed. */
  function action(): Action | undefined {
    return db.actions.byMessage(conversationId).get(messageId)?.[0];
  }

  /** Carries the action out, as a confirmation does, on its saved arguments. */
  function run(args: unknown, overrides: Partial<ToolContext> = {}) {
    return tool.execute(
      tool.parameters.parse(args),
      toolContext({ actionId: ACTION_ID, ...overrides }),
    );
  }

  it('is a write tool without bubble, which the registry accepts', () => {
    expect(tool.name).toBe('report_issue');
    expect(tool.kind).toBe('write');
    expect(tool.labels).toEqual([]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give the context', async () => {
    const schema = (await asSchema(
      toSdkTools([tool], toolContext())[REPORT_ISSUE_TOOL_NAME]?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(['body', 'kind', 'scope', 'title']);
  });

  describe('its proposal', () => {
    it('saves the arguments with the context of the reply, and shows the issue as it will go', async () => {
      const result = await call(
        {
          ...BUG,
          context: { appVersion: '9.9.9', previousTools: [], tools: [], date: '2000-01-01' },
        },
        {
          client: { appVersion: '0.4.0', platform: 'android 15' },
          previousTools: ['web_search'],
          tools: ['datetime'],
        },
      );

      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      const saved = action();
      expect(saved?.args).toEqual({ ...BUG, context: CONTEXT });
      expect(saved?.proposal).toEqual({
        title: BUG.title,
        detail: issueBody({ kind: 'bug', body: BUG.body, context: CONTEXT }, FAKE_GITHUB_REPO),
      });
      expect(saved?.proposal.detail).toContain('## Ce qui était attendu');
      expect(saved?.proposal.detail.endsWith(ISSUE_FOOTER)).toBe(true);
      expect(proposed).toEqual([saved]);
    });

    it('says the version is unknown when the app gave none', async () => {
      await call(BUG);
      expect(action()?.args['context']).toEqual({
        previousTools: [],
        tools: [],
        date: '2026-12-04',
      });
      expect(action()?.proposal.detail).toContain("- Version de l'appli inconnue");
    });

    it('neutralizes the mentions and the closing keywords of the title and the text', async () => {
      await call({
        ...BUG,
        kind: 'feature',
        title: 'feat(server): demander à @octocat',
        body: 'Comme fixes #12.',
      });
      expect(action()?.proposal.title).toBe('feat(server): demander à \uFF20octocat');
      expect(action()?.proposal.detail).toContain('Comme fixes \uFF0312.');
    });

    it('neutralizes the references to another repository, never those to its own', async () => {
      await call({
        ...BUG,
        kind: 'feature',
        body: 'Comme autre/depot#3, pas comme proprietaire/depot#4.',
      });
      expect(action()?.proposal.detail).toContain(
        'Comme autre/depot\uFF033, pas comme proprietaire/depot#4.',
      );
    });

    it('reads a blank scope as none', async () => {
      await call({ ...BUG, scope: ' ' });
      expect(action()?.args).not.toHaveProperty('scope');
    });

    it('keeps the line breaks of the text, and nothing invisible', async () => {
      await call({ ...BUG, kind: 'feature', body: 'Un\r\nrappel\tle\u200B matin.' });
      expect(action()?.args['body']).toBe('Un\nrappel le matin.');
    });

    it.each([
      ['a title without type', { title: 'La liste des sources' }, 'title'],
      ['a title of an unknown type', { title: 'bug(mobile): la liste' }, 'title'],
      ['a title too long', { title: `fix: ${'a'.repeat(96)}` }, 'title'],
      ['a title on two lines', { title: 'fix: la liste\nne défile pas' }, 'title'],
      ['an unknown kind', { kind: 'question' }, 'kind'],
      ['an unknown scope', { scope: 'web' }, 'scope'],
      ['an empty text', { body: '  ' }, 'body'],
      ['a text too long', { body: 'a'.repeat(5001) }, 'body'],
    ])('refuses %s', async (_, change, path) => {
      expect(await call({ ...BUG, ...change })).toEqual({
        ok: false,
        error: `Invalid arguments: ${path}`,
      });
      expect(action()).toBeUndefined();
    });

    it('accepts a title of 100 characters, with or without a scope', async () => {
      expect(await call({ ...BUG, title: `fix: ${'a'.repeat(95)}` })).toMatchObject({ ok: true });
    });

    it.each([
      ['the text', { body: 'Le code de la porte : 4821, il faut le cacher.' }],
      ['the title', { title: 'fix(mobile): mon mot de passe hunter2 apparaît' }],
      // Read as written: neutralized, `&` would become `&amp;` and hide it.
      ['the text, an entity in it', { body: 'mdp: Ab&#12cd' }],
      ['the title, a mention in it', { title: 'fix(mobile): mdp: p@ssword' }],
    ])('proposes nothing when %s looks like a secret, and tells the model', async (_, change) => {
      expect(await call({ ...BUG, ...change })).toEqual({ ok: false, error: REPORT_ISSUE_SECRET });
      expect(action()).toBeUndefined();
      expect(proposed).toEqual([]);
    });

    it('tells the model to say what to take out, and to propose it again once at most', () => {
      expect(REPORT_ISSUE_SECRET).toMatch(/what to take out/);
      expect(REPORT_ISSUE_SECRET).toMatch(/once at most/);
    });

    it('proposes a bug that names a password or a code without giving it', async () => {
      const body =
        "Le code d'accès est refusé. Erreur code 500 depuis 3f2a9c1e8b7d6f5a4c3b2a1e0d9c8b7a6f5e4d3c.\n" +
        'Attendu : le mot de passe est masqué';
      expect(await call({ ...BUG, body })).toEqual({ ok: true, value: ACTION_PROPOSED });
    });
  });

  describe('an edit', () => {
    async function proposedApp() {
      const test = await buildTestApp({ extraTools: [tool] });
      const { id } = test.db.conversations.create();
      const reply = test.db.messages.append({
        conversationId: id,
        role: 'assistant',
        content: '',
        status: 'complete',
      });
      const args = { ...BUG, context: CONTEXT };
      const stored = test.db.actions.propose({
        messageId: reply.id,
        tool: REPORT_ISSUE_TOOL_NAME,
        args,
        proposal: {
          title: BUG.title,
          detail: issueBody({ kind: 'bug', body: BUG.body, context: CONTEXT }, FAKE_GITHUB_REPO),
        },
      });
      const edit = (change: object) =>
        test.app.inject({
          method: 'PATCH',
          url: `/actions/${stored.id}`,
          headers: test.authHeaders,
          payload: { args: { ...BUG, ...change } },
        });
      return { ...test, stored, args, edit };
    }

    it('rebuilds the issue, with the context of the proposal', async () => {
      const t = await proposedApp();
      const response = await t.edit({ kind: 'feature', body: 'Une autre idée.' });
      expect(response.statusCode).toBe(200);
      expect(response.json<Action>().proposal.detail).toBe(
        issueBody({ kind: 'feature', body: 'Une autre idée.', context: CONTEXT }, FAKE_GITHUB_REPO),
      );
    });

    it('refuses a secret with a French message, changing nothing', async () => {
      const t = await proposedApp();
      const response = await t.edit({ body: 'Mon mot de passe : Soleil!2024' });
      expect(response.statusCode).toBe(400);
      expect(apiErrorSchema.parse(response.json()).error).toEqual({
        code: 'invalid_request',
        message: REPORT_ISSUE_SECRET_FOR_OWNER,
      });
      expect(REPORT_ISSUE_SECRET_FOR_OWNER).toMatch(/dépôt est public/);
      expect(t.db.actions.get(t.stored.id)?.args).toEqual(t.args);
    });
  });

  describe('once confirmed', () => {
    const args = { ...BUG, context: CONTEXT };
    const text = issueBody({ kind: 'bug', body: BUG.body, context: CONTEXT }, FAKE_GITHUB_REPO);

    it('creates the issue as the card shows it, labelled, marked with the action', async () => {
      expect(await run(args)).toEqual({
        ok: true,
        value: { label: 'Issue #1', url: 'https://github.com/proprietaire/depot/issues/1' },
      });
      expect(github.issues).toEqual([
        {
          number: 1,
          title: BUG.title,
          body: `${text}\n\n${actionMarker(ACTION_ID)}`,
          labels: ['bug', 'à discuter', 'mobile'],
          html_url: 'https://github.com/proprietaire/depot/issues/1',
        },
      ]);
    });

    it('labels an idea without part', async () => {
      await run({ ...args, scope: undefined, kind: 'feature' });
      expect(github.issues[0]?.labels).toEqual(['feature', 'à discuter']);
    });

    it('creates nothing again when an earlier attempt did, its answer lost: that one is the result', async () => {
      // The listing answers, then the creation's answer is lost.
      github.failures.push(undefined, 'lost-answer');
      const first = await run(args);
      expect(first).toMatchObject({ ok: false, outage: true });

      expect(github.issues).toHaveLength(1);
      expect(await run(args)).toEqual({
        ok: true,
        value: { label: 'Issue #1', url: 'https://github.com/proprietaire/depot/issues/1' },
      });
      expect(github.issues).toHaveLength(1);
    });

    it('finds the earlier attempt even once its labels were taken off', async () => {
      github.failures.push(undefined, 'lost-answer');
      await run(args);
      const [created] = github.issues;
      if (created !== undefined) created.labels = [];

      expect(await run(args)).toMatchObject({ ok: true, value: { label: 'Issue #1' } });
      expect(github.issues).toHaveLength(1);
    });

    it('creates its own issue when another action marked one', async () => {
      await run(args, { actionId: '11111111-2222-4333-8444-555555555555' });
      expect(await run(args)).toMatchObject({ ok: true, value: { label: 'Issue #2' } });
      expect(github.issues).toHaveLength(2);
    });

    it.each([
      ['the listing', ['error']],
      ['the creation', [undefined, 'error']],
    ] as const)(
      'fails, as an outage, when GitHub breaks down on %s, without the token',
      async (_, failures) => {
        github.failures.push(...failures);
        const result = await run(args);
        expect(result).toEqual({ ok: false, error: ISSUE_NOT_CREATED, outage: true });
        expect(JSON.stringify(result)).not.toContain(FAKE_GITHUB_TOKEN);
      },
    );

    it('leaves the action failed through the route when GitHub breaks down, the token in no log line', async () => {
      const lines: string[] = [];
      const test = await buildTestApp({
        extraTools: [tool],
        logLevel: 'trace',
        loggerStream: { write: (line) => void lines.push(line) },
      });
      const { id } = test.db.conversations.create();
      const reply = test.db.messages.append({
        conversationId: id,
        role: 'assistant',
        content: '',
        status: 'complete',
      });
      const stored = test.db.actions.propose({
        messageId: reply.id,
        tool: REPORT_ISSUE_TOOL_NAME,
        args,
        proposal: { title: BUG.title, detail: text },
      });
      github.failures.push('error');
      const response = await test.app.inject({
        method: 'POST',
        url: `/actions/${stored.id}/decision`,
        headers: test.authHeaders,
        payload: { decision: 'confirm' },
      });

      expect(response.json()).toMatchObject({ state: 'failed' });
      expect(response.body).not.toContain(FAKE_GITHUB_TOKEN);
      expect(lines.join('')).toContain('action run ended');
      expect(lines.join('')).not.toContain(FAKE_GITHUB_TOKEN);
    });

    it('fails without its idempotency key, writing nothing', async () => {
      const result = await tool.execute(tool.parameters.parse(args), toolContext());
      expect(result).toMatchObject({ ok: false });
      expect(github.requests).toEqual([]);
    });
  });
});
