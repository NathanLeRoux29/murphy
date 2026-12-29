import { describe, expect, it } from 'vitest';
import { actionProposalSchema, actionResultSchema, actionSchema } from './actions';
import { activityEntrySchema } from './api';
import {
  MAX_RECIPES_FOUND,
  recipeActionCardSchema,
  recipeCopyTitle,
  recipeToolResultSchema,
} from './recipeCards';
import { MAX_RECIPE_TITLE_LENGTH } from './recipes';
import { streamEventSchema } from './streamEvents';

const ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const DATE = '2026-12-29T10:00:00.000Z';

const content = {
  title: 'Gratin dauphinois',
  servings: 6,
  prepMinutes: 20,
  cookMinutes: 60,
  category: 'main',
  ingredients: [{ quantity: 1.2, unit: 'kg', name: 'pommes de terre', detail: null }],
  steps: [{ text: 'Cuire 1 h.', durationSeconds: 3600 }],
};

const saveCard = {
  kind: 'save',
  recipe: {
    ...content,
    source: {
      kind: 'link',
      url: 'https://exemple-recettes.fr/gratin',
      site: 'exemple-recettes.fr',
    },
  },
  sitePhoto: true,
  warning: null,
  duplicate: null,
};

const summary = {
  id: ID,
  title: 'Gratin dauphinois',
  prepMinutes: 20,
  cookMinutes: 60,
  servings: 6,
  category: 'main',
  rating: 4,
  again: false,
  hasPhoto: true,
};

describe('recipeActionCardSchema', () => {
  it('reads the card of a recipe to keep, with its source, its photo, its warning and its duplicate', () => {
    expect(recipeActionCardSchema.parse(saveCard)).toEqual(saveCard);
    const duplicate = {
      ...saveCard,
      warning: 'photo',
      duplicate: {
        id: OTHER_ID,
        title: 'Gratin dauphinois',
        createdAt: DATE,
        reason: 'url',
        copyTitle: 'Gratin dauphinois (copie)',
      },
    };
    expect(recipeActionCardSchema.parse(duplicate)).toEqual(duplicate);
  });

  it('reads the card of a recipe to delete', () => {
    const card = { kind: 'delete', recipe: { ...summary, createdAt: DATE } };
    expect(recipeActionCardSchema.parse(card)).toEqual(card);
  });

  it('refuses a warning or a reason of duplicate it does not know', () => {
    expect(recipeActionCardSchema.safeParse({ ...saveCard, warning: 'video' }).success).toBe(false);
    expect(
      recipeActionCardSchema.safeParse({
        ...saveCard,
        duplicate: {
          id: OTHER_ID,
          title: 'Gratin',
          createdAt: DATE,
          reason: 'photo',
          copyTitle: 'Gratin (copie)',
        },
      }).success,
    ).toBe(false);
  });

  it('rides the card of an action, and reads a damaged one as none', () => {
    const proposal = {
      title: 'Garder dans le carnet ?',
      detail: 'Gratin dauphinois',
      recipe: saveCard,
    };
    expect(actionProposalSchema.parse(proposal).recipe).toEqual(saveCard);
    const action = {
      id: ID,
      tool: 'recipes_save',
      state: 'pending',
      proposal: { ...proposal, recipe: { kind: 'save' } },
      args: {},
    };
    const read = actionSchema.parse(action);
    expect(read.proposal.recipe).toBeUndefined();
    expect(read.proposal.detail).toBe('Gratin dauphinois');
  });
});

describe('actionResultSchema', () => {
  it('keeps the recipe a confirmed card kept, for « Gardée dans le carnet › »', () => {
    expect(actionResultSchema.parse({ label: 'Gardée dans le carnet', recipeId: ID })).toEqual({
      label: 'Gardée dans le carnet',
      recipeId: ID,
    });
    expect(actionResultSchema.safeParse({ label: 'Gardée', recipeId: 'nope' }).success).toBe(false);
  });
});

describe('recipeCopyTitle', () => {
  it('follows the title with « (copie) »', () => {
    expect(recipeCopyTitle('Gratin dauphinois')).toBe('Gratin dauphinois (copie)');
  });

  it('cuts a long title so that the copy keeps within the limit', () => {
    const copy = recipeCopyTitle('a'.repeat(MAX_RECIPE_TITLE_LENGTH));
    expect(Array.from(copy)).toHaveLength(MAX_RECIPE_TITLE_LENGTH);
    expect(copy.endsWith('a (copie)')).toBe(true);
  });

  it('numbers the copy when the notebook holds one already: the first title free', () => {
    expect(recipeCopyTitle('Tarte Tatin', ['Tarte Tatin', 'tarte tatin (Copie)'])).toBe(
      'Tarte Tatin (copie 2)',
    );
    expect(
      recipeCopyTitle('Tarte Tatin', ['Tarte Tatin (copie)', 'Tarte Tatin (copie 2)', 'Flan']),
    ).toBe('Tarte Tatin (copie 3)');
    const copy = recipeCopyTitle('a'.repeat(MAX_RECIPE_TITLE_LENGTH), [
      `${'a'.repeat(MAX_RECIPE_TITLE_LENGTH - 8)} (copie)`,
    ]);
    expect(Array.from(copy)).toHaveLength(MAX_RECIPE_TITLE_LENGTH);
    expect(copy.endsWith('a (copie 2)')).toBe(true);
  });
});

describe('recipeToolResultSchema', () => {
  it('reads the recipes a search found, 10 at most', () => {
    const found = { action: 'found', recipes: [summary] };
    expect(recipeToolResultSchema.parse(found)).toEqual(found);
    expect(MAX_RECIPES_FOUND).toBe(10);
    expect(
      recipeToolResultSchema.safeParse({
        action: 'found',
        recipes: Array.from({ length: MAX_RECIPES_FOUND + 1 }, () => summary),
      }).success,
    ).toBe(false);
  });

  it('reads a small change, with what stood before and after', () => {
    const updated = {
      action: 'updated',
      recipe: { id: ID, title: 'Curry de poulet' },
      change: {
        field: 'ingredient',
        position: 2,
        before: '20 cl lait de coco',
        after: '25 cl lait de coco',
      },
    };
    expect(recipeToolResultSchema.parse(updated)).toEqual(updated);
    const noted = {
      action: 'updated',
      recipe: { id: ID, title: 'Curry de poulet' },
      change: { field: 'note', position: null, before: null, after: 'Moins de curry.' },
    };
    expect(recipeToolResultSchema.parse(noted)).toEqual(noted);
  });

  it('rides a bubble and its event, read as none when it is damaged', () => {
    const found = { action: 'found', recipes: [summary] };
    expect(
      activityEntrySchema.parse({
        tool: 'recipes',
        label: 'a cherché',
        state: 'done',
        recipe: found,
      }).recipe,
    ).toEqual(found);
    expect(
      activityEntrySchema.parse({
        tool: 'recipes',
        label: 'a cherché',
        state: 'done',
        recipe: { action: 'found' },
      }).recipe,
    ).toBeUndefined();
    const event = streamEventSchema.parse({
      type: 'tool-result',
      toolCallId: ID,
      tool: 'recipes',
      label: 'a cherché',
      state: 'done',
      recipe: found,
    });
    expect(event.type === 'tool-result' && event.recipe).toEqual(found);
  });
});
