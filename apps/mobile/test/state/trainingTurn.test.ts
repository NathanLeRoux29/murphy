import type { TrainingTurnRequest } from '@murphy/shared';

import { ApiError } from '../../src/api/errors';
import {
  createTrainingTurnOpener,
  type TrainingTurnOpenerDeps,
} from '../../src/state/trainingTurn';

const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
const SESSION_ID = '43531d85-3bde-4d34-9ed3-94eb257af57a';

function setup(turnConversation?: TrainingTurnOpenerDeps['turnConversation']) {
  const deps = {
    turnConversation: jest.fn<
      ReturnType<TrainingTurnOpenerDeps['turnConversation']>,
      Parameters<TrainingTurnOpenerDeps['turnConversation']>
    >(
      turnConversation ??
        (() => Promise.resolve({ conversationId: CONVERSATION_ID, weekNumber: 2 })),
    ),
    startTurn: jest.fn<Promise<boolean>, Parameters<TrainingTurnOpenerDeps['startTurn']>>(() =>
      Promise.resolve(true),
    ),
    refreshConversations: jest.fn(() => Promise.resolve()),
    navigate: jest.fn(),
  };
  return { deps, open: createTrainingTurnOpener(deps) };
}

describe('ouverture d’un tour de Murphy lancé par l’appli', () => {
  it('trouve la discussion de la semaine, y lance le tour, puis l’ouvre', async () => {
    const { deps, open } = setup();
    const request = { reason: 'session-done', sessionId: SESSION_ID } as const;

    await expect(open(request)).resolves.toEqual({ ok: true, conversationId: CONVERSATION_ID });

    expect(deps.turnConversation).toHaveBeenCalledWith(request);
    expect(deps.startTurn).toHaveBeenCalledWith(CONVERSATION_ID, request);
    expect(deps.refreshConversations).toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID, 'navigate');
    // The turn is launched before the screen opens: the screen finds the reply under way.
    expect(deps.startTurn.mock.invocationCallOrder[0]).toBeLessThan(
      deps.navigate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('remplace l’écran qui l’a lancé quand il le demande : on n’y revient pas en arrière', async () => {
    const { deps, open } = setup();

    await open({ reason: 'session-done', sessionId: SESSION_ID }, { replace: true });

    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID, 'replace');
  });

  it('un double appui ne demande la discussion qu’une fois', async () => {
    const { deps, open } = setup();

    const [first, second] = await Promise.all([
      open({ reason: 'week-review' }),
      open({ reason: 'week-review' }),
    ]);

    expect(first).toEqual(second);
    expect(deps.turnConversation).toHaveBeenCalledTimes(1);
    expect(deps.startTurn).toHaveBeenCalledTimes(1);
    expect(deps.navigate).toHaveBeenCalledTimes(1);
    // Over: a later press launches again.
    await open({ reason: 'week-review' });
    expect(deps.turnConversation).toHaveBeenCalledTimes(2);
  });

  it('deux tours différents en même temps se lancent tous les deux (#528)', async () => {
    const { deps, open } = setup();
    const PAIN_ID = '77777777-7777-4777-8777-777777777777';
    const touched: TrainingTurnRequest = {
      reason: 'pains-morning',
      sessionId: SESSION_ID,
      painIds: [PAIN_ID],
    };
    const worse: TrainingTurnRequest = { ...touched, answer: 'worse' };

    // Le corps touché, puis « Moins bien » pendant que la discussion s'ouvre.
    await Promise.all([open(touched), open(worse), open({ ...touched })]);

    expect(deps.startTurn.mock.calls.map(([, request]) => request)).toEqual([touched, worse]);
  });

  it('un échec dit pourquoi, sans rien ouvrir', async () => {
    const { deps, open } = setup(() =>
      Promise.reject(
        new ApiError({
          kind: 'server',
          status: 404,
          code: 'not_found',
          message: "Aucun programme d'entraînement en cours.",
        }),
      ),
    );

    await expect(open({ reason: 'week-review' })).resolves.toEqual({
      ok: false,
      message: "Aucun programme d'entraînement en cours.",
    });
    expect(deps.startTurn).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
  });
});
