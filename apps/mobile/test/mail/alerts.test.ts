import type { MailAlert, MailAlertsClaimResponse } from '@murphy/shared';

import {
  createMailCheck,
  isQuietHour,
  MAIL_CHANNEL,
  mailNotificationBody,
  type MailCheckDeps,
} from '../../src/mail/alerts';
import { fakeNotifications } from '../reminders/fakes';

const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
const OTHER_BATCH_ID = '9d2e7f50-4b3c-4e0d-9f80-3c4d5e6f7081';
const CLAIM_IDS = [
  '7b0c5d3e-2f1a-4c8b-9d6e-1a2b3c4d5e6f',
  '6a9b4c2d-1e0f-4a7b-8c5d-0e1f2a3b4c5d',
  '5f8a3b1c-0d9e-4f6a-9b4c-fd0e1f2a3b4c',
];

function alert(sender: string, subject: string, summary = 'Un résumé.'): MailAlert {
  return { sender, subject, summary, receivedAt: '2026-12-20T09:07:00.000Z' };
}

const BANK = alert(
  'Banque Exemple',
  'Prélèvement rejeté',
  'Le loyer de décembre n’est pas passé : il manquait 112 € sur le compte.',
);

/** A day at the hour and minute given, on the phone's own clock. */
function at(hour: number, minute = 0): Date {
  return new Date(2026, 11, 20, hour, minute, 0, 0);
}

function memoryStorage(initial: string | null = null) {
  let value = initial;
  return {
    get: () => value,
    set: (next: string) => {
      value = next;
      return Promise.resolve();
    },
  };
}

