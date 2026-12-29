import { speechSentences } from '@murphy/shared';
import { createStore } from 'zustand/vanilla';

import type { MurphyMood } from '../components/Murphy';
import { answerOf, isPhantom, isShortAnswer } from './answers';
import {
  MIC_DENIED,
  NOTHING_HEARD,
  RECOGNITION_FAILED,
  KEEPS_FAILING,
  recognitionNotice,
  TOO_NOISY,
} from './notices';
import { MAX_DICTATION_MS } from './recording';
import { createSilenceDetector } from './silence';
import { SPEECH_FAILED, type SpeakOutcome } from './speech';
import { LEVEL_POLL_MS, type VoiceRecorder } from './useVoiceRecorder';

/** What Murphy says once a card is confirmed aloud (mockup, section 4). */
export const CARD_CONFIRMED = 'C’est noté.';
/** What Murphy says once a card is cancelled aloud. */
export const CARD_CANCELLED = 'C’est annulé.';
/** What Murphy asks, once, when the answer to a card is neither « oui » nor « non ». */
export const NOT_UNDERSTOOD = 'Je n’ai pas compris : oui ou non ?';
/** What Murphy says when the answer is still not understood: the card waits for a touch. */
export const CARD_LEFT = 'Je laisse la carte à l’écran.';
/** What Murphy says when nobody spoke for long (`IDLE_PAUSE_MS`), before he pauses (#523). */
export const IDLE_PAUSED = 'Je me mets en pause.';

/**
 * How long the mode listens to nobody before it pauses (#523): a mode left open on the kitchen
 * counter neither keeps the microphone and the screen on for hours, nor sends the television to
 * Murphy.
 */
export const IDLE_PAUSE_MS = 3 * 60_000;

/**
 * Beyond this many characters, a reply is read aloud up to its first paragraph only (#523): the
 * written version asked aloud starts with one sentence for the ear (« Je l'ai écrite dans la
 * discussion. »), the rest is for the eyes.
 */
export const LONG_REPLY_CHARS = 400;

/** What Murphy adds to a reply cut for the voice, unless its first paragraph says it already. */
export const LATER_IN_WRITING = 'La suite est écrite dans la discussion.';

/**
 * What the voice reads of a reply: all of it, or the first paragraph of a long one, followed by
 * `LATER_IN_WRITING` when it does not say where the rest is.
 */
export function spokenPart(text: string): string {
  const reply = text.trim();
  if (reply.length <= LONG_REPLY_CHARS) return reply;
  const first = reply.split(/\n\s*\n/u).find((paragraph) => paragraph.trim() !== '');
  const said = first?.trim() ?? reply;
  // A single paragraph: nothing is cut.
  if (said === reply) return reply;
  return said.includes('dans la discussion') ? said : `${said} ${LATER_IN_WRITING}`;
}

/**
 * What the voice reads of a reply that streams (#521), as `content` stands: the sentences it can
 * read already, all of them once `done`, and whether nothing more will be read (`complete`). The
 * last sentence waits for what follows it, which may still change it (« M. », « 10.5 »); a
 * second paragraph waits to know whether the reply is long, of which only the first is read,
 * then `LATER_IN_WRITING` (`spokenPart`). Once the reply is done, the same as `spokenPart`.
 */
export function spokenSentences(
  content: string,
  done: boolean,
): { sentences: string[]; complete: boolean } {
  const reply = content.trim();
  const cut = reply.search(/\n\s*\n/u);
  const first = cut === -1 ? reply : reply.slice(0, cut).trim();
  if (cut !== -1 && reply.length > LONG_REPLY_CHARS) {
    const said = speechSentences(first);
    return {
      sentences: first.includes('dans la discussion') ? said : [...said, LATER_IN_WRITING],
      complete: true,
    };
  }
  if (done) return { sentences: speechSentences(reply), complete: true };
  if (cut !== -1) return { sentences: speechSentences(first), complete: false };
  return { sentences: speechSentences(reply).slice(0, -1), complete: false };
}

