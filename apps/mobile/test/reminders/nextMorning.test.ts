import { SchedulableTriggerInputTypes } from 'expo-notifications';

import {
  type LocalTime,
  nextMorningAt,
  nextMorningContent,
  scheduleNextMorning,
} from '../../src/reminders/nextMorning';
import { fakeNotifications } from './fakes';

const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const KNEE_ID = '77777777-7777-4777-8777-777777777777';
const BACK_ID = '88888888-8888-4888-8888-888888888888';
const pains = [
  { id: KNEE_ID, zone: 'Genou droit' },
  { id: BACK_ID, zone: 'Bas du dos' },
];

/** A local instant: the tests run in a fixed zone (jest.config.js), never the machine's. */
function local(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime();
}

/**
 * An hour of a day read in `timeZone`, as the phone would give it there. Jest cannot change the
 * time zone of the process (`process.env.TZ` is read once): the tests give it this way.
 */
function localTimeIn(timeZone: string): LocalTime {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  /** How far ahead of UTC the zone is at this instant, in milliseconds. */
  function offset(instant: number): number {
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(format.formatToParts(instant).find((one) => one.type === type)?.value);
    const wall = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
    );
    return wall - instant;
  }
  return (year, monthIndex, day, hour, minute) => {
    const wall = Date.UTC(year, monthIndex, day, hour, minute);
    return wall - offset(wall - offset(wall));
  };
}

describe('l’heure du lendemain matin (#335)', () => {
  it('sonne à 8 h 15 le jour qui suit la séance', () => {
    expect(nextMorningAt('2026-12-30', local(2026, 12, 30, 19, 30))).toBe(
      local(2026, 12, 31, 8, 15),
    );
  });

  it('passe d’un mois et d’une année à l’autre', () => {
    expect(nextMorningAt('2026-12-31', local(2026, 12, 31, 20))).toBe(local(2027, 1, 1, 8, 15));
  });

  it('un ressenti donné après minuit sonne encore le matin même', () => {
    expect(nextMorningAt('2026-12-30', local(2026, 12, 31, 0, 30))).toBe(
      local(2026, 12, 31, 8, 15),
    );
  });

  it('le lendemain matin passé, rien ne sonne : jamais dans le passé, ni un autre matin', () => {
    expect(nextMorningAt('2026-12-30', local(2026, 12, 31, 8, 14))).toBe(
      local(2026, 12, 31, 8, 15),
    );
    expect(nextMorningAt('2026-12-30', local(2026, 12, 31, 8, 15))).toBeNull();
    expect(nextMorningAt('2026-12-28', local(2026, 12, 30, 7))).toBeNull();
  });

  it('passage à l’heure d’été : 8 h 15 à l’heure du téléphone, pas 24 h après', () => {
    // Le 28 mars 2027, Paris passe de UTC+1 à UTC+2 à 2 h du matin.
    const paris = localTimeIn('Europe/Paris');
    const ringsAt = Date.parse('2027-03-28T06:15:00Z');
    expect(nextMorningAt('2027-03-27', Date.parse('2027-03-27T18:30:00Z'), paris)).toBe(ringsAt);
    expect(nextMorningAt('2027-03-27', Date.parse('2027-03-28T06:14:00Z'), paris)).toBe(ringsAt);
    expect(nextMorningAt('2027-03-27', ringsAt, paris)).toBeNull();
  });

  it('retour à l’heure d’hiver : 8 h 15 à l’heure du téléphone, pas 24 h après', () => {
    // Le 31 octobre 2027, Paris repasse de UTC+2 à UTC+1 à 3 h du matin.
    expect(
      nextMorningAt('2027-10-30', Date.parse('2027-10-30T18:30:00Z'), localTimeIn('Europe/Paris')),
    ).toBe(Date.parse('2027-10-31T07:15:00Z'));
  });
});

