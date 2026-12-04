/**
 * The text of an issue Murphy proposes, as the server builds it from the arguments: what the card
 * shows, and exactly what goes to GitHub (`report_issue`), but for the hidden marker of the
 * action, added when it is carried out.
 */

export type IssueKind = 'bug' | 'feature';
export type IssueScope = 'mobile' | 'server' | 'shared';

/**
 * The context of the issue, never from the model: the app's version and system as the app sent
 * them (absent when it did not), the tools whose bubbles Murphy's previous reply showed (the one
 * the owner most likely reports on), those of the reply under way, by name, and the day.
 */
interface IssueContext {
  appVersion?: string | undefined;
  platform?: string | undefined;
  previousTools: readonly string[];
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
const TO_DISCUSS_LABEL = 'à discuter';

/** The labels of the parts of the repository, as named there. */
const SCOPE_LABELS: Record<IssueScope, string> = {
  mobile: 'mobile',
  server: 'serveur',
  shared: 'shared',
};

/** The full-width at sign: visible, but no mention, whatever surrounds it (backslash, backticks). */
const FULL_WIDTH_AT = '\uFF20';

/**
 * The start of an HTML entity, numeric (`&#64;`, `&#x40;`, even without its semicolon) or named
 * (`&commat;`): GitHub would read some as `@`. Its `&` becomes `&amp;`, and the entity plain text.
 */
const ENTITY_START = /&(?=#\d|#x[0-9a-f]|[a-z][a-z0-9]*;)/giu;

/**
 * A keyword that closes an issue once in a pull request or a commit, then what it closes: `#12`
 * (`fixes #12`, `Closes: #3`), `proprietaire/depot#7`, `GH-8`, or the issue's address. Not after
 * a letter or a digit: `prefixes #12` is no keyword. The match ends with the sign that makes the
 * reference: the `#`, the dash of `GH-`, or the last slash of the address.
 */
const CLOSING_KEYWORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:[ \t]*:[ \t]*|[ \t]+)` +
    String.raw`(?:(?:[\w.-]+\/[\w.-]+)?#|GH-|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/)` +
    String.raw`(?=\d)`,
  'giu',
);

/** The full-width forms of the signs that make a reference: visible, but no reference. */
const FULL_WIDTH_SIGNS: Readonly<Record<string, string>> = {
  '#': '\uFF03',
  '/': '\uFF0F',
  '-': '\uFF0D',
};

/** A reference to an issue of a repository by its name, `autre/depot#12`: up to its `#`. */
const CROSS_REFERENCE = /(?<![\w./-])([\w.-]+\/[\w.-]+)#(?=\d)/gu;

/** The address of an issue or a pull request, scheme or not: up to the slash before its number. */
const ISSUE_ADDRESS =
  /(?<![\w.-])(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(?=\d)/giu;

/** The match with its last sign, the one that makes the reference, full width. */
function withFullWidthSign(match: string): string {
  const sign = match.slice(-1);
  return match.slice(0, -1) + (FULL_WIDTH_SIGNS[sign] ?? sign);
}

/**
 * The text without anything GitHub acts on: every `@` full width (no mention, an e-mail address
 * included), no HTML entity, the `#` (or the dash, or the slash) of a closing keyword's reference
 * full width, and so the `#` or the last slash of a reference to an issue of another repository
 * than `ownRepo` (`proprietaire/depot`, the case aside), which would show a « mentioned » event
 * there. Still readable, nothing invisible added, and the same text on the card.
 */
export function neutralized(text: string, ownRepo: string): string {
  const another = (repository: string): boolean =>
    repository.toLowerCase() !== ownRepo.toLowerCase();
  return text
    .replace(ENTITY_START, '&amp;')
    .replaceAll('@', FULL_WIDTH_AT)
    .replace(CLOSING_KEYWORD, withFullWidthSign)
    .replace(CROSS_REFERENCE, (match, repository: string) =>
      another(repository) ? withFullWidthSign(match) : match,
    )
    .replace(ISSUE_ADDRESS, (match, repository: string) =>
      another(repository) ? withFullWidthSign(match) : match,
    );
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

/** The sections of the owner's description: two for a bug, one for an idea. */
function descriptionSections(kind: IssueKind, body: string): string[] {
  if (kind === 'feature') return [section("L'idée", body.trim())];
  const { happens, expected } = bugParts(body);
  return [section('Ce qui se passe', happens), section('Ce qui était attendu', expected)];
}

function toolList(tools: readonly string[]): string {
  return tools.length === 0 ? 'aucun' : tools.map((tool) => `\`${tool}\``).join(', ');
}

function contextLines({ appVersion, platform, previousTools, tools, date }: IssueContext): string {
  return [
    appVersion === undefined
      ? "- Version de l'appli inconnue"
      : `- Version de l'appli : ${appVersion}`,
    platform === undefined ? '- Système inconnu' : `- Système : ${platform}`,
    `- Outils de la réponse précédente : ${toolList(previousTools)}`,
    ...(tools.length === 0 ? [] : [`- Outils de cette réponse : ${toolList(tools)}`]),
    `- Date : ${date}`,
  ].join('\n');
}

/**
 * The text of the issue: « Ce qui se passe » and « Ce qui était attendu » for a bug, « L'idée »
 * for an idea, then « Contexte » and `ISSUE_FOOTER`, all of it `neutralized` for `ownRepo`.
 */
export function issueBody({ kind, body, context }: IssueContent, ownRepo: string): string {
  return neutralized(
    [
      ...descriptionSections(kind, body),
      section('Contexte', contextLines(context)),
      ISSUE_FOOTER,
    ].join('\n\n'),
    ownRepo,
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
