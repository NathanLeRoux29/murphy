import {
  DEFAULT_MEAL_SETTINGS,
  type MealSettings,
  type MealSlot,
  type MealWeek,
} from '@murphy/shared';
import { SchedulableTriggerInputTypes } from 'expo-notifications';

import {
  alignMeals,
  laterPrepareStarts,
  mealNotices,
  mealWeeksToRead,
  nextPrepareAt,
  snoozeMealsPrepare,
} from '../../src/reminders/meals';
import { recipeSlot, textSlot } from '../mealsFixtures';
import { recipe } from '../recipesFixtures';
import { fakeNotifications } from './fakes';

const CURRY = { ...recipe(1, { title: 'Curry de poulet' }), totalMinutes: 35 };
const GRATIN = recipe(2, { title: 'Gratin dauphinois' });

/** A recipe slot whose recipe gives no time. */
function withoutTime(slot: MealSlot): MealSlot {
  return slot.recipe === null ? slot : { ...slot, recipe: { ...slot.recipe, totalMinutes: null } };
}

/** An instant on the phone's clock (the tests' zone): the month counted from 1. */
function local(year: number, month: number, day: number, hour = 0, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

/** Tuesday 29 December 2026, 9:00: the week of the 28th, the next one the 4th of January. */
const NOW = local(2026, 12, 29, 9, 0);

function settings(change: {
  prepareWeek?: Partial<MealSettings['prepareWeek']>;
  beforeCooking?: Partial<MealSettings['beforeCooking']>;
}): MealSettings {
  return {
    ...DEFAULT_MEAL_SETTINGS,
    prepareWeek: { ...DEFAULT_MEAL_SETTINGS.prepareWeek, ...change.prepareWeek },
    beforeCooking: { ...DEFAULT_MEAL_SETTINGS.beforeCooking, ...change.beforeCooking },
  };
}

const PREPARE_ON = settings({ prepareWeek: { enabled: true } });
const COOKING_ON = settings({ beforeCooking: { enabled: true } });

function week(start: string, slots: MealWeek['slots'] = []): MealWeek {
  return { start, slots };
}

describe('nextPrepareAt', () => {
  it('au prochain jour choisi, à l’heure choisie (dimanche 10:00 par défaut)', () => {
    expect(nextPrepareAt(DEFAULT_MEAL_SETTINGS.prepareWeek, NOW)).toBe(local(2027, 1, 3, 10, 0));
  });

  it('aujourd’hui si l’heure n’est pas passée, la semaine d’après sinon', () => {
    const tuesday = { enabled: true, day: 2, time: '18:00' };
    expect(nextPrepareAt(tuesday, NOW)).toBe(local(2026, 12, 29, 18, 0));
    expect(nextPrepareAt({ ...tuesday, time: '08:00' }, NOW)).toBe(local(2027, 1, 5, 8, 0));
    // À la minute près : déjà passée, la semaine d'après.
    expect(nextPrepareAt({ ...tuesday, time: '09:00' }, NOW)).toBe(local(2027, 1, 5, 9, 0));
  });

  it('le lundi vaut 1', () => {
    expect(nextPrepareAt({ enabled: true, day: 1, time: '07:15' }, NOW)).toBe(
      local(2027, 1, 4, 7, 15),
    );
  });
});

describe('mealWeeksToRead', () => {
  it('tout coupé : aucune semaine à lire', () => {
    expect(mealWeeksToRead(DEFAULT_MEAL_SETTINGS, NOW)).toEqual([]);
  });

  it('« Avant de cuisiner » : la semaine en cours et la suivante', () => {
    expect(mealWeeksToRead(COOKING_ON, NOW)).toEqual(['2026-12-28', '2027-01-04']);
  });

  it('« Préparer la semaine » : la semaine qui suit celle de la notification', () => {
    expect(mealWeeksToRead(PREPARE_ON, NOW)).toEqual(['2027-01-04']);
    // Dimanche 3 janvier à 11:00 : la prochaine sonne le dimanche 10, pour la semaine du 11.
    expect(mealWeeksToRead(PREPARE_ON, local(2027, 1, 3, 11, 0))).toEqual(['2027-01-11']);
  });

  it('« Préparer la semaine » : aussi la semaine d’un « Plus tard » en attente, qui a pu passer', () => {
    // Dimanche 3 janvier à 11:00 : la notification du jour a sonné, « Plus tard » parle du 4.
    const after = local(2027, 1, 3, 11, 0);
    expect(mealWeeksToRead(PREPARE_ON, after, ['2027-01-04', '2027-01-11'])).toEqual([
      '2027-01-11',
      '2027-01-04',
    ]);
    // Réglage coupé : « Plus tard » part sans qu'il faille lire sa semaine.
    expect(mealWeeksToRead(COOKING_ON, after, ['2027-01-04'])).toEqual([
      '2026-12-28',
      '2027-01-04',
    ]);
    expect(mealWeeksToRead(DEFAULT_MEAL_SETTINGS, after, ['2027-01-04'])).toEqual([]);
  });

  it('les deux : chaque semaine une fois', () => {
    const both = settings({ prepareWeek: { enabled: true }, beforeCooking: { enabled: true } });
    expect(mealWeeksToRead(both, NOW)).toEqual(['2026-12-28', '2027-01-04']);
  });
});

describe('mealNotices', () => {
  it('« Je te prépare la semaine ? » : seulement si la semaine suivante est vide', () => {
    expect(mealNotices(PREPARE_ON, [week('2027-01-04')], NOW)).toEqual([
      {
        identifier: 'meals-prepare',
        title: 'Je te prépare la semaine ?',
        body: 'Rien n’est prévu du 4 au 10 janvier.',
        category: 'cuisine-semaine',
        at: local(2027, 1, 3, 10, 0),
        weekly: { weekday: 1, hour: 10, minute: 0 },
        data: {
          murphy: 'meals-prepare',
          start: '2027-01-04',
          at: local(2027, 1, 3, 10, 0),
          title: 'Je te prépare la semaine ?',
          body: 'Rien n’est prévu du 4 au 10 janvier.',
        },
      },
    ]);
    const filled = week('2027-01-05', [textSlot(1, '2027-01-08', 'lunch', 'Cantine')]);
    expect(mealNotices(PREPARE_ON, [{ ...filled, start: '2027-01-04' }], NOW)).toEqual([]);
  });

  it('sans la semaine concernée sous la main : rien', () => {
    expect(mealNotices(PREPARE_ON, [week('2026-12-28')], NOW)).toEqual([]);
  });

  it('« Ce soir : … » : chaque soir à venir des deux semaines qui porte une recette', () => {
    const weeks = [
      week('2026-12-28', [
        // Lundi soir, passé : rien.
        recipeSlot(1, '2026-12-28', 'dinner', CURRY),
        // Ce soir : à 18:30.
        recipeSlot(2, '2026-12-29', 'dinner', CURRY, 2, 2),
        // Un midi, un texte : rien.
        recipeSlot(3, '2026-12-30', 'lunch', GRATIN),
        textSlot(4, '2026-12-31', 'dinner', 'Réveillon'),
      ]),
      week('2027-01-04', [withoutTime(recipeSlot(5, '2027-01-05', 'dinner', GRATIN, 3))]),
    ];

    const notices = mealNotices(COOKING_ON, weeks, NOW);

    expect(
      notices.map(({ identifier, title, body, at }) => ({ identifier, title, body, at })),
    ).toEqual([
      {
        identifier: 'meals-tonight:2026-12-29',
        title: 'Ce soir : Curry de poulet',
        body: '35 min, 4 parts.',
        at: local(2026, 12, 29, 18, 30),
      },
      {
        identifier: 'meals-tonight:2027-01-05',
        title: 'Ce soir : Gratin dauphinois',
        body: '3 parts.',
        at: local(2027, 1, 5, 18, 30),
      },
    ]);
    expect(notices[0]?.category).toBe('cuisine-soir');
    expect(notices[0]?.data).toEqual({
      murphy: 'meals-tonight',
      date: '2026-12-29',
      recipeId: CURRY.id,
      servings: 4,
      at: local(2026, 12, 29, 18, 30),
      title: 'Ce soir : Curry de poulet',
      body: '35 min, 4 parts.',
    });
  });

  it('l’heure de ce soir passée : rien pour ce soir', () => {
    const weeks = [week('2026-12-28', [recipeSlot(2, '2026-12-29', 'dinner', CURRY)])];
    expect(mealNotices(COOKING_ON, weeks, local(2026, 12, 29, 19, 0))).toEqual([]);
  });

  it('un réglage coupé ne donne rien', () => {
    const weeks = [
      week('2026-12-28', [recipeSlot(2, '2026-12-29', 'dinner', CURRY)]),
      week('2027-01-04'),
    ];
    expect(mealNotices(DEFAULT_MEAL_SETTINGS, weeks, NOW)).toEqual([]);
  });
});

describe('alignMeals', () => {
  const thisWeek = week('2026-12-28', [recipeSlot(2, '2026-12-29', 'dinner', CURRY)]);
  const emptyNext = week('2027-01-04');
  const both = settings({ prepareWeek: { enabled: true }, beforeCooking: { enabled: true } });

  it('programme les notifications voulues, sur le canal des rappels, avec leurs boutons', async () => {
    const notifications = fakeNotifications();

    await alignMeals({ notifications }, { settings: both, weeks: [thisWeek, emptyNext], now: NOW });

    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'meals-tonight:2026-12-29',
        content: expect.objectContaining({
          title: 'Ce soir : Curry de poulet',
          categoryIdentifier: 'cuisine-soir',
        }) as unknown,
        trigger: {
          type: SchedulableTriggerInputTypes.DATE,
          date: local(2026, 12, 29, 18, 30),
          channelId: 'rappels',
        },
      },
      {
        identifier: 'meals-prepare',
        content: expect.objectContaining({
          title: 'Je te prépare la semaine ?',
          body: 'Rien n’est prévu du 4 au 10 janvier.',
          categoryIdentifier: 'cuisine-semaine',
        }) as unknown,
        // Chaque semaine au jour et à l'heure choisis, sur l'horloge du téléphone : le changement
        // d'heure est suivi. Expo compte les jours à partir du dimanche (1).
        trigger: {
          type: SchedulableTriggerInputTypes.WEEKLY,
          weekday: 1,
          hour: 10,
          minute: 0,
          channelId: 'rappels',
        },
      },
    ]);
  });

  it('« Je te prépare la semaine ? » un lundi à 7 h 15 : le jour 2 d’Expo', async () => {
    const notifications = fakeNotifications();
    const monday = settings({ prepareWeek: { enabled: true, day: 1, time: '07:15' } });

    await alignMeals(
      { notifications },
      { settings: monday, weeks: [week('2027-01-11')], now: NOW },
    );

    expect(notifications.scheduleCalls.map((call) => call.trigger)).toEqual([
      {
        type: SchedulableTriggerInputTypes.WEEKLY,
        weekday: 2,
        hour: 7,
        minute: 15,
        channelId: 'rappels',
      },
    ]);
  });

  it('déjà programmées telles quelles : rien n’est refait', async () => {
    const notifications = fakeNotifications();
    await alignMeals({ notifications }, { settings: both, weeks: [thisWeek, emptyNext], now: NOW });
    const ids = notifications.scheduled.map((one, index) => ({
      ...one,
      identifier: notifications.scheduleCalls[index]?.identifier ?? '',
    }));
    notifications.scheduled.splice(0, notifications.scheduled.length, ...ids);
    notifications.scheduleCalls.splice(0);

    await alignMeals({ notifications }, { settings: both, weeks: [thisWeek, emptyNext], now: NOW });

    expect(notifications.scheduleCalls).toEqual([]);
    expect(notifications.cancelled).toEqual([]);
  });

  it('la semaine remplie, la recette changée, un réglage coupé : les leurs partent, les autres restent', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      {
        identifier: 'meals-prepare',
        data: { murphy: 'meals-prepare', start: '2027-01-04', at: 1, title: 't', body: 'b' },
      },
      {
        identifier: 'meals-tonight:2026-12-29',
        data: {
          murphy: 'meals-tonight',
          date: '2026-12-29',
          recipeId: GRATIN.id,
          servings: 2,
          at: local(2026, 12, 29, 18, 30),
          title: 'Ce soir : Gratin dauphinois',
          body: '2 parts.',
        },
      },
      { identifier: 'morning-briefing', data: { murphy: 'briefing', time: '07:30' } },
    );

    await alignMeals(
      { notifications },
      { settings: COOKING_ON, weeks: [thisWeek, week('2027-01-04')], now: NOW },
    );

    expect(notifications.cancelled).toEqual(['meals-prepare', 'meals-tonight:2026-12-29']);
    expect(notifications.scheduleCalls.map((call) => call.identifier)).toEqual([
      'meals-tonight:2026-12-29',
    ]);
  });

  it('« Plus tard » reste tant que sa semaine est vide, et part si elle se remplit ou si le réglage est coupé', async () => {
    const later = {
      identifier: 'meals-prepare-later:2027-01-04',
      data: {
        murphy: 'meals-prepare',
        start: '2027-01-04',
        at: NOW + 3_600_000,
        title: 't',
        body: 'b',
        later: true,
      },
    };
    const kept = fakeNotifications();
    kept.scheduled.push(later);
    await alignMeals(
      { notifications: kept },
      { settings: PREPARE_ON, weeks: [emptyNext], now: NOW },
    );
    expect(kept.cancelled).toEqual([]);

    const filled = fakeNotifications();
    filled.scheduled.push(later);
    await alignMeals(
      { notifications: filled },
      {
        settings: PREPARE_ON,
        weeks: [week('2027-01-04', [textSlot(1, '2027-01-04', 'lunch', 'Cantine')])],
        now: NOW,
      },
    );
    expect(filled.cancelled).toEqual(['meals-prepare-later:2027-01-04']);

    const off = fakeNotifications();
    off.scheduled.push(later);
    await alignMeals(
      { notifications: off },
      { settings: DEFAULT_MEAL_SETTINGS, weeks: [], now: NOW },
    );
    expect(off.cancelled).toEqual(['meals-prepare-later:2027-01-04']);
  });
});

