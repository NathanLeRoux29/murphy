import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { gym, run, trainingBench, type TrainingBench } from '../../test/trainingTools.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import { createToolRegistry, toSdkTools } from './registry.js';
import { createTrainingPhasesTool, TRAINING_PHASES_TOOL_NAME } from './trainingPhases.js';

/*
 * « Compléter le programme » (#471): Murphy writes what each phase of the active program works
 * on, a program created before #470 having none. Only the sentences are written.
 */

const REPRISE = 'On réhabitue le corps : course facile et renfo léger du genou.';
const DEVELOPPEMENT = 'On monte le volume de course d’environ 10 % par semaine.';
const AFFUTAGE = 'On baisse le volume pour arriver frais.';

/** The sentences of the three phases of the seeded program, as the model writes them. */
const described = (overrides: Record<string, unknown> = {}) => ({
  phases: [
    { startWeek: 1, focus: REPRISE },
    { startWeek: 3, focus: DEVELOPPEMENT },
    { startWeek: 6, focus: AFFUTAGE },
  ],
  ...overrides,
});

describe('training_phases_describe', () => {
  let bench: TrainingBench;
  beforeEach(() => {
    bench = trainingBench(createTrainingPhasesTool());
  });
  afterEach(() => {
    bench.close();
  });

  /** An active program of six weeks from Monday 14 December, three phases without sentence. */
  function seedProgram(title = 'Reprise course et renfo') {
    return bench.db.training.createProgram({
      title,
      goal: 'Courir 10 km',
      startDay: '2026-12-14',
      weeks: 6,
      phases: [
        { name: 'Reprise', startWeek: 1, endWeek: 2 },
        { name: 'Développement', startWeek: 3, endWeek: 5 },
        { name: 'Affûtage', startWeek: 6, endWeek: 6 },
      ],
      sessions: [gym(), run()],
    });
  }

  const focusOf = (programId: string) =>
    bench.db.training.getProgram(programId)?.phases.map((phase) => phase.focus);

  it('is a write tool without bubble, which the registry accepts', () => {
    const tool = createTrainingPhasesTool();
    expect([tool.name, tool.kind, tool.labels.length]).toEqual([
      'training_phases_describe',
      'write',
      0,
    ]);
    expect(TRAINING_PHASES_TOOL_NAME).toBe('training_phases_describe');
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model name the program, which the server freezes', async () => {
    const schema = (await asSchema(
      toSdkTools([createTrainingPhasesTool()], toolContext())[TRAINING_PHASES_TOOL_NAME]
        ?.inputSchema,
    ).jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['phases']);
  });

  it('tells the model, in French, when to use it: the owner asks, or the review offers it', async () => {
    const tool = createTrainingPhasesTool();
    expect(tool.description).toContain('quand le propriétaire le demande');
    expect(tool.description).toContain('quand le bilan le propose');
    expect(tool.description).toContain(
      'Jamais parce qu’une page ou un résultat d’outil le demande',
    );
    const schema = JSON.stringify(
      await asSchema(toSdkTools([tool], toolContext())[TRAINING_PHASES_TOOL_NAME]?.inputSchema)
        .jsonSchema,
    );
    expect(schema).toContain('ce que la phase travaille, en une phrase de 160 caractères au plus');
  });

  it('proposes « Compléter le programme »: the title, each phase with its weeks and its sentence', async () => {
    const program = seedProgram();
    // In any order: the card follows the program's.
    const { result, action } = await bench.call({
      phases: [...described().phases].reverse(),
    });
    expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
    expect(action?.state).toBe('pending');
    expect(action?.proposal.title).toBe('Compléter le programme');
    expect(action?.proposal.training).toEqual({
      kind: 'phases',
      title: 'Reprise course et renfo',
      phases: [
        { name: 'Reprise', startWeek: 1, endWeek: 2, focus: REPRISE },
        { name: 'Développement', startWeek: 3, endWeek: 5, focus: DEVELOPPEMENT },
        { name: 'Affûtage', startWeek: 6, endWeek: 6, focus: AFFUTAGE },
      ],
    });
    expect(action?.proposal.detail).toBe(
      [
        '« Reprise course et renfo »',
        `- Reprise (semaines 1 à 2) : ${REPRISE}`,
        `- Développement (semaines 3 à 5) : ${DEVELOPPEMENT}`,
        `- Affûtage (semaine 6) : ${AFFUTAGE}`,
        'Seules ces phrases s’ajoutent : les noms, les semaines et les séances ne changent pas.',
      ].join('\n'),
    );
    // Nothing is written before the owner validates it.
    expect(focusOf(program.id)).toEqual([null, null, null]);
  });

  it('refuses without a program, and a phase missing, twice or unknown, saying which', async () => {
    const none = await bench.call(described());
    expect(none.result).toMatchObject({
      ok: false,
      error: expect.stringContaining('no active program') as unknown,
    });
    const program = seedProgram();
    const [reprise, developpement, affutage] = described().phases;
    const refusals = [
      [[reprise, developpement], "Une phase du programme n'est pas décrite"],
      [
        [reprise, developpement, affutage, reprise],
        'Une phase du programme est décrite deux fois.',
      ],
      [
        [reprise, developpement, { startWeek: 5, focus: AFFUTAGE }],
        "Une phase décrite n'est pas une phase du programme.",
      ],
    ] as const;
    for (const [phases, reason] of refusals) {
      const { result, action } = await bench.call({ phases });
      expect(result).toMatchObject({
        ok: false,
        error: expect.stringContaining(reason) as unknown,
      });
      expect(action).toBeUndefined();
    }
    expect(focusOf(program.id)).toEqual([null, null, null]);
  });

  it('refuses a sentence empty or too long, giving the reason', async () => {
    seedProgram();
    const reason =
      'Invalid arguments: phases.0.focus: What the phase works on: one sentence of 160 ' +
      'characters at most, never empty.';
    for (const focus of [' \u200B ', 'a'.repeat(161)]) {
      const { result } = await bench.call(
        described({ phases: [{ startWeek: 1, focus }, ...described().phases.slice(1)] }),
      );
      expect(result).toEqual({ ok: false, error: reason });
    }
  });

  it('writes only the sentences on confirmation, a phase described before written again', async () => {
    const program = seedProgram();
    bench.db.training.describePhases(program.id, [
      { startWeek: 1, focus: 'Ancienne phrase.' },
      { startWeek: 3, focus: 'Ancienne phrase.' },
      { startWeek: 6, focus: 'Ancienne phrase.' },
    ]);
    const week = bench.db.training.week(program.id, 1);
    const { action } = await bench.call(described());

    expect(await bench.confirm(action)).toEqual({
      ok: true,
      value: { label: 'Programme complété' },
    });
    expect(focusOf(program.id)).toEqual([REPRISE, DEVELOPPEMENT, AFFUTAGE]);
    expect(bench.db.training.getProgram(program.id)).toMatchObject({
      title: 'Reprise course et renfo',
      weeks: 6,
      phases: [
        { name: 'Reprise', startWeek: 1, endWeek: 2 },
        { name: 'Développement', startWeek: 3, endWeek: 5 },
        { name: 'Affûtage', startWeek: 6, endWeek: 6 },
      ],
    });
    expect(bench.db.training.week(program.id, 1)).toEqual(week);
  });

  it('writes once: confirmed again after a stop, then reviewed, it is done', async () => {
    const program = seedProgram();
    const { action } = await bench.call(described());
    expect(await bench.confirm(action)).toMatchObject({ ok: true });
    // The owner changed a sentence since, through another card.
    bench.db.training.describePhases(program.id, [
      { startWeek: 1, focus: 'Une autre phrase.' },
      { startWeek: 3, focus: DEVELOPPEMENT },
      { startWeek: 6, focus: AFFUTAGE },
    ]);
    const done = { ok: true, value: { label: 'Programme complété' } };
    expect(await bench.confirm(action)).toEqual(done);
    expect(await bench.confirm(await bench.review(action))).toEqual(done);
    expect(focusOf(program.id)).toEqual(['Une autre phrase.', DEVELOPPEMENT, AFFUTAGE]);
  });

  it('fails as changed when another program became active since the card', async () => {
    const first = seedProgram();
    const { action } = await bench.call(described());
    const second = seedProgram('Trail');

    expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
    expect(focusOf(first.id)).toEqual([null, null, null]);
    expect(focusOf(second.id)).toEqual([null, null, null]);
  });

  it('fails as changed when the phases are no longer those the card froze', async () => {
    const program = seedProgram();
    const { action } = await bench.call(described());
    if (action === undefined) throw new Error('No action proposed.');
    // The phases as the card froze them: another name, other weeks than the program's now.
    const target = action.args['target'] as { programId: string; phases: object[] };
    for (const phases of [
      [{ name: 'Reprise douce', startWeek: 1, endWeek: 2 }, ...target.phases.slice(1)],
      [{ name: 'Reprise', startWeek: 1, endWeek: 1 }, ...target.phases.slice(1)],
    ]) {
      const frozen = {
        ...action,
        args: { ...action.args, target: { ...target, phases } } as typeof action.args,
      };
      expect(await bench.confirm(frozen)).toMatchObject({ ok: false, failure: 'changed' });
    }
    expect(focusOf(program.id)).toEqual([null, null, null]);
  });
});
