import { sentenceChunks, type Action, type ActionState } from '@murphy/shared';
import { useEffect, useState } from 'react';
import { Animated, AppState, Vibration } from 'react-native';

import { voiceApi } from '../api';
import { deletesSomething } from '../format/actionCard';
import { actionCardHandlers, type ActionCardHandlers } from '../state/actionCard';
import { useConversationStore } from '../state/conversations';
import { useMessageStore } from '../state/messages';
import { playMicChime } from './chime';
import { deleteRecording, readRecording } from './files';
import {
  createHandsFree,
  type AskingCard,
  type DecideOutcome,
  type HandsFreeStore,
  type ReplyOutcome,
  type SpeakOutcome,
  spokenSentences,
} from './handsFree';
import { useSpeechStore } from './speech';
import { LEVEL_POLL_MS, useVoiceRecorder, type VoiceRecorder } from './useVoiceRecorder';

/** A reply that ended without text nor a message of the store: it is said all the same. */
const REPLY_FAILED = 'Murphy n’a pas pu répondre. Réessaie.';

/** The conversation of the mode could not be opened again: nothing is sent elsewhere (#522). */
const CONVERSATION_LOST = 'Je n’arrive pas à rouvrir la discussion. Réessaie.';

/** The cards of a reply still waiting for the owner, said aloud: a deletion asks for a plain « oui ». */
function askingCards(actions: readonly Action[] | undefined): AskingCard[] {
  return (actions ?? [])
    .filter((action) => action.state === 'pending')
    .map((action) => ({ id: action.id, strict: deletesSomething(action) }));
}

/** Resolves once no reply streams in the message store. */
function whenIdle(): Promise<void> {
  if (!useMessageStore.getState().replying) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useMessageStore.subscribe((state) => {
      if (state.replying) return;
      unsubscribe();
      resolve();
    });
  });
}

/** How the reply under `key` ended, once no reply streams. */
function outcomeOf(key: string | undefined): ReplyOutcome {
  const state = useMessageStore.getState();
  const reply = key === undefined ? undefined : state.messages[key];
  if (reply?.role === 'assistant' && reply.status === 'complete') {
    return { kind: 'reply', text: reply.content, pending: askingCards(reply.actions) };
  }
  return { kind: 'failed', notice: state.error ?? REPLY_FAILED };
}

/**
 * Right after a decision: the reply of the turn of Murphy it started, if any (a card of a service,
 * a week validated: `actionCard.ts`), once no turn is asked nor streams any more; `null` when
 * none goes on (#522). The turn is asked synchronously by the decision, its reply streams once its
 * conversation is read: the store counts it in between (`turnsStarting`).
 */
function followUp(): Promise<ReplyOutcome> | null {
  const initial = useMessageStore.getState();
  if (!initial.replying && initial.turnsStarting === 0) return null;
  return new Promise((resolve) => {
    /** The bubble of the reply, once it streams. */
    let key: string | undefined;
    const settled = (state: typeof initial): boolean => {
      if (state.replying) {
        key ??= state.keys.at(-1);
        return false;
      }
      if (state.turnsStarting > 0) return false;
      // Refused before any reply (another one under way, a conversation left): nothing to read.
      resolve(key === undefined ? { kind: 'stopped' } : outcomeOf(key));
      return true;
    };
    if (settled(initial)) return;
    const unsubscribe = useMessageStore.subscribe((state) => {
      if (settled(state)) unsubscribe();
    });
  });
}

/** How long the phone vibrates when the voice cannot say what went wrong (#515). */
const BUZZ_MS = 300;

/** How many readings the hands-free mode asked for: each one has its own key. */
let readings = 0;

/** A new key for a reading of the hands-free mode. */
function readingKey(): string {
  readings += 1;
  return `hands-free-${String(readings)}`;
}

/** Resolves once the reading `key` is over: read to its end, stopped, or failed. */
function whenRead(key: string): Promise<SpeakOutcome> {
  const outcome = (state: { reading: string | null; notice: string | null }): SpeakOutcome =>
    state.notice !== null ? 'failed' : state.reading === null ? 'done' : 'stopped';
  if (useSpeechStore.getState().reading !== key) {
    return Promise.resolve(outcome(useSpeechStore.getState()));
  }
  return new Promise((resolve) => {
    const unsubscribe = useSpeechStore.subscribe((state) => {
      if (state.reading === key) return;
      unsubscribe();
      resolve(outcome(state));
    });
  });
}

