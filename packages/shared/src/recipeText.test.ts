import { describe, expect, it } from 'vitest';
import type { RecipeIngredient } from './recipes';
import {
  canonicalUnit,
  cookingCommand,
  parseIngredientLine,
  recipeSearchKey,
  stepDuration,
  stepIngredients,
} from './recipeText';

function ingredient(
  quantity: number | null,
  unit: string | null,
  name: string,
  detail: string | null = null,
): RecipeIngredient {
  return { quantity, unit, name, detail };
}

describe('parseIngredientLine', () => {
  it.each([
    // Units and their plurals.
    ['250 g de farine', ingredient(250, 'g', 'farine')],
    // Spoons written short.
    ["2 cs d'huile", ingredient(2, 'c. à s.', 'huile')],
    ['1 cc de sel', ingredient(1, 'c. à c.', 'sel')],
    ['1 c à s de miel', ingredient(1, 'c. à s.', 'miel')],
    ['250g de farine', ingredient(250, 'g', 'farine')],
    ['1 kg de pommes de terre', ingredient(1, 'kg', 'pommes de terre')],
    ['500 mg de safran', ingredient(500, 'mg', 'safran')],
    ['20 cl de lait de coco', ingredient(20, 'cl', 'lait de coco')],
    ['200 ml de crème', ingredient(200, 'ml', 'crème')],
    ['1 dl de vin blanc', ingredient(1, 'dl', 'vin blanc')],
    ['1 l de lait', ingredient(1, 'l', 'lait')],
    ['2 litres d’eau', ingredient(2, 'l', 'eau')],
    ['300 grammes de sucre', ingredient(300, 'g', 'sucre')],
    ['2 c. à s. d’huile d’olive', ingredient(2, 'c. à s.', 'huile d’olive')],
    ['1 c. à c. de sel', ingredient(1, 'c. à c.', 'sel')],
    ['2 càs de miel', ingredient(2, 'c. à s.', 'miel')],
    ['3 cuillères à soupe de sucre', ingredient(3, 'c. à s.', 'sucre')],
    ['1 cuillère à café de cannelle', ingredient(1, 'c. à c.', 'cannelle')],
    ['1 pincée de sel', ingredient(1, 'pincée', 'sel')],
    ['2 pincées de muscade', ingredient(2, 'pincée', 'muscade')],
    ["3 gousses d'ail", ingredient(3, 'gousse', 'ail')],
    ['4 tranches de jambon', ingredient(4, 'tranche', 'jambon')],
    ['1 sachet de levure', ingredient(1, 'sachet', 'levure')],
    ['1 pot de yaourt', ingredient(1, 'pot', 'yaourt')],
    ['2 boîtes de tomates', ingredient(2, 'boîte', 'tomates')],
    ['1 boite de thon', ingredient(1, 'boîte', 'thon')],
    ['1 verre de vin', ingredient(1, 'verre', 'vin')],
    ['2 tasses de riz', ingredient(2, 'tasse', 'riz')],
    ['1 botte de radis', ingredient(1, 'botte', 'radis')],
    ['3 brins de thym', ingredient(3, 'brin', 'thym')],
    ['2 feuilles de laurier', ingredient(2, 'feuille', 'laurier')],
    ['1 poignée de noisettes', ingredient(1, 'poignée', 'noisettes')],
    ['1 noix de beurre', ingredient(1, 'noix', 'beurre')],
    ["1 filet d'huile", ingredient(1, 'filet', 'huile')],
    ['2 morceaux de sucre', ingredient(2, 'morceau', 'sucre')],
    // No unit.
    ['3 œufs', ingredient(3, null, 'œufs')],
    ['2 oignons', ingredient(2, null, 'oignons')],
    ['3 noix', ingredient(3, null, 'noix')],
    ['2 g', ingredient(2, null, 'g')],
    // Numbers: decimals with a comma or a point, fractions, « un » and « une ».
    ['1,5 kg de bœuf', ingredient(1.5, 'kg', 'bœuf')],
    ['0.5 l de bouillon', ingredient(0.5, 'l', 'bouillon')],
    ['1/2 citron', ingredient(0.5, null, 'citron')],
    ['½ citron', ingredient(0.5, null, 'citron')],
    ['1 ½ c. à s. de sucre', ingredient(1.5, 'c. à s.', 'sucre')],
    // A multiplier: 2 × 250 g.
    ['2 x 250 g de farine', ingredient(500, 'g', 'farine')],
    ['3×100 g de beurre', ingredient(300, 'g', 'beurre')],
    ['2 X 1/2 citron', ingredient(1, null, 'citron')],
    ['2 x 60000 g de sel', ingredient(null, null, '2 x 60000 g de sel')],
    ['1 1/2 tasse de farine', ingredient(1.5, 'tasse', 'farine')],
    ['¾ tasse de lait', ingredient(0.75, 'tasse', 'lait')],
    ['un oignon', ingredient(1, null, 'oignon')],
    ['Une gousse d’ail', ingredient(1, 'gousse', 'ail')],
    // « de », « d' » and « des » removed before the name.
    ['200 g des noix de pécan', ingredient(200, 'g', 'noix de pécan')],
    ['100 g de Beurre doux', ingredient(100, 'g', 'Beurre doux')],
    // An interval keeps its first value, the rest goes to the detail.
    ['2 à 3 c. à s. de sucre', ingredient(2, 'c. à s.', 'sucre', '2 à 3')],
    ['2-3 tomates', ingredient(2, null, 'tomates', '2-3')],
    ['1 à 1,5 l de bouillon', ingredient(1, 'l', 'bouillon', '1 à 1,5')],
    // Lines it does not understand.
    ['sel, poivre', ingredient(null, null, 'sel, poivre')],
    ['Sel', ingredient(null, null, 'Sel')],
    ['un peu de sel', ingredient(null, null, 'un peu de sel')],
    ['0 g de sucre', ingredient(null, null, '0 g de sucre')],
    ['1/0 citron', ingredient(null, null, '1/0 citron')],
    ['2 à 1/0 tomates', ingredient(null, null, '2 à 1/0 tomates')],
    ['250', ingredient(null, null, '250')],
    ['İ 2 œufs', ingredient(null, null, 'İ 2 œufs')],
    ['des pommes', ingredient(null, null, 'des pommes')],
    ['', ingredient(null, null, '')],
    // The line is cleaned first.
    ['  250   g  de\nfarine ', ingredient(250, 'g', 'farine')],
  ])('%j', (line, expected) => {
    expect(parseIngredientLine(line)).toEqual(expected);
  });

  it('takes the unit for the name when nothing follows it', () => {
    expect(parseIngredientLine('2 c. à s. de')).toEqual(ingredient(2, null, 'c. à s. de'));
  });
});

