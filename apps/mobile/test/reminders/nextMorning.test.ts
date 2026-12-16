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
    expect(nextMorningContent('Genou droit', '2026-12-30', local(2026, 12, 31, 8, 15))).toEqual({
      title: 'Genou droit : ce matin ?',
      body: 'Après la séance d’hier : comme d’habitude, mieux ou moins bien ?',
    });
  });

  it('donne la date de la séance quand elle n’était pas la veille', () => {
    expect(nextMorningContent('Genou droit', '2026-12-28', local(2026, 12, 31, 8, 15)).body).toBe(
      'Après la séance du 28 décembre : comme d’habitude, mieux ou moins bien ?',
    );
  });
});

describe('la programmation du lendemain matin', () => {
  const now = local(2026, 12, 30, 19, 30);

  it('une notification par douleur notée pendant la séance, avec ses boutons', async () => {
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
        identifier: `next-morning:${SESSION_ID}:${KNEE_ID}`,
        content: {
          title: 'Genou droit : ce matin ?',
          body: 'Après la séance d’hier : comme d’habitude, mieux ou moins bien ?',
          data: { murphy: 'training-morning', painId: KNEE_ID, sessionId: SESSION_ID },
          categoryIdentifier: 'lendemain',
        },
        trigger: {
          type: SchedulableTriggerInputTypes.DATE,
          date: local(2026, 12, 31, 8, 15),
          channelId: 'rappels',
        },
      },
      expect.objectContaining({
        identifier: `next-morning:${SESSION_ID}:${BACK_ID}`,
        content: expect.objectContaining({
          title: 'Bas du dos : ce matin ?',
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

  it('une douleur inconnue de la liste ne sonne pas : sa zone manque', async () => {
    const notifications = fakeNotifications();
    await scheduleNextMorning(
      { notifications },
      {
        id: SESSION_ID,
        day: '2026-12-30',
        painsDuring: [{ painId: '99999999-9999-4999-8999-999999999999', value: 2 }],
      },
      pains,
      now,
    );
    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('un ressenti corrigé retire la notification d’une douleur qui n’y est plus, et seulement elle', async () => {
    const notifications = fakeNotifications();
    const OTHER_SESSION = '66666666-6666-4666-8666-666666666666';
    notifications.scheduled.push(
      {
        identifier: 'back-of-this-session',
        data: { murphy: 'training-morning', painId: BACK_ID, sessionId: SESSION_ID },
      },
      {
        identifier: 'back-of-another-session',
        data: { murphy: 'training-morning', painId: BACK_ID, sessionId: OTHER_SESSION },
      },
      { identifier: 'a-reminder', data: { murphy: 'reminder', reminderId: 'r', dueAt: 'd' } },
    );
    await scheduleNextMorning(
      { notifications },
      { id: SESSION_ID, day: '2026-12-30', painsDuring: [{ painId: KNEE_ID, value: 3 }] },
      pains,
      now,
    );
    expect(notifications.cancelled).toEqual(['back-of-this-session']);
    expect(notifications.scheduleCalls.map((call) => call.identifier)).toEqual([
      `next-morning:${SESSION_ID}:${KNEE_ID}`,
    ]);
  });

  it('réenregistré une fois le lendemain matin passé : rien n’est reprogrammé, et ce qui reste est annulé', async () => {
    const notifications = fakeNotifications();
    const OTHER_SESSION = '66666666-6666-4666-8666-666666666666';
    notifications.scheduled.push(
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
    expect(notifications.cancelled).toEqual(['knee-of-this-session']);
    expect(notifications.scheduleCalls).toEqual([]);
  });
});
