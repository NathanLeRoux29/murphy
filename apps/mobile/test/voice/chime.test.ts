import { CHIME_MAX_MS, playMicChime } from '../../src/voice/chime';
import { audioFake, resetExpoAudio, type FakePlayer } from '../expoAudioStandIn';

function player(): FakePlayer {
  const found = audioFake.players[0];
  if (found === undefined) throw new Error('Pas de lecteur.');
  return found;
}

/** Whether `promise` has settled, once the pending microtasks ran. */
async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  return done;
}

beforeEach(() => {
  resetExpoAudio();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('son d’ouverture du micro (#538)', () => {
  it('joue le son du dépôt, et finit avec lui', async () => {
    const played = playMicChime();

    expect(audioFake.players).toHaveLength(1);
    // Le fichier du dépôt, généré par scripts/makeMicSound.mjs : rien n'est téléchargé.
    expect(player().source).toBeDefined();
    expect(typeof player().source).not.toBe('string');
    expect(player().plays).toBe(1);
    expect(await settled(played)).toBe(false);

    player().finish();

    expect(await settled(played)).toBe(true);
    expect(player().removed).toBe(true);
  });

  it('un son illisible ne retient pas le micro', async () => {
    const played = playMicChime();

    player().fail();

    expect(await settled(played)).toBe(true);
    expect(player().removed).toBe(true);
  });

  it('un lecteur qui ne dit jamais sa fin ne retient pas le micro plus longtemps que la borne', async () => {
    const played = playMicChime();

    await jest.advanceTimersByTimeAsync(CHIME_MAX_MS - 1);
    expect(await settled(played)).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    expect(await settled(played)).toBe(true);
    expect(player().removed).toBe(true);
  });
});