/**
 * How long the microphone stays shut once Murphy's voice ends or is cut: the end of his voice,
 * and its echo in the room, is not recorded, where it could be heard as a « oui ». A first
 * guess: à ajuster sur vrai téléphone.
 */
export const ECHO_GUARD_MS = 500;

/**
 * How many turns in a row heard nothing worth sending (no word, a phrase the recognition makes up
 * over noise) before the mode pauses, waiting for « Reprendre »: a noisy room sends nothing. As
 * many recognitions or replies failed in a row pause it too (#515).
 */
export const IGNORED_BEFORE_PAUSE = 3;

/**
 * Where the hands-free mode stands: it opens the microphone (the echo of his voice dying away, the
 * recorder starting: nothing said then is heard, #515), it listens, it thinks (the recognition,
 * the reply, a decision), it speaks, or it waits (Pause, or a microphone that cannot open).
 */
export type HandsFreePhase = 'opening' | 'listening' | 'thinking' | 'speaking' | 'paused';

/** A card waiting for « oui » or « non »; `strict`: it deletes, only a plain « oui » goes. */
export interface AskingCard {
  id: string;
  strict: boolean;
}

/** How a reply to what was said ended. */
/**
 * How a reply to what was said ended. `reading`: the reply was read aloud as it came (#521), its
 * reading ends then; without it, the reply is still to read.
 */
export type ReplyOutcome =
  | {
      kind: 'reply';
      text: string;
      pending: readonly AskingCard[];
      reading?: Promise<SpeakOutcome> | undefined;
    }
  | { kind: 'stopped' }
  | { kind: 'failed'; notice: string; reading?: Promise<SpeakOutcome> | undefined };

/** How a reading aloud ended (`speech.ts`). */
export type { SpeakOutcome } from './speech';

/**
 * How a decision said aloud ended: `decided` as said, `elsewhere` when the cards turned out
 * decided otherwise meanwhile (a touch, another device: the cards show where they stand), or
 * `failed` with the message of the failure.
 */
export type DecideOutcome =
  { kind: 'decided' } | { kind: 'elsewhere' } | { kind: 'failed'; notice: string };

export interface HandsFreeDeps {
  /** The microphone of the screen. */
  recorder: Pick<VoiceRecorder, 'start' | 'stop' | 'uri' | 'read'>;
  /** The text heard in a recording; `signal` gives it up. */
  transcribe(uri: string, signal: AbortSignal): Promise<string>;
  /** Deletes a recording: the sound is never kept. */
  discard(uri: string): void;
  /**
   * Sends what was said, as said aloud, and waits for the end of Murphy's reply. Its sentences
   * may be read as they come (#521): `speaking` hears of what is read so far, each time it grows,
   * or `null` once the voice failed while the reply still comes: nothing more of it is read.
   */
  send(text: string, speaking: (said: string | null) => void): Promise<ReplyOutcome>;
  /** Stops the reply under way, as the square of the input bar does. */
  stopReply(): void;
  /** Reads `text` aloud, and waits for its end. */
  speak(text: string): Promise<SpeakOutcome>;
  stopSpeaking(): void;
  /** Confirms or cancels cards, as their buttons do. */
  decide(ids: readonly string[], decision: 'confirm' | 'cancel'): Promise<DecideOutcome>;
  /** Whether a card still waits for a decision, none under way: one may be touched meanwhile. */
  stillPending(id: string): boolean;
  /**
   * Right after a decision: the reply of the turn Murphy goes on with (a card of a service, a week
   * validated), once it ends; `null` when none starts.
   */
  followUp(): Promise<ReplyOutcome> | null;
  /** The level of the microphone, from 0 to 1, at each read: the rings follow it. */
  onLevel?(level: number): void;
  /** A short vibration, when the voice cannot say what went wrong (#515). */
  buzz?(): void;
  /**
   * A short, soft sound as the microphone opens (#538), which resolves once it ended: the
   * microphone opens after it, so it never records it.
   */
  chime?(): Promise<void>;
  /** The time, in ms; `Date.now` by default. */
  now?: () => number;
}

