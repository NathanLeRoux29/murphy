import { File, Paths } from 'expo-file-system';

import { createWeekCopy, weekCopyFile, type WeekCopyStore } from '../../src/training/weekCopy';
import {
  activeProgram,
  back,
  knee,
  noProgram,
  profile,
  squatSetDone,
  wednesdayGym,
} from '../trainingFixtures';

/** Wednesday 30 December 2026, 18:02 UTC: when the copy is kept. */
const SAVED = new Date('2026-12-30T18:02:00.000Z');

const SERVER = 'http://murphy.test:3000';

function testFile(): File {
  return new File(Paths.document, 'test-week.json');
}

function tempFile(): File {
  return new File(`${testFile().uri}.tmp`);
}

function copyAt(date: Date = SAVED, server: string | null = SERVER): WeekCopyStore {
  return createWeekCopy({ file: testFile, server: () => server, now: () => date });
}

/** Keeps a week as a read just started would: the usual path of the screens. */
async function keep(
  copy: WeekCopyStore,
  ...rest: Parameters<WeekCopyStore['keepWeek']> extends [number, ...infer R] ? R : never
): Promise<void> {
  await copy.keepWeek(copy.startRead(), ...rest);
}

/** What a copy written by `keepWeek` holds. */
function fileContent(active: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    server: SERVER,
    savedAt: SAVED.toISOString(),
    active,
    profile,
    ...extra,
  });
}