describe('le texte du lendemain matin', () => {
  it('nomme la zone de la douleur, et dit « hier » le lendemain de la séance', () => {
    expect(nextMorningContent(['Genou droit'], '2026-12-30', local(2026, 12, 31, 8, 15))).toEqual({
      title: 'Genou droit : ce matin ?',
      body: 'Après la séance d’hier : comme d’habitude, mieux ou moins bien ?',
    });
  });

  it('donne la date de la séance quand elle n’était pas la veille', () => {
    expect(nextMorningContent(['Genou droit'], '2026-12-28', local(2026, 12, 31, 8, 15)).body).toBe(
      'Après la séance du 28 décembre : comme d’habitude, mieux ou moins bien ?',
    );
  });

  it('plusieurs douleurs : toutes les zones au titre, et la réponse vaut pour toutes (#435)', () => {
    expect(
      nextMorningContent(['Genou droit', 'Bas du dos'], '2026-12-30', local(2026, 12, 31, 8, 15)),
    ).toEqual({
      title: 'Genou droit et bas du dos : ce matin ?',
      body: 'Après la séance d’hier, pour ces douleurs : comme d’habitude, mieux ou moins bien ?',
    });
  });

  it('une zone qui porte déjà une virgule reste lisible : la dernière est liée par « et »', () => {
    expect(
      nextMorningContent(
        ['Genou droit, sous la rotule', 'Bas du dos'],
        '2026-12-30',
        local(2026, 12, 31, 8, 15),
      ).title,
    ).toBe('Genou droit, sous la rotule et bas du dos : ce matin ?');
  });

  it('une zone nommée par un code de vertèbres garde ses capitales au milieu du titre', () => {
    expect(
      nextMorningContent(['Genou', 'L5-S1'], '2026-12-30', local(2026, 12, 31, 8, 15)).title,
    ).toBe('Genou et L5-S1 : ce matin ?');
  });

  it('une zone écrite en capitales garde ses capitales au milieu du titre', () => {
    expect(
      nextMorningContent(['Genou', 'ATM', 'Épaule'], '2026-12-30', local(2026, 12, 31, 8, 15))
        .title,
    ).toBe('Genou, ATM et épaule : ce matin ?');
  });
});

