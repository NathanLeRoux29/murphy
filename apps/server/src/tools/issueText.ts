/**
 * The text of an issue Murphy proposes, as the server builds it from the arguments: what the card
 * shows, and exactly what goes to GitHub (`report_issue`), but for the hidden marker of the
 * action, added when it is carried out.
 */

export type IssueKind = 'bug' | 'feature';
export type IssueScope = 'mobile' | 'server' | 'shared';

/**
 * The context of the issue, never from the model: the app's version and system as the app sent
 * them (absent when it did not), the tools whose bubbles the reply showed, by name, and the day.
 */
interface IssueContext {
  appVersion?: string | undefined;
  platform?: string | undefined;
  tools: readonly string[];
  /** `2026-12-04`, in the server's time zone. */
  date: string;
}

export interface IssueContent {
  kind: IssueKind;
  /** The owner's description, reworded by Murphy: for a bug, what was expected after « Attendu : ». */
  body: string;
  context: IssueContext;
}

/** The last line of every issue. */
export const ISSUE_FOOTER = "Créée par Murphy depuis l'appli, à discuter avant toute réalisation.";

/** What a section says of what was expected when the description does not say it. */
const NOT_GIVEN = 'Non précisé.';

/** The label of every issue Murphy creates: no agent takes one up before the owner decides. */
export const TO_DISCUSS_LABEL = 'à discuter';

/** The labels of the parts of the repository, as named there. */
const SCOPE_LABELS: Record<IssueScope, string> = {
  mobile: 'mobile',
  server: 'serveur',
  shared: 'shared',
};

/**
 * A keyword that closes an issue once in a pull request or a commit (`fixes #12`, `Closes: #3`,
 * `resolve proprietaire/depot#7`, or the issue's address), or a mention of a person or a team
 * (`@nom`, `@org/equipe`), which notifies them. Not after a letter, a digit or a backtick: an
 * e-mail address is no mention, `prefixes #12` no keyword.
 */
const ACTIVE_TEXT = new RegExp(
  String.raw`(?<![\p{L}\p{N}_\x60])(?:` +
    String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:[ \t]*:[ \t]*|[ \t]+)` +
    String.raw`(?:(?:[\w.-]+\/[\w.-]+)?#\d+|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+)` +
    '|' +
    String.raw`@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\/[A-Za-z0-9][A-Za-z0-9_-]*)?` +
    ')',
  'giu',
);

/**
 * The text with its mentions and closing keywords between backticks: still readable, but GitHub
 * neither notifies anyone nor closes any issue from it. Nothing invisible is added.
 */
export function neutralized(text: string): string {
  return text.replace(ACTIVE_TEXT, (match) => `\`${match}\``);
}

/** « Attendu : » at the start of a line, or after the end of a sentence. */
const EXPECTED = /(?:^|(?<=[.!?…])[ \t]+)[ \t]*attendu[ \t]*:/imu;

/** The text with a capital first letter. */
function capitalized(text: string): string {
  return text.replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase('fr'));
}

/** What happens and what was expected, split at the first « Attendu : »; never made up. */
function bugParts(body: string): { happens: string; expected: string } {
  const match = EXPECTED.exec(body);
  if (match === null) return { happens: body.trim(), expected: NOT_GIVEN };
  const happens = body.slice(0, match.index).trim();
  const expected = capitalized(body.slice(match.index + match[0].length).trim());
  return { happens: happens || NOT_GIVEN, expected: expected || NOT_GIVEN };
}

function section(heading: string, text: string): string {
  return `## ${heading}\n\n${text}`;
}

function contextLines({ appVersion, platform, tools, date }: IssueContext): string {
  return [
    appVersion === undefined
      ? "- Version de l'appli inconnue"
      : `- Version de l'appli : ${appVersion}`,
    platform === undefined ? '- Système inconnu' : `- Système : ${platform}`,
    `- Outils utilisés dans la réponse : ${
      tools.length === 0 ? 'aucun' : tools.map((tool) => `\`${tool}\``).join(', ')
    }`,
    `- Date : ${date}`,
  ].join('\n');
}

/**
 * The text of the issue: « Ce qui se passe » and « Ce qui était attendu » for a bug, « L'idée »
 * for an idea, then « Contexte » and `ISSUE_FOOTER`, all of it `neutralized`.
 */
export function issueBody({ kind, body, context }: IssueContent): string {
  const description =
    kind === 'bug'
      ? (({ happens, expected }) => [
          section('Ce qui se passe', happens),
          section('Ce qui était attendu', expected),
        ])(bugParts(body))
      : [section("L'idée", body.trim())];
  return neutralized(
    [...description, section('Contexte', contextLines(context)), ISSUE_FOOTER].join('\n\n'),
  );
}

/** `bug` or `feature`, `à discuter`, then the part of the repository when Murphy named one. */
export function issueLabels(kind: IssueKind, scope: IssueScope | undefined): string[] {
  return [kind, TO_DISCUSS_LABEL, ...(scope === undefined ? [] : [SCOPE_LABELS[scope]])];
}

/** The hidden mark of an action in the text of its issue: GitHub does not show it. */
export function actionMarker(actionId: string): string {
  return `<!-- murphy-action: ${actionId} -->`;
}

/** The text of the issue as it is sent: the marker of the action closes it. */
export function withMarker(text: string, actionId: string): string {
  return `${text}\n\n${actionMarker(actionId)}`;
}

/**
 * Whether the text of an issue ends with the marker of the action: the text written by Murphy
 * ends with `ISSUE_FOOTER`, so a marker the model or a page wrote can never stand there.
 */
export function bearsMarker(text: unknown, actionId: string): boolean {
  return typeof text === 'string' && text.trimEnd().endsWith(actionMarker(actionId));
}
