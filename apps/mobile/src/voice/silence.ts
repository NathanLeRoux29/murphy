/**
 * The level of the microphone (`levelOf`, from 0 to 1) above which someone speaks: about
 * -33 dBFS. A quiet room stays well below, a voice near the phone well above. Set in the code,
 * to adjust on a real phone (#415).
 */
export const SPEECH_LEVEL = 0.45;

/** How long a silence ends what is said, in the hands-free mode (spec: about 1.5 s). */
export const SILENCE_END_MS = 1_500;

/** How long the voice must be heard before it counts: a click or a cough does not. */
const MIN_SPEECH_MS = 200;

/**
 * How long the microphone listens to nobody before it gives up: the recording starts afresh,
 * rather than growing for nothing.
 */
export const NO_SPEECH_GIVE_UP_MS = 30_000;

/**
 * Where a listening stands: nobody spoke yet (`waiting`), someone speaks (`speaking`), they have
 * stopped (`ended`), or nobody spoke for too long (`nothing`).
 */
export type ListeningState = 'waiting' | 'speaking' | 'ended' | 'nothing';

interface SilenceOptions {
  level?: number;
  silenceMs?: number;
  giveUpMs?: number;
}

/**
 * Tells, from the levels of the microphone read one after the other, when someone has finished
 * speaking (#415). `feed` takes the level and the time it was read at, in ms.
 */
export function createSilenceDetector({
  level: threshold = SPEECH_LEVEL,
  silenceMs = SILENCE_END_MS,
  giveUpMs = NO_SPEECH_GIVE_UP_MS,
}: SilenceOptions = {}) {
  let startedAt: number | null = null;
  let lastAt = 0;
  /** How long the voice was heard, lately: it fades as fast in the quiet. */
  let voiceMs = 0;
  let heard = false;
  let quietSince: number | null = null;

  return {
    feed(level: number, at: number): ListeningState {
      startedAt ??= at;
      const elapsed = Math.max(0, at - lastAt);
      lastAt = at;
      const loud = level >= threshold;
      if (!heard) {
        voiceMs = loud ? voiceMs + elapsed : Math.max(0, voiceMs - elapsed);
        if (voiceMs >= MIN_SPEECH_MS) {
          heard = true;
          return 'speaking';
        }
        return at - startedAt >= giveUpMs ? 'nothing' : 'waiting';
      }
      if (loud) {
        quietSince = null;
        return 'speaking';
      }
      quietSince ??= at;
      return at - quietSince >= silenceMs ? 'ended' : 'speaking';
    },
  };
}
