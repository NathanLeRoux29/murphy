import { ApiError } from '../../src/api/errors';
import { createMailAlertsOpener, type MailAlertsOpenerDeps } from '../../src/state/mailAlerts';

const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
const BATCH_ID = '8c1d6e4f-3a2b-4d9c-8e7f-2b3c4d5e6f70';
const OTHER_BATCH_ID = '9d2e7f50-4b3c-4e0d-9f80-3c4d5e6f7081';
const GONE = 'Ces mails importants ne sont plus connus.';

function setup(batchConversation?: MailAlertsOpenerDeps['batchConversation']) {
  const deps = {
    batchConversation: jest.fn<
      ReturnType<MailAlertsOpenerDeps['batchConversation']>,
      Parameters<MailAlertsOpenerDeps['batchConversation']>
    >(
      batchConversation ??
        (() => Promise.resolve({ conversationId: CONVERSATION_ID, written: false })),
    ),
    startTurn: jest.fn<Promise<boolean>, Parameters<MailAlertsOpenerDeps['startTurn']>>(() =>
      Promise.resolve(true),
    ),
    refreshConversations: jest.fn(() => Promise.resolve()),
    navigate: jest.fn(),
    alert: jest.fn<undefined, [string]>(),
  };
  return { deps, open: createMailAlertsOpener(deps) };
}

describe('ouverture des mails importants d’un lot (#443)', () => {
  it('trouve la discussion du lot, y lance le tour de Murphy, puis l’ouvre', async () => {
    const { deps, open } = setup();

    await expect(open(BATCH_ID)).resolves.toEqual({ ok: true, conversationId: CONVERSATION_ID });

    expect(deps.batchConversation).toHaveBeenCalledWith(BATCH_ID);
    expect(deps.startTurn).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(deps.refreshConversations).toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(deps.alert).not.toHaveBeenCalled();
    // Le tour part avant l'ouverture de l'écran : l'écran trouve la réponse en cours.
    expect(deps.startTurn.mock.invocationCallOrder[0]).toBeLessThan(
      deps.navigate.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('rouvre la discussion d’un lot déjà présenté, sans relancer Murphy', async () => {
    const { deps, open } = setup(() =>
      Promise.resolve({ conversationId: CONVERSATION_ID, written: true }),
    );

    await open(BATCH_ID);

    expect(deps.startTurn).not.toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it('une ouverture à la fois par lot : un double toucher ne demande la discussion qu’une fois', async () => {
    const { deps, open } = setup();

    const [first, second] = await Promise.all([open(BATCH_ID), open(BATCH_ID)]);

    expect(first).toEqual(second);
    expect(deps.batchConversation).toHaveBeenCalledTimes(1);
    expect(deps.startTurn).toHaveBeenCalledTimes(1);
  });

  it('le toucher d’un autre lot pendant une ouverture n’est pas perdu : il s’ouvre après', async () => {
    const { deps, open } = setup((batchId) =>
      Promise.resolve({
        conversationId: batchId === BATCH_ID ? CONVERSATION_ID : OTHER_BATCH_ID,
        written: false,
      }),
    );

    const [first, second] = await Promise.all([open(BATCH_ID), open(OTHER_BATCH_ID)]);

    expect(first).toEqual({ ok: true, conversationId: CONVERSATION_ID });
    expect(second).toEqual({ ok: true, conversationId: OTHER_BATCH_ID });
    expect(deps.batchConversation.mock.calls).toEqual([[BATCH_ID], [OTHER_BATCH_ID]]);
    // L'une après l'autre : la seconde discussion s'affiche en dernier.
    expect(deps.navigate.mock.calls).toEqual([[CONVERSATION_ID], [OTHER_BATCH_ID]]);
  });

  it('un lot qui n’est plus connu : le message du serveur, rien ne s’ouvre', async () => {
    const { deps, open } = setup(() =>
      Promise.reject(
        new ApiError({ kind: 'server', status: 404, code: 'not_found', message: GONE }),
      ),
    );

    await expect(open(BATCH_ID)).resolves.toEqual({ ok: false, message: GONE });

    expect(deps.alert).toHaveBeenCalledWith(GONE);
    expect(deps.startTurn).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
  });

  it('sans réseau, le dit aussi', async () => {
    const { deps, open } = setup(() => Promise.reject(new ApiError({ kind: 'offline' })));

    await open(BATCH_ID);

    expect(deps.alert).toHaveBeenCalledWith('Murphy fait dodo : impossible de joindre le serveur.');
    expect(deps.navigate).not.toHaveBeenCalled();
  });
});
