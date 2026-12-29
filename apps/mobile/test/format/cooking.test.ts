import { MAX_REMINDER_TEXT_LENGTH, createTimerRequestSchema, type Timer } from '@murphy/shared';

import {
  COOKING_NOT_UNDERSTOOD,
  FIRST_STEP,
  LAST_STEP,
  NO_TIMER,
  askMurphyLabel,
  askMurphyMessage,
  cookingReply,
  cookingServings,
  cookingTimerLabel,
  cookingTimerName,
  cookingTimers,
  howMuchAnswer,
  ingredientPhrase,
  spokenStep,
  stepUses,
  timerLaunched,
} from '../../src/format/cooking';
import { recipe } from '../recipesFixtures';

const CURRY = recipe(1);

describe('cookingServings', () => {
  it.each([
    ['2', 2],
    ['1', 1],
    ['50', 50],
  ])('lit les parts choisies sur la recette : %s', (param, servings) => {
    expect(cookingServings(param, 4)).toBe(servings);
  });

  it.each([[undefined], [''], ['0'], ['51'], ['2.5'], ['deux'], [['2', '3']]])(
    'garde les parts de la recette pour un paramètre absent ou illisible : %p',
    (param) => {
      expect(cookingServings(param, 4)).toBe(4);
    },
  );
});

describe('ingredientPhrase', () => {
  it.each([
    [
      { quantity: 300, unit: 'g', name: 'blancs de poulet', detail: null },
      '300 g de blancs de poulet',
    ],
    [{ quantity: 1, unit: 'c. à s.', name: 'huile', detail: null }, '1 c. à s. d’huile'],
    [{ quantity: 2, unit: null, name: 'oignons', detail: null }, '2 oignons'],
    [{ quantity: null, unit: null, name: 'sel, poivre', detail: 'selon ton goût' }, 'sel, poivre'],
    [{ quantity: 0.5, unit: null, name: 'citron', detail: null }, '½ citron'],
    [{ quantity: 200, unit: 'g', name: 'haricots verts', detail: null }, '200 g de haricots verts'],
    [{ quantity: 1, unit: 'pot', name: 'yaourt', detail: null }, '1 pot de yaourt'],
  ])('écrit un ingrédient comme « Pour cette étape » : %j', (ingredient, written) => {
    expect(ingredientPhrase(ingredient, ingredient.quantity)).toBe(written);
  });

  it.each([
    [20, 'cl', 'lait de coco', '20 centilitres de lait de coco'],
    [1, 'cl', 'lait de coco', 'un centilitre de lait de coco'],
    [1.5, 'l', 'lait', '1,5 litre de lait'],
    [250, 'g', 'farine', '250 grammes de farine'],
    [1, 'c. à s.', 'curry', 'une cuillère à soupe de curry'],
    [2, 'c. à c.', 'sel', '2 cuillères à café de sel'],
    [0.5, 'c. à s.', 'miel', 'une demi-cuillère à soupe de miel'],
    [0.5, 'l', 'eau', 'un demi-litre d’eau'],
    [0.25, 'l', 'eau', 'un quart de litre d’eau'],
    [0.75, 'tasse', 'riz', 'trois quarts de tasse de riz'],
    [3, 'gousse', 'ail', '3 gousses d’ail'],
    [2, 'morceau', 'sucre', '2 morceaux de sucre'],
    [2, 'noix', 'beurre', '2 noix de beurre'],
    [3, null, 'œufs', '3 œufs'],
    [0.5, null, 'citron', 'un demi citron'],
    [2, 'cups', 'farine', '2 cups de farine'],
    [0.5, 'cups', 'farine', 'un demi cups de farine'],
  ])('dit %p %p de %p à voix haute', (quantity, unit, name, spoken) => {
    expect(
      ingredientPhrase({ quantity, unit, name, detail: null }, quantity, { spoken: true }),
    ).toBe(spoken);
  });
});

describe('stepUses', () => {
  it('montre les ingrédients que l’étape nomme, aux quantités des parts choisies', () => {
    const step = 'Verser le lait de coco sur les blancs de poulet.';

    expect(stepUses(step, CURRY, 2)).toEqual([
      '300 g de blancs de poulet',
      '20 cl de lait de coco',
    ]);
    expect(stepUses(step, CURRY, 4)).toEqual([
      '600 g de blancs de poulet',
      '40 cl de lait de coco',
    ]);
  });

  it('ne montre rien pour une étape qui ne nomme aucun ingrédient', () => {
    expect(stepUses('Servir chaud.', CURRY, 4)).toEqual([]);
  });
});

