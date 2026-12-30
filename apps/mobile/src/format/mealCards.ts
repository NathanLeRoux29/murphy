import type {
  Action,
  ActionArgs,
  MealPlanCard,
  MealPlanContent,
  MealPlanLine,
  MealSlotShown,
} from '@murphy/shared';

import type { ActionContent, FoldedLine } from './actionCard';
import { dayWords, mealDayLabel, mealWords, shortDayWords } from './meals';
import { minutesLabel, recipeTotalMinutes, servingsLabel } from './recipes';

/*
 * What the cards of Murphy's writes in the week of meals say in the conversation (#602, mockup
 * of the week, section 4): the card « Remplir la semaine du … ? » (`meals_plan`), the bubble of a
 * slot changed directly, and the button « Faire les courses » under the reply of `meals
 * shopping`. The titles and texts may come from Murphy or from a page: plain text only.
 */

/** The card « Remplir la semaine » an action carries, `null` for any other action. */
export function mealPlanCard(action: Action): MealPlanCard | null {
  return action.proposal.meal ?? null;
}

/** The heading of the card, as the server titles it: « Remplir la semaine du 4 janv. ? ». */
export function mealPlanHeading(start: string): string {
  return `Remplir la semaine du ${shortDayWords(start)} ?`;
}

/** The slot of a line, short: « Lun. » and « soir ». */
export function mealPlanLineWhen(line: Pick<MealPlanLine, 'date' | 'meal'>): {
  day: string;
  meal: string;
} {
  return { day: mealDayLabel(line.date).weekday, meal: mealWords(line.meal) };
}

/** What a line puts in its slot, in a few words, as the grid of the week names a slot. */
export function mealPlanLineTitle(content: MealPlanContent): string {
  switch (content.kind) {
    case 'recipe':
      return content.title;
    case 'newRecipe':
      return content.recipe.title;
    case 'text':
      return content.text;
    case 'leftovers':
      return `Restes : ${content.title}`;
  }
}

/** A slot as a card or a bubble shows it: « Gratin dauphinois, 4 parts », « (rien) » when empty. */
export function mealShownText(shown: MealSlotShown | null): string {
  if (shown === null) return '(rien)';
  if (shown.kind === 'text') return shown.title;
  const title = shown.kind === 'leftovers' ? `Restes : ${shown.title}` : shown.title;
  return `${title}, ${servingsLabel(shown.servings)}`;
}

/** The title of what a slot holds, without its servings: « Restes : Curry de poulet ». */
function shownTitle(shown: MealSlotShown): string {
  return shown.kind === 'leftovers' ? `Restes : ${shown.title}` : shown.title;
}

/**
 * Under the title of a line: « nouvelle » for a recipe Murphy proposes, the time, the servings,
 * and what the slot holds now, which the line replaces — « nouvelle · 25 min · 2 parts »,
 * « remplace : Gratin dauphinois ».
 */
