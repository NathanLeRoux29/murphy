import { MAX_SESSIONS_READ_PER_WEEK, MAX_TRAINING_PAINS } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import {
  gym,
  LUNGE_ID,
  PROFILE,
  ROW_ID,
  run,
  trainingBench,
  UNKNOWN_ID,
  type TrainingBench,
} from '../../test/trainingTools.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import { createToolRegistry, toSdkTools } from './registry.js';
import {
  createTrainingProgramTool,
  createTrainingWeekTool,
  TRAINING_PROGRAM_TOOL_NAME,
  TRAINING_WEEK_TOOL_NAME,
} from './trainingPlan.js';

/** A program from Monday 14 December, its first week a gym session and a run. */
function programArgs(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Remise en forme → trail 25 km',
    goal: 'Courir un trail de 25 km',
    startDay: '2026-12-14',
    weeks: 12,
    phases: [
      {
        name: 'Reprise',
        startWeek: 1,
        endWeek: 3,
        focus: 'Courir sans douleur, 3 fois par semaine.',
      },
      {
        name: 'Développement',
        startWeek: 4,
        endWeek: 10,
        focus: 'On monte le volume de course d’environ 10 % par semaine.',
      },
      {
        name: 'Affûtage',
        startWeek: 11,
        endWeek: 12,
        focus: 'On baisse le volume avant le trail.',
      },
    ],
    profile: PROFILE,
    sessions: [gym(), run()],
    painZones: ['Genou droit'],
    ...overrides,
  };
}

