import { failureOf } from '../api/errors';

/** The microphone is refused to the app: said under the field (#413). */
export const MIC_DENIED = 'Micro refusé : autorise-le dans les réglages d’Android.';

/** The recognition heard no word. */
export const NOTHING_HEARD = 'Je n’ai rien entendu.';

/** Too many turns in a row heard nothing worth sending: the hands-free mode pauses (#515). */
export const TOO_NOISY = 'Trop de bruit, je me mets en pause.';

/** The recognition or the replies failed too many times in a row: the mode pauses (#515). */
export const KEEPS_FAILING = 'Je n’arrive pas à répondre, je me mets en pause.';

/** The recognition failed, or the microphone did not start. */
export const RECOGNITION_FAILED =
  'La reconnaissance vocale ne répond pas. Réessaie ou écris ton message.';

/**
 * Why a recognition gave no text: a sound the server refused (unreadable, too long, too heavy: a
 * 4xx) is told in its own French words; anything else means the recognition does not answer.
 */
export function recognitionNotice(error: unknown): string {
  const failure = failureOf(error);
  if (failure.kind === 'server' && failure.status < 500 && failure.message.trim() !== '') {
    return failure.message;
  }
  return RECOGNITION_FAILED;
}