export function mealPlanLineMeta(line: MealPlanLine): string {
  const { content } = line;
  const minutes =
    content.kind === 'recipe'
      ? content.totalMinutes
      : content.kind === 'newRecipe'
        ? recipeTotalMinutes(content.recipe)
        : null;
  return [
    content.kind === 'newRecipe' ? 'nouvelle' : null,
    minutes === null ? null : minutesLabel(minutes),
    content.kind === 'text' ? null : servingsLabel(content.servings),
    line.replaces === null ? null : `remplace : ${shownTitle(line.replaces)}`,
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

/** A line, for screen readers: « Lundi 4 soir : Pâtes au pesto, 15 min · 2 parts ». */
export function mealPlanLineLabel(line: MealPlanLine): string {
  const meta = mealPlanLineMeta(line);
  const title = mealPlanLineTitle(line.content);
  return `${dayWords(line.date)} ${mealWords(line.meal)} : ${title}${meta === '' ? '' : `, ${meta}`}`;
}

/** How many lines stay checked: the slots « Remplir N cases » fills. */
export function mealPlanCheckedCount(card: MealPlanCard): number {
  return card.lines.filter((line) => line.checked).length;
}

/**
 * The arguments that check or uncheck `toggled` (`PATCH /actions/:id`): those the action holds,
 * `unchecked` naming the lines left out, in the order of the card — without it when none is.
 */
export function mealPlanArgs(
  action: Action,
  card: MealPlanCard,
  toggled: MealPlanLine,
): ActionArgs {
  const unchecked = card.lines
    .filter((line) =>
      line.date === toggled.date && line.meal === toggled.meal ? line.checked : !line.checked,
    )
    .map(({ date, meal }) => ({ date, meal }));
  const rest = Object.fromEntries(
    Object.entries(action.args).filter(([key]) => key !== 'unchecked'),
  ) as ActionArgs;
  return unchecked.length === 0 ? rest : { ...rest, unchecked };
}

/** « Remplir 1 case », « Remplir 7 cases ». */
function fillLabel(count: number): string {
  return count === 1 ? 'Remplir 1 case' : `Remplir ${String(count)} cases`;
}

/** Why the week was not filled, as the card says it; `final` when a retry would meet it again. */
function mealPlanFailure(failure: Action['failure']): {
  text: string;
  announcement: string;
  final: boolean;
} {
  const of = (text: string, final = false) => ({
    text,
    announcement: text.replace(/\.$/u, ''),
    final,
  });
  switch (failure) {
    case 'changed':
      return of('La semaine a changé depuis la proposition.');
    case 'gone':
      return of('Cette proposition n’est plus valable.', true);
    case 'refused':
      return of('Le serveur a refusé de remplir la semaine.', true);
    case 'outage':
    case 'disconnected':
    case undefined:
      return {
        text: 'La semaine n’a pas été remplie. Ta proposition est gardée.',
        announcement: 'La semaine n’a pas été remplie, réessaie.',
        final: false,
      };
  }
}

/**
 * The content of the card « Remplir la semaine », by its state. Done, it folds into the server's
 * result (« 3 cases remplies, 1 recette ajoutée au carnet »); refused, into « Pas remplie ». A
 * week changed since the card is not retried: « Revoir » builds it again. A proposal no longer
 * valid, or refused by the server, is final: no « Réessayer ».
 */
export function mealPlanContent(action: Action, card: MealPlanCard): ActionContent {
  const heading = mealPlanHeading(card.start);
  const lineTitle = `Semaine du ${shortDayWords(card.start)}`;
  const doneLead = action.result?.label ?? 'Semaine remplie';
  const cancelledLead = 'Pas remplie';
  const failure = mealPlanFailure(action.failure);
  const failedText = failure.text;
  const failedAnnouncement = failure.announcement;
  const day = shortDayWords(card.start);
  // « 4 janv. » finit déjà la phrase ; « 1er mars » demande son point.
  const sentence = day.endsWith('.') ? day : `${day}.`;
  const lineOf = (mark: FoldedLine['mark'], lead: string): FoldedLine => ({
    mark,
    lead,
    label: `${lead} : semaine du ${sentence} Ouvrir le détail`,
  });
  const line =
    action.state === 'done'
      ? lineOf('done', doneLead)
      : action.state === 'cancelled'
        ? lineOf('cancelled', cancelledLead)
        : null;
  return {
    heading,
    headerLabel: heading,
    labels: [],
    notice: null,
    confirmLabel: fillLabel(mealPlanCheckedCount(card)),
    cancelLabel: 'Non',
    runningText: 'Remplissage de la semaine…',
    failedText,
    failedAnnouncement,
    linkLabel: '',
    cancelledText: 'Tu as gardé la semaine telle quelle.',
    line,
    lineTitle,
    announcement:
      action.state === 'done'
        ? doneLead
        : action.state === 'cancelled'
          ? cancelledLead
          : action.state === 'failed'
            ? failedAnnouncement
            : null,
    editable: false,
    reviewNote: 'Refaite avec la semaine telle qu’elle est maintenant.',
    doneText: doneLead,
    ...(action.state === 'failed' && failure.final && { final: true }),
  };
}
