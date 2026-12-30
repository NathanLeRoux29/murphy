import type { Action, ActionArgs, ActionResult } from '@murphy/shared';
import { z } from 'zod';

import { calendarCard, calendarContent } from './calendarCard';
import { mailActionCard, mailContent } from './mailCard';
import { isServiceTool } from './mcp';
import { mcpActionCard, mcpContent } from './mcpCard';
import { mealPlanCard, mealPlanContent } from './mealCards';
import { recipeActionCard, recipeContent } from './recipeCards';
import { countedLength } from './textLength';
import { trainingCard, trainingContent } from './trainingCard';

/** The tool that proposes an issue on the repository (`report_issue` on the server). */
const REPORT_ISSUE = 'report_issue';

/** The tool that proposes to delete a whole list of the owner (`lists_delete` on the server). */
export const LISTS_DELETE = 'lists_delete';

/**
 * Whether the action deletes something of the owner, or cannot be taken back: a whole list, an
 * event of the agenda, mails put in the Gmail trash, a mail sent (#441), a call to a tool of a
 * service, whose effects nobody knows (#480), a recipe of the notebook (#587). Said aloud, it asks
 * for a plain « oui » (#415).
 */
export function deletesSomething(action: Action): boolean {
  const mail = mailActionCard(action);
  return (
    action.tool === LISTS_DELETE ||
    recipeActionCard(action)?.kind === 'delete' ||
    isServiceTool(action.tool) ||
    calendarCard(action)?.operation === 'delete' ||
    mail?.kind === 'send' ||
    (mail?.kind === 'organize' && mail.action === 'trash')
  );
}

/** The longest title of an issue, in code points once trimmed, as the server's tool allows. */
export const MAX_ISSUE_TITLE_LENGTH = 100;

/** How a label of the card looks: its name is always written, its color only adds to it. */
export type LabelTone = 'bug' | 'feature' | 'talk' | 'scope';

export interface CardLabel {
  text: string;
  tone: LabelTone;
}

/** The line a decided action folds into: « Issue #182 créée · titre », its check for the eye. */
export interface FoldedLine {
  /**
   * For the eye only: a check when done, a « banned » circle when cancelled, a red cross when it
   * failed (a card of a tool of a service, which folds then too).
   */
  mark: 'done' | 'cancelled' | 'failed';
  lead: string;
  /** What screen readers say of the line, a button. */
  label: string;
}

/**
 * What the card of an action shows, chosen by its tool: an issue has its own words, a write in
 * the Google Agenda its own (`calendarContent`), any other tool a generic card. The title and the
 * detail are always the server's (`proposal`).
 */
export interface ActionContent {
  heading: string;
  /**
   * What screen readers say of the heading, the name of the card: the heading, then the kind and
   * the title (Android ignores the name of a region).
   */
  headerLabel: string;
  labels: readonly CardLabel[];
  /** A reminder before deciding, or `null`. */
  notice: string | null;
  confirmLabel: string;
  /** The quiet button that drops the action, when not « Annuler »: « Non » for a recipe to keep. */
  cancelLabel?: string;
  runningText: string;
  failedText: string;
  /** What screen readers are told when the action reaches its failure. */
  failedAnnouncement: string;
  /** The link to the result, once done. */
  linkLabel: string;
  cancelledText: string;
  /** Once decided (`done`, `cancelled`), the line the card folds into; `null` otherwise. */
  line: FoldedLine | null;
  /**
   * What the line shows after its lead, when it is not the proposal's title: the event and its
   * short slot, for a card of the agenda.
   */
  lineTitle?: string;
  /**
   * What screen readers are told when the action reaches its state, `null` for none. Spoken, like
   * the label of the line: « # » is left out, it would be read aloud.
   */
  announcement: string | null;
  /** Whether « Modifier » shows: only for an issue the app can read the arguments of. */
  editable: boolean;
  /**
   * The title struck out on the folded line, whatever the state: an event the agenda no longer
   * holds, or one a deletion removed. `false` for a line that is only cancelled or done.
   */
  lineStruck?: boolean;
  /** A folded line of a failed action: grey, no green mark of success. */
  lineGrey?: boolean;
  /** What the card says once « Revoir » reread it, when not the agenda's own words. */
  reviewNote?: string;
  /**
   * A failure a retry would meet again (Gmail's refusal, a mail gone): no « Réessayer », only
   * « Annuler ».
   */
  final?: boolean;
  /** A deletion, or the like (the trash of Gmail): the discreet red of the card and its button. */
  danger?: boolean;
  /** Done, the card stays whole instead of folding (a draft saved in Gmail): its link below. */
  staysWhole?: boolean;
  /** What the detail of a decided card says of the result, when not the line's lead. */
  doneText?: string;
}

