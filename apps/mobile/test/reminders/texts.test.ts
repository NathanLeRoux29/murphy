import {
  timerNotificationContent,
  reminderNotificationContent,
  clockTime,
  offlineSnoozeContent,
} from '../../src/reminders/texts';
import type { Reminder, Timer } from '@murphy/shared';

/** Un rappel simple de la maquette : « Appeler le garage » à 18:30 à Paris. */
function reminderOf(overrides: Partial<Reminder> = {}): Reminder {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    text: 'Appeler le garage',
    dueAt: '2026-12-07T17:30:00.000Z',
    timeZone: 'Europe/Paris',
    repeat: { kind: 'none' },
    status: 'active',
    doneAt: null,
    seriesTime: '18:30',
    ...overrides,
  };
}

describe('l’heure d’une occurrence, lue dans le fuseau du rappel', () => {
  it('lit 17:30 UTC comme 18:30 à Paris en hiver', () => {
    expect(clockTime(Date.parse('2026-12-07T17:30:00.000Z'), 'Europe/Paris')).toBe('18:30');
  });

  it('lit l’heure d’été de Paris, jamais celle du poste', () => {
    // 2026-06-15T13:00:00Z : 15:00 à Paris, 03:00 à Kiritimati (le fuseau des tests).
    expect(clockTime(Date.parse('2026-06-15T13:00:00.000Z'), 'Europe/Paris')).toBe('15:00');
  });
});

describe('le contenu de la notification d’un rappel', () => {
  it('montre le texte du rappel et son heure, comme la maquette', () => {
    const content = reminderNotificationContent(
      reminderOf(),
      Date.parse('2026-12-07T17:30:00.000Z'),
    );
    expect(content.title).toBe('Appeler le garage');
    expect(content.body).toBe('Rappel de 18:30');
  });

  it('lit l’heure de chaque occurrence, pas celle de la série une fois pour toutes', () => {
    // Une occurrence le lendemain à 08:00 : le corps la dit, dans le fuseau du rappel.
    const content = reminderNotificationContent(
      reminderOf({ dueAt: '2026-12-08T07:00:00.000Z', seriesTime: '08:00' }),
      Date.parse('2026-12-08T07:00:00.000Z'),
    );
    expect(content.body).toBe('Rappel de 08:00');
  });
});

describe('le contenu de la notification d’un minuteur', () => {
  function timerOf(overrides: Partial<Timer> = {}): Timer {
    return {
      id: '22222222-2222-4222-8222-222222222222',
      label: 'Pâtes',
      endsAt: '2026-12-07T18:12:00.000Z',
      status: 'running',
      ...overrides,
    };
  }

  it('reprend la maquette : le libellé, puis « c’est l’heure ! »', () => {
    const content = timerNotificationContent(timerOf());
    expect(content.title).toBe("Pâtes : c'est l'heure !");
    expect(content.body).toBe('Minuteur terminé');
  });

  it('dît « C’est l’heure ! » quand Murphy n’a pas reçu de libellé', () => {
    const content = timerNotificationContent(timerOf({ label: null }));
    expect(content.title).toBe("C'est l'heure !");
    expect(content.body).toBe('Minuteur terminé');
  });
});

describe('la sonnerie de secours d’un report', () => {
  it('garde le titre du rappel et annonce l’heure de la nouvelle sonnerie', () => {
    const content = offlineSnoozeContent(
      'Appeler le garage',
      Date.parse('2026-12-07T10:10:00.000Z'),
    );
    expect(content.title).toBe('Appeler le garage');
    // Le fuseau est celui du téléphone (l'horloge des tests est à Kiritimati, UTC+14). Le
    // report peut être pris par le serveur (la sonnerie de secours couvre une synchronisation
    // coupée) comme pressé hors ligne : le texte ne dit pas « hors ligne ».
    expect(content.body).toBe('Reporté : nouvelle sonnerie vers 00:10.');
  });

  it('sans titre connu, reste lisible', () => {
    const content = offlineSnoozeContent(undefined, Date.parse('2026-12-07T10:10:00.000Z'));
    expect(content.title).toBe('Rappel');
  });
});
