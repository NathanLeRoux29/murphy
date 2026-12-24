import { ApiError } from '../../src/api/errors';
import { createBriefingOpener, type BriefingOpenerDeps } from '../../src/state/briefing';

const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
const TODAY = '2026-12-18';

function setup(dayConversation?: BriefingOpenerDeps['dayConversation']) {
  const deps = {
    today: jest.fn(() => TODAY),
    dayConversation: jest.fn<
      ReturnType<BriefingOpenerDeps['dayConversation']>,
      Parameters<BriefingOpenerDeps['dayConversation']>
    >(
      dayConversation ??
        (() => Promise.resolve({ conversationId: CONVERSATION_ID, written: false })),
    ),
    startTurn: jest.fn<Promise<boolean>, Parameters<BriefingOpenerDeps['startTurn']>>(() =>
      Promise.resolve(true),
    ),
    refreshConversations: jest.fn(() => Promise.resolve()),
    navigate: jest.fn(),
    alert: jest.fn<undefined, [string]>(),
  };
  return { deps, open: createBriefingOpener(deps) };
}

describe('ouverture du briefing du jour (#386)', () => {
  it('trouve la discussion du jour, y lance le briefing, puis l’ouvre', async () => {
    const { deps, open } = setup();

    await expect(open()).resolves.toEqual({ ok: true, conversationId: CONVERSATION_ID });

    expect(deps.dayConversation).toHaveBeenCalledWith({ date: TODAY });
    expect(deps.startTurn).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(deps.refreshConversations).toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(deps.alert).not.toHaveBeenCalled();
    // L'écran s'ouvre dès que la discussion est connue, puis le tour part : il partage la
    // lecture de l'écran (#520, point 24 ; #538).
    expect(deps.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      deps.startTurn.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('ouvre l’écran sans attendre que le tour parte (#538)', async () => {
    const { deps, open } = setup();
    let launch!: (started: boolean) => void;
    deps.startTurn.mockReturnValue(
      new Promise<boolean>((resolve) => {
        launch = resolve;
      }),
    );

    const opened = open();
    await Promise.resolve();
    await Promise.resolve();

    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID);
    launch(true);
    await expect(opened).resolves.toEqual({ ok: true, conversationId: CONVERSATION_ID });
  });

  it('rouvre la discussion d’un briefing déjà rédigé, sans relancer Murphy', async () => {
    const { deps, open } = setup(() =>
      Promise.resolve({ conversationId: CONVERSATION_ID, written: true }),
    );

    await expect(open()).resolves.toEqual({ ok: true, conversationId: CONVERSATION_ID });

    expect(deps.startTurn).not.toHaveBeenCalled();
    expect(deps.refreshConversations).toHaveBeenCalled();
    expect(deps.navigate).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it('lit le jour à chaque ouverture : le lendemain a sa propre discussion', async () => {
    const { deps, open } = setup();

    await open();
    deps.today.mockReturnValue('2026-12-19');
    await open();

    expect(deps.dayConversation).toHaveBeenNthCalledWith(2, { date: '2026-12-19' });
  });

  it('un double appui ne demande la discussion qu’une fois', async () => {
    const { deps, open } = setup();

    const [first, second] = await Promise.all([open(), open()]);

    expect(first).toEqual(second);
    expect(deps.dayConversation).toHaveBeenCalledTimes(1);
    expect(deps.startTurn).toHaveBeenCalledTimes(1);
    expect(deps.navigate).toHaveBeenCalledTimes(1);
    // Fini : un appui plus tard ouvre de nouveau.
    await open();
    expect(deps.dayConversation).toHaveBeenCalledTimes(2);
  });

  it('un échec dit pourquoi, en français, sans rien ouvrir', async () => {
    const message = 'La date doit être celle du jour, à un jour près.';
    const { deps, open } = setup(() =>
      Promise.reject(
        new ApiError({ kind: 'server', status: 400, code: 'invalid_request', message }),
      ),
    );

    await expect(open()).resolves.toEqual({ ok: false, message });

    expect(deps.alert).toHaveBeenCalledWith(message);
    expect(deps.startTurn).not.toHaveBeenCalled();
    expect(deps.navigate).not.toHaveBeenCalled();
  });

  it('sans réseau, le dit aussi', async () => {
    const { deps, open } = setup(() => Promise.reject(new ApiError({ kind: 'offline' })));

    const result = await open();

    expect(result.ok).toBe(false);
    expect(deps.alert).toHaveBeenCalledTimes(1);
    expect(deps.alert.mock.calls[0]?.[0]).toMatch(/\S/);
    expect(deps.navigate).not.toHaveBeenCalled();
  });
});