/** The words of a kind of action: how it is named in each state. */
interface Words {
  heading: string;
  /** What the card is about, before its title: the kind of an issue, or nothing. */
  about(args: ActionArgs): string;
  labels(args: ActionArgs): CardLabel[];
  notice: string | null;
  confirmLabel: string;
  runningText: string;
  failedText: string;
  failedAnnouncement: string;
  linkLabel: string;
  cancelledText: string;
  cancelledLead: string;
  doneLead(result: ActionResult | undefined): string;
}

/** The arguments of an issue the card reads, each on its own: one it cannot read is left out. */
const issueArgsSchema = z.object({
  kind: z.enum(['bug', 'feature']).optional().catch(undefined),
  scope: z.enum(['mobile', 'server', 'shared']).optional().catch(undefined),
});

/** The label of the part concerned, as the repository names it. */
const SCOPE_LABELS = { mobile: 'mobile', server: 'serveur', shared: 'shared' } as const;

const ISSUE: Words = {
  heading: 'Nouvelle issue sur le dépôt',
  about(args) {
    const { kind } = issueArgsSchema.parse(args);
    if (kind === undefined) return '';
    return `${kind === 'bug' ? 'bug' : 'idée'}, `;
  },
  labels(args) {
    const { kind, scope } = issueArgsSchema.parse(args);
    return [
      ...(kind === undefined ? [] : [{ text: kind, tone: kind } as const]),
      { text: 'à discuter', tone: 'talk' },
      ...(scope === undefined ? [] : [{ text: SCOPE_LABELS[scope], tone: 'scope' } as const]),
    ];
  },
  notice: 'Le dépôt est public : tout le monde pourra lire cette issue.',
  confirmLabel: 'Créer l’issue',
  runningText: 'Création sur GitHub…',
  failedText: 'GitHub n’a pas confirmé la création. Ta proposition est gardée.',
  failedAnnouncement: 'GitHub n’a pas confirmé la création, réessaie.',
  linkLabel: 'Voir sur GitHub',
  cancelledText: 'Tu as annulé cette issue.',
  cancelledLead: 'Issue annulée',
  doneLead: (result) => (result === undefined ? 'Issue créée' : `${result.label} créée`),
};

/**
 * The deletion of a whole list: its own words, a deletion being final (the detail of the card,
 * the server's, says it). Under the heading, the server's title names the list and what it holds,
 * « Idées cadeaux · 5 éléments », as the maquette does.
 */
const LISTS_DELETE_WORDS: Words = {
  heading: 'Supprimer la liste',
  about: () => '',
  labels: () => [],
  notice: null,
  confirmLabel: 'Supprimer',
  runningText: 'Suppression…',
  failedText: 'La liste n’a pas été supprimée. Ta proposition est gardée.',
  failedAnnouncement: 'La liste n’a pas été supprimée, réessaie.',
  linkLabel: '',
  cancelledText: 'Tu as gardé cette liste.',
  cancelledLead: 'Liste gardée',
  doneLead: (result) => result?.label ?? 'Liste supprimée',
};