describe('howMuchAnswer', () => {
  it('répond depuis les ingrédients, aux parts choisies', () => {
    expect(howMuchAnswer('lait de coco', CURRY, 2)).toBe('20 centilitres de lait de coco.');
    expect(howMuchAnswer('lait de coco', CURRY, 4)).toBe('40 centilitres de lait de coco.');
  });

  it('trouve un ingrédient nommé en partie, au singulier comme au pluriel', () => {
    expect(howMuchAnswer('poulet', CURRY, 4)).toBe('600 grammes de blancs de poulet.');
    expect(howMuchAnswer('oignon', CURRY, 4)).toBe('2 oignons.');
    expect(howMuchAnswer('curry', CURRY, 2)).toBe('Une cuillère à soupe de curry en poudre.');
  });

  it('préfère l’ingrédient nommé exactement, sinon dit tous ceux qui répondent', () => {
    const two = recipe(2, {
      ingredients: [
        { quantity: 100, unit: 'g', name: 'sucre', detail: null },
        { quantity: 0.5, unit: 'c. à s.', name: 'sucre vanillé', detail: null },
        { quantity: 25, unit: 'cl', name: 'lait entier', detail: null },
        { quantity: 1, unit: 'l', name: 'lait de coco', detail: null },
      ],
    });

    expect(howMuchAnswer('sucre', two, 4)).toBe('100 grammes de sucre.');
    expect(howMuchAnswer('sucre vanille', two, 4)).toBe(
      'Une demi-cuillère à soupe de sucre vanillé.',
    );
    expect(howMuchAnswer('lait', two, 4)).toBe(
      '25 centilitres de lait entier et un litre de lait de coco.',
    );
  });

  it('dit qu’un ingrédient n’a pas de quantité, avec son détail', () => {
    expect(howMuchAnswer('sel', CURRY, 4)).toBe('Sel, poivre : selon ton goût.');
    const plain = recipe(3, {
      ingredients: [{ quantity: null, unit: null, name: 'persil', detail: null }],
    });
    expect(howMuchAnswer('persil', plain, 4)).toBe('Persil : pas de quantité dans la recette.');
  });

  it('dit qu’il ne trouve pas un ingrédient absent', () => {
    expect(howMuchAnswer('creme', CURRY, 4)).toBe('Je ne trouve pas creme dans la recette.');
  });
});

describe('spokenStep', () => {
  it('lit le numéro de l’étape, puis son texte', () => {
    expect(spokenStep(1, 3, 'Faire revenir l’oignon 5 min.')).toBe(
      'Étape 2 sur 3. Faire revenir l’oignon 5 min.',
    );
  });
});

describe('cookingTimerLabel', () => {
  it('nomme le minuteur par le titre et le début de l’étape', () => {
    expect(
      cookingTimerLabel('Curry de poulet', 'Faire revenir l’oignon 5 min dans un peu d’huile.'),
    ).toBe('Curry de poulet · Faire revenir l’oignon 5…');
    expect(cookingTimerLabel('Curry', 'Laisser mijoter 20 min.')).toBe(
      'Curry · Laisser mijoter 20 min.',
    );
  });

  it('reste un libellé que le serveur accepte, même pour un très long titre', () => {
    const title = '😋'.repeat(80);
    const label = cookingTimerLabel(title, 'Laisser mijoter 20 min.');

    expect(label.length).toBeLessThanOrEqual(MAX_REMINDER_TEXT_LENGTH);
    expect(label.endsWith(' · Laisser mijoter 20 min.')).toBe(true);
    expect(createTimerRequestSchema.safeParse({ label, durationMs: 1000 }).success).toBe(true);
  });

  it('garde le minuteur rattaché à une recette au titre de 120 caractères', () => {
    const title = 'Gratin '.repeat(20).slice(0, 120);
    const step =
      'Enfourner et laisser gratiner doucement pendant 35 min, en surveillant la couleur du dessus.';
    const label = cookingTimerLabel(title, step);
    const now = Date.parse('2026-12-29T19:00:00.000Z');
    const timer: Timer = {
      id: '10000000-0000-4000-8000-000000000000',
      label,
      endsAt: '2026-12-29T19:35:00.000Z',
      status: 'running',
    };

    expect(label.length).toBeLessThanOrEqual(MAX_REMINDER_TEXT_LENGTH);
    expect(label).toContain(' · Enfourner et laisser gratiner…');
    expect(createTimerRequestSchema.safeParse({ label, durationMs: 1000 }).success).toBe(true);
    expect(cookingTimers([timer], title, now)).toEqual([timer]);
    expect(cookingTimerName(label, title)).toBe('Enfourner et laisser gratiner…');
  });

  it('montre le minuteur sans le titre, déjà en haut de l’écran', () => {
    expect(cookingTimerName('Curry · Laisser mijoter 20 min.', 'Curry')).toBe(
      'Laisser mijoter 20 min.',
    );
    expect(cookingTimerName('Pâtes', 'Curry')).toBe('Pâtes');
    expect(cookingTimerName(null, 'Curry')).toBe('Minuteur');
  });
});

