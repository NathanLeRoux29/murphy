import { MAX_TRAINING_PAINS } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import {
  gym,
  PROFILE,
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
      { name: 'Reprise', startWeek: 1, endWeek: 3 },
      { name: 'Développement', startWeek: 4, endWeek: 10 },
      { name: 'Affûtage', startWeek: 11, endWeek: 12 },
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
      expect(action?.proposal.training).toEqual({ kind: 'program', ...programArgs() });
      const { detail } = action?.proposal ?? { detail: '' };
      for (const part of [
        'Remise en forme → trail 25 km',
        'Objectif : Courir un trail de 25 km',
        '12 semaines à partir du lun. 14 déc.',
        'Reprise (semaines 1 à 3)',
        'Affûtage (semaines 11 à 12)',
        'Semaine 1 : 2 séances',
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

    it('never lets the model name the program it replaces, which the server freezes', async () => {
      const tool = createTrainingProgramTool();
      const schema = (await asSchema(
        toSdkTools([tool], toolContext())[TRAINING_PROGRAM_TOOL_NAME]?.inputSchema,
      ).jsonSchema) as { properties: Record<string, unknown> };
      expect(Object.keys(schema.properties)).not.toContain('target');
      const { action } = await bench.call(programArgs());
      expect(action?.proposal.training).toEqual({ kind: 'program', ...programArgs() });
    });

    it('fails as changed when another program became active since the card', async () => {
      const { action } = await bench.call(programArgs());
      bench.seedProgram();
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.activeProgram()?.title).toBe('Remise en forme');
    });

    it('never writes the program twice when the same card is confirmed again', async () => {
      const { action } = await bench.call(programArgs());
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const created = bench.db.training.activeProgram();
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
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

    const changes = [
      { tone: 'up', text: 'Sortie longue : 45 min → 1 h' },
      { tone: 'down', text: 'Salle de jeudi : reportée' },
    ];

    it('never lets the model name the program, which the server freezes', async () => {
      const tool = createTrainingWeekTool();
      const schema = (await asSchema(
        toSdkTools([tool], toolContext())[TRAINING_WEEK_TOOL_NAME]?.inputSchema,
      ).jsonSchema) as { properties: Record<string, unknown> };
      expect(Object.keys(schema.properties).sort()).toEqual(['changes', 'sessions', 'weekNumber']);
    });

    it('proposes « Semaine N » from today on, its sessions and its changes', async () => {
      bench.seedProgram();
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
      });
      for (const part of [
        'Du mer. 16 déc. au dim. 20 déc.',
        '+ Sortie longue : 45 min → 1 h',
        '− Salle de jeudi : reportée',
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

    it('fails as changed when a session to replace has sets noted since', async () => {
      const { gymId } = bench.seedProgram();
      const { action } = await bench.call({ weekNumber: 1, sessions: [], changes });
      const squat = bench.db.training.getSession(gymId)?.exercises[0]?.id ?? '';
      bench.db.training.logSet(gymId, {
        sessionExerciseId: squat,
        setNumber: 1,
        reps: 10,
        loadKg: 16,
        durationSeconds: null,
      });
      expect(await bench.confirm(action)).toMatchObject({
        ok: false,
        failure: 'changed',
        error: expect.stringContaining('déjà des séries notées') as unknown,
      });
    });
  });
});

/** The exercise at `index` of a session planned. */
function nthExercise(session: ReturnType<typeof gym>, index: number) {
  const exercise = session.exercises[index];
  if (exercise === undefined) throw new Error('No exercise.');
  return exercise;
}