const GENERIC: Words = {
  heading: 'Action proposée par Murphy',
  about: () => '',
  labels: () => [],
  notice: null,
  confirmLabel: 'Confirmer',
  runningText: 'En cours…',
  failedText: 'Le résultat n’est pas confirmé. Ta proposition est gardée.',
  failedAnnouncement: 'Le résultat n’est pas confirmé, réessaie.',
  linkLabel: 'Ouvrir',
  cancelledText: 'Tu as annulé cette action.',
  cancelledLead: 'Action annulée',
  doneLead: (result) => result?.label ?? 'Action faite',
};

/** Text read aloud: « # » before a number is left out (« Issue 182 », not « Issue dièse 182 »). */
function spoken(text: string): string {
  return text.replace(/#(?=\d)/gu, '');
}

function foldedLine(mark: FoldedLine['mark'], lead: string, title: string): FoldedLine {
  return { mark, lead, label: spoken(`${lead} : ${title}. Ouvrir le détail`) };
}

export function actionContent(action: Action): ActionContent {
  const card = calendarCard(action);
  if (card !== null) return calendarContent(action, card);
  const training = trainingCard(action);
  if (training !== null) return trainingContent(action, training);
  const mail = mailActionCard(action);
  if (mail !== null) return mailContent(action, mail);
  const mcp = mcpActionCard(action);
  if (mcp !== null) return mcpContent(action, mcp);
  const recipe = recipeActionCard(action);
  if (recipe !== null) return recipeContent(action, recipe);
  const meal = mealPlanCard(action);
  if (meal !== null) return mealPlanContent(action, meal);
  const issue = action.tool === REPORT_ISSUE;
  const words = action.tool === LISTS_DELETE ? LISTS_DELETE_WORDS : issue ? ISSUE : GENERIC;
  const { title } = action.proposal;
  const doneLead = words.doneLead(action.result);
  let line: FoldedLine | null = null;
  let announcement: string | null = null;
  if (action.state === 'done') {
    line = foldedLine('done', doneLead, title);
    announcement = spoken(doneLead);
  } else if (action.state === 'cancelled') {
    line = foldedLine('cancelled', words.cancelledLead, title);
    announcement = words.cancelledLead;
  } else if (action.state === 'failed') {
    announcement = words.failedAnnouncement;
  }
  return {
    heading: words.heading,
    headerLabel: `${words.heading} : ${words.about(action.args)}${title}`,
    labels: words.labels(action.args),
    notice: words.notice,
    confirmLabel: words.confirmLabel,
    runningText: words.runningText,
    failedText: words.failedText,
    failedAnnouncement: words.failedAnnouncement,
    linkLabel: words.linkLabel,
    cancelledText: words.cancelledText,
    line,
    announcement,
    editable: issueForm(action) !== null,
    // A tool of a service whose card this version cannot read: never run twice all the same.
    ...(isServiceTool(action.tool) && { final: true }),
  };
}

/** What the panel « Modifier » of an issue edits. */
export interface IssueForm {
  kind: 'bug' | 'feature';
  title: string;
  body: string;
}

const issueFormSchema = z.object({
  kind: z.enum(['bug', 'feature']),
  title: z.string(),
  body: z.string(),
});

/** The form of an issue, from its arguments; `null` for another tool, or arguments it cannot read. */
export function issueForm(action: Action): IssueForm | null {
  if (action.tool !== REPORT_ISSUE) return null;
  const parsed = issueFormSchema.safeParse(action.args);
  return parsed.success ? parsed.data : null;
}

/**
 * The arguments « Enregistrer » sends: the form, trimmed, over the arguments of the action (its
 * part kept); whether they change anything from the form read `before`, and whether the server
 * may take them. The server checks them again, secrets included.
 */
export function issueEdit(
  args: ActionArgs,
  before: IssueForm,
  form: IssueForm,
): { args: ActionArgs; changed: boolean; valid: boolean } {
  const title = form.title.trim();
  const body = form.body.trim();
  const changed =
    before.kind !== form.kind || before.title.trim() !== title || before.body.trim() !== body;
  const length = countedLength(title);
  const valid = length > 0 && length <= MAX_ISSUE_TITLE_LENGTH && body !== '';
  return { args: { ...args, kind: form.kind, title, body }, changed, valid };
}