/** Reads `text` aloud with the voice of the app, and resolves at its end. */
function speak(text: string): Promise<SpeakOutcome> {
  const key = readingKey();
  useSpeechStore.getState().read(key, text);
  return whenRead(key);
}

/**
 * Reads the reply under `replyKey` aloud as it streams (#521): each sentence it can read
 * (`spokenSentences`) joins the reading as soon as it comes, never twice; `speaking` hears of
 * what is read so far. A reply that starts afresh under the same bubble (a retry) is read afresh
 * from its first sentence. A voice that fails meanwhile: `speaking(null)`, and nothing more is
 * read. `finish`, once the reply is over, adds what is left and gives the end of the reading —
 * `undefined` when nothing was read, the reply then to read as before.
 */
function readAlong(replyKey: string, speaking: (said: string | null) => void) {
  let key = readingKey();
  let read: string[] = [];
  let complete = false;
  let opened = false;
  let lost = false;
  let seen: string | null = null;

  /** Forgets what was read: the reading under way stops, the next one opens anew. */
  function restart(): void {
    if (opened && useSpeechStore.getState().reading === key) useSpeechStore.getState().stop();
    key = readingKey();
    read = [];
    complete = false;
    opened = false;
    seen = null;
  }

  function take(content: string, done: boolean): void {
    if (lost) return;
    let next = spokenSentences(content, done);
    // No longer what was read, followed by more: another text took its place.
    if (read.some((sentence, index) => next.sentences[index] !== sentence)) {
      restart();
      next = spokenSentences(content, done);
    }
    complete = next.complete;
    const fresh = next.sentences.slice(read.length);
    if (fresh.length === 0) return;
    if (!opened) {
      useSpeechStore.getState().open(key);
      opened = true;
    }
    read = [...read, ...fresh];
    useSpeechStore.getState().append(key, sentenceChunks(fresh));
    speaking(read.join(' '));
  }

  const unsubscribe = useMessageStore.subscribe((state) => {
    const reply = state.messages[replyKey];
    if (reply?.role !== 'assistant') return;
    // A retry: its text will take the place of the one read.
    if (reply.status === 'retrying') {
      if (read.length > 0 || opened) restart();
      return;
    }
    // While it streams only: a reply stopped (a touch, Pause) has nothing more to read.
    if (complete || reply.status !== 'streaming' || reply.content === seen) return;
    seen = reply.content;
    take(reply.content, false);
  });

  // The voice failed while the reply still comes: said at once, the rest is not read.
  const unsubscribeVoice = useSpeechStore.subscribe((state) => {
    if (!opened || lost || state.reading === key || state.notice === null) return;
    lost = true;
    speaking(null);
  });

  return {
    finish(outcome: ReplyOutcome): Promise<SpeakOutcome> | undefined {
      unsubscribe();
      unsubscribeVoice();
      if (lost) return Promise.resolve('failed');
      if (outcome.kind === 'reply' && !complete) take(outcome.text, true);
      if (!opened) return undefined;
      useSpeechStore.getState().close(key);
      return whenRead(key);
    },
  };
}

/**
 * Confirms or cancels cards one after the other, as their buttons do, then looks where they stand
 * (`stateOf`): a handler answers « ok » for a card decided otherwise meanwhile (a touch whose
 * decision is under way, another device: a 409 read again), which Murphy must not say done.
 */
export function createDecide(
  handlers: Pick<ActionCardHandlers, 'confirm' | 'cancel'>,
  stateOf: (id: string) => ActionState | undefined,
) {
  return async (ids: readonly string[], decision: 'confirm' | 'cancel'): Promise<DecideOutcome> => {
    let failure: string | null = null;
    for (const id of ids) {
      const outcome = await (decision === 'confirm' ? handlers.confirm(id) : handlers.cancel(id));
      if (!outcome.ok) failure ??= outcome.message;
    }
    if (failure !== null) return { kind: 'failed', notice: failure };
    const said = decision === 'confirm' ? 'done' : 'cancelled';
    return ids.every((id) => stateOf(id) === said) ? { kind: 'decided' } : { kind: 'elsewhere' };
  };
}

const decide = createDecide(
  actionCardHandlers,
  (id) => useMessageStore.getState().shownAction(id)?.state,
);

/** Whether a card still waits for a decision: not decided, and none under way from its buttons. */
function stillPending(id: string): boolean {
  const state = useMessageStore.getState();
  return state.shownAction(id)?.state === 'pending' && state.sendingActions[id] === undefined;
}

export interface HandsFree {
  store: HandsFreeStore;
  /** The conversation spoken in: the one opened over, or the one created at the first message. */
  conversationId: string | null;
  /** The level of the microphone, from 0 to 1: the rings follow it on the native thread. */
  rings: Animated.Value;
}

