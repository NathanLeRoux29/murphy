import {
  clientInfoValueSchema,
  isVisibleText,
  toolNameSchema,
  withoutHiddenCharacters,
} from '@murphy/shared';
import type { JSONValue } from 'ai';
import { z } from 'zod';

import { findSecret } from '../memory/secrets.js';
import { localDateTime, serverTimeZone } from './date.js';
import type { IssueTracker } from './github.js';
import {
  bearsMarker,
  issueBody,
  issueLabels,
  neutralized,
  TO_DISCUSS_LABEL,
  withMarker,
} from './issueText.js';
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
  'Not proposed: the title or the text looks like it holds a password, a code, a card number or ' +
  'a key, and the repository is public. Tell the owner, and offer to propose it again without it.';
export const ISSUE_NOT_CREATED = 'GitHub unavailable: the issue may not be created.';
const NO_ACTION = 'Not created: no action to carry out.';

/** For the owner, who edited the card. */
export const REPORT_ISSUE_SECRET_FOR_OWNER =
  "Le titre ou le texte ressemble à un mot de passe, un code, un numéro de carte ou une clé : le dépôt est public, l'issue n'est pas enregistrée.";

/** The types of the repository's commits and issues: `fix(mobile): …`. */
const TITLE_FORMAT = /^(?:feat|fix|test|refactor|chore|docs|ci|perf)(?:\([a-z0-9,-]+\))?: \S/;

/** A blank string, as models often send for an argument they do not use, reads as absent. */
function absentIfBlank(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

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
 * Whether the memory's filter finds a secret in the text: as a whole, then line by line, for its
 * rules read a fact of one line (a password given at the end of a line, say).
 */
function holdsSecret(text: string): boolean {
  return [text, ...text.split('\n')].some((part) => findSecret(part) !== undefined);
}

/** The issue as it goes to GitHub, but for the marker of its action: what the card shows. */
function issueOf({ kind, title, body, scope, context }: ReportIssueArgs) {
  return {
    title: neutralized(title),
    body: issueBody({ kind, body, context }),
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
 * The context of the issue, from the reply: what the app said of itself, the tools of its
 * bubbles so far, and the day.
 */
function collectContext({ actions }: ToolContext, now: () => Date, timeZone: string): JSONValue {
  const { appVersion, platform } = actions.client;
  return {
    ...(appVersion === undefined ? {} : { appVersion }),
    ...(platform === undefined ? {} : { platform }),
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
      const issue = issueOf(args as ReportIssueArgs);
      if (holdsSecret(issue.title) || holdsSecret(issue.body)) {
        throw new ProposalRefusal(REPORT_ISSUE_SECRET, REPORT_ISSUE_SECRET_FOR_OWNER);
      }
      return { title: issue.title, detail: issue.body };
    },
    execute: async (args, { actionId, signal }): Promise<ToolResult> => {
      if (actionId === undefined) return { ok: false, error: NO_ACTION };
      const issue = issueOf(args);
      try {
        // An earlier attempt may have created it, its answer lost: that one, then.
        const recent = await tracker.recentIssues(TO_DISCUSS_LABEL, signal);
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
