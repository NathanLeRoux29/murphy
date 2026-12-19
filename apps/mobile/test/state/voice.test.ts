import type { VoiceStatusResponse } from '@murphy/shared';

import {
  createVoiceStore,
  speechReady,
  transcriptionReady,
  VOICE_STATUS_MAX_AGE_MS,
} from '../../src/state/voice';

const READY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'whisper-small' },
  speech: { ready: true, model: 'qwen3-tts', voices: ['Serena', 'Aiden'], voice: 'Serena' },
};
const DICTATION_ONLY: VoiceStatusResponse = {
  transcription: { ready: true, model: 'whisper-small' },
  speech: { ready: false, model: null, voices: [], voice: null },
};
const NONE: VoiceStatusResponse = {
  transcription: { ready: false, model: null },
  speech: { ready: false, model: null, voices: [], voice: null },
};

function setup(answers: (VoiceStatusResponse | Error)[]) {
  let now = 1_000_000;
  const status = jest.fn(() => {
    const answer = answers.shift();
    if (answer === undefined) return Promise.reject(new Error('plus de réponse'));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
  const store = createVoiceStore({ status, now: () => now });
  return {
    store,
    status,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('état de la voix', () => {
  it('ne sait rien avant la première lecture : ni dictée ni voix', () => {
    const { store } = setup([]);

    expect(store.getState().status).toBeNull();
    expect(transcriptionReady(store.getState())).toBe(false);
    expect(speechReady(store.getState())).toBe(false);
  });

  it('lit GET /voice : la dictée et la voix prêtes', async () => {
    const { store } = setup([READY]);

    await store.getState().refresh();

    expect(store.getState().status).toEqual(READY);
    expect(transcriptionReady(store.getState())).toBe(true);
    expect(speechReady(store.getState())).toBe(true);
  });

  it('sans voix, la dictée reste ; sans service, rien', async () => {
    const { store, advance } = setup([DICTATION_ONLY, NONE]);

    await store.getState().refresh();
    expect(transcriptionReady(store.getState())).toBe(true);
    expect(speechReady(store.getState())).toBe(false);

    advance(VOICE_STATUS_MAX_AGE_MS);
    await store.getState().refresh();
    expect(transcriptionReady(store.getState())).toBe(false);
  });

  it('garde la lecture un moment : une discussion rouverte aussitôt ne relit pas', async () => {
    const { store, status, advance } = setup([READY, NONE]);

    await store.getState().refresh();
    advance(VOICE_STATUS_MAX_AGE_MS - 1);
    await store.getState().refresh();
    expect(status).toHaveBeenCalledTimes(1);

    advance(1);
    await store.getState().refresh();
    expect(status).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toEqual(NONE);
  });

  it('partage une lecture en cours', async () => {
    const { store, status } = setup([READY]);

    await Promise.all([store.getState().refresh(), store.getState().refresh()]);

    expect(status).toHaveBeenCalledTimes(1);
  });

  it('relit tout de suite quand on le force (réglages changés), et garde la plus récente', async () => {
    let finishFirst: (status: VoiceStatusResponse) => void = () => undefined;
    const status = jest
      .fn<Promise<VoiceStatusResponse>, []>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(NONE);
    const store = createVoiceStore({ status, now: () => 0 });

    const first = store.getState().refresh();
    await store.getState().refresh({ force: true });
    finishFirst(READY);
    await first;

    expect(status).toHaveBeenCalledTimes(2);
    expect(store.getState().status).toEqual(NONE);
  });

  it('un échec garde ce qui était su, et la lecture suivante réessaie', async () => {
    const { store, status } = setup([READY, new Error('injoignable'), NONE]);

    await store.getState().refresh();
    await store.getState().refresh({ force: true });
    expect(store.getState().status).toEqual(READY);

    await store.getState().refresh();
    expect(status).toHaveBeenCalledTimes(3);
    expect(store.getState().status).toEqual(NONE);
  });
});
