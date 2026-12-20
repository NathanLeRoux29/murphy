import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { alignBriefing } from '../../src/reminders/briefing';
import { fakeNotifications } from './fakes';

describe('la notification du briefing du matin (#385)', () => {
  const data = { murphy: 'briefing', time: '07:30' };

  it('sonne chaque jour à l’heure des réglages, sous un identifiant stable, sur le canal des rappels', async () => {
    const notifications = fakeNotifications();
    await alignBriefing({ notifications }, { enabled: true, time: '07:30' });
    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'morning-briefing',
        content: {
          title: 'Briefing du matin',
          body: 'Touche pour que Murphy prépare ta journée.',
          data,
        },
        trigger: {
          type: SchedulableTriggerInputTypes.DAILY,
          hour: 7,
          minute: 30,
          channelId: 'rappels',
        },
      },
    ]);
  });

  it('déjà programmée à la même heure : rien n’est refait', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({ identifier: 'morning-briefing', data });
    await alignBriefing({ notifications }, { enabled: true, time: '07:30' });
    expect(notifications.scheduleCalls).toEqual([]);
    expect(notifications.cancelled).toEqual([]);
  });

  it('une heure changée reprogramme, sans doublon ni toucher aux autres notifications', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      { identifier: 'morning-briefing', data },
      { identifier: 'old-copy', data: { murphy: 'briefing', time: '06:00' } },
      { identifier: 'week-review', data: { murphy: 'training-review', weekday: 0, time: '19:00' } },
      { identifier: 'a-reminder', data: { murphy: 'reminder', reminderId: 'r', dueAt: 'd' } },
    );
    await alignBriefing({ notifications }, { enabled: true, time: '06:45' });
    expect(notifications.cancelled).toEqual(['morning-briefing', 'old-copy']);
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        identifier: 'morning-briefing',
        content: expect.objectContaining({
          data: { murphy: 'briefing', time: '06:45' },
        }) as unknown,
        trigger: expect.objectContaining({ hour: 6, minute: 45 }) as unknown,
      }),
    ]);
  });

  it('une copie sous un autre identifiant est remise à plat, même à la bonne heure', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({ identifier: 'scheduled-9', data });
    await alignBriefing({ notifications }, { enabled: true, time: '07:30' });
    expect(notifications.cancelled).toEqual(['scheduled-9']);
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('coupé, la notification programmée est annulée, et seulement elle', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      { identifier: 'morning-briefing', data },
      { identifier: 'week-review', data: { murphy: 'training-review', weekday: 0, time: '19:00' } },
    );
    await alignBriefing({ notifications }, { enabled: false, time: '07:30' });
    expect(notifications.cancelled).toEqual(['morning-briefing']);
    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('coupé sans rien de programmé : rien n’est fait', async () => {
    const notifications = fakeNotifications();
    await alignBriefing({ notifications }, { enabled: false, time: '07:30' });
    expect(notifications.cancelled).toEqual([]);
    expect(notifications.scheduleCalls).toEqual([]);
  });
});