export interface HandsFreeState {
  phase: HandsFreePhase;
  /** The face of the mascot. */
  mood: MurphyMood;
  /** What the owner said last, as heard. */
  heard: string | null;
  /** What Murphy says, or said last. */
  said: string | null;
  /** Why the last turn went wrong, in French, in place of « Je t'écoute… ». */
  notice: string | null;
  /** The cards waiting for « oui » or « non ». */
  asking: readonly AskingCard[];
  /** The cards of the last reply, by id: on screen, decided or not, until the next message. */
  cards: readonly string[];
  /** Opens the microphone: the loop starts. */
  start(): void;
  /** A touch of the screen: Murphy stops speaking, or his reply stops, and he listens again. */
  interrupt(): void;
  /** Stops the microphone and what goes on, without leaving. */
  pause(): void;
  /** Listens again after a pause. */
  resume(): void;
  /** Leaves: everything stops for good. */
  close(): void;
}

/**
 * The hands-free mode (#415): listens until the owner stops speaking (about 1.5 s of silence),
 * has what was said written by the recognition, sends it as said aloud, reads the reply, and
 * listens again. A card proposed waits for « oui » or « non », asked again once.
 */
export function createHandsFree(deps: HandsFreeDeps) {
  const now = deps.now ?? (() => Date.now());

  return createStore<HandsFreeState>()((set, get) => {
    /** Bumped by each stop of what goes on: the answers of an older turn are ignored. */
    let turn = 0;
    let poll: ReturnType<typeof setInterval> | null = null;
    let recognition: AbortController | null = null;
    let recording = false;
    /** A reply streams: a touch stops it. */
    let replying = false;
    /** The cards waiting were asked about again: the next answer not understood leaves them. */
    let askedAgain = false;
    /** The turns in a row that heard nothing worth sending (`IGNORED_BEFORE_PAUSE`). */
    let ignored = 0;
    /**
     * The recognitions and replies failed in a row (#515): a service down pauses the mode after
     * as many, instead of saying its failure for ever.
     */
    let failures = 0;
    let closed = false;
    /** The voice failed while the reply came, and said so already: its end says it no more. */
    let voiceLost = false;
    /** When the mode last listened afresh: nobody spoke since (`IDLE_PAUSE_MS`). */
    let quietSince = 0;
    /**
     * What the microphone does, one thing after the other: a start still under way when a pause
     * comes is closed before the next start begins, never over it.
     */
    let microphone: Promise<unknown> = Promise.resolve();

    function onMicrophone<T>(task: () => Promise<T>): Promise<T> {
      const next = microphone.then(task, task);
      microphone = next.catch(() => undefined);
      return next;
    }

    /** Stops what goes on: its answers will be ignored, the microphone and its file are gone. */
    function halt(): void {
      turn += 1;
      voiceLost = false;
      if (poll !== null) clearInterval(poll);
      poll = null;
      recognition?.abort();
      recognition = null;
      replying = false;
      if (recording) {
        recording = false;
        discardRecording();
      }
      deps.stopSpeaking();
    }

    /** Stops the microphone and deletes its file. */
    async function stopAndDiscard(): Promise<void> {
      const file = deps.recorder.uri();
      try {
        await deps.recorder.stop();
      } catch {
        // Already stopped: its file goes all the same.
      } finally {
        if (file !== null) deps.discard(file);
      }
    }

    function discardRecording(): void {
      void onMicrophone(stopAndDiscard);
    }

    /**
     * Opens the microphone, and listens until the end of what is said. `afterVoice`: Murphy's voice
     * just ended, the microphone waits for its echo to die away (`ECHO_GUARD_MS`). « Listening »
     * only once it records (#515): what is said before would be lost. `stillQuiet`: the
     * recording starts afresh after a long silence, which goes on counting (`IDLE_PAUSE_MS`).
     */
    function listen(notice: string | null = null, afterVoice = false, stillQuiet = false): void {
      if (closed) return;
      halt();
      if (!stillQuiet) quietSince = now();
      const own = turn;
      const mood = notice === null ? 'ecoute' : 'desole';
      set({ phase: 'opening', mood, notice });
      onMicrophone(async () => {
        // The sound of the microphone opening (#538), not again for a recording that starts
        // afresh in the same listening. It plays while the echo of Murphy's voice dies away, and
        // ends before the microphone records: it is never heard as speech.
        const chime = stillQuiet || own !== turn ? undefined : deps.chime?.();
        if (afterVoice && own === turn) {
          await new Promise((resolve) => setTimeout(resolve, ECHO_GUARD_MS));
        }
        await chime?.catch(() => undefined);
        if (own !== turn) return 'stale';
        const result = await deps.recorder.start();
        // Paused, or left, while the microphone was asked for: closed at once.
        if (own !== turn && result === 'recording') await stopAndDiscard();
        return result;
      }).then(
        (result) => {
          if (own !== turn) return;
          if (result === 'denied') {
            set({ phase: 'paused', mood: 'desole', notice: MIC_DENIED });
            return;
          }
          recording = true;
          set({ phase: 'listening' });
          const detector = createSilenceDetector();
          poll = setInterval(() => {
            const { level, durationMs } = deps.recorder.read();
            deps.onLevel?.(level);
            const state = detector.feed(level, now());
            if (state === 'speaking' && get().notice !== null)
              set({ notice: null, mood: 'ecoute' });
            const silent = state === 'waiting' || state === 'nothing';
            if (silent && now() - quietSince >= IDLE_PAUSE_MS) void rest();
            // Nobody spoke for long: the recording starts afresh, rather than growing.
            else if (state === 'nothing') listen(get().notice, false, true);
            else if (state === 'ended' || durationMs >= MAX_DICTATION_MS) void hear(own);
          }, LEVEL_POLL_MS);
        },
        () => {
          if (own === turn) set({ phase: 'paused', mood: 'desole', notice: RECOGNITION_FAILED });
        },
      );
    }

    /** What was said is over: the recognition writes it, then it goes to Murphy. */
    async function hear(own: number): Promise<void> {
      if (poll !== null) clearInterval(poll);
      poll = null;
      recording = false;
      set({ phase: 'thinking', mood: 'reflechit', notice: null });
      const controller = new AbortController();
      recognition = controller;
      const file = deps.recorder.uri();
      let text: string;
      try {
        const uri = await onMicrophone(() => deps.recorder.stop());
        text = uri === null || own !== turn ? '' : await deps.transcribe(uri, controller.signal);
      } catch (error) {
        // Said once the recording is gone (below), not after.
        if (own === turn) void failed(own, recognitionNotice(error));
        return;
      } finally {
        if (file !== null) deps.discard(file);
        if (recognition === controller) recognition = null;
      }
      if (own !== turn) return;
      if (isPhantom(text)) {
        await ignore(own);
        return;
      }
      ignored = 0;
      set({ heard: text, said: null });
      const asked = get().asking;
      const asking = asked.filter((card) => deps.stillPending(card.id));
      if (asking.length > 0) await answer(own, text, asking);
      else if (asked.length > 0 && answerOf(text) !== null) {
        // The answer to cards decided meanwhile, by a touch: nothing more to decide, nor to say.
        set({ asking: [] });
        listen();
      } else await converse(own, text);
    }

    /**
     * Nothing worth sending was heard: says so and listens again, or, after too many in a row,
     * says it pauses, and pauses (#515).
     */
    async function ignore(own: number): Promise<void> {
      ignored += 1;
      if (ignored < IGNORED_BEFORE_PAUSE) {
        await tell(own, NOTHING_HEARD);
        return;
      }
      ignored = 0;
      await tell(own, TOO_NOISY, () => {
        set({ phase: 'paused', mood: 'content', notice: TOO_NOISY });
      });
    }

    /**
     * The recognition or the reply failed: says why and listens again, or, after too many in a
     * row, says it pauses, and pauses (#515).
     */
    async function failed(own: number, notice: string): Promise<void> {
      failures += 1;
      if (failures < IGNORED_BEFORE_PAUSE) {
        await tell(own, notice);
        return;
      }
      failures = 0;
      await tell(own, KEEPS_FAILING, () => {
        set({ phase: 'paused', mood: 'desole', notice: KEEPS_FAILING });
      });
    }

    /** Nobody spoke for long (#523): Murphy says he pauses, and pauses. */
    async function rest(): Promise<void> {
      halt();
      const own = turn;
      set({ phase: 'speaking', mood: 'content', said: IDLE_PAUSED, notice: null });
      const outcome = await deps.speak(IDLE_PAUSED);
      if (own !== turn) return;
      if (outcome === 'failed') deps.buzz?.();
      set({ phase: 'paused', mood: 'content', notice: null });
    }

    /**
     * Sends what was said to Murphy, and reads his reply. `waiting`: cards still to decide, said
     * over by a request of its own (#522): they stay on screen, and are asked about again if the
     * reply brings none of its own.
     */
    async function converse(
      own: number,
      text: string,
      waiting: readonly AskingCard[] = [],
    ): Promise<void> {
      set({ asking: [], ...(waiting.length > 0 ? {} : { cards: [] }) });
      // Read as it comes: Murphy speaks from the first sentence on (#521). A voice that fails
      // meanwhile is told at once, not at the end of the reply, which goes on in writing.
      voiceLost = false;
      const speaking = (said: string | null): void => {
        if (own !== turn || voiceLost) return;
        if (said !== null) {
          set({ phase: 'speaking', mood: 'parle', said });
          return;
        }
        voiceLost = true;
        deps.buzz?.();
        set({ phase: 'thinking', mood: 'desole', notice: SPEECH_FAILED });
      };
      await follow(own, deps.send(text, speaking), waiting);
    }

    /**
     * Waits for the reply `pending`, then reads it and asks for its cards: a reply to what was
     * said, or a turn Murphy goes on with after a decision (#522). A reply without a card leaves
     * the cards on screen as they are, and asks again for those of `waiting` still to decide.
     */
    async function follow(
      own: number,
      pending: Promise<ReplyOutcome>,
      waiting: readonly AskingCard[] = [],
    ): Promise<void> {
      set({ phase: 'thinking', mood: 'reflechit' });
      replying = true;
      const reply = await pending;
      if (own !== turn) return;
      replying = false;
      if (reply.kind === 'stopped') {
        listen();
        return;
      }
      if (reply.kind === 'failed') {
        // What was read of it first, to its end.
        if (reply.reading !== undefined) {
          await reply.reading;
          if (own !== turn) return;
        }
        await failed(own, reply.notice);
        return;
      }
      failures = 0;
      askedAgain = false;
      set(
        reply.pending.length > 0
          ? { asking: reply.pending, cards: reply.pending.map((card) => card.id) }
          : { asking: waiting.filter((card) => deps.stillPending(card.id)) },
      );
      // Read as it came: listens again once its last sentence is said.
      if (reply.reading !== undefined) {
        if (get().phase !== 'speaking' && !voiceLost) set({ phase: 'speaking', mood: 'parle' });
        heardOut(own, await reply.reading);
        return;
      }
      if (reply.text.trim() === '') {
        listen();
        return;
      }
      await say(own, spokenPart(reply.text), 'parle');
    }

    /**
     * The answer to the cards waiting: confirmed, cancelled, or asked again once. Anything longer
     * than a hesitation is a request of its own (« Non, mets-le à onze heures »): it goes to
     * Murphy, the cards left undecided (#522).
     */
    async function answer(own: number, text: string, asking: readonly AskingCard[]) {
      const said = answerOf(text, { strict: asking.some((card) => card.strict) });
      if (said === null) {
        if (!isShortAnswer(text)) await converse(own, text, asking);
        else if (askedAgain) {
          set({ asking: [] });
          await say(own, CARD_LEFT, 'content');
        } else {
          askedAgain = true;
          await say(own, NOT_UNDERSTOOD, 'perplexe');
        }
        return;
      }
      // Looked at again just before: a touch may have decided them since.
      const still = asking.filter((card) => deps.stillPending(card.id));
      if (still.length === 0) {
        set({ asking: [] });
        listen();
        return;
      }
      set({ phase: 'thinking', mood: 'reflechit' });
      const outcome = await deps.decide(
        still.map((card) => card.id),
        said === 'yes' ? 'confirm' : 'cancel',
      );
      if (own !== turn) return;
      set({ asking: [] });
      // The turn Murphy goes on with, if any (#522): read once the decision is said. A touch
      // stops it meanwhile, as any reply.
      const chained = deps.followUp();
      if (chained !== null) replying = true;
      const next = chained === null ? undefined : () => follow(own, chained);
      if (outcome.kind === 'failed') {
        if (next === undefined) await tell(own, outcome.notice);
        else await say(own, outcome.notice, 'desole', next);
      }
      // Decided otherwise meanwhile: the cards say where they stand, Murphy says nothing wrong.
      else if (outcome.kind === 'elsewhere') {
        if (next === undefined) listen();
        else await next();
      } else if (said === 'yes') await say(own, CARD_CONFIRMED, 'ravi', next);
      else await say(own, CARD_CANCELLED, 'content', next);
    }

    /** Murphy says `text` with the face `mood`, then listens again, or goes on with `next`. */
    async function say(
      own: number,
      text: string,
      mood: MurphyMood,
      next?: () => Promise<void>,
    ): Promise<void> {
      set({ phase: 'speaking', mood, said: text });
      const outcome = await deps.speak(text);
      if (next !== undefined) {
        if (own !== turn) return;
        if (outcome === 'failed') deps.buzz?.();
        await next();
      } else heardOut(own, outcome);
    }

    /** Murphy's voice is over, as `outcome`: he listens again, once its echo dies away. */
    function heardOut(own: number, outcome: SpeakOutcome): void {
      if (own !== turn) return;
      if (outcome === 'failed' && !voiceLost) deps.buzz?.();
      listen(outcome === 'failed' ? SPEECH_FAILED : null, true);
    }

    /**
     * Murphy says what went wrong aloud (#515), then listens again with it on screen, or does
     * `then`. While he says it, it is the caption of his voice, not written twice. A voice that
     * cannot say it either: a vibration instead.
     */
    async function tell(own: number, notice: string, then?: () => void): Promise<void> {
      set({ phase: 'speaking', mood: 'desole', said: notice, notice: null });
      const outcome = await deps.speak(notice);
      if (own !== turn) return;
      if (outcome === 'failed') deps.buzz?.();
      if (then === undefined) listen(notice, true);
      else {
        halt();
        then();
      }
    }

    return {
      phase: 'paused',
      mood: 'content',
      heard: null,
      said: null,
      notice: null,
      asking: [],
      cards: [],
      start() {
        listen();
      },
      interrupt() {
        const { phase } = get();
        if (phase !== 'speaking' && phase !== 'thinking') return;
        if (replying) deps.stopReply();
        listen(null, phase === 'speaking');
      },
      pause() {
        if (closed) return;
        // Paused while he thinks: his reply stops too, rather than end unread (#523).
        if (replying) deps.stopReply();
        halt();
        set({ phase: 'paused', mood: 'content', notice: null });
      },
      resume() {
        ignored = 0;
        failures = 0;
        listen();
      },
      close() {
        halt();
        closed = true;
      },
    };
  });
}

/** The loop of the hands-free mode, as `createHandsFree` makes it. */
export type HandsFreeStore = ReturnType<typeof createHandsFree>;