describe('canonicalUnit', () => {
  it.each([
    ['g', 'g'],
    ['G', 'g'],
    ['grammes', 'g'],
    ['kilos', 'kg'],
    ['mg', 'mg'],
    ['cl', 'cl'],
    ['litre', 'l'],
    ['cs', 'c. à s.'],
    ['c. à s.', 'c. à s.'],
    ['c a s', 'c. à s.'],
    ['cuillères à soupe', 'c. à s.'],
    ['cc', 'c. à c.'],
    ['c à c', 'c. à c.'],
    ['pots', 'pot'],
  ])('%s → %s', (unit, canonical) => {
    expect(canonicalUnit(unit)).toBe(canonical);
  });

  it.each([['botte de'], ['cuillère'], ['truc'], ['']])('%s → null', (unit) => {
    expect(canonicalUnit(unit)).toBeNull();
  });
});

describe('stepDuration', () => {
  it.each([
    ['Cuire 20 min.', 1200],
    ['Laisser reposer 20 minutes', 1200],
    ['Cuire 1 h 30 à feu doux', 5400],
    ['Cuire 1h30', 5400],
    ['Cuire 1h', 3600],
    ['Cuire 1 heure 15 minutes', 4500],
    ['Fouetter 45 secondes', 45],
    ['Mixer 30 s', 30],
    ['Mariner 2 heures', 7200],
    ['Cuire 1,5 h', 5400],
    ['Cuire 1 h et demie', 5400],
    ['Cuire 10 mn', 600],
    // Fractions, as the ingredients read them.
    ['Cuire 1/2 heure', 1800],
    ['Cuire ½ h', 1800],
    ['Cuire 1 1/2 heure', 5400],
    ['Cuire 1 ½ h', 5400],
    ['Cuire 3/4 h', 2700],
    ['Cuire 1/0 h', null],
    // The first duration found.
    ['Cuire 10 min, puis laisser reposer 1 h', 600],
    // An interval keeps its first value.
    ['Cuire 15 à 20 minutes', 900],
    ['Cuire 15-20 min', 900],
    // No duration.
    ['Mélanger la farine et le sucre.', null],
    ['Ajouter 3 sachets de levure', null],
    ['Préchauffer le four à 180 °C', null],
    ['Ajouter 5 huîtres', null],
    ['Cuire 0 min', null],
    // Beyond a day, no timer could run it.
    ['Laisser mariner 48 heures', null],
    ['', null],
  ])('%j → %s', (text, expected) => {
    expect(stepDuration(text)).toBe(expected);
  });
});