function setup(answers: (MailAlertsClaimResponse | Error)[], initialNow = at(10)) {
  const notifications = fakeNotifications();
  const storage = memoryStorage();
  const claims: string[] = [];
  const clock = { now: initialNow, granted: true };
  let drawn = 0;
  const deps: MailCheckDeps = {
    now: () => clock.now,
    canNotify: () => Promise.resolve(clock.granted),
    newClaimId: () => CLAIM_IDS[drawn++] ?? 'épuisé',
    claim: ({ claimId }) => {
      claims.push(claimId);
      const answer = answers.shift() ?? { batch: null, accessExpired: false };
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    storage,
    notifications,
  };
  return { deps, notifications, storage, claims, clock, check: createMailCheck(deps) };
}

describe('silence de nuit (22 h – 7 h, heure du téléphone)', () => {
  it.each([
    [21, 59, false],
    [22, 0, true],
    [3, 0, true],
    [6, 59, true],
    [7, 0, false],
    [12, 0, false],
  ])('à %i h %i : silence %s', (hour, minute, quiet) => {
    expect(isQuietHour(at(hour, minute))).toBe(quiet);
  });

  it('ne demande rien au serveur la nuit : les alertes s’accumulent pour le réveil', async () => {
    const { check, claims, notifications } = setup([], at(23, 30));

    await expect(check()).resolves.toBe('quiet');

    expect(claims).toEqual([]);
    expect(notifications.scheduleCalls).toEqual([]);
  });
});

describe('texte de la notification', () => {
  it('un mail : l’expéditeur et l’objet, puis le résumé', () => {
    expect(mailNotificationBody([BANK])).toBe(
      'Banque Exemple · Prélèvement rejeté\nLe loyer de décembre n’est pas passé : il manquait 112 € sur le compte.',
    );
  });

  it('plusieurs : « 3 mails importants », puis une ligne par mail', () => {
    expect(
      mailNotificationBody([BANK, alert('Mairie', 'Votre dossier'), alert('Club', 'Stage')]),
    ).toBe(
      '3 mails importants\nBanque Exemple · Prélèvement rejeté\nMairie · Votre dossier\nClub · Stage',
    );
  });
});

describe('relève des mails importants', () => {
  it('montre une seule notification pour le lot, sur le canal « Mails importants »', async () => {
    const { check, claims, notifications } = setup([
      {
        batch: { id: BATCH_ID, alerts: [BANK, alert('Mairie', 'Votre dossier')] },
        accessExpired: false,
      },
    ]);

    await expect(check()).resolves.toBe('shown');

    expect(claims).toEqual([CLAIM_IDS[0]]);
    expect(notifications.channels).toEqual([
      {
        id: MAIL_CHANNEL,
        channel: expect.objectContaining({ name: 'Mails importants', importance: 6 }) as unknown,
      },
    ]);
    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: `mail-${BATCH_ID}`,
        content: {
          title: 'Murphy',
          body: '2 mails importants\nBanque Exemple · Prélèvement rejeté\nMairie · Votre dossier',
          data: { murphy: 'mail', batchId: BATCH_ID },
        },
        trigger: { channelId: MAIL_CHANNEL },
      },
    ]);
  });

  it('sans lot, ne montre rien', async () => {
    const { check, notifications } = setup([{ batch: null, accessExpired: false }]);

    await expect(check()).resolves.toBe('none');

    expect(notifications.scheduleCalls).toEqual([]);
  });

  it('range le claimId avant l’appel, et l’oublie après l’affichage', async () => {
    const { deps, storage, claims } = setup([
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
      { batch: null, accessExpired: false },
    ]);
    const seen: (string | null)[] = [];
    const check = createMailCheck({
      ...deps,
      claim: (request) => {
        seen.push(storage.get());
        return deps.claim(request);
      },
    });

    await check();
    await check();

    // Le claimId est déjà sur le téléphone quand la requête part.
    expect(seen[0]).toContain(CLAIM_IDS[0]);
    // Une fois la notification montrée, la relève suivante en tire un nouveau.
    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[1]]);
  });

  it('après une coupure, renvoie le même claimId et récupère le même lot', async () => {
    const { check, claims, notifications } = setup([
      new TypeError('Network request failed'),
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);

    await expect(check()).resolves.toBe('failed');
    await expect(check()).resolves.toBe('shown');

    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[0]]);
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('garde le claimId si la notification n’a pas pu être montrée', async () => {
    const { deps, claims } = setup([
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);
    let failures = 1;
    const check = createMailCheck({
      ...deps,
      notifications: {
        ...deps.notifications,
        scheduleNotificationAsync: (request) => {
          if (failures > 0) {
            failures -= 1;
            return Promise.reject(new Error('notifications coupées'));
          }
          return deps.notifications.scheduleNotificationAsync(request);
        },
      },
    });

    await expect(check()).resolves.toBe('failed');
    await expect(check()).resolves.toBe('shown');

    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[0]]);
  });

  it('ne montre jamais deux fois le même lot', async () => {
    const { check, notifications } = setup([
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
      { batch: { id: OTHER_BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);

    await check();
    await check();
    await check();

    expect(notifications.scheduleCalls.map((call) => call.identifier)).toEqual([
      `mail-${BATCH_ID}`,
      `mail-${OTHER_BATCH_ID}`,
    ]);
  });

  it('une seule relève à la fois : deux appels ensemble n’en font qu’une', async () => {
    const { check, claims } = setup([
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);

    const [first, second] = await Promise.all([check(), check()]);

    expect(first).toBe('shown');
    expect(second).toBe('shown');
    expect(claims).toHaveLength(1);
  });

  it('prévient une fois que l’accès Google a expiré', async () => {
    const { check, notifications } = setup([{ batch: null, accessExpired: true }]);

    await expect(check()).resolves.toBe('shown');

    expect(notifications.scheduleCalls).toEqual([
      {
        identifier: 'google-expired',
        content: {
          title: 'Murphy n’a plus accès à Gmail',
          body: 'Refais la connexion dans Réglages › Google.',
          data: { murphy: 'google-expired' },
        },
        trigger: { channelId: MAIL_CHANNEL },
      },
    ]);
  });

  it('sans la permission des notifications, ne réclame rien : les alertes attendent sur le serveur', async () => {
    const { check, claims, clock, notifications } = setup([
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);
    clock.granted = false;

    await expect(check()).resolves.toBe('none');
    expect(claims).toEqual([]);

    clock.granted = true;
    await expect(check()).resolves.toBe('shown');
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('un claimId en attente reste rangé pendant la nuit, et repart au réveil', async () => {
    const { check, claims, clock } = setup([
      new TypeError('Network request failed'),
      { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false },
    ]);

    await check();
    clock.now = at(23);
    await expect(check()).resolves.toBe('quiet');
    clock.now = at(7, 5);
    await expect(check()).resolves.toBe('shown');

    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[0]]);
  });

  it('entrée dans la nuit pendant la requête : rien n’est montré, le claimId reste, et 7 h montre le même lot', async () => {
    const answer = { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: false };
    const { deps, clock, claims, notifications } = setup([answer, answer], at(21, 59));
    const check = createMailCheck({
      ...deps,
      claim: async (request) => {
        const result = await deps.claim(request);
        // La réponse arrive après 22 h.
        clock.now = at(22, 0);
        return result;
      },
    });

    await expect(check()).resolves.toBe('quiet');
    expect(notifications.scheduleCalls).toEqual([]);

    clock.now = at(7, 1);
    await expect(createMailCheck(deps)()).resolves.toBe('shown');
    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[0]]);
    expect(notifications.scheduleCalls).toHaveLength(1);
  });

  it('le lot montré est retenu même si l’avis d’expiration échoue ensuite : il ne sonne pas deux fois', async () => {
    const answer = { batch: { id: BATCH_ID, alerts: [BANK] }, accessExpired: true };
    const { deps, claims } = setup([answer, answer]);
    const scheduled: (string | undefined)[] = [];
    let expiryFailures = 1;
    const check = createMailCheck({
      ...deps,
      notifications: {
        ...deps.notifications,
        scheduleNotificationAsync: (request) => {
          if (request.identifier === 'google-expired' && expiryFailures > 0) {
            expiryFailures -= 1;
            return Promise.reject(new Error('notifications coupées'));
          }
          scheduled.push(request.identifier);
          return deps.notifications.scheduleNotificationAsync(request);
        },
      },
    });

    await expect(check()).resolves.toBe('failed');
    await expect(check()).resolves.toBe('shown');

    // Le même claimId repart et rend la même réponse : seul l'avis manquant est montré.
    expect(claims).toEqual([CLAIM_IDS[0], CLAIM_IDS[0]]);
    expect(scheduled).toEqual([`mail-${BATCH_ID}`, 'google-expired']);
  });

  it('ne retient que les 20 derniers lots montrés', async () => {
    const ids = Array.from(
      { length: 21 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    const { check, storage, notifications } = setup(
      ids.map((id) => ({ batch: { id, alerts: [BANK] }, accessExpired: false })),
    );

    for (const id of ids) {
      await expect(check()).resolves.toBe('shown');
      expect(notifications.scheduleCalls.at(-1)?.identifier).toBe(`mail-${id}`);
    }

    const kept = (JSON.parse(storage.get() ?? '{}') as { shown: string[] }).shown;
    expect(kept).toHaveLength(20);
    expect(kept).not.toContain(ids[0]);
    expect(kept.at(-1)).toBe(ids[20]);
  });

  it('lit une mémoire illisible comme vide', async () => {
    const { deps, claims } = setup([{ batch: null, accessExpired: false }]);
    const check = createMailCheck({ ...deps, storage: memoryStorage('{pas du json') });

    await expect(check()).resolves.toBe('none');
    expect(claims).toEqual([CLAIM_IDS[0]]);
  });
});