describe('laterPrepareStarts', () => {
  it('les semaines des « Plus tard » programmés, et seulement elles', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      {
        identifier: 'meals-prepare-later:2027-01-04',
        data: { murphy: 'meals-prepare', start: '2027-01-04', later: true },
      },
      { identifier: 'meals-prepare', data: { murphy: 'meals-prepare', start: '2027-01-11' } },
      { identifier: 'rappel', data: { start: '2027-01-18', later: true } },
      {
        identifier: 'meals-prepare-later:x',
        data: { murphy: 'meals-prepare', start: 'pas une date', later: true },
      },
    );

    await expect(laterPrepareStarts({ notifications })).resolves.toEqual(['2027-01-04']);
  });
});

describe('snoozeMealsPrepare', () => {
  it('« Plus tard » : la même notification, 3 h plus tard', async () => {
    const notifications = fakeNotifications();

    await snoozeMealsPrepare(
      { notifications },
      { start: '2027-01-04', title: 'Je te prépare la semaine ?', body: 'Rien n’est prévu.' },
      NOW,
    );

    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'meals-prepare-later:2027-01-04',
        content: {
          title: 'Je te prépare la semaine ?',
          body: 'Rien n’est prévu.',
          categoryIdentifier: 'cuisine-semaine',
          data: {
            murphy: 'meals-prepare',
            start: '2027-01-04',
            at: NOW + 3 * 3_600_000,
            title: 'Je te prépare la semaine ?',
            body: 'Rien n’est prévu.',
            later: true,
          },
        },
        trigger: {
          type: SchedulableTriggerInputTypes.DATE,
          date: NOW + 3 * 3_600_000,
          channelId: 'rappels',
        },
      },
    ]);
  });
});