describe('la programmation du lendemain matin', () => {
  const now = local(2026, 12, 30, 19, 30);
  const OTHER_SESSION = '66666666-6666-4666-8666-666666666666';

  it('une seule notification pour la séance, qui cite toutes les douleurs, avec ses boutons (#435)', async () => {
    const notifications = fakeNotifications();
    await scheduleNextMorning(
      { notifications },
      {
        id: SESSION_ID,
        day: '2026-12-30',
        painsDuring: [
          { painId: KNEE_ID, value: 3 },
          { painId: BACK_ID, value: 6 },
        ],
      },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: `next-morning:${SESSION_ID}`,
        content: {
          title: 'Genou droit et bas du dos : ce matin ?',
          body: 'Après la séance d’hier, pour ces douleurs : comme d’habitude, mieux ou moins bien ?',
          data: { murphy: 'training-morning', painIds: [KNEE_ID, BACK_ID], sessionId: SESSION_ID },
          categoryIdentifier: 'lendemain',
        },
        trigger: {
          type: SchedulableTriggerInputTypes.DATE,
          date: local(2026, 12, 31, 8, 15),
          channelId: 'rappels',
        },
      },
    ]);
  });

  it('une seule douleur : le titre de toujours', async () => {
    const notifications = fakeNotifications();
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: KNEE_ID, value: 3 }] },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        identifier: `next-morning:${SESSION_ID}`,
        content: expect.objectContaining({
          title: 'Genou droit : ce matin ?',
          data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: SESSION_ID },
        }) as unknown,
      }),
    ]);
  });

  it('une douleur notée deux fois n’est citée qu’une fois', async () => {
    const notifications = fakeNotifications();
    await scheduleNextMorning(
      { notifications },
      {
        id: SESSION_ID,
        day: '2026-12-30',
        painsDuring: [
          { painId: KNEE_ID, value: 3 },
          { painId: KNEE_ID, value: 4 },
        ],
      },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        content: expect.objectContaining({
          title: 'Genou droit : ce matin ?',
          data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: SESSION_ID },
        }) as unknown,
      }),
    ]);
  });

  it('sans douleur notée, rien ne sonne', async () => {
    const notifications = fakeNotifications();
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [] },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('une douleur inconnue de la liste est laissée de côté : sa zone manque', async () => {
    const notifications = fakeNotifications();
    const UNKNOWN = '99999999-9999-4999-8999-999999999999';
    await scheduleNextMorning(
      { notifications },
      {
        id: SESSION_ID,
        day: '2026-12-30',
        painsDuring: [
          { painId: UNKNOWN, value: 2 },
          { painId: BACK_ID, value: 4 },
        ],
      },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        content: expect.objectContaining({
          title: 'Bas du dos : ce matin ?',
          data: { murphy: 'training-morning', painIds: [BACK_ID], sessionId: SESSION_ID },
        }) as unknown,
      }),
    ]);
    const onlyUnknown = fakeNotifications();
    await scheduleNextMorning(
      { notifications: onlyUnknown },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: UNKNOWN, value: 2 }] },
      pains,
      now,
    );
    expect(onlyUnknown.scheduleCalls).toEqual([]);
  });

  it('les anciennes notifications par douleur de la séance sont annulées, pas celles d’une autre séance', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      {
        identifier: `next-morning:${SESSION_ID}:${KNEE_ID}`,
        data: { murphy: 'training-morning', painId: KNEE_ID, sessionId: SESSION_ID },
      },
      {
        identifier: `next-morning:${SESSION_ID}:${BACK_ID}`,
        data: { murphy: 'training-morning', painId: BACK_ID, sessionId: SESSION_ID },
      },
      {
        identifier: `next-morning:${OTHER_SESSION}:${BACK_ID}`,
        data: { murphy: 'training-morning', painId: BACK_ID, sessionId: OTHER_SESSION },
      },
      { identifier: 'a-reminder', data: { murphy: 'reminder', reminderId: 'r', dueAt: 'd' } },
    );
    await scheduleNextMorning(
      { notifications },
      {
        id: SESSION_ID,
        day: '2026-12-30',
        painsDuring: [
          { painId: KNEE_ID, value: 3 },
          { painId: BACK_ID, value: 6 },
        ],
      },
      pains,
      now,
    );
    expect(notifications.cancelled).toEqual([
      `next-morning:${SESSION_ID}:${KNEE_ID}`,
      `next-morning:${SESSION_ID}:${BACK_ID}`,
    ]);
    expect(notifications.scheduleCalls.map((call) => call.identifier)).toEqual([
      `next-morning:${SESSION_ID}`,
    ]);
  });

  it('un ressenti corrigé remplace la notification groupée, sans l’annuler d’abord', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({
      identifier: `next-morning:${SESSION_ID}`,
      data: { murphy: 'training-morning', painIds: [KNEE_ID, BACK_ID], sessionId: SESSION_ID },
    });
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: KNEE_ID, value: 3 }] },
      pains,
      now,
    );
    expect(notifications.cancelled).toEqual([]);
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        identifier: `next-morning:${SESSION_ID}`,
        content: expect.objectContaining({
          data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: SESSION_ID },
        }) as unknown,
      }),
    ]);
  });

  it('un ressenti corrigé sans plus aucune douleur annule la notification groupée', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({
      identifier: `next-morning:${SESSION_ID}`,
      data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: SESSION_ID },
    });
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [] },
      pains,
      now,
    );
    expect(notifications.cancelled).toEqual([`next-morning:${SESSION_ID}`]);
    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('réenregistré une fois le lendemain matin passé : rien n’est reprogrammé, et ce qui reste est annulé', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      {
        identifier: 'grouped-of-this-session',
        data: { murphy: 'training-morning', painIds: [KNEE_ID], sessionId: SESSION_ID },
      },
      {
        identifier: 'knee-of-this-session',
        data: { murphy: 'training-morning', painId: KNEE_ID, sessionId: SESSION_ID },
      },
      {
        identifier: 'knee-of-another-session',
        data: { murphy: 'training-morning', painId: KNEE_ID, sessionId: OTHER_SESSION },
      },
    );
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: KNEE_ID, value: 3 }] },
      pains,
      local(2026, 12, 31, 9),
    );
    expect(notifications.cancelled).toEqual(['grouped-of-this-session', 'knee-of-this-session']);
    expect(notifications.scheduleCalls).toEqual([]);
  });
});
