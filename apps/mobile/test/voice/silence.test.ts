import {
  createSilenceDetector,
  NO_SPEECH_GIVE_UP_MS,
  SILENCE_END_MS,
  SPEECH_LEVEL,
} from '../../src/voice/silence';

const LOUD = SPEECH_LEVEL + 0.2;
const QUIET = SPEECH_LEVEL - 0.2;

/** Feeds `level` every 100 ms from `from` to `to` (excluded), and gives the last answer. */
function feedFor(
  detector: ReturnType<typeof createSilenceDetector>,
  level: number,
  from: number,
  to: number,
) {
  let last = detector.feed(level, from);
  for (let at = from + 100; at < to; at += 100) last = detector.feed(level, at);
  return last;
}

describe('fin de parole au silence (#415)', () => {
  it('attend tant que personne ne parle', () => {
    const detector = createSilenceDetector();

    expect(feedFor(detector, QUIET, 0, 5_000)).toBe('waiting');
  });

  it('entend quelqu’un parler, puis finit après environ 1,5 s de silence', () => {
    const detector = createSilenceDetector();
    expect(SILENCE_END_MS).toBe(1_500);

    expect(feedFor(detector, LOUD, 0, 1_000)).toBe('speaking');
    expect(feedFor(detector, QUIET, 1_000, 1_000 + SILENCE_END_MS - 100)).toBe('speaking');
    expect(detector.feed(QUIET, 1_000 + SILENCE_END_MS)).toBe('ended');
  });

  it('une courte pause au milieu d’une phrase ne coupe pas', () => {
    const detector = createSilenceDetector();
    feedFor(detector, LOUD, 0, 1_000);
    feedFor(detector, QUIET, 1_000, 2_000);

    expect(feedFor(detector, LOUD, 2_000, 2_500)).toBe('speaking');
    expect(feedFor(detector, QUIET, 2_500, 3_500)).toBe('speaking');
  });

  it('un bruit bref (un clic, une toux) ne compte pas comme une parole', () => {
    const detector = createSilenceDetector();
    detector.feed(LOUD, 0);

    expect(feedFor(detector, QUIET, 100, 4_000)).toBe('waiting');
  });

  it('abandonne quand personne ne parle pendant longtemps', () => {
    const detector = createSilenceDetector();

    expect(detector.feed(QUIET, 0)).toBe('waiting');
    expect(detector.feed(QUIET, NO_SPEECH_GIVE_UP_MS - 1)).toBe('waiting');
    expect(detector.feed(QUIET, NO_SPEECH_GIVE_UP_MS)).toBe('nothing');
  });

  it('se règle dans le code : seuil, silence et abandon', () => {
    const detector = createSilenceDetector({ level: 0.9, silenceMs: 500, giveUpMs: 2_000 });

    expect(feedFor(detector, 0.8, 0, 900)).toBe('waiting');
    expect(feedFor(detector, 0.95, 900, 1_400)).toBe('speaking');
    expect(feedFor(detector, 0.5, 1_400, 2_000)).toBe('ended');

    const silent = createSilenceDetector({ giveUpMs: 1_000 });
    expect(feedFor(silent, 0, 0, 1_100)).toBe('nothing');
  });
});
