import { MAX_TRAINING_PAINS } from '@murphy/shared';
import { asSchema } from 'ai';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toolContext } from '../../test/toolContext.js';
import { trainingBench, UNKNOWN_ID, type TrainingBench } from '../../test/trainingTools.js';
import { ACTION_PROPOSED } from './proposeAction.js';
import { createToolRegistry, toSdkTools } from './registry.js';
import { createTrainingPainTool, TRAINING_PAIN_TOOL_NAME } from './trainingPain.js';

describe('training_pain_update', () => {
  let bench: TrainingBench;

  beforeEach(() => {
    bench = trainingBench(createTrainingPainTool());
  });
  afterEach(() => {
    bench.close();
  });

  it('is a write tool without bubble, which the registry accepts', () => {
    const tool = createTrainingPainTool();
    expect(TRAINING_PAIN_TOOL_NAME).toBe('training_pain_update');
    expect([tool.kind, tool.labels.length]).toEqual(['write', 0]);
    expect(createToolRegistry([tool]).all()).toEqual([tool]);
  });

  it('never lets the model give the pain as it stands, which the server freezes', async () => {
    const tool = createTrainingPainTool();
    const schema = (await asSchema(toSdkTools([tool], toolContext())[tool.name]?.inputSchema)
      .jsonSchema) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual([
      'description',
      'operation',
      'painId',
      'since',
      'trigger',
      'value',
      'zone',
    ]);
  });

  it('proposes a pain to follow, with a reading of the day, then follows it', async () => {
    const { result, action } = await bench.call({
      operation: 'create',
      zone: 'Genou droit',
      since: 'Depuis 6 mois',
      trigger: 'Les escaliers',
      value: 4,
    });
    expect(result).toEqual({ ok: true, value: ACTION_PROPOSED });
    expect(action?.proposal.title).toBe('Suivre une douleur');
    expect(action?.proposal.training).toEqual({
      kind: 'pain',
      operation: 'create',
      pain: {
        id: null,
        zone: 'Genou droit',
        description: null,
        since: 'Depuis 6 mois',
        trigger: 'Les escaliers',
      },
      check: 4,
    });
    for (const part of [
      'Nouvelle douleur suivie : Genou droit',
      'Depuis : Depuis 6 mois',
      'Ce qui la réveille : Les escaliers',
      'Relevé du jour : 4/10',
    ]) {
      expect(action?.proposal.detail).toContain(part);
    }
    expect(bench.db.training.listPains()).toEqual([]);
    expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Douleur suivie' } });
    const [pain] = bench.db.training.listPains();
    expect(pain).toMatchObject({ zone: 'Genou droit', since: 'Depuis 6 mois' });
    expect(bench.db.training.painHistory(pain?.id ?? '')?.logs).toMatchObject([
      { moment: 'check', value: 4 },
    ]);
  });

  it('refuses a pain followed already, whatever its case, and past the cap', async () => {
    bench.db.training.createPain({ zone: 'Genou droit' });
    expect((await bench.call({ operation: 'create', zone: 'genou DROIT' })).result).toMatchObject({
      ok: false,
      error: expect.stringContaining('déjà suivie') as unknown,
    });
    for (let i = 1; i < MAX_TRAINING_PAINS; i++) {
      bench.db.training.createPain({ zone: `Zone ${String(i)}` });
    }
    expect((await bench.call({ operation: 'create', zone: 'Cheville' })).result).toMatchObject({
      ok: false,
      error: expect.stringContaining('30 douleurs') as unknown,
    });
  });

  it('proposes a pain changed, with what it had before, then changes it', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit', trigger: 'La descente' });
    const { action } = await bench.call({
      operation: 'update',
      painId: pain.id,
      trigger: 'Les escaliers',
      description: 'Sous la rotule',
      zone: null,
      since: null,
    });
    expect(action?.proposal.training).toEqual({
      kind: 'pain',
      operation: 'update',
      pain: {
        id: pain.id,
        zone: 'Genou droit',
        description: 'Sous la rotule',
        since: null,
        trigger: 'Les escaliers',
      },
      before: { description: null, trigger: 'La descente' },
    });
    expect(action?.proposal.detail).toContain('Ce qui la réveille : La descente → Les escaliers');
    expect(action?.proposal.detail).toContain('Description : — → Sous la rotule');
    expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Douleur modifiée' } });
    expect(bench.db.training.getPain(pain.id)).toMatchObject({
      trigger: 'Les escaliers',
      description: 'Sous la rotule',
    });
  });

  it('clears a text given empty, and refuses a change that changes nothing', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit', since: 'Depuis 6 mois' });
    const { action } = await bench.call({ operation: 'update', painId: pain.id, since: '' });
    expect(action?.proposal.training).toMatchObject({
      pain: { since: null },
      before: { since: 'Depuis 6 mois' },
    });
    expect(
      (await bench.call({ operation: 'update', painId: pain.id, zone: 'Genou droit', value: 3 }))
        .result,
    ).toMatchObject({ ok: false, error: expect.stringContaining('ne change rien') as unknown });
  });

  it('proposes a pain closed, then closes it', async () => {
    const pain = bench.db.training.createPain({ zone: 'Bas du dos' });
    const { action } = await bench.call({ operation: 'resolve', painId: pain.id });
    expect(action?.proposal.training).toEqual({
      kind: 'pain',
      operation: 'resolve',
      pain: { id: pain.id, zone: 'Bas du dos', description: null, since: null, trigger: null },
    });
    expect(action?.proposal.detail).toContain('Bas du dos : douleur close');
    expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Douleur close' } });
    expect(bench.db.training.getPain(pain.id)?.status).toBe('resolved');
    expect((await bench.call({ operation: 'resolve', painId: pain.id })).result).toMatchObject({
      ok: false,
      error: expect.stringContaining('déjà close') as unknown,
    });
  });

  it('proposes a reading of the day, then notes it', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit' });
    const { action } = await bench.call({ operation: 'check', painId: pain.id, value: 2 });
    expect(action?.proposal.training).toMatchObject({ operation: 'check', check: 2 });
    expect(action?.proposal.detail).toContain('Genou droit : 2/10 aujourd’hui');
    expect(await bench.confirm(action)).toEqual({ ok: true, value: { label: 'Relevé noté' } });
    expect(bench.db.training.painHistory(pain.id)?.logs).toMatchObject([
      { moment: 'check', value: 2, sessionId: null },
    ]);
    bench.db.training.updatePain(pain.id, { status: 'resolved' });
    expect(
      (await bench.call({ operation: 'check', painId: pain.id, value: 2 })).result,
    ).toMatchObject({ ok: false, error: expect.stringContaining('close') as unknown });
  });

  it('wants what each operation needs', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit' });
    for (const input of [
      { operation: 'create' },
      { operation: 'create', zone: 'Dos', painId: pain.id },
      { operation: 'update', zone: 'Dos' },
      { operation: 'check', painId: pain.id },
      { operation: 'resolve', painId: pain.id, value: 3 },
      { operation: 'update', painId: pain.id, description: 'a'.repeat(301) },
    ]) {
      const { result, action } = await bench.call(input);
      expect(result).toMatchObject({ ok: false });
      expect(action).toBeUndefined();
    }
    expect(
      (await bench.call({ operation: 'check', painId: UNKNOWN_ID, value: 1 })).result,
    ).toMatchObject({ ok: false, error: expect.stringContaining('no pain') as unknown });
  });

  it('fails as changed when the pain changed since the card, or another took its zone', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit' });
    const { action } = await bench.call({ operation: 'check', painId: pain.id, value: 2 });
    bench.db.training.updatePain(pain.id, { description: 'Sous la rotule' });
    expect(await bench.confirm(action)).toMatchObject({ ok: false, failure: 'changed' });
    const created = await bench.call({ operation: 'create', zone: 'Cheville' });
    bench.db.training.createPain({ zone: 'cheville' });
    expect(await bench.confirm(created.action)).toMatchObject({ ok: false, failure: 'changed' });
  });

  it('fails as changed, never as an outage, when a pain to create no longer holds', async () => {
    const result = await bench.confirm({
      id: '6f1c2b8e-4d3a-4f5b-9c7e-1a2b3c4d5e6f',
      args: { operation: 'create', target: null },
    } as never);
    expect(result).toMatchObject({ ok: false, failure: 'changed' });
  });

  it('never notes the same reading twice: confirmed again after a stop, then reviewed', async () => {
    const pain = bench.db.training.createPain({ zone: 'Genou droit' });
    const { action } = await bench.call({ operation: 'check', painId: pain.id, value: 2 });
    expect(await bench.confirm(action)).toMatchObject({ ok: true });
    const done = { ok: true, value: { label: 'Relevé noté' } };
    expect(await bench.confirm(action)).toEqual(done);
    expect(await bench.confirm(await bench.review(action))).toEqual(done);
    expect(bench.db.training.painHistory(pain.id)?.logs).toHaveLength(1);
  });
});