describe('cookingTimers', () => {
  const timer = (id: string, label: string | null, endsAt: string, status: Timer['status']) => ({
    id: `${id}0000000-0000-4000-8000-000000000000`,
    label,
    endsAt,
    status,
  });

  it('garde les minuteurs en marche de cette recette, le prochain à sonner en premier', () => {
    const now = Date.parse('2026-12-29T19:00:00.000Z');
    const timers: Timer[] = [
      timer('1', 'Curry · Mijoter', '2026-12-29T19:20:00.000Z', 'running'),
      timer('2', 'Curry · Dorer', '2026-12-29T19:05:00.000Z', 'running'),
      timer('3', 'Pâtes', '2026-12-29T19:06:00.000Z', 'running'),
      timer('4', 'Curry · Fini', '2026-12-29T18:59:00.000Z', 'running'),
      timer('5', 'Curry · Arrêté', '2026-12-29T19:30:00.000Z', 'cancelled'),
      timer('6', null, '2026-12-29T19:30:00.000Z', 'running'),
    ];

    expect(cookingTimers(timers, 'Curry', now).map((one) => one.label)).toEqual([
      'Curry · Dorer',
      'Curry · Mijoter',
    ]);
  });
});

describe('askMurphy', () => {
  it('écrit la question et la recette, comme le design', () => {
    expect(askMurphyMessage('Curry', 'par quoi remplacer la crème ?')).toBe(
      'À propos de la recette « Curry » : par quoi remplacer la crème ?',
    );
    expect(askMurphyLabel('par quoi remplacer la crème ?')).toBe(
      'Demander à Murphy : « par quoi remplacer la crème ? »',
    );
  });
});

describe('cookingReply', () => {
  const at = (index: number) => ({ recipe: CURRY, servings: 2, index });

  it.each([
    ['suivant', 0, { kind: 'go', index: 1 }],
    ['Étape suivante.', 1, { kind: 'go', index: 2 }],
    ['précédent', 2, { kind: 'go', index: 1 }],
    ['stop', 1, { kind: 'stop' }],
  ])('« %s » à l’étape %i', (text, index, action) => {
    expect(cookingReply(text, at(index))).toEqual(action);
  });

  it('ne passe ni avant la première étape, ni après la dernière', () => {
    expect(cookingReply('précédent', at(0))).toEqual({ kind: 'say', text: FIRST_STEP });
    expect(cookingReply('suivant', at(2))).toEqual({ kind: 'say', text: LAST_STEP });
  });

  it('répète l’étape', () => {
    expect(cookingReply('répète', at(1))).toEqual({
      kind: 'say',
      text: spokenStep(1, 3, 'Faire revenir l’oignon 5 min dans un peu d’huile.'),
    });
  });

  it('lance le minuteur de l’étape, ou dit qu’elle n’en a pas', () => {
    expect(cookingReply('lance le minuteur', at(1))).toEqual({ kind: 'timer', seconds: 300 });
    expect(cookingReply('minuteur', at(0))).toEqual({ kind: 'say', text: NO_TIMER });
    expect(timerLaunched(300)).toBe('Minuteur de 5 min lancé.');
  });

  it('répond à « combien de … » aux parts choisies', () => {
    expect(cookingReply('Combien de lait de coco ?', at(0))).toEqual({
      kind: 'say',
      text: '20 centilitres de lait de coco.',
    });
  });

  it('dit un ingrédient introuvable comme il a été prononcé, sans le plier', () => {
    expect(cookingReply('Combien d’huile d’olive ?', at(0))).toEqual({
      kind: 'say',
      text: 'Je ne trouve pas huile d’olive dans la recette.',
    });
    expect(cookingReply('Il faut combien d’Œufs, Murphy ?', at(0))).toEqual({
      kind: 'say',
      text: 'Je ne trouve pas Œufs dans la recette.',
    });
    expect(cookingReply('combien de crème fraîche', at(0))).toEqual({
      kind: 'say',
      text: 'Je ne trouve pas crème fraîche dans la recette.',
    });
  });

  it('ne comprend pas une question libre : elle est pour Murphy', () => {
    expect(cookingReply('par quoi remplacer la crème ?', at(0))).toEqual({ kind: 'unknown' });
    expect(COOKING_NOT_UNDERSTOOD).toBe(
      'Je n’ai pas compris. Dis « suivant », « répète » ou « combien de… ».',
    );
  });
});
