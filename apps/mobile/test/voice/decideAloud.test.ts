import type { ActionState } from '@murphy/shared';

import type { ActionOutcome } from '../../src/state/actionCard';
import { createDecide } from '../../src/voice/useHandsFree';

/** Handlers answering `outcome`, the cards then standing at `states`. */
function setup(outcome: ActionOutcome, states: Record<string, ActionState | undefined>) {
  const handlers = {
    confirm: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
    cancel: jest.fn<Promise<ActionOutcome>, [string]>(() => Promise.resolve(outcome)),
  };
  return { handlers, decide: createDecide(handlers, (id) => states[id]) };
}

describe('décider une carte à la voix, sur l’appli (#415)', () => {
  it('confirmée : la carte est faite, comme dit', async () => {
    const { handlers, decide } = setup({ ok: true }, { a1: 'done' });

    await expect(decide(['a1'], 'confirm')).resolves.toEqual({ kind: 'decided' });
    expect(handlers.confirm).toHaveBeenCalledWith('a1');
  });

  it('annulée : la carte est annulée, comme dit', async () => {
    const { handlers, decide } = setup({ ok: true }, { a1: 'cancelled' });

    await expect(decide(['a1'], 'cancel')).resolves.toEqual({ kind: 'decided' });
    expect(handlers.cancel).toHaveBeenCalledWith('a1');
  });

  it.each<[string, 'confirm' | 'cancel', ActionState]>([
    ['« oui », mais annulée ailleurs entre-temps', 'confirm', 'cancelled'],
    ['« non », mais confirmée ailleurs entre-temps', 'cancel', 'done'],
    ['« oui », mais une décision au toucher attend encore le serveur', 'confirm', 'pending'],
    ['« oui », mais l’action a échoué', 'confirm', 'failed'],
  ])('%s : pas comme dit', async (_case, decision, state) => {
    const { decide } = setup({ ok: true }, { a1: state });

    await expect(decide(['a1'], decision)).resolves.toEqual({ kind: 'elsewhere' });
  });

  it('un échec : le message du premier', async () => {
    const { decide } = setup(
      { ok: false, message: 'Google Agenda ne répond pas.' },
      { a1: 'pending', a2: 'pending' },
    );

    await expect(decide(['a1', 'a2'], 'confirm')).resolves.toEqual({
      kind: 'failed',
      notice: 'Google Agenda ne répond pas.',
    });
  });

  it('plusieurs cartes, une décidée ailleurs : pas comme dit', async () => {
    const { decide } = setup({ ok: true }, { a1: 'done', a2: 'cancelled' });

    await expect(decide(['a1', 'a2'], 'confirm')).resolves.toEqual({ kind: 'elsewhere' });
  });
});
