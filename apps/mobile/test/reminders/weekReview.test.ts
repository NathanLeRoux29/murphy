import { SchedulableTriggerInputTypes } from 'expo-notifications';

import { alignWeekReview, weekReviewOf } from '../../src/reminders/weekReview';
import { fakeNotifications } from './fakes';

const program = { status: 'active', startDay: '2026-12-07', weeks: 4 } as const;
const profile = { reviewWeekday: 6, reviewTime: '18:30' };

describe('le moment du bilan de la semaine (#336)', () => {
  it('pris dans le profil quand un programme est en cours', () => {
    expect(weekReviewOf({ program, today: '2026-12-16' }, profile)).toEqual({
      weekday: 6,
      time: '18:30',
    });
  });

  it('sans profil, le dimanche à 19 h par défaut', () => {
    expect(weekReviewOf({ program, today: '2026-12-16' }, null)).toEqual({
      weekday: 0,
      time: '19:00',
    });
  });

  it('sans programme actif, pas de bilan', () => {
    expect(weekReviewOf({ program: null, today: '2026-12-16' }, profile)).toBeNull();
  });

  it('un programme archivé n’a plus de bilan', () => {
    expect(
      weekReviewOf({ program: { ...program, status: 'archived' }, today: '2026-12-16' }, profile),
    ).toBeNull();
  });

  it('un programme pas encore commencé n’a pas encore de bilan, son premier jour l’a', () => {
    expect(weekReviewOf({ program, today: '2026-12-06' }, profile)).toBeNull();
    expect(weekReviewOf({ program, today: '2026-12-07' }, profile)).not.toBeNull();
  });

  it('un programme terminé n’a plus de bilan, mais son dernier jour l’a encore', () => {
    // Quatre semaines depuis le lundi 7 décembre : le dernier jour est le dimanche 3 janvier.
    expect(weekReviewOf({ program, today: '2027-01-03' }, profile)).not.toBeNull();
    expect(weekReviewOf({ program, today: '2027-01-04' }, profile)).toBeNull();
  });
});

describe('la notification répétée du bilan', () => {
  const review = { weekday: 0, time: '19:00' };
  const data = { murphy: 'training-review', weekday: 0, time: '19:00' };

  it('sonne chaque semaine au jour et à l’heure du bilan, sous un identifiant stable', async () => {
    const notifications = fakeNotifications();
    await alignWeekReview({ notifications }, review);
    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'week-review',
        content: {
          title: 'Le bilan de ta semaine',
          body: 'Touche pour que Murphy fasse le point et te propose la suite.',
          data,
        },
        trigger: {
          type: SchedulableTriggerInputTypes.WEEKLY,
          // expo-notifications compte de 1 (dimanche) à 7 (samedi).
          weekday: 1,
          hour: 19,
          minute: 0,
          channelId: 'rappels',
        },
      },
    ]);
  });

  it('déjà programmée au même moment : rien n’est refait', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push({ identifier: 'week-review', data });
    await alignWeekReview({ notifications }, review);
    expect(notifications.scheduleCalls).toEqual([]);
    expect(notifications.cancelled).toEqual([]);
  });

  it('un jour ou une heure changés reprogramment, sans doublon', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      { identifier: 'week-review', data },
      { identifier: 'old-copy', data: { ...data, time: '20:00' } },
      { identifier: 'a-reminder', data: { murphy: 'reminder', reminderId: 'r', dueAt: 'd' } },
    );
    await alignWeekReview({ notifications }, { weekday: 6, time: '18:30' });
    expect(notifications.cancelled).toEqual(['week-review', 'old-copy']);
    expect(notifications.scheduleCalls).toEqual([
      expect.objectContaining({
        identifier: 'week-review',
        trigger: expect.objectContaining({ weekday: 7, hour: 18, minute: 30 }) as unknown,
      }),
    ]);
  });

  it('sans bilan, la notification programmée est annulée, et seulement elle', async () => {
    const notifications = fakeNotifications();
    notifications.scheduled.push(
      { identifier: 'week-review', data },
      { identifier: 'a-reminder', data: { murphy: 'reminder', reminderId: 'r', dueAt: 'd' } },
    );
    await alignWeekReview({ notifications }, null);
    expect(notifications.cancelled).toEqual(['week-review']);
    expect(notifications.scheduleCalls).toEqual([]);
  });
});
