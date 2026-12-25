import { File, Paths } from 'expo-file-system';

import { createWeekCopy, weekCopyFile } from '../../src/training/weekCopy';
import { activeProgram, noProgram, profile, squatSetDone, wednesdayGym } from '../trainingFixtures';

/** Wednesday 30 December 2026, 18:02 UTC: when the copy is kept. */
const SAVED = new Date('2026-12-30T18:02:00.000Z');

function testFile(): File {
  return new File(Paths.document, 'test-week.json');
}

function copyAt(date: Date = SAVED) {
  return createWeekCopy(testFile, () => date);
}

beforeEach(() => {
  const file = testFile();
  if (file.exists) file.delete();
});

describe('copie de la semaine (#463)', () => {
  it('sans fichier, il n’y a pas de copie', async () => {
    expect(await copyAt().read()).toBeNull();
  });

  it('garde la semaine et le profil, avec l’heure de la copie, et les relit', async () => {
    const copy = copyAt();

    await copy.keepWeek(activeProgram, profile);

    expect(await copy.read()).toEqual({
      savedAt: SAVED.toISOString(),
      active: activeProgram,
      profile,
    });
    // Un fichier JSON lisible, dans le dossier de l'appli.
    expect(JSON.parse(await testFile().text())).toMatchObject({ version: 1 });
  });

  it('une nouvelle lecture remplace la copie', async () => {
    await copyAt().keepWeek(activeProgram, profile);
    const later = new Date('2026-12-31T07:30:00.000Z');

    await copyAt(later).keepWeek(noProgram, null);

    expect(await copyAt().read()).toEqual({
      savedAt: later.toISOString(),
      active: noProgram,
      profile: null,
    });
  });

  it('sans profil lu, garde celui de la copie précédente', async () => {
    await copyAt().keepWeek(activeProgram, profile);
    const done = {
      ...activeProgram,
      sessions: activeProgram.sessions.map((one) =>
        one.id === wednesdayGym.id ? { ...one, setLogs: [squatSetDone(1, 8, 14)] } : one,
      ),
    };

    await copyAt().keepWeek(done);

    expect(await copyAt().read()).toMatchObject({ active: done, profile });
  });

  it('sans profil lu ni copie précédente, le profil est absent', async () => {
    await copyAt().keepWeek(activeProgram);

    expect(await copyAt().read()).toMatchObject({ profile: null });
  });

  it.each([
    ['du texte qui n’est pas du JSON', 'pas du json {'],
    ['un JSON d’une autre forme', JSON.stringify({ version: 1, active: { program: 3 } })],
    [
      'une autre version',
      JSON.stringify({ version: 2, savedAt: SAVED.toISOString(), active: activeProgram, profile }),
    ],
    [
      'une semaine que les schémas refusent',
      JSON.stringify({
        version: 1,
        savedAt: SAVED.toISOString(),
        // Une séance d'une autre semaine que celle annoncée.
        active: { ...activeProgram, currentWeek: 2 },
        profile,
      }),
    ],
  ])('un fichier abîmé (%s) équivaut à aucune copie', async (_name, content) => {
    await testFile().write(content);

    expect(await copyAt().read()).toBeNull();
  });

  it('un fichier abîmé est remplacé par la lecture suivante', async () => {
    await testFile().write('abîmé');

    await copyAt().keepWeek(activeProgram, profile);

    expect(await copyAt().read()).toMatchObject({ active: activeProgram });
  });

  it('un fichier qui ne s’écrit pas ne fait rien échouer', async () => {
    const broken = createWeekCopy(
      () => {
        throw new Error('disque plein');
      },
      () => SAVED,
    );

    await expect(broken.keepWeek(activeProgram, profile)).resolves.toBeUndefined();
    await expect(broken.read()).resolves.toBeNull();
  });

  it('deux copies de suite s’écrivent dans l’ordre : la dernière reste', async () => {
    const copy = copyAt();

    void copy.keepWeek(activeProgram, profile);
    await copy.keepWeek(noProgram, null);

    expect(await copy.read()).toMatchObject({ active: noProgram });
  });

  it('le fichier de l’appli est dans son dossier de documents', () => {
    expect(weekCopyFile().uri).toBe(`${Paths.document.uri}training-week.json`);
  });
});
