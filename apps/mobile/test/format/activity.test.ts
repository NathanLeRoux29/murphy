import {
  ACCESSORIES,
  capitalize,
  currentStep,
  isQuietStep,
  pickAccessory,
  stepsAccessibilityLabel,
  stepsSummary,
  toolKindOf,
  workingStep,
  type ToolKind,
} from '../../src/format/activity';
import type { ActivityStep } from '../../src/state/messages';
import { listCard, reminderCard, timerCard } from '../fakeServer';
import { mailShowCard } from '../mailFixtures';
import { recipeSummary } from '../recipesFixtures';

function step(state: ActivityStep['state'], label = 'fait une chose', tool?: string): ActivityStep {
  return tool === undefined ? { label, state } : { label, state, tool };
}

describe('genre d’un outil', () => {
  it.each([
    ['web_search', 'search'],
    ['read_page', 'page'],
    // Murphy lit un document comme une page : il tient son livre (maquette des documents).
    ['documents', 'page'],
    ['weather', 'weather'],
    ['datetime', 'time'],
    ['un_outil_futur', 'other'],
    // Un outil d'un service branché (MCP) : son nom est préfixé par le service (#480).
    ['notes_de_test__notes_search', 'service'],
    [undefined, 'other'],
  ] as const)('%s est un outil « %s »', (tool, kind) => {
    expect(toolKindOf(step('running', 'x', tool))).toBe(kind);
  });
});

describe('outil discret', () => {
  it('la date et l’heure ne s’affichent pas dans la ligne d’état : trop rapides', () => {
    expect(isQuietStep(step('running', 'regarde l’heure', 'datetime'))).toBe(true);
  });

  it.each(['web_search', 'read_page', 'weather', undefined])('%s s’affiche', (tool) => {
    expect(isQuietStep(step('running', 'x', tool))).toBe(false);
  });
});

describe('étape en cours', () => {
  it('aucune sans étape, ni quand toutes sont finies', () => {
    expect(currentStep([])).toBeUndefined();
    expect(currentStep([step('done'), step('failed'), step('cancelled')])).toBeUndefined();
  });

  it('la plus ancienne en cours, avec son numéro parmi toutes les étapes', () => {
    const first = step('running', 'lit la page');
    const steps = [step('done'), first, step('running', 'regarde la météo')];

    expect(currentStep(steps)).toEqual({ step: first, number: 2 });
  });

  it('saute un outil discret, qui compte quand même dans le numéro', () => {
    const search = step('running', 'cherche', 'web_search');
    const steps = [step('running', 'regarde l’heure', 'datetime'), search];

    expect(currentStep(steps)).toEqual({ step: search, number: 2 });
    expect(currentStep([step('running', 'regarde l’heure', 'datetime')])).toBeUndefined();
  });

  it('ne compte pas une étape devenue une carte des listes, comme le total final (#277)', () => {
    const card = {
      ...step('done', 'a créé la liste « Courses »', 'lists'),
      list: listCard('created'),
    };
    const search = step('running', 'cherche', 'web_search');

    expect(currentStep([card, search])).toEqual({ step: search, number: 1 });
  });

  it('ne compte pas non plus les cartes d’un rappel et d’un minuteur (#283)', () => {
    const reminder = {
      ...step('done', 'a créé le rappel', 'reminders'),
      reminder: reminderCard(),
    };
    const timer = { ...step('done', 'a lancé un minuteur', 'timers'), timer: timerCard() };
    const search = step('running', 'cherche', 'web_search');

    expect(currentStep([reminder, timer, search])).toEqual({ step: search, number: 1 });
  });

  it('ne compte pas non plus la carte des mails (#441)', () => {
    const mail = { ...step('done', 'a montré les mails', 'gmail_show'), mail: mailShowCard() };
    const search = step('running', 'cherche', 'web_search');

    expect(currentStep([mail, search])).toEqual({ step: search, number: 1 });
  });

  it('ne compte pas les cartes du carnet, mais une recherche vide reste une bulle (#587)', () => {
    const found = {
      ...step('done', 'a cherché « curry » dans ton carnet', 'recipes'),
      recipe: { action: 'found' as const, recipes: [recipeSummary(1)] },
    };
    const none = {
      ...step('done', 'a cherché « tarte » dans ton carnet', 'recipes'),
      recipe: { action: 'found' as const, recipes: [] },
    };
    const search = step('running', 'cherche', 'web_search');

    expect(currentStep([found, none, search])).toEqual({ step: search, number: 2 });
  });

  it('ne compte pas les cartes de la semaine, mais des courses sans rien à acheter restent une bulle (#602)', () => {
    const changed = {
      ...step('done', 'a mis « Resto » mardi soir', 'meals'),
      meal: {
        action: 'changed' as const,
        date: '2027-01-05',
        meal: 'dinner' as const,
        before: null,
        after: { kind: 'text' as const, title: 'Resto' },
      },
    };
    const nothing = {
      ...step('done', 'a compté les courses', 'meals'),
      meal: {
        action: 'shopping' as const,
        start: '2027-01-04',
        from: '2027-01-04',
        meals: 0,
        needs: 0,
      },
    };
    const search = step('running', 'cherche', 'web_search');

    expect(currentStep([changed, nothing, search])).toEqual({ step: search, number: 2 });
  });
});