describe('stepIngredients', () => {
  const ingredients = [
    ingredient(200, 'g', 'farine'),
    ingredient(3, null, 'œufs'),
    ingredient(20, 'cl', 'lait de coco'),
    ingredient(1, null, 'oignon'),
    ingredient(null, null, 'Sel'),
    ingredient(2, null, 'poireaux'),
    ingredient(1, 'c. à s.', 'huile d’olive'),
    ingredient(null, null, ''),
  ];

  it.each([
    ['Mélanger la farine et les oeufs.', ['farine', 'œufs']],
    ["Casser l'œuf dans un bol.", ['œufs']],
    ['Verser le LAIT DE COCO.', ['lait de coco']],
    ['Émincer les oignons.', ['oignon']],
    ['Saler.', []],
    ['Ajouter le sel.', ['Sel']],
    ['Laver le poireau.', ['poireaux']],
    ["Chauffer l'huile d'olive.", ['huile d’olive']],
    // Only whole words: « lait » alone is not « lait de coco », « farineux » not « farine ».
    ['Verser le lait.', []],
    ['Un plat farineux.', []],
    ['', []],
  ])('%j', (step, names) => {
    expect(stepIngredients(step, ingredients).map(({ name }) => name)).toEqual(names);
  });

  it('gives the ingredients in their own order, each once', () => {
    expect(
      stepIngredients('Les œufs, puis la farine, puis les œufs.', ingredients).map(
        ({ name }) => name,
      ),
    ).toEqual(['farine', 'œufs']);
  });
});

describe('cookingCommand', () => {
  it.each([
    ['suivant', 'next'],
    ['Suivant !', 'next'],
    ['Étape suivante, s’il te plaît.', 'next'],
    ['après', 'next'],
    ['Et après ?', 'next'],
    ['précédent', 'previous'],
    ['Étape précédente', 'previous'],
    ['retour', 'previous'],
    ['répète', 'repeat'],
    ['Répète s’il te plaît', 'repeat'],
    ['tu peux répéter ?', 'repeat'],
    ['encore', 'repeat'],
    ['Encore une fois, merci', 'repeat'],
    ['lance le minuteur', 'timer'],
    ['Minuteur.', 'timer'],
    ['stop', 'stop'],
    ['Arrête !', 'stop'],
    ['STOP stp', 'stop'],
  ])('%j → %s', (text, expected) => {
    expect(cookingCommand(text)).toBe(expected);
  });

  it.each([
    ['Combien de lait de coco ?', 'lait de coco'],
    ['combien de farine', 'farine'],
    ["Combien d'œufs ?", 'oeufs'],
    ['Il faut combien de sucre ?', 'sucre'],
    ['Combien de beurre il faut ?', 'beurre'],
    ['Combien faut-il de crème ?', 'creme'],
  ])('%j → howMuch %s', (text, name) => {
    expect(cookingCommand(text)).toEqual({ howMuch: name });
  });

  it.each([
    'Qu’est-ce que je fais après la cuisson ?',
    'Je peux remplacer le beurre ?',
    'Combien de temps ça cuit ?',
    'combien de',
    'merci',
    '',
    'suivant ou précédent',
  ])('%j → null', (text) => {
    expect(cookingCommand(text)).toBeNull();
  });
});

describe('recipeSearchKey', () => {
  it.each([
    ['Crème Brûlée', 'creme brulee'],
    ['  Œufs   mimosa\n', 'oeufs mimosa'],
    ['L’huile', "l'huile"],
    ['', ''],
  ])('%j → %j', (text, key) => {
    expect(recipeSearchKey(text)).toBe(key);
  });
});