describe('the planning tools of the training', () => {
  it('are write tools without bubble, which the registry accepts', () => {
    const tools = [createTrainingProgramTool(), createTrainingWeekTool()];
    expect(tools.map((tool) => [tool.name, tool.kind, tool.labels.length])).toEqual([
      [TRAINING_PROGRAM_TOOL_NAME, 'write', 0],
      [TRAINING_WEEK_TOOL_NAME, 'write', 0],
    ]);
    expect(TRAINING_PROGRAM_TOOL_NAME).toBe('training_program_propose');
    expect(TRAINING_WEEK_TOOL_NAME).toBe('training_week_propose');
    expect(createToolRegistry(tools).all()).toEqual(tools);
  });

  describe('training_program_propose', () => {
    let bench: TrainingBench;
    beforeEach(() => {
      bench = trainingBench(createTrainingProgramTool());
    });
    afterEach(() => {
      bench.close();
    });

    it('proposes « Créer le programme », its card holding what confirming writes', async () => {
      const { result, action } = await bench.call(programArgs());
      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(action?.state).toBe('pending');
      expect(action?.proposal.title).toBe('Créer le programme');
      expect(action?.proposal.training).toEqual({
        kind: 'program',
        ...programArgs(),
        addedPainZones: ['Genou droit'],
        profileReplaced: false,
      });
      const { detail } = action?.proposal ?? { detail: '' };
      for (const part of [
        'Remise en forme → trail 25 km',
        'Objectif : Courir un trail de 25 km',
        '12 semaines à partir du lun. 14 déc. · 3 phases :\n' +
          '- Reprise (semaines 1 à 3) : Courir sans douleur, 3 fois par semaine.\n' +
          '- Développement (semaines 4 à 10) : On monte le volume de course d’environ 10 % par ' +
          'semaine.\n' +
          '- Affûtage (semaines 11 à 12) : On baisse le volume avant le trail.\n',
        'Semaine 1, du lundi 14 au dimanche 20 décembre : 2 séances',
        'jeu. 17 déc., 18 h 30 · Salle · bas du corps (60 min)',
        'sam. 19 déc. · Footing (45 min)',
        'Renfo ciblé : Genou droit',
        'Bilan chaque dimanche à 19 h',
      ]) {
        expect(detail).toContain(part);
      }
      // Nothing is written before the owner confirms.
      expect(bench.db.training.activeProgram()).toBeUndefined();
    });

    it('lists on its card all that confirming writes: profile, pains added, program archived', async () => {
      bench.db.training.createPain({ zone: 'genou droit' });
      bench.seedProgram();
      bench.db.training.putProfile(PROFILE);
      const { action } = await bench.call(
        programArgs({
          painZones: ['Genou droit', 'Bas du dos'],
          profile: {
            ...PROFILE,
            goalDay: '2027-06-12',
            equipment: ['salle', 'haltères'],
            availability: { ...PROFILE.availability, excludedWeekdays: [3, 5] },
          },
        }),
      );
      const { detail } = action?.proposal ?? { detail: '' };
      for (const part of [
        'Objectif du profil : Remise en forme, puis un trail',
        'Date visée : sam. 12 juin 2027',
        'Matériel : salle, haltères',
        'Jours exclus : mercredi, vendredi',
        'Douleurs suivies ajoutées : Bas du dos',
        'Le profil est enregistré à la place du précédent.',
        '« Remise en forme » sera archivé.',
      ]) {
        expect(detail).toContain(part);
      }
      // The same on the card the app draws: the program archived, the pains added, the profile
      // replaced.
      expect(action?.proposal.training).toMatchObject({
        kind: 'program',
        archivedTitle: 'Remise en forme',
        addedPainZones: ['Bas du dos'],
        profileReplaced: true,
      });
    });

    it('counts one week, one phase week and one session a week in the singular', async () => {
      const { action } = await bench.call(
        programArgs({
          weeks: 1,
          phases: [{ name: 'Reprise', startWeek: 1, endWeek: 1, focus: 'Reprendre doucement.' }],
          profile: { ...PROFILE, availability: { ...PROFILE.availability, sessionsPerWeek: 1 } },
          sessions: [gym()],
        }),
      );
      const { detail } = action?.proposal ?? { detail: '' };
      expect(detail).toContain(
        '1 semaine à partir du lun. 14 déc. · 1 phase :\n- Reprise (semaine 1) : Reprendre doucement.',
      );
      expect(detail).toContain('Profil : niveau débutant · 1 séance par semaine ·');
      expect(detail).not.toMatch(/1 semaines|1 séances|semaines 1 à 1/u);
    });

    it('refuses a phase without what it works on, or one too long, giving the reason (#460)', async () => {
      const [reprise, ...others] = programArgs().phases;
      if (reprise === undefined) throw new Error('No phase.');
      const { name, startWeek, endWeek } = reprise;
      const refused = async (phase: Record<string, unknown>) =>
        (await bench.call(programArgs({ phases: [phase, ...others] }))).result;

      // Without it: the path says it, the schema the model sees wants it.
      expect(await refused({ name, startWeek, endWeek })).toEqual({
        ok: false,
        error: 'Invalid arguments: phases.0.focus',
      });
      const reason =
        'Invalid arguments: phases.0.focus: What the phase works on: one sentence of 160 ' +
        'characters at most, never empty.';
      expect(await refused({ ...reprise, focus: ' \u200B ' })).toEqual({
        ok: false,
        error: reason,
      });
      expect(await refused({ ...reprise, focus: 'a'.repeat(161) })).toEqual({
        ok: false,
        error: reason,
      });
      // 160 characters once cleaned: taken.
      const { action } = await bench.call(
        programArgs({ phases: [{ ...reprise, focus: `  ${'a'.repeat(160)}\n` }, ...others] }),
      );
      expect(action?.proposal.training).toMatchObject({
        phases: [{ name: 'Reprise', focus: 'a'.repeat(160) }, {}, {}],
      });
    });

    it('tells the model what a phase works on, in French: the volume in it, no session, no date', async () => {
      const schema = JSON.stringify(
        await asSchema(
          toSdkTools([createTrainingProgramTool()], toolContext())[TRAINING_PROGRAM_TOOL_NAME]
            ?.inputSchema,
        ).jsonSchema,
      );
      expect(schema).toContain(
        'focus : ce que la phase travaille, en une phrase de 160 caractères au plus',
      );
      expect(schema).toContain('environ 10 % par semaine');
      expect(schema).toContain('ni séance, ni date');
    });

    it('archives nothing and adds no pain on its card when there is none to', async () => {
      const { action } = await bench.call(programArgs({ painZones: [] }));
      const { detail } = action?.proposal ?? { detail: '' };
      expect(detail).toContain('Matériel : salle');
      expect(detail).not.toContain('archivé');
      expect(detail).not.toContain('Douleurs suivies ajoutées');
      expect(detail).not.toContain('Jours exclus');
      expect(detail).not.toContain('Date visée');
      const card = action?.proposal.training;
      expect(card).toMatchObject({ kind: 'program', addedPainZones: [], profileReplaced: false });
      expect(detail).toContain('Le profil est enregistré.');
      expect(card).not.toHaveProperty('archivedTitle');
    });

    it('writes the profile, the pains not followed yet and the program on confirmation', async () => {
      const knee = bench.db.training.createPain({ zone: 'genou droit' });
      const { action } = await bench.call(
        programArgs({ painZones: ['Genou droit', 'Bas du dos'] }),
      );
      expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Programme créé' } });
      const program = bench.db.training.activeProgram();
      expect(program).toMatchObject({ title: 'Remise en forme → trail 25 km', weeks: 12 });
      expect(bench.db.training.week(program?.id ?? '', 1)).toHaveLength(2);
      expect(bench.db.training.getProfile()).toMatchObject({ goal: PROFILE.goal });
      expect(bench.db.training.listPains().map((pain) => pain.zone)).toEqual([
        knee.zone,
        'Bas du dos',
      ]);
    });

    it('refuses an exercise the catalog does not hold', async () => {
      const unknown = gym({
        exercises: [{ ...nthExercise(gym(), 0), exerciseId: UNKNOWN_ID }],
      });
      const { result, action } = await bench.call(programArgs({ sessions: [unknown] }));
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining('exercise_search') as unknown,
      });
      expect(action).toBeUndefined();
    });

    it('refuses an exercise of the catalog without drawings, a free one still planned (#394)', async () => {
      const undrawn = gym({
        exercises: [{ ...nthExercise(gym(), 0), exerciseId: ROW_ID, name: 'Rowing' }],
      });
      const { result, action } = await bench.call(programArgs({ sessions: [undrawn] }));
      expect(result).toMatchObject({ ok: false });
      const { error } = result as { error: string };
      expect(error).toContain('without drawings');
      expect(error).toContain(`« Rowing » (${ROW_ID})`);
      expect(error).toContain('exercise_search');
      expect(error).toContain('hasImages');
      expect(error).toContain('exerciseId null');
      expect(action).toBeUndefined();
      // The same exercise planned free is proposed, as before: the way out when no variant fits.
      const free = gym({
        exercises: [{ ...nthExercise(gym(), 0), exerciseId: null, name: 'Rowing' }],
      });
      expect((await bench.call(programArgs({ sessions: [free] }))).result).toEqual({
        ok: true,
        value: ACTION_PROPOSED,
      });
    });

    it('plans a stretch of free-exercise-db: its photos count as drawings (#395)', async () => {
      const stretchId = '00000000-0000-4000-8000-0000000057e7';
      bench.db.exercises.save([
        {
          exercise: {
            id: stretchId,
            slug: 'fedb-cat-stretch',
            name: 'Étirement du chat',
            translated: true,
            primaryMuscles: ['bas du dos (lombaires)'],
            secondaryMuscles: [],
            equipment: ['poids du corps'],
            level: 'beginner',
            source: 'free-exercise-db',
            steps: ['Mets-toi à quatre pattes au sol.'],
            mistakes: [],
            images: {
              start: 'exercises/fedb-cat-stretch-start.jpg',
              end: 'exercises/fedb-cat-stretch-end.jpg',
            },
            license: 'Unlicense',
          },
          english: null,
        },
      ]);
      const stretched = gym({
        exercises: [{ ...nthExercise(gym(), 0), exerciseId: stretchId, name: 'Étirement du chat' }],
      });
      expect((await bench.call(programArgs({ sessions: [stretched] }))).result).toEqual({
        ok: true,
        value: ACTION_PROPOSED,
      });
    });

    it('refuses what the store would refuse, with its message', async () => {
      const squat = nthExercise(gym(), 0);
      const twice = await bench.call(
        programArgs({ sessions: [gym({ exercises: [squat, { ...squat, sets: 2 }] })] }),
      );
      expect(twice.result).toMatchObject({
        ok: false,
        error: expect.stringContaining("Un exercice ne figure qu'une fois par séance") as unknown,
      });
      const full = await bench.call(
        programArgs({ sessions: [gym(), gym({ title: 'Deux' }), gym({ title: 'Trois' })] }),
      );
      expect(full.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('Un jour compte 2 séances au plus.') as unknown,
      });
      const outside = await bench.call(programArgs({ sessions: [gym({ day: '2026-12-21' })] }));
      expect(outside.result).toMatchObject({ ok: false });
      for (let i = 0; i < MAX_TRAINING_PAINS; i++) {
        bench.db.training.createPain({ zone: `Zone ${String(i)}` });
      }
      const pains = await bench.call(programArgs());
      expect(pains.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('30 douleurs') as unknown,
      });
      expect(bench.db.training.activeProgram()).toBeUndefined();
    });

    it('refuses a session before today, and a first week already past', async () => {
      const past = await bench.call(programArgs({ sessions: [gym({ day: '2026-12-15' })] }));
      expect(past.result).toMatchObject({
        ok: false,
        error: expect.stringContaining("avant aujourd'hui") as unknown,
      });
      const old = await bench.call(
        programArgs({ startDay: '2026-12-07', sessions: [gym({ day: '2026-12-13' })] }),
      );
      expect(old.result).toMatchObject({ ok: false });
    });

    it('reads the first week from Monday to Sunday: to the Sunday after from a Saturday', async () => {
      // From Saturday 12 December, week 1 runs to Sunday 20: not past, a session on the 20th in it.
      const { action } = await bench.call(
        programArgs({ startDay: '2026-12-12', sessions: [gym({ day: '2026-12-20' })] }),
      );
      expect(action?.proposal.detail).toContain(
        'Semaine 1, du samedi 12 au dimanche 20 décembre : 1 séance',
      );
      // From Thursday 10 December, week 1 ended on Sunday 13: past.
      const past = await bench.call(
        programArgs({ startDay: '2026-12-10', sessions: [gym({ day: '2026-12-16' })] }),
      );
      expect(past.result).toMatchObject({
        ok: false,
        error: expect.stringContaining(
          'La première semaine du programme est déjà passée',
        ) as unknown,
      });
    });

    it('refuses a profile the route would refuse, before anything', async () => {
      const { result } = await bench.call(
        programArgs({ profile: { ...PROFILE, availability: { sessionsPerWeek: 0 } } }),
      );
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining('Invalid') as unknown,
      });
    });

    it('fails as changed when the base no longer takes the program', async () => {
      const { action } = await bench.call(programArgs());
      for (let i = 0; i < MAX_TRAINING_PAINS; i++) {
        bench.db.training.createPain({ zone: `Zone ${String(i)}` });
      }
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.activeProgram()).toBeUndefined();
      expect(bench.db.training.getProfile()).toBeUndefined();
    });

    it('fails as changed when an exercise is no longer in the catalog at confirmation', async () => {
      const tool = createTrainingProgramTool();
      const args = programArgs({
        sessions: [gym({ exercises: [{ ...nthExercise(gym(), 0), exerciseId: UNKNOWN_ID }] })],
      });
      const result = await tool.execute(
        tool.parameters.parse({ ...args, target: { activeProgramId: null } }),
        toolContext({ db: bench.db, actionId: '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f' }),
      );
      expect(result).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.activeProgram()).toBeUndefined();
    });

    it('fails as changed when a session, or the first week, is past at confirmation', async () => {
      const { action } = await bench.call(programArgs());
      bench.travel('2026-12-18T12:00:00.000Z');
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      const later = await bench.call(programArgs({ sessions: [run()] }));
      bench.travel('2026-12-21T12:00:00.000Z');
      expect(await bench.confirm(later.action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.activeProgram()).toBeUndefined();
    });

    it('never lets the model name the program it replaces, which the server freezes', async () => {
      const tool = createTrainingProgramTool();
      const schema = (await asSchema(
        toSdkTools([tool], toolContext())[TRAINING_PROGRAM_TOOL_NAME]?.inputSchema,
      ).jsonSchema) as { properties: Record<string, unknown> };
      expect(Object.keys(schema.properties)).not.toContain('target');
      const { action } = await bench.call(programArgs());
      expect(action?.proposal.training).toEqual({
        kind: 'program',
        ...programArgs(),
        addedPainZones: ['Genou droit'],
        profileReplaced: false,
      });
    });

    it('fails as changed when another program became active since the card', async () => {
      const { action } = await bench.call(programArgs());
      bench.seedProgram();
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.activeProgram()?.title).toBe('Remise en forme');
    });

    it('never writes the program twice: confirmed again after a stop, then reviewed, it is done', async () => {
      const { action } = await bench.call(programArgs());
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const created = bench.db.training.activeProgram();
      // The server stopped before the action was finished: the owner confirms it again.
      expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Programme créé' } });
      expect(await bench.confirm(await bench.review(action))).toEqual({
        ok: true,
        value: { label: 'Programme créé' },
      });
      expect(bench.db.training.activeProgram()).toEqual(created);
    });
  });

  describe('training_week_propose', () => {
    let bench: TrainingBench;
    beforeEach(() => {
      bench = trainingBench(createTrainingWeekTool());
    });
    afterEach(() => {
      bench.close();
    });

    const changes = [{ tone: 'up', text: 'Sortie longue : 45 min → 1 h' }];
    /** The gym session of the seeded week as a card shows it. */
    const gymCard = (id: string) => ({
      id,
      weekNumber: 1,
      type: 'gym',
      title: 'Salle · bas du corps',
      day: '2026-12-17',
      time: '18:30',
    });
    const runCard = (id: string) => ({
      id,
      weekNumber: 1,
      type: 'run',
      title: 'Footing',
      day: '2026-12-19',
      time: null,
    });

    it('freezes a week of up to 20 sessions: a long first week a former program held more than 14 in', () => {
      const print = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
          updatedAt: '2026-12-16T12:00:00.000Z',
          status: 'planned',
        }));
      const args = (count: number) => ({
        target: { programId: UNKNOWN_ID, from: '2026-12-21', week: print(count) },
        weekNumber: 1,
        sessions: [],
        changes: [],
      });
      const { parameters } = createTrainingWeekTool();
      expect(parameters.safeParse(args(MAX_SESSIONS_READ_PER_WEEK)).success).toBe(true);
      expect(parameters.safeParse(args(MAX_SESSIONS_READ_PER_WEEK + 1)).success).toBe(false);
    });

    it('never lets the model name the program, which the server freezes', async () => {
      const tool = createTrainingWeekTool();
      const schema = (await asSchema(
        toSdkTools([tool], toolContext())[TRAINING_WEEK_TOOL_NAME]?.inputSchema,
      ).jsonSchema) as { properties: Record<string, unknown> };
      expect(Object.keys(schema.properties).sort()).toEqual([
        'changes',
        'postponed',
        'sessions',
        'weekNumber',
      ]);
    });

    it('proposes « Semaine N » from today on, listing itself the sessions it removes', async () => {
      const { gymId, runId } = bench.seedProgram();
      const sessions = [run({ day: '2026-12-20', title: 'Sortie longue', plannedMinutes: 60 })];
      const { result, action } = await bench.call({ weekNumber: 1, sessions, changes });
      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(action?.proposal.title).toBe('Semaine 1');
      expect(action?.proposal.training).toEqual({
        kind: 'week',
        weekNumber: 1,
        startDay: '2026-12-16',
        endDay: '2026-12-20',
        sessions,
        changes,
        postponed: [],
        removed: [gymCard(gymId), runCard(runId)],
        revised: [],
      });
      for (const part of [
        'Du mer. 16 déc. au dim. 20 déc.',
        '+ Sortie longue : 45 min → 1 h',
        '− Salle · bas du corps (jeu. 17 déc., 18 h 30) : retirée',
        '− Footing (sam. 19 déc.) : retirée',
        'dim. 20 déc. · Sortie longue (60 min)',
        'Les séances déjà faites ou sautées restent',
      ]) {
        expect(action?.proposal.detail).toContain(part);
      }
    });

    it('replaces the sessions planned of the week on confirmation', async () => {
      const { programId, gymId } = bench.seedProgram();
      const { action } = await bench.call({
        weekNumber: 1,
        sessions: [run({ day: '2026-12-20', title: 'Sortie longue' })],
        changes,
      });
      expect(await bench.confirm(action)).toEqual({
        ok: true,
        value: { label: 'Semaine 1 validée' },
      });
      expect(bench.db.training.week(programId, 1).map((session) => session.title)).toEqual([
        'Sortie longue',
      ]);
      expect(bench.db.training.getSession(gymId)).toBeUndefined();
    });

    it('postpones the sessions named to the week after, and keeps those planned again', async () => {
      const { programId, gymId, runId } = bench.seedProgram();
      const { action } = await bench.call({
        weekNumber: 1,
        sessions: [run()],
        postponed: [gymId],
        changes: [],
      });
      expect(action?.proposal.training).toMatchObject({
        postponed: [gymCard(gymId)],
        removed: [],
      });
      expect(action?.proposal.detail).toContain(
        '→ Salle · bas du corps (jeu. 17 déc., 18 h 30) : reportée en semaine 2',
      );
      expect(action?.proposal.detail).not.toContain('retirée');
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)).toMatchObject({
        weekNumber: 2,
        day: '2026-12-24',
      });
      expect(bench.db.training.getSession(runId)).toBeUndefined();
      expect(bench.db.training.week(programId, 1).map((session) => session.title)).toEqual([
        'Footing',
      ]);
    });

    it('lists itself what changes in a session kept, and nothing for one kept as it is', async () => {
      const { gymId, runId } = bench.seedProgram();
      const squat = nthExercise(gym(), 0);
      const kept = gym({
        time: '19:00',
        plannedMinutes: 75,
        exercises: [
          { ...squat, sets: 8, loadKg: 40, restSeconds: 120 },
          { ...squat, exerciseId: LUNGE_ID, name: 'Fente avant', loadKg: null },
        ],
      });
      const { action } = await bench.call({ weekNumber: 1, sessions: [kept, run()], changes: [] });
      const revised = [
        'Salle · bas du corps : heure 18 h 30 → 19 h',
        'Salle · bas du corps : 60 min → 75 min',
        'Squat avec haltères : 3 × 10 à 16 kg → 8 × 10 à 40 kg',
        'Squat avec haltères : repos 90 s → 120 s',
        'Salle · bas du corps : Gainage retiré',
        'Salle · bas du corps : Fente avant ajouté (3 × 10)',
      ];
      expect(action?.proposal.training).toMatchObject({ postponed: [], removed: [], revised });
      for (const line of revised) expect(action?.proposal.detail).toContain(`~ ${line}`);
      expect(action?.proposal.detail).not.toContain('Footing :');
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)).toBeUndefined();
      expect(bench.db.training.getSession(runId)).toBeUndefined();
    });

    it('refuses an exercise without drawings newly chosen, never one the week already plans (#394)', async () => {
      const squat = nthExercise(gym(), 0);
      const withRow = (sets: number, day = '2026-12-17') =>
        gym({
          day,
          exercises: [{ ...squat, exerciseId: ROW_ID, name: 'Rowing buste penché', sets }],
        });
      // Planned before the rule in the first week.
      bench.seedProgram([withRow(3), run()]);
      // Chosen for the week after, which plans nothing yet: refused.
      const chosen = await bench.call({
        weekNumber: 2,
        sessions: [withRow(3, '2026-12-24')],
        changes,
      });
      expect(chosen.result).toMatchObject({ ok: false });
      expect((chosen.result as { error: string }).error).toContain('without drawings');
      expect(chosen.action).toBeUndefined();
      // Already planned in the week, it stays when the week is proposed again.
      const { result, action } = await bench.call({
        weekNumber: 1,
        sessions: [withRow(4), run()],
        changes: [],
      });
      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
    });

    it('lists the blocks of a run kept but revised', async () => {
      bench.seedProgram();
      const block = run().runBlocks[0];
      if (block === undefined) throw new Error('No block.');
      const { action } = await bench.call({
        weekNumber: 1,
        sessions: [gym(), run({ runBlocks: [{ ...block, durationSeconds: 3_000 }] })],
        changes: [],
      });
      expect(action?.proposal.training).toMatchObject({
        revised: ['Footing : blocs de course revus (1 bloc)'],
      });
    });

    it('refuses a block with a duration and a distance, giving the reason (#460)', async () => {
      bench.seedProgram();
      const block = run().runBlocks[0];
      if (block === undefined) throw new Error('No block.');
      const { result, action } = await bench.call({
        weekNumber: 1,
        sessions: [gym(), run({ runBlocks: [block, { ...block, distanceMeters: 400 }] })],
        changes,
      });
      expect(result).toEqual({
        ok: false,
        error:
          'Invalid arguments: sessions.1.runBlocks.1: A block has a duration or a distance, ' +
          'one of the two.',
      });
      expect(action).toBeUndefined();
    });

    it('tells the model the rules of a block, which its schema cannot show (#460)', async () => {
      const schema = JSON.stringify(
        await asSchema(
          toSdkTools([createTrainingWeekTool()], toolContext())[TRAINING_WEEK_TOOL_NAME]
            ?.inputSchema,
        ).jsonSchema,
      );
      expect(schema).toContain('durationSeconds or distanceMeters, never both');
      expect(schema).toContain('paceMinSecondsPerKm at most paceMaxSecondsPerKm');
    });

    it('refuses a week that changes nothing, and a session both postponed and kept', async () => {
      const { gymId } = bench.seedProgram();
      const same = await bench.call({ weekNumber: 1, sessions: [gym(), run()], changes: [] });
      expect(same.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('ne change rien') as unknown,
      });
      const both = await bench.call({
        weekNumber: 1,
        sessions: [gym(), run()],
        postponed: [gymId],
        changes,
      });
      expect(both.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('à la fois reportée et prévue de nouveau') as unknown,
      });
      expect(both.action).toBeUndefined();
    });

    it('refuses to postpone a session not planned in the week, or past the last week', async () => {
      const { programId } = bench.seedProgram();
      const unknown = await bench.call({
        weekNumber: 1,
        sessions: [],
        postponed: [UNKNOWN_ID],
        changes,
      });
      expect(unknown.result).toMatchObject({
        ok: false,
        error: expect.stringContaining("n'est pas une séance prévue de cette semaine") as unknown,
      });
      const [last] = bench.db.training.replaceWeek(
        programId,
        4,
        [gym({ day: '2027-01-07' })],
        '2026-12-16',
      );
      const beyond = await bench.call({
        weekNumber: 4,
        sessions: [],
        postponed: [last?.id ?? ''],
        changes,
      });
      expect(beyond.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('dernière semaine du programme') as unknown,
      });
    });

    it('proposes the week after, from its first day', async () => {
      bench.seedProgram();
      const { action } = await bench.call({
        weekNumber: 2,
        sessions: [gym({ day: '2026-12-22' })],
        changes,
      });
      expect(action?.proposal.training).toMatchObject({
        startDay: '2026-12-21',
        endDay: '2026-12-27',
      });
    });

    it('refuses without a program, past the program, a week past, a session before today', async () => {
      const none = await bench.call({ weekNumber: 1, sessions: [], changes });
      expect(none.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('no active program') as unknown,
      });
      bench.seedProgram();
      const after = await bench.call({ weekNumber: 5, sessions: [], changes });
      expect(after.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('Semaine introuvable') as unknown,
      });
      const before = await bench.call({
        weekNumber: 1,
        sessions: [gym({ day: '2026-12-15' })],
        changes,
      });
      expect(before.result).toMatchObject({
        ok: false,
        error: expect.stringContaining("avant aujourd'hui") as unknown,
      });
      const unknown = await bench.call({
        weekNumber: 1,
        sessions: [gym({ exercises: [{ ...nthExercise(gym(), 0), exerciseId: UNKNOWN_ID }] })],
        changes,
      });
      expect(unknown.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('exercise_search') as unknown,
      });
    });

    it('fails as changed when another program took the place of the one proposed', async () => {
      const { programId } = bench.seedProgram();
      const { action } = await bench.call({ weekNumber: 2, sessions: [], changes });
      bench.seedProgram();
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.getProgram(programId)?.status).toBe('archived');
    });

    it('fails as changed when a session of the week was noted, done or adjusted since', async () => {
      const since: ((ids: { gymId: string; runId: string }) => unknown)[] = [
        ({ gymId }) =>
          bench.db.training.logSet(gymId, {
            sessionExerciseId: bench.db.training.getSession(gymId)?.exercises[0]?.id ?? '',
            setNumber: 1,
            reps: 10,
            loadKg: 16,
            durationSeconds: null,
          }),
        ({ runId }) => bench.db.training.logRun(runId, { durationSeconds: 1_800 }),
        ({ gymId }) => bench.db.training.adjustSession(gymId, { plannedMinutes: 50 }),
      ];
      for (const change of since) {
        const { programId, gymId, runId } = bench.seedProgram();
        const { action } = await bench.call({ weekNumber: 1, sessions: [], changes });
        change({ gymId, runId });
        expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
        expect(bench.db.training.week(programId, 1).map((session) => session.id)).toEqual([
          gymId,
          runId,
        ]);
      }
    });

    it('fails as changed when another week card was confirmed first, or a day passed', async () => {
      const { programId } = bench.seedProgram();
      const first = await bench.call({ weekNumber: 1, sessions: [run()], changes });
      const second = await bench.call({ weekNumber: 1, sessions: [], changes });
      expect(await bench.confirm(first.action)).toMatchObject({ ok: true });
      expect(await bench.confirm(second.action)).toMatchObject({ ok: false, failure: 'changed' });
      const later = await bench.call({ weekNumber: 1, sessions: [run()], changes });
      bench.travel('2026-12-17T12:00:00.000Z');
      expect(await bench.confirm(later.action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.week(programId, 1).map((session) => session.title)).toEqual([
        'Footing',
      ]);
    });

    it('writes the week once: confirmed again after a stop, then reviewed, it is done', async () => {
      const { programId, gymId } = bench.seedProgram();
      const { action } = await bench.call({
        weekNumber: 1,
        sessions: [run()],
        postponed: [gymId],
        changes: [],
      });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const written = bench.db.training.week(programId, 1);
      const done = { ok: true, value: { label: 'Semaine 1 validée' } };
      expect(await bench.confirm(action)).toEqual(done);
      expect(await bench.confirm(await bench.review(action))).toEqual(done);
      expect(bench.db.training.week(programId, 1)).toEqual(written);
      expect(bench.db.training.getSession(gymId)?.weekNumber).toBe(2);
    });
  });
});

/** The exercise at `index` of a session planned. */
function nthExercise(session: ReturnType<typeof gym>, index: number) {
  const exercise = session.exercises[index];
  if (exercise === undefined) throw new Error('No exercise.');
  return exercise;
}