/**
 * The loop of the hands-free mode on the app: the microphone (given once the screen has one),
 * the recognition, the message store, the voice and the cards. `onConversation` hears of the
 * conversation created at the first message, when it started without one.
 */
function createAppHandsFree(
  initial: string | null,
  onConversation: (id: string) => void,
  rings: Animated.Value,
) {
  let microphone: VoiceRecorder | null = null;
  let conversation = initial;
  const store = createHandsFree({
    recorder: {
      start: () =>
        // Never asked here: the system's window would send the app to the background, which
        // pauses the mode. The hands-free button asks before the screen opens.
        microphone === null
          ? Promise.reject(new Error('Aucun micro.'))
          : microphone.start({ ask: false }),
      stop: () => microphone?.stop() ?? Promise.resolve(null),
      uri: () => microphone?.uri() ?? null,
      read: () => microphone?.read() ?? { durationMs: 0, level: 0 },
    },
    async transcribe(uri, signal) {
      const bytes = await readRecording(uri);
      // No byte recorded: nothing was heard, no need to ask the server.
      return bytes.length === 0 ? '' : voiceApi.transcribe(bytes, signal);
    },
    discard: deleteRecording,
    async send(text, speaking) {
      // A reply already under way in the conversation opened over: its end first.
      await whenIdle();
      // Another conversation opened meanwhile (a notification touched): the mode's, first (#522).
      if (conversation !== null && useMessageStore.getState().conversationId !== conversation) {
        await useMessageStore.getState().open(conversation);
        if (useMessageStore.getState().conversationId !== conversation) {
          return { kind: 'failed', notice: CONVERSATION_LOST };
        }
      }
      if (conversation === null) {
        const created = await useConversationStore.getState().create();
        if (!created.ok) return { kind: 'failed', notice: created.message };
        conversation = created.value.id;
        onConversation(conversation);
        useMessageStore.getState().sendFirst(conversation, text, [], [], { spoken: true });
      } else if (!useMessageStore.getState().send(text, [], [], { spoken: true })) {
        return { kind: 'failed', notice: useMessageStore.getState().error ?? REPLY_FAILED };
      }
      // The reply's bubble, added with the message: read as it comes (#521).
      const key = useMessageStore.getState().keys.at(-1);
      const voice = key === undefined ? null : readAlong(key, speaking);
      await whenIdle();
      const outcome = outcomeOf(key);
      const reading = voice?.finish(outcome);
      return reading === undefined || outcome.kind === 'stopped'
        ? outcome
        : { ...outcome, reading };
    },
    stopReply: () => {
      useMessageStore.getState().stop();
    },
    speak,
    stopSpeaking: () => {
      useSpeechStore.getState().stop();
    },
    decide,
    stillPending,
    followUp,
    buzz: () => {
      Vibration.vibrate(BUZZ_MS);
    },
    chime: playMicChime,
    onLevel: (level) => {
      Animated.timing(rings, {
        toValue: level,
        duration: LEVEL_POLL_MS,
        useNativeDriver: true,
      }).start();
    },
  });
  return {
    store,
    setMicrophone(next: VoiceRecorder) {
      microphone = next;
    },
  };
}

/**
 * The hands-free mode of a screen (#415), on the app: `spoken` messages in the conversation
 * `initial`, or in a new one created at the first message. It listens from the start while
 * `active`, and pauses out of sight; the app in the background pauses it until « Reprendre »; the
 * screen gone ends it for good.
 */
export function useHandsFree(initial: string | null, active: boolean): HandsFree {
  const [conversationId, setConversationId] = useState(initial);
  const [rings] = useState(() => new Animated.Value(0));
  const [session] = useState(() => createAppHandsFree(initial, setConversationId, rings));
  const recorder = useVoiceRecorder({
    // The system stopped the microphone (an error, the media server gone): the mode pauses.
    onInterrupted: () => {
      session.store.getState().pause();
    },
  });

  // Before the loop starts below: effects run in their order.
  useEffect(() => {
    session.setMicrophone(recorder);
  }, [session, recorder]);

  useEffect(() => {
    if (!active) return undefined;
    session.store.getState().start();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') session.store.getState().pause();
    });
    return () => {
      subscription.remove();
      session.store.getState().pause();
    };
  }, [session, active]);

  // Gone: everything stops for good.
  useEffect(
    () => () => {
      session.store.getState().close();
    },
    [session],
  );

  return { store: session.store, conversationId, rings };
}