beforeEach(() => {
  for (const file of [testFile(), tempFile()]) if (file.exists) file.delete();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('copie de la semaine (#463)', () => {
  it('sans fichier, il n’y a pas de copie', async () => {
    expect(await copyAt().read()).toBeNull();
  });

  it('garde la semaine et le profil, avec l’heure de la copie, et les relit', async () => {
    const copy = copyAt();

    await keep(copy, activeProgram, profile);

    expect(await copy.read()).toEqual({
      savedAt: SAVED.toISOString(),
      active: activeProgram,
      profile,
      pains: null,
    });
    // Un fichier JSON lisible, dans le dossier de l'appli, avec l'adresse du serveur.
    expect(JSON.parse(await testFile().text())).toMatchObject({ version: 1, server: SERVER });
  });

  it('une nouvelle lecture remplace la copie', async () => {
    await keep(copyAt(), activeProgram, profile);
    const later = new Date('2026-12-31T07:30:00.000Z');

    await keep(copyAt(later), noProgram, null);

    expect(await copyAt().read()).toEqual({
      savedAt: later.toISOString(),
      active: noProgram,
      profile: null,
      pains: null,
    });
  });

  it('sans profil lu, garde celui de la copie précédente', async () => {
    await keep(copyAt(), activeProgram, profile);
    const done = {
      ...activeProgram,
      sessions: activeProgram.sessions.map((one) =>
        one.id === wednesdayGym.id ? { ...one, setLogs: [squatSetDone(1, 8, 14)] } : one,
      ),
    };

    await keep(copyAt(), done);

    expect(await copyAt().read()).toMatchObject({ active: done, profile });
  });

  it('sans profil lu ni copie précédente, le profil est absent', async () => {
    await keep(copyAt(), activeProgram);

    expect(await copyAt().read()).toMatchObject({ profile: null });
  });

  it.each([
    ['du texte qui n’est pas du JSON', 'pas du json {'],
    ['un JSON d’une autre forme', JSON.stringify({ version: 1, active: { program: 3 } })],
    ['une autre version', fileContent(activeProgram, { version: 2 })],
    ['sans adresse du serveur', fileContent(activeProgram, { server: undefined })],
    // Une séance d'une autre semaine que celle annoncée.
    ['une semaine que les schémas refusent', fileContent({ ...activeProgram, currentWeek: 2 })],
  ])('un fichier abîmé (%s) équivaut à aucune copie', async (_name, content) => {
    await testFile().write(content);

    expect(await copyAt().read()).toBeNull();
  });

  it('un fichier abîmé est remplacé par la lecture suivante', async () => {
    await testFile().write('abîmé');

    await keep(copyAt(), activeProgram, profile);

    expect(await copyAt().read()).toMatchObject({ active: activeProgram });
  });

  it('un fichier qui ne s’écrit pas ne fait rien échouer', async () => {
    const broken = createWeekCopy({
      file: () => {
        throw new Error('disque plein');
      },
      server: () => SERVER,
      now: () => SAVED,
    });

    await expect(keep(broken, activeProgram, profile)).resolves.toBeUndefined();
    await expect(broken.read()).resolves.toBeNull();
  });

  it('le fichier de l’appli est dans son dossier de documents', () => {
    expect(weekCopyFile().uri).toBe(`${Paths.document.uri}training-week.json`);
  });
});

describe('copie liée au serveur', () => {
  it('une copie d’un autre serveur se lit comme « pas de copie »', async () => {
    await keep(copyAt(), activeProgram, profile);

    expect(await copyAt(SAVED, 'http://autre.test').read()).toBeNull();
  });

  it('n’écrit jamais le code d’accès, seulement l’adresse', async () => {
    await keep(copyAt(), activeProgram, profile);

    const content = await testFile().text();
    expect(Object.keys(JSON.parse(content) as object).sort()).toEqual(
      ['active', 'pains', 'profile', 'savedAt', 'server', 'version'].sort(),
    );
  });

  it('sans Réglages, rien n’est gardé ni lu', async () => {
    const none = copyAt(SAVED, null);

    await keep(none, activeProgram, profile);

    expect(testFile().exists).toBe(false);
    await keep(copyAt(), activeProgram, profile);
    expect(await none.read()).toBeNull();
  });
});

describe('écriture atomique', () => {
  it('écrit dans un fichier temporaire, puis le met à la place de la copie', async () => {
    // Where each write goes, as it is called: a move changes the file's address afterwards.
    const written: string[] = [];
    const original = Reflect.get<File, 'write'>(File.prototype, 'write');
    jest.spyOn(File.prototype, 'write').mockImplementation(function (this: File, ...args) {
      written.push(this.uri);
      return Reflect.apply(original, this, args);
    });
    await keep(copyAt(), noProgram, null);
    await keep(copyAt(), activeProgram, profile);

    expect(written).toEqual([tempFile().uri, tempFile().uri]);
    expect(tempFile().exists).toBe(false);
    expect(await copyAt().read()).toMatchObject({ active: activeProgram });
  });

  it('une écriture interrompue (fichier temporaire à moitié écrit) laisse la bonne copie', async () => {
    await keep(copyAt(), activeProgram, profile);
    await tempFile().write(fileContent(noProgram).slice(0, 40));

    expect(await copyAt().read()).toMatchObject({ active: activeProgram });
  });

  it('interrompue entre le retrait de l’ancienne copie et le déplacement, la nouvelle se lit', async () => {
    await tempFile().write(fileContent(noProgram));

    expect(await copyAt().read()).toMatchObject({ active: noProgram });
  });
});

describe('fraîcheur', () => {
  it('une lecture commencée avant celle de la copie en place ne la remplace pas', async () => {
    const copy = copyAt();
    const slowPage = copy.startRead();
    const session = copy.startRead();

    await copy.keepWeek(session, noProgram, null);
    await copy.keepWeek(slowPage, activeProgram, profile);

    expect(await copy.read()).toMatchObject({ active: noProgram });
  });

  it('les lectures qui finissent dans leur ordre se remplacent', async () => {
    const copy = copyAt();
    const first = copy.startRead();
    await copy.keepWeek(first, noProgram, null);

    await copy.keepWeek(copy.startRead(), activeProgram, profile);

    expect(await copy.read()).toMatchObject({ active: activeProgram });
  });

  it('deux copies lancées de suite s’écrivent dans l’ordre : la dernière reste', async () => {
    const copy = copyAt();
    const first = copy.startRead();
    const second = copy.startRead();

    void copy.keepWeek(first, activeProgram, profile);
    await copy.keepWeek(second, noProgram, null);

    expect(await copy.read()).toMatchObject({ active: noProgram });
  });
});

describe('les douleurs suivies, pour le ressenti et le Profil sans réseau (#463)', () => {
  it('garde les douleurs lues ; sans douleurs lues, garde celles de la copie précédente', async () => {
    await keep(copyAt(), activeProgram, profile, [knee, back]);
    expect(await copyAt().read()).toMatchObject({ pains: [knee, back] });

    await keep(copyAt(), activeProgram, profile);

    expect(await copyAt().read()).toMatchObject({ pains: [knee, back] });
  });

  it('une copie d’avant les douleurs se lit, sans douleurs lues', async () => {
    await testFile().write(fileContent(activeProgram));

    expect(await copyAt().read()).toMatchObject({ active: activeProgram, pains: null });
  });
});

describe('ce que le serveur a pris, reporté dans la copie (#463)', () => {
  it('une série prise entre dans sa séance, à la place de la même série ; l’heure de la copie reste', async () => {
    const withOne = {
      ...activeProgram,
      sessions: activeProgram.sessions.map((one) =>
        one.id === wednesdayGym.id ? { ...one, setLogs: [squatSetDone(1, 8, 14)] } : one,
      ),
    };
    await keep(copyAt(), withOne, profile);
    const later = copyAt(new Date('2026-12-30T19:00:00.000Z'));

    await later.keepSet(wednesdayGym.id, squatSetDone(1, 10, 16));
    await later.keepSet(wednesdayGym.id, squatSetDone(2, 9, 16));

    const kept = await copyAt().read();
    expect(kept?.savedAt).toBe(SAVED.toISOString());
    expect(kept?.active.sessions.find((one) => one.id === wednesdayGym.id)?.setLogs).toEqual([
      squatSetDone(1, 10, 16),
      squatSetDone(2, 9, 16),
    ]);
  });

  it('une séance répondue remplace la sienne ; les autres restent', async () => {
    await keep(copyAt(), activeProgram, profile);
    const done = { ...wednesdayGym, status: 'done' as const };

    await copyAt().keepSession(done);

    const kept = await copyAt().read();
    expect(kept?.active.sessions).toEqual(
      activeProgram.sessions.map((one) => (one.id === done.id ? done : one)),
    );
  });

  it('sans copie, ou pour une séance qu’elle ne tient pas, rien n’est écrit', async () => {
    await copyAt().keepSet(wednesdayGym.id, squatSetDone(1, 10, 16));
    expect(testFile().exists).toBe(false);

    await keep(copyAt(), noProgram, null);
    await copyAt().keepSession({ ...wednesdayGym, status: 'done' });
    expect(await copyAt().read()).toMatchObject({ active: noProgram });
  });

  it('une lecture commencée avant le report ne l’efface pas', async () => {
    const copy = copyAt();
    await keep(copy, activeProgram, profile);
    const slow = copy.startRead();

    await copy.keepSet(wednesdayGym.id, squatSetDone(1, 10, 16));
    await copy.keepWeek(slow, activeProgram, profile);

    const kept = await copy.read();
    expect(kept?.active.sessions.find((one) => one.id === wednesdayGym.id)?.setLogs).toEqual([
      squatSetDone(1, 10, 16),
    ]);
  });
});
