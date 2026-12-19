import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { cancelWorkRing, scheduleWorkRing } from '../../src/reminders/trainingWork';
import { fakeNotifications } from './fakes';

const PLANK = { rowId: 'row-plank', setNumber: 2, name: 'Gainage', seconds: 45 };
const AT = new Date('2026-12-30T18:31:00Z').getTime();

describe('sonnerie de la fin d’une série en temps (#407)', () => {
  it('sonne une fois, sur le canal des rappels (son court et vibration du téléphone)', async () => {
    const notifications = fakeNotifications();

    await scheduleWorkRing({ notifications }, PLANK, AT);

    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'training-work',
        content: {
          title: 'Gainage : série 2 finie',
          body: '45 s tenues.',
          data: { murphy: 'training-work' },
        },
        trigger: { type: SchedulableTriggerInputTypes.DATE, date: AT, channelId: 'rappels' },
      },
    ]);
  });

  it('une nouvelle série remplace la sonnerie d’avant', async () => {
    const notifications = fakeNotifications();
    await scheduleWorkRing({ notifications }, PLANK, AT);

    await scheduleWorkRing({ notifications }, { ...PLANK, setNumber: 3 }, AT + 60_000);

    expect(notifications.cancelled).toEqual(['scheduled-1']);
  });

  it('arrêtée avant la fin, la série ne sonne plus ; les autres notifications restent', async () => {
    const notifications = fakeNotifications();
    await notifications.scheduleNotificationAsync({
      identifier: 'reminder',
      content: { title: 'Rappel', body: '', data: { murphy: 'reminder' } },
      trigger: { type: SchedulableTriggerInputTypes.DATE, date: AT, channelId: 'rappels' },
    });
    await scheduleWorkRing({ notifications }, PLANK, AT);

    await cancelWorkRing({ notifications });

    expect(notifications.cancelled).toEqual(['scheduled-2']);
  });
});
