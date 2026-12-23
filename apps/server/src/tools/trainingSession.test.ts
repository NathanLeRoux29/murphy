import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import {
  gym,
  LUNGE_ID,
  ROW_ID,
  run,
  trainingBench,
  UNKNOWN_ID,
  type TrainingBench,
} from '../../test/trainingTools.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import { createToolRegistry, toSdkTools, type ToolDefinition } from './registry.js';
import {
  createTrainingLogTool,
  createTrainingSessionChangeTool,
  TRAINING_LOG_TOOL_NAME,
  TRAINING_SESSION_CHANGE_TOOL_NAME,
} from './trainingSession.js';

/** The keys of the arguments the model sends. */
async function modelKeys(tool: ToolDefinition): Promise<string[]> {
  const schema = (await asSchema(toSdkTools([tool], toolContext())[tool.name]?.inputSchema)
    .jsonSchema) as { properties: Record<string, unknown> };
  return Object.keys(schema.properties).sort();
}

describe('the session tools of the training', () => {
  it('are write tools without bubble, which the registry accepts', () => {
    const tools = [createTrainingSessionChangeTool(), createTrainingLogTool()];
    expect(tools.map((tool) => [tool.name, tool.kind, tool.labels.length])).toEqual([
      [TRAINING_SESSION_CHANGE_TOOL_NAME, 'write', 0],
      [TRAINING_LOG_TOOL_NAME, 'write', 0],
    ]);
    expect(TRAINING_SESSION_CHANGE_TOOL_NAME).toBe('training_session_change');
    expect(TRAINING_LOG_TOOL_NAME).toBe('training_log');
    expect(createToolRegistry(tools).all()).toEqual(tools);
  });

  describe('training_session_change', () => {
    let bench: TrainingBench;
    let gymId: string;
    let runId: string;
    let squatId: string;
    let plankId: string;

    beforeEach(() => {
      bench = trainingBench(createTrainingSessionChangeTool());
      ({ gymId, runId } = bench.seedProgram());
      const session = bench.db.training.getSession(gymId);
      squatId = session?.exercises[0]?.id ?? '';
      plankId = session?.exercises[1]?.id ?? '';
    });
    afterEach(() => {
      bench.close();
    });

    const gymCard = {
      weekNumber: 1,
      type: 'gym',
      title: 'Salle · bas du corps',
      day: '2026-12-17',
      time: '18:30',
    };

    it('never lets the model give the version of the session, which the server freezes', async () => {
      expect(await modelKeys(createTrainingSessionChangeTool())).toEqual([
        'action',
        'day',
        'exercises',
        'plannedMinutes',
        'runBlocks',
        'sessionId',
        'time',
      ]);
    });

    it('tells the model the rules of a block, which its schema cannot show (#460)', async () => {
      const tool = createTrainingSessionChangeTool();
      const schema = JSON.stringify(
        await asSchema(toSdkTools([tool], toolContext())[tool.name]?.inputSchema).jsonSchema,
      );
      expect(schema).toContain('durationSeconds or distanceMeters, never both');
    });

    it('proposes « Ajuster une séance », its changes written by the server', async () => {
      const { result, action } = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        exercises: [{ id: squatId, loadKg: 18 }],
      });
      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(action?.proposal.title).toBe('Ajuster une séance');
      expect(action?.proposal.training).toEqual({
        kind: 'session_adjust',
        session: { id: gymId, ...gymCard },
        changes: [{ tone: 'up', text: 'Squat avec haltères : 16 kg → 18 kg' }],
      });
      expect(action?.proposal.detail).toContain('Salle · bas du corps · jeu. 17 déc., 18 h 30');
      expect(action?.proposal.detail).toContain('+ Squat avec haltères : 16 kg → 18 kg');
      expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Séance ajustée' } });
      expect(bench.db.training.getSession(gymId)?.exercises[0]?.loadKg).toBe(18);
    });

    it('lists every change of an adjustment, each with its tone', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        plannedMinutes: 50,
        exercises: [
          { id: squatId, exerciseId: LUNGE_ID, name: 'Fente avant', sets: 4, loadKg: 8.5 },
          { id: plankId, durationSeconds: 60, restSeconds: 45, painTip: 'Respire.' },
        ],
      });
      expect(action?.proposal.training).toMatchObject({
        changes: [
          { tone: 'down', text: 'Durée : 60 min → 50 min' },
          { tone: 'same', text: 'Squat avec haltères → Fente avant' },
          { tone: 'up', text: 'Fente avant : 3 × 10 → 4 × 10' },
          { tone: 'down', text: 'Fente avant : 16 kg → 8,5 kg' },
          { tone: 'up', text: 'Gainage : 3 × 45 s → 3 × 60 s' },
          { tone: 'same', text: 'Gainage : repos 60 s → 45 s' },
          { tone: 'same', text: 'Gainage : conseil revu' },
        ],
      });
    });

    it('names an exercise replaced as the catalog names it, whatever the model wrote', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        exercises: [{ id: squatId, exerciseId: LUNGE_ID, name: 'Squat avec haltères' }],
      });
      expect(action?.proposal.training).toMatchObject({
        changes: [{ tone: 'same', text: 'Squat avec haltères → Fente avant' }],
      });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)?.exercises[0]).toMatchObject({
        exerciseId: LUNGE_ID,
        name: 'Fente avant',
      });
    });

    it('refuses an exercise without drawings chosen to replace another (#394)', async () => {
      const { result, action } = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        exercises: [{ id: squatId, exerciseId: ROW_ID, name: 'Rowing' }],
      });
      expect(result).toMatchObject({ ok: false });
      const { error } = result as { error: string };
      expect(error).toContain('without drawings');
      expect(error).toContain('exercise_search');
      expect(action).toBeUndefined();
    });

    it('still adjusts an exercise without drawings the session already plans (#394)', async () => {
      // A program planned before the rule, which replaces the one of `beforeEach`.
      const [squat] = gym().exercises;
      if (squat === undefined) throw new Error('No exercise.');
      const { gymId: rowSession } = bench.seedProgram([
        gym({ exercises: [{ ...squat, exerciseId: ROW_ID, name: 'Rowing buste penché' }] }),
      ]);
      const rowId = bench.db.training.getSession(rowSession)?.exercises[0]?.id ?? '';
      // Its id sent again or left out, the load changes: nothing is chosen anew.
      for (const exercise of [
        { id: rowId, loadKg: 20 },
        { id: rowId, exerciseId: ROW_ID, loadKg: 20 },
      ]) {
        const { result } = await bench.call({
          sessionId: rowSession,
          action: 'adjust',
          exercises: [exercise],
        });
        expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      }
    });

    it('adjusts the blocks of a run', async () => {
      const blocks = [{ ...run().runBlocks[0], durationSeconds: 3_000 }];
      const { action } = await bench.call({
        sessionId: runId,
        action: 'adjust',
        runBlocks: blocks,
      });
      expect(action?.proposal.training).toMatchObject({
        changes: [{ tone: 'same', text: 'Blocs de course revus (1 bloc)' }],
      });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(runId)?.runBlocks).toEqual(blocks);
    });

    it('refuses an adjustment that changes nothing, or names an exercise unknown', async () => {
      const same = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        exercises: [{ id: squatId, loadKg: 16 }],
      });
      expect(same.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('ne change rien') as unknown,
      });
      const empty = await bench.call({ sessionId: gymId, action: 'adjust' });
      expect(empty.result).toMatchObject({ ok: false });
      const unknown = await bench.call({
        sessionId: gymId,
        action: 'adjust',
        exercises: [{ id: squatId, exerciseId: UNKNOWN_ID }],
      });
      expect(unknown.result).toMatchObject({
        ok: false,
        error: expect.stringContaining('exercise_search') as unknown,
      });
    });

    it('proposes « Déplacer une séance » to another day and hour', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        action: 'move',
        day: '2026-12-18',
        time: '07:00',
      });
      expect(action?.proposal.title).toBe('Déplacer une séance');
      expect(action?.proposal.training).toEqual({
        kind: 'session_move',
        session: { id: gymId, ...gymCard },
        to: { day: '2026-12-18', time: '07:00' },
        calendarFollows: false,
      });
      expect(action?.proposal.detail).toContain(
        'Salle · bas du corps : jeu. 17 déc., 18 h 30 → ven. 18 déc., 7 h',
      );
      expect(await bench.confirm(action)).toEqual({
        ok: true,
        value: { label: 'Séance déplacée' },
      });
      expect(bench.db.training.getSession(gymId)).toMatchObject({
        day: '2026-12-18',
        time: '07:00',
        originalDay: '2026-12-17',
      });
    });

    it('keeps the hour of a session moved without one; null takes it away', async () => {
      const kept = await bench.call({ sessionId: gymId, action: 'move', day: '2026-12-18' });
      expect(kept.action?.proposal.training).toMatchObject({
        to: { day: '2026-12-18', time: '18:30' },
      });
      const removed = await bench.call({
        sessionId: gymId,
        action: 'move',
        day: '2026-12-17',
        time: null,
      });
      expect(removed.action?.proposal.training).toMatchObject({
        to: { day: '2026-12-17', time: null },
      });
    });

    it('refuses a move without a day, to where it stands, or out of its week', async () => {
      expect((await bench.call({ sessionId: gymId, action: 'move' })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('day') as unknown,
      });
      expect(
        (await bench.call({ sessionId: gymId, action: 'move', day: '2026-12-17' })).result,
      ).toMatchObject({ ok: false, error: expect.stringContaining('déjà') as unknown });
      expect(
        (await bench.call({ sessionId: gymId, action: 'move', day: '2026-12-22' })).result,
      ).toMatchObject({
        ok: false,
        error: expect.stringContaining('Une séance se déplace dans sa semaine') as unknown,
      });
    });

    it('proposes a session postponed to the same day of the week after', async () => {
      const { action } = await bench.call({ sessionId: gymId, action: 'postpone' });
      expect(action?.proposal.title).toBe('Déplacer une séance');
      expect(action?.proposal.training).toEqual({
        kind: 'session_postpone',
        session: { id: gymId, ...gymCard },
        to: { weekNumber: 2, day: '2026-12-24' },
        calendarFollows: false,
      });
      expect(action?.proposal.detail).toContain('Reportée à la semaine 2 : jeu. 24 déc., 18 h 30');
      expect(await bench.confirm(action)).toEqual({
        ok: true,
        value: { label: 'Séance reportée' },
      });
      expect(bench.db.training.getSession(gymId)).toMatchObject({
        weekNumber: 2,
        day: '2026-12-24',
      });
    });

    /** A program from Friday 18 December: its first week runs to Sunday 27, ten days. */
    function seedFromFriday(): string {
      const program = bench.db.training.createProgram({
        title: 'Trail',
        goal: 'Courir un trail',
        startDay: '2026-12-18',
        weeks: 4,
        phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
        sessions: [gym({ day: '2026-12-19' })],
      });
      return bench.db.training.week(program.id, 1)[0]?.id ?? '';
    }

    it('postpones a session of a long first week to the same day of week 2, 14 days later', async () => {
      const saturdayId = seedFromFriday();
      const { action } = await bench.call({ sessionId: saturdayId, action: 'postpone' });
      expect(action?.proposal.training).toMatchObject({
        kind: 'session_postpone',
        to: { weekNumber: 2, day: '2027-01-02' },
      });
      expect(action?.proposal.detail).toContain('Reportée à la semaine 2 : sam. 2 janv., 18 h 30');
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(saturdayId)).toMatchObject({
        weekNumber: 2,
        day: '2027-01-02',
      });
    });

    it('fails as changed when a card of before the weeks from Monday names another day', async () => {
      // A card proposed before the upgrade froze no day: it said the same day, 7 days later.
      const withoutDay = (action: Awaited<ReturnType<TrainingBench['call']>>['action']) =>
        action === undefined
          ? undefined
          : {
              ...action,
              args: {
                ...action.args,
                target: { updatedAt: (action.args['target'] as { updatedAt: string }).updatedAt },
              },
            };
      const saturdayId = seedFromFriday();
      const stale = await bench.call({ sessionId: saturdayId, action: 'postpone' });
      expect(await bench.confirm(withoutDay(stale.action))).toMatchObject({
        ok: false,
        failure: 'changed',
      });
      expect(bench.db.training.getSession(saturdayId)).toMatchObject({ weekNumber: 1 });
      // Where 7 days later is still the day, it stays valid.
      ({ gymId } = bench.seedProgram());
      const still = await bench.call({ sessionId: gymId, action: 'postpone' });
      expect(await bench.confirm(withoutDay(still.action))).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(gymId)).toMatchObject({ day: '2026-12-24' });
    });

    it('fails cleanly when the program of the session cannot be read, never guessing its weeks', async () => {
      const { action } = await bench.call({ sessionId: gymId, action: 'postpone' });
      const unread = vi.spyOn(bench.db.training, 'getProgram').mockReturnValue(undefined);
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'gone' });
      expect((await bench.call({ sessionId: gymId, action: 'postpone' })).result).toMatchObject({
        ok: false,
      });
      unread.mockRestore();
      expect(bench.db.training.getSession(gymId)).toMatchObject({ weekNumber: 1 });
    });

    it('never postpones twice: confirmed again after a stop, then reviewed, it is done', async () => {
      const { action } = await bench.call({ sessionId: gymId, action: 'postpone' });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const done = { ok: true, value: { label: 'Séance reportée' } };
      expect(await bench.confirm(action)).toEqual(done);
      expect(await bench.confirm(await bench.review(action))).toEqual(done);
      expect(bench.db.training.getSession(gymId)).toMatchObject({
        weekNumber: 2,
        day: '2026-12-24',
      });
    });

    it('proposes a session skipped', async () => {
      const { action } = await bench.call({ sessionId: runId, action: 'skip' });
      expect(action?.proposal.training).toMatchObject({
        kind: 'session_skip',
        calendarFollows: false,
      });
      expect(action?.proposal.detail).toContain('Sautée');
      expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Séance sautée' } });
      expect(bench.db.training.getSession(runId)?.status).toBe('skipped');
    });

    it('refuses an unknown session, and a session done', async () => {
      expect((await bench.call({ sessionId: UNKNOWN_ID, action: 'skip' })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('no session') as unknown,
      });
      bench.db.training.giveFeedback(gymId, { difficulty: 5, form: 'normal' });
      expect((await bench.call({ sessionId: gymId, action: 'skip' })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('déjà faite') as unknown,
      });
    });

    it('fails as changed when the session moved since the card, as gone once removed', async () => {
      const moved = await bench.call({ sessionId: gymId, action: 'skip' });
      bench.db.training.reschedule(gymId, { action: 'move', day: '2026-12-18' });
      expect(await bench.confirm(moved.action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.getSession(gymId)?.status).toBe('planned');
      const removed = await bench.call({ sessionId: runId, action: 'skip' });
      const program = bench.db.training.activeProgram();
      bench.db.training.replaceWeek(program?.id ?? '', 1, [], '2026-12-16');
      expect(await bench.confirm(removed.action)).toMatchObject({ ok: false, failure: 'gone' });
    });
  });

  describe('training_log', () => {
    let bench: TrainingBench;
    let gymId: string;
    let runId: string;
    let squatId: string;
    let kneeId: string;

    beforeEach(() => {
      bench = trainingBench(createTrainingLogTool());
      ({ gymId, runId } = bench.seedProgram());
      squatId = bench.db.training.getSession(gymId)?.exercises[0]?.id ?? '';
      kneeId = bench.db.training.createPain({ zone: 'Genou droit' }).id;
    });
    afterEach(() => {
      bench.close();
    });

    const sets = [
      { reps: 10, loadKg: 16, durationSeconds: null },
      { reps: 8, loadKg: 16.5, durationSeconds: null },
    ];

    it('never lets the model give the version of the session, which the server freezes', async () => {
      expect(await modelKeys(createTrainingLogTool())).toEqual([
        'exercises',
        'feedback',
        'note',
        'pains',
        'run',
        'sessionId',
      ]);
    });

    it('fails as changed when a set was noted in the app since the card', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        exercises: [{ sessionExerciseId: squatId, sets }],
        feedback: { difficulty: 7, form: 'normal' },
      });
      bench.db.training.logSet(gymId, {
        sessionExerciseId: squatId,
        setNumber: 1,
        reps: 12,
        loadKg: 20,
        durationSeconds: null,
      });
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.getSession(gymId)?.setLogs).toMatchObject([
        { reps: 12, loadKg: 20 },
      ]);
    });

    it('never records the session twice: confirmed again after a stop, then reviewed', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        feedback: { difficulty: 7, form: 'normal' },
      });
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      const recorded = bench.db.training.getSession(gymId);
      const done = { ok: true, value: { label: 'Séance enregistrée' } };
      expect(await bench.confirm(action)).toEqual(done);
      expect(await bench.confirm(await bench.review(action))).toEqual(done);
      expect(bench.db.training.getSession(gymId)).toEqual(recorded);
    });

    it('proposes « Enregistrer la séance » told to Murphy, then records it', async () => {
      const { result, action } = await bench.call({
        sessionId: gymId,
        exercises: [{ sessionExerciseId: squatId, sets }],
        feedback: { difficulty: 7, form: 'normal' },
        pains: [{ painId: kneeId, value: 2 }],
        note: 'Bonne séance',
      });
      expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
      expect(action?.proposal.title).toBe('Enregistrer la séance');
      expect(action?.proposal.training).toEqual({
        kind: 'session_log',
        session: {
          id: gymId,
          weekNumber: 1,
          type: 'gym',
          title: 'Salle · bas du corps',
          day: '2026-12-17',
          time: '18:30',
        },
        exercises: [{ name: 'Squat avec haltères', sets }],
        run: null,
        feedback: { difficulty: 7, form: 'normal' },
        pains: [{ zone: 'Genou droit', value: 2 }],
        note: 'Bonne séance',
      });
      for (const part of [
        'Squat avec haltères : 10 × 16 kg, 8 × 16,5 kg',
        'Difficulté 7/10 · forme normale',
        'Genou droit pendant la séance : 2/10',
        'Note : Bonne séance',
      ]) {
        expect(action?.proposal.detail).toContain(part);
      }
      expect(bench.db.training.getSession(gymId)?.status).toBe('planned');
      expect(await bench.confirm(action)).toEqual({
        ok: true,
        value: { label: 'Séance enregistrée' },
      });
      expect(bench.db.training.getSession(gymId)).toMatchObject({
        status: 'done',
        setLogs: [
          { setNumber: 1, reps: 10, loadKg: 16 },
          { setNumber: 2, reps: 8, loadKg: 16.5 },
        ],
        feedback: { difficulty: 7, form: 'normal', note: 'Bonne séance' },
        painsDuring: [{ painId: kneeId, value: 2 }],
      });
    });

    it('records a run told, which ends the session', async () => {
      const ran = {
        durationSeconds: 2_700,
        distanceMeters: 6_500,
        elevationGainMeters: 80,
        intervalsDone: null,
        note: null,
      };
      const { action } = await bench.call({ sessionId: runId, run: ran });
      expect(action?.proposal.detail).toContain('Sortie : 6,5 km en 45 min · D+ 80 m');
      expect(await bench.confirm(action)).toMatchObject({ ok: true });
      expect(bench.db.training.getSession(runId)).toMatchObject({
        status: 'done',
        runLog: { durationSeconds: 2_700, distanceMeters: 6_500 },
      });
    });

    it('wants the feeling or the run, which end the session; the pains and the note go with the feeling', async () => {
      for (const input of [
        { sessionId: gymId, exercises: [{ sessionExerciseId: squatId, sets }] },
        {
          sessionId: runId,
          run: { durationSeconds: 60 },
          pains: [{ painId: kneeId, value: 2 }],
        },
        { sessionId: runId, run: { durationSeconds: 60 }, note: 'Bien' },
      ]) {
        const { result, action } = await bench.call(input);
        expect(result).toMatchObject({ ok: false });
        expect(action).toBeUndefined();
      }
    });

    it('refuses what the session does not take', async () => {
      const feedback = { difficulty: 5, form: 'normal' };
      const cases: [Record<string, unknown>, string][] = [
        [{ sessionId: gymId, run: { durationSeconds: 60 } }, "n'est pas une sortie de course"],
        [
          { sessionId: runId, feedback, exercises: [{ sessionExerciseId: squatId, sets }] },
          'Exercice introuvable dans cette séance',
        ],
        [
          {
            sessionId: gymId,
            feedback,
            exercises: [{ sessionExerciseId: squatId, sets: [...sets, ...sets] }],
          },
          'prévoit 3 séries',
        ],
        [
          { sessionId: gymId, feedback, pains: [{ painId: UNKNOWN_ID, value: 1 }] },
          'Douleur introuvable',
        ],
        [
          {
            sessionId: gymId,
            feedback,
            pains: [
              { painId: kneeId, value: 1 },
              { painId: kneeId, value: 2 },
            ],
          },
          'deux fois',
        ],
        [{ sessionId: UNKNOWN_ID, feedback }, 'no session'],
      ];
      for (const [input, part] of cases) {
        expect((await bench.call(input)).result).toMatchObject({
          ok: false,
          error: expect.stringContaining(part) as unknown,
        });
      }
    });

    it('refuses a session done, skipped, or of an archived program', async () => {
      const feedback = { difficulty: 5, form: 'normal' as const };
      bench.db.training.reschedule(runId, { action: 'skip' });
      expect((await bench.call({ sessionId: runId, feedback })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('sautée') as unknown,
      });
      bench.db.training.giveFeedback(gymId, feedback);
      expect((await bench.call({ sessionId: gymId, feedback })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('déjà faite') as unknown,
      });
      const next = bench.seedProgram();
      bench.seedProgram();
      expect((await bench.call({ sessionId: next.gymId, feedback })).result).toMatchObject({
        ok: false,
        error: expect.stringContaining('archivé') as unknown,
      });
    });

    it('fails as changed when the session was noted from the app since the card', async () => {
      const { action } = await bench.call({
        sessionId: gymId,
        feedback: { difficulty: 5, form: 'normal' },
      });
      bench.db.training.giveFeedback(gymId, { difficulty: 8, form: 'tired' });
      expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
      expect(bench.db.training.getSession(gymId)?.feedback?.difficulty).toBe(8);
    });
  });
});
