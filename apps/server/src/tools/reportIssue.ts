import {
  clientInfoValueSchema,
  isVisibleText,
  toolNameSchema,
  withoutHiddenCharacters,
} from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import { absentIfBlank } from './blankArgument.js';
import { localDateTime, serverTimeZone } from './date.js';
import type { IssueTracker } from './github.js';
import { findIssueSecret } from './issueSecrets.js';
import { bearsMarker, issueBody, issueLabels, neutralized, withMarker } from './issueText.js';
import { ProposalRefusal } from './proposeAction.js';
import type { ToolContext, ToolDefinition, ToolResult } from './registry.js';

/** The tool's name, as the model calls it: the system instructions follow whether it is offered. */
export const REPORT_ISSUE_TOOL_NAME = 'report_issue';

/** The longest title, in code points once trimmed. */
const MAX_ISSUE_TITLE_LENGTH = 100;

/**
 * The longest description, in code points once trimmed: its issue, every mention quoted and the
 * context added, stays within the card's detail (`MAX_ACTION_DETAIL_LENGTH`).
 */
const MAX_ISSUE_BODY_LENGTH = 5000;

// For the model, which tells the owner: fixed, without the text.
export const REPORT_ISSUE_SECRET =
  'Not proposed: the title or the text looks like it holds the value of a password, a code, a ' +
  'key or a token, a card number, an IBAN or a long random string, and the repository is public. ' +
  'Tell the owner what to take out (name the kind of value, never repeat it). Propose it again ' +
  'once at most, without that value; if it is refused again, stop and let the owner reword it.';
export const ISSUE_NOT_CREATED = 'GitHub unavailable: the issue may not be created.';
const NO_ACTION = 'Not created: no action to carry out.';

/** For the owner, who edited the card. */
export const REPORT_ISSUE_SECRET_FOR_OWNER =
  "Le titre ou le texte ressemble à un mot de passe, un code, un numéro de carte ou une clé : le dépôt est public, l'issue n'est pas enregistrée.";

/** The types of the repository's commits and issues: `fix(mobile): …`. */
const TITLE_FORMAT = /^(?:feat|fix|test|refactor|chore|docs|ci|perf)(?:\([a-z0-9,-]+\))?: \S/;

/** The text with plain line breaks, tabs as spaces, and nothing else invisible. */
function plainLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .split('\n')
    .map(withoutHiddenCharacters)
    .join('\n');
}

const codePoints = (text: string): number => Array.from(text).length;

/** What the server adds, from the reply: never from the model (`serverArgs`). */
const contextSchema = z.object({
  appVersion: clientInfoValueSchema.optional(),
  platform: clientInfoValueSchema.optional(),
  previousTools: z.array(toolNameSchema).max(50),
  tools: z.array(toolNameSchema).max(50),
  date: z.iso.date(),
});

const parameters = z.object({
  kind: z
    .enum(['bug', 'feature'])
    .describe('bug: something of Murphy is broken; feature: an idea.'),
  title: z
    .string()
    .trim()
    .refine(
      (title) =>
        codePoints(title) <= MAX_ISSUE_TITLE_LENGTH &&
        isVisibleText(title) &&
        TITLE_FORMAT.test(title),
    )
    .describe(
      `In French, in the repository's format, ${String(MAX_ISSUE_TITLE_LENGTH)} characters at most: ` +
        '"fix(mobile): …" for a bug, "feat(server): …" for an idea; the part in brackets is the ' +
        'scope, left out with it.',
    ),
  body: z
    .string()
    .overwrite(plainLines)
    .trim()
    .min(1)
    .refine((body) => codePoints(body) <= MAX_ISSUE_BODY_LENGTH)
    .describe(
      "In French, the owner's description reworded, nothing made up. For a bug, what happens, " +
        'then a line "Attendu : " and what was expected.',
    ),
  scope: z.preprocess(
    absentIfBlank,
    z
      .enum(['mobile', 'server', 'shared'])
      .optional()
      .describe('The part of Murphy concerned, when you can tell: the app, the server, or both.'),
  ),
  context: contextSchema,
});

type ReportIssueArgs = z.output<typeof parameters>;

/**
 * The issue as it goes to `repo` on GitHub, but for the marker of its action: what the card shows.
 */
function issueOf({ kind, title, body, scope, context }: ReportIssueArgs, repo: string) {
  return {
    title: neutralized(title, repo),
    body: issueBody({ kind, body, context }, repo),
    labels: issueLabels(kind, scope),
  };
}

export interface ReportIssueOptions {
  /** The issues of the repository: GitHub in production, its fake in the tests. */
  tracker: IssueTracker;
  /** The clock of the context's date; the system's by default. */
  now?: () => Date;
  /** The time zone of the context's date; the server's by default. */
  timeZone?: string;
}

/**
 * The context of the issue, from the reply: what the app said of itself, the tools of the bubbles
 * of Murphy's previous reply and of this one so far, and the day.
 */
function collectContext({ actions }: ToolContext, now: () => Date, timeZone: string): JSONValue {
  const { appVersion, platform } = actions.client;
  return {
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(platform === undefined ? {} : { platform }),
    previousTools: [...actions.previousTools],
    tools: [...actions.toolsUsed()],
    date: localDateTime(now(), timeZone).day,
  };
}

/**
 * The tool that proposes an issue for Murphy's own repository: a bug or an idea the owner
 * reports. A `write` tool: the model's call only proposes it; confirmed, it creates it on GitHub,
 * once whatever the attempts (`actionId`, marked in its text).
 */
export function createReportIssueTool({
  tracker,
  now = () => new Date(),
  timeZone = serverTimeZone(),
}: ReportIssueOptions): ToolDefinition {
  const definition: ToolDefinition<typeof parameters> = {
    name: REPORT_ISSUE_TOOL_NAME,
    description:
      "Propose an issue for Murphy's own repository, when the owner reports a bug or an idea " +
      'about Murphy itself (the app, its answers, its tools). Nothing is created: the owner ' +
      'reads it on a card, may edit it, and creates it. The server adds the technical context.',
    parameters,
    kind: 'write',
    labels: [],
    serverArgs: { key: 'context', collect: (context) => collectContext(context, now, timeZone) },
    proposal: (args) => {
      const { title, body } = args as ReportIssueArgs;
      // Read as written, before `neutralized` turns `&` into `&amp;` or `@` into its full width.
      if ((findIssueSecret(title) ?? findIssueSecret(body)) !== undefined) {
        throw new ProposalRefusal(REPORT_ISSUE_SECRET, REPORT_ISSUE_SECRET_FOR_OWNER);
      }
      const issue = issueOf(args as ReportIssueArgs, tracker.repo);
      return { title: issue.title, detail: issue.body };
    },
    execute: async (args, { actionId, signal }): Promise<ToolResult> => {
      if (actionId === undefined) return { ok: false, error: NO_ACTION };
      const issue = issueOf(args, tracker.repo);
      try {
        // An earlier attempt may have created it, its answer lost: that one, then.
        const recent = await tracker.recentIssues(signal);
        const created =
          recent.find(({ body }) => bearsMarker(body, actionId)) ??
          (await tracker.create({ ...issue, body: withMarker(issue.body, actionId) }, signal));
        return { ok: true, value: { label: `Issue #${String(created.number)}`, url: created.url } };
      } catch (error) {
        if (signal.aborted) throw error;
        return { ok: false, error: ISSUE_NOT_CREATED, outage: true };
      }
    },
  };
  return definition;
}
