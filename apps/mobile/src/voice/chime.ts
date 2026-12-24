import { createAudioPlayer } from 'expo-audio';

/**
 * The longest the chime is waited for: a player that never tells its end, or tells it late, does
 * not keep the microphone shut. The sound itself lasts about 120 ms.
 */
export const CHIME_MAX_MS = 600;

/**
 * Plays the short, soft sound of the microphone opening in the hands-free mode (#538), a file of
 * the repository (`scripts/makeMicSound.mjs`), and resolves once it ended: the microphone opens
 * after it, so it never hears it. A sound that cannot play resolves all the same, at once.
 */
export function playMicChime(): Promise<void> {
  return new Promise((resolve) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- an asset Metro bundles.
    const player = createAudioPlayer(require('../../assets/sounds/micro_ouvert.wav') as number);
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      subscription.remove();
      player.remove();
      resolve();
    };
    const timer = setTimeout(end, CHIME_MAX_MS);
    const subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (status.error !== null || status.didJustFinish) end();
    });
    player.play();
  });
}