describe('étape de la mascotte', () => {
  it('aucune quand rien ne tourne', () => {
    expect(workingStep([])).toBeUndefined();
    expect(workingStep([step('done'), step('failed')])).toBeUndefined();
  });

  it('la plus ancienne en cours, outil discret compris : Murphy travaille aussi pour l’heure', () => {
    const time = step('running', 'regarde l’heure', 'datetime');

    expect(workingStep([step('done'), time, step('running', 'cherche', 'web_search')])).toEqual({
      step: time,
      kind: 'time',
      rank: 1,
    });
  });

  it('son rang compte les étapes du même genre seulement', () => {
    const second = step('running', 'cherche encore', 'web_search');
    const steps = [
      step('done', 'a cherché', 'web_search'),
      step('done', 'a regardé l’heure', 'datetime'),
      step('done', 'a lu', 'read_page'),
      second,
    ];

    expect(workingStep(steps)).toEqual({ step: second, kind: 'search', rank: 2 });
  });
});

describe('majuscule d’un libellé', () => {
  it.each([
    ['a cherché « crêpes » sur internet', 'A cherché « crêpes » sur internet'],
    ['écrit', 'Écrit'],
    ['n’a pas pu lire la page', 'N’a pas pu lire la page'],
    ['Déjà en capitale', 'Déjà en capitale'],
    ['« guillemets » d’abord', '« guillemets » d’abord'],
  ])('%s donne %s', (label, capitalized) => {
    expect(capitalize(label)).toBe(capitalized);
  });

  it('prend le caractère entier, même hors du plan de base', () => {
    expect(capitalize('\u{1d4b6}bc')).toBe('\u{1d4b6}bc');
  });
});

describe('résumé des étapes', () => {
  it.each([
    [[step('done')], '1 étape', '1 étape de Murphy'],
    [[step('done'), step('cancelled'), step('done')], '3 étapes', '3 étapes de Murphy'],
    [
      [step('done'), step('failed'), step('done')],
      '3 étapes · 1 échec',
      '3 étapes de Murphy, dont 1 en échec',
    ],
    [
      [step('failed'), step('failed')],
      '2 étapes · 2 échecs',
      '2 étapes de Murphy, dont 2 en échec',
    ],
  ])('%j : « %s », lu « %s »', (steps, summary, label) => {
    expect(stepsSummary(steps)).toBe(summary);
    expect(stepsAccessibilityLabel(steps)).toBe(label);
  });
});

describe('accessoire de la mascotte', () => {
  const KINDS: ToolKind[] = ['search', 'page', 'weather', 'time', 'other'];

  it('propose plusieurs accessoires pour chaque genre d’outil, tous différents', () => {
    for (const kind of KINDS) expect(ACCESSORIES[kind].length).toBeGreaterThanOrEqual(2);
    const all = KINDS.flatMap((kind) => ACCESSORIES[kind]);
    expect(new Set(all).size).toBe(all.length);
  });

  it.each(KINDS)('pour un outil « %s », le tirage choisit dans sa liste', (kind) => {
    const options = ACCESSORIES[kind];
    const drawn = [0, 0.25, 0.5, 0.75, 0.999].map((draw) => pickAccessory(kind, draw, 0));

    for (const accessory of drawn) expect(options).toContain(accessory);
    // Les tirages couvrent toute la liste, du premier au dernier.
    expect(new Set(drawn)).toEqual(new Set(options));
  });

  it('un outil d’un service tient toujours la clé des outils « autres » (#480)', () => {
    expect(ACCESSORIES.service).toEqual(['wrench']);
    for (const draw of [0, 0.5, 0.999]) {
      for (const rank of [1, 2, 3]) expect(pickAccessory('service', draw, rank)).toBe('wrench');
    }
  });

  it('un tirage de 0 donne le premier, un tirage proche de 1 le dernier', () => {
    expect(pickAccessory('search', 0, 0)).toBe(ACCESSORIES.search[0]);
    expect(pickAccessory('search', 0.999, 0)).toBe(ACCESSORIES.search.at(-1));
  });

  it('deux étapes du même genre à la suite n’ont pas le même accessoire', () => {
    for (const draw of [0, 0.3, 0.6, 0.9]) {
      expect(pickAccessory('page', draw, 1)).not.toBe(pickAccessory('page', draw, 2));
    }
  });

  it('un tirage hors de [0, 1[ reste dans la liste', () => {
    expect(ACCESSORIES.weather).toContain(pickAccessory('weather', 1, 0));
    expect(ACCESSORIES.weather).toContain(pickAccessory('weather', -0.5, 3));
    expect(ACCESSORIES.weather).toContain(pickAccessory('weather', Number.NaN, 0));
  });
});
