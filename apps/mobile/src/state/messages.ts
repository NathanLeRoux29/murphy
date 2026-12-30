import {
  MAX_TOOL_CALLS_PER_REPLY,
  PHOTO_EXPIRED_MESSAGE,
  renumberCitations,
  type Action,
  type ActionState,
  type ActivityEntry,
  type DocumentFile,
  type MemoryEvent,
  type MemoryOrigin,
  type MessageRole,
  type MessageStatus,
  type Photo,
  type ReplySource,
  type StreamErrorCode,
} from '@murphy/shared';
import { create, type StoreApi, type UseBoundStore } from 'zustand';

import { api, streamDeps } from '../api';
import type { ApiClient, ServerMessage, Timers } from '../api/client';
import { failureMessage, failureOf, type ApiFailure } from '../api/errors';
import {
  retryLastReply,
  startAppTurn,
  sendMessage,
  type AppTurn,
  type StreamControl,
  type StreamDeps,
  type StreamHandlers,
} from '../api/stream';
import { systemTimers } from '../api/timers';
import { syncAppReminders, syncTrainingReview } from '../reminders/app';
import { deletePhotoFile, readPhotoBytes, type LocalPhoto } from '../photos/files';
import { MESSAGE_PHOTOS_GONE, photosGone } from '../photos/notices';
import {
  chatOutbox,
  memoryChatOutbox,
  newWaitingId,
  savedWaiting,
  type ChatOutbox,
  type WaitingMessage,
} from './chatOutbox';
import { useConversationStore } from './conversations';
import { notifyListsChanged } from './listsRefresh';
import { notifyMealsChanged } from './mealsRefresh';
import { notifyRemindersChanged } from './remindersRefresh';
import { messageContent } from './messageContent';

/**
 * `streaming` while the reply arrives; `retrying` while a retry waits for its first visible text
 * (the old text stays); `sending` for a message of the user whose photos are being sent, before
 * the message itself; `unsent` for a message of the user the server did not get; otherwise the
 * status the server saved.
 */
export type ChatMessageStatus = MessageStatus | 'streaming' | 'retrying' | 'sending' | 'unsent';

/**
 * A tool Murphy used during a reply: a tool bubble of the server (its label is ready to show after
 * « Murphy »; without `tool`, saved before the server kept it, it shows as an unknown tool), and
 * the tool call, given by the stream only.
 */
export type ActivityStep = ActivityEntry & { toolCallId?: string };

/**
 * What the owner did from the line « Murphy a retenu », kept by the line until the messages are
 * read again: the fact corrected (its new text and origin), or deleted.
 */
type MemoryTrace =
  { kind: 'corrected'; text: string; origin: MemoryOrigin } | { kind: 'deleted'; text: string };

/** What Murphy did to the memory card during a reply, and what the owner did since, if anything. */
export type ChatMemoryEvent = MemoryEvent & { trace?: MemoryTrace };

/** A decision the owner sends from the card of an action: « Revoir » reopens a failed one. */
export type ActionDecision = 'confirm' | 'cancel' | 'review';

export interface ChatMessage {
  /** Stable list key: the server id for loaded messages, a local key for the ones sent here. */
  key: string;
  /** The server id, once known (`start` for a message sent here). */
  id: string | null;
  role: MessageRole;
  /**
   * The text as shown. For a reply that has sources, its citations are renumbered as `sources`
   * numbers them (`renumberCitations`): `[n]` in the text is `sources[n - 1]`.
   */
  content: string;
  status: ChatMessageStatus;
  /**
   * The sources the reply cites, numbered 1, 2, 3… as its text shows them: as saved by the
   * server, or renumbered here while the reply streams, earlier conversations included (the reply
   * shows the web pages only, `AssistantMessage`). Absent when it cites none.
   */
  sources?: readonly ReplySource[];
  /** The tools Murphy used during the reply, in order. Absent when it used none. */
  activity?: readonly ActivityStep[];
  /**
   * What Murphy did to the memory card during the reply, in order: the line « Murphy a retenu ».
   * Absent when he changed nothing.
   */
  memory?: readonly ChatMemoryEvent[];
  /**
   * The action the reply proposed to the owner (one at most), as it stands now: the card under the
   * reply. Absent when it proposed none.
   */
  actions?: readonly Action[];
  /**
   * The photos of a message of the owner, in the order sent, as the server holds them: the grid
   * of the bubble. Absent for a message without any.
   */
  photos?: readonly Photo[];
  /**
   * The photos of a message sent here, as prepared on the phone (their files), in order: shown in
   * the bubble, and sent again by « Réessayer ». Kept until the server holds the message (`start`
   * of its stream, or a read that shows it): the bubble then shows the server's copies. Absent for
   * a message without any, and for a message read from the server.
   */
  localPhotos?: readonly LocalPhoto[];
  /**
   * The documents of a message of the owner, in the order sent, after its photos: a card each in
   * the bubble. Absent for a message without any.
   */
  documents?: readonly DocumentFile[];
  /**
   * A message of the owner written without the network (#463): « En attente · partira au retour
   * du réseau », kept on the phone (`chatOutbox`), its status `unsent`. Absent otherwise.
   */
  waiting?: Waiting;
}

/** What tells a message waiting: its id on the phone, its place and its hour (`WaitingMessage`). */
type Waiting = Omit<WaitingMessage, 'text'>;

interface MessagesState {
  /** The open conversation. Its title belongs to the conversation list (`conversations.ts`). */
  conversationId: string | null;
  /** The message keys, oldest first: the list subscribes to this array only. */
  keys: string[];
  /** The messages by key: each cell subscribes to its own entry. */
  messages: Record<string, ChatMessage>;
  /** Whether the messages of the open conversation have been read once. */
  loaded: boolean;
  /** From a send until `done` or the end of its stream: the send button is a stop button. */
  replying: boolean;
  /**
   * The turns of Murphy the app asked for (`startTurn`, `startTurnAfterReply`) whose reply does
   * not stream yet: their conversation read first, or the reply in progress to end. Counted until
   * their own reply starts (`replying`), so that the two are never both idle in between: the
   * hands-free mode follows the turn a decision starts (#522).
   */
  turnsStarting: number;
  /** The last error, one line of French text. Cleared by the next send or a successful read. */
  error: string | null;
  /**
   * The code of the stream `error` event behind `error` (`llm_error`, `interrupted`…), `null`
   * for any other error and when there is none.
   */
  errorCode: StreamErrorCode | null;
  /**
   * The kind of the failed call behind `error` (`offline`, `server`…), `null` for a stream
   * `error` event and when there is none: the screen leaves an `offline` one to the banner.
   */
  errorKind: ApiFailure['kind'] | null;
  /**
   * Opens a conversation: stops the reply in progress, then reads its messages. The
   * conversation already open is kept as is, its reply included, and only read again.
   */
  open(conversationId: string): Promise<void>;
  /**
   * Reads the messages of the open conversation again. Unsent messages stay, at the end. Does
   * nothing while a reply is coming.
   */
  reload(): Promise<void>;
  /**
   * Sends a message (trimmed, validated by the shared schema, `messageContent`) to the open
   * conversation, with its photos and its documents: each photo is sent first (`uploadPhoto`),
   * then the message with their ids and those of the documents, already on the server (sent as
   * soon as chosen). The store owns the files of the photos from then on, and deletes them once
   * they are no longer needed. Returns `false`, sending nothing, when the text is empty without an
   * attachment or too long, there are more than 3 attachments, the conversation is not loaded yet,
   * or a reply is coming.
   * `spoken`: the message was said aloud in the hands-free mode, Murphy answers short (#415).
   */
  send(
    content: string,
    photos?: readonly LocalPhoto[],
    documents?: readonly DocumentFile[],
    options?: SendOptions,
  ): boolean;
  /**
   * Opens a conversation just created here, known to be empty (nothing is read), and sends its
   * first message, like `send`. The reply in progress elsewhere is stopped, as by `open`. Returns
   * `false`, opening and sending nothing, when `send` would refuse the text and the photos.
   */
  sendFirst(
    conversationId: string,
    content: string,
    photos?: readonly LocalPhoto[],
    documents?: readonly DocumentFile[],
    options?: SendOptions,
  ): boolean;
  /**
   * Sends an `unsent` message again, as a new message at the end, all its photos sent again (the
   * server purges those a message never took). Returns `false`, sending nothing, when `key` is not
   * an unsent message or `send` would refuse.
   */
  resend(key: string): boolean;
  /**
   * « Annuler l’envoi » (#463): takes away a message waiting for the network, from the phone too.
   * `false`, taking nothing, for a message that does not wait.
   */
  cancelWaiting(key: string): boolean;
  /**
   * Generates the last reply again (retry route), when it ended in `error` or `interrupted`. Its
   * text stays until the new reply brings visible text. Returns `false`, sending nothing,
   * otherwise, or when `send` would refuse.
   */
  retry(): boolean;
  /**
   * Opens a conversation (as `open`), then launches there a turn of Murphy the app asks for: a
   * turn of the training in the conversation of a week (#333), or the morning briefing in the
   * conversation of a day (#386). No bubble of the owner, the reply streams at the end. Resolves
   * `false`, launching nothing, when the conversation could not be read, another one opened
   * meanwhile, or a reply is coming that answers this very turn (a second press). During another
   * reply, the turn waits for its end, once (#526). The server refusing it (409: a turn under
   * way, or this one already answered) shows no error: the conversation is read again, as it
   * stands.
   */
  startTurn(conversationId: string, turn: AppTurn): Promise<boolean>;
  /**
   * Launches a turn as `startTurn`, but once the reply in progress in `conversationId` ends, if
   * one streams: the turn after a card decided during a reply (#499). The turns waiting are
   * launched one after the other, never two at once, and forgotten with the conversation left.
   */
  startTurnAfterReply(conversationId: string, turn: AppTurn): void;
  /**
   * Stops the reply in progress, on the server too (#526): the partial text stays. A turn of
   * `startTurn` whose reply does not stream yet never starts.
   */
  stop(): void;
  /**
   * Leaves the open conversation, deleted: stops the reply in progress, ignores what its stream
   * and reads bring afterwards, and empties the messages and the error. Nothing is read.
   */
  reset(): void;
  /** Shows the memory events an undo changed (`undone`), wherever they are, as the server gives them. */
  applyMemoryEvents(events: readonly MemoryEvent[]): void;
  /**
   * The owner corrected this fact from a line: every line of the fact keeps the trace (its new
   * text and origin), and none offers an undo any more, which the server would refuse.
   */
  markMemoryCorrected(factId: string, fact: { text: string; origin: MemoryOrigin }): void;
  /**
   * The owner deleted this fact from a line: every line of the fact keeps the trace (« Tu as
   * supprimé : `text` »); the line of a fact forgotten to make room for it goes, as on the server.
   */
  markMemoryDeleted(factId: string, text: string): void;
  /**
   * The decisions sent from a card and not answered yet, by action id: the card shows them under
   * way, whatever cell draws it and however the reply was read since.
   */
  sendingActions: Readonly<Record<string, ActionDecision>>;
  /**
   * Marks a decision under way for this action. `false`, marking nothing, when one already is: a
   * second press sends nothing, even in the same frame.
   */
  startSending(actionId: string, decision: ActionDecision): boolean;
  /** The decision was answered (or failed): the card shows the action as it stands. */
  endSending(actionId: string): void;
  /**
   * Shows an action as the server gave it back (a decision, an edit), wherever it is. A read that
   * started before it is older: its actions are not shown.
   */
  applyAction(action: Action): void;
  /** An action as shown, where it stands included; `undefined` for one not shown. */
  shownAction(actionId: string): Action | undefined;
  /**
   * The actions confirmed during a reply whose confirmation failed: whether it went through is
   * read at the reply's end (#371). `mark` keeps the id of one; `take` answers whether it was
   * kept, and forgets it. Gone with the conversation left: the read waited for will never come,
   * its follow-ups were thrown with it (#371).
   */
  confirmedDuringReply: {
    mark(actionId: string): void;
    take(actionId: string): boolean;
  };
  /**
   * Reads the actions of the open conversation again, and only them: after a refusal (409), the
   * card shows where the action stands. During a reply, the read waits for its end (`later`): its
   * stream brings the decisions, and the server may not hold its action yet. A read that fails
   * (`failed`) changes nothing: the card already says why the decision failed, and what waited
   * for the read at the reply's end stays kept for the next read that succeeds (#371).
   * `afterRead` is called once that read at the reply's end is done (#371); never when the read
   * is done at once, nor for a conversation left before.
   */
  refreshActions(afterRead?: () => void): Promise<ActionRefresh>;
  /**
   * Running actions are no longer read again: the app went to the background, or the screen of
   * the conversation is no longer on show (`screen`).
   */
  pauseActionWatch(reason: ActionWatchPause): void;
  /**
   * The pause for `reason` is over: once none is left, running actions are read again at
   * intervals, the cap counted afresh.
   */
  resumeActionWatch(reason: ActionWatchPause): void;
}

/**
 * Whether `refreshActions` read the actions (`read`), waits for the reply's end (`later`), or
 * could not read them (`failed`).
 */
type ActionRefresh = 'read' | 'later' | 'failed';

/** Why running actions are not read again: the app in the background, or another screen shown. */
type ActionWatchPause = 'background' | 'screen';

export type MessageStore = UseBoundStore<StoreApi<MessagesState>>;

/** The files of the prepared photos: read to send them, deleted once no longer needed. */
interface PhotoFiles {
  read(uri: string): Promise<Uint8Array<ArrayBuffer>>;
  remove(uri: string): void;
}

const devicePhotoFiles: PhotoFiles = { read: readPhotoBytes, remove: deletePhotoFile };

export interface MessageStoreDeps {
  api: Pick<ApiClient, 'listMessages' | 'uploadPhoto' | 'stopReply'>;
  /** The phone's files by default. */
  photoFiles?: PhotoFiles;
  /** Where the messages waiting for the network are kept (#463); in memory only by default. */
  outbox?: ChatOutbox;
  stream: StreamDeps;
  timers: Timers;
  /**
   * Called with each title a stream brings and the conversation of that stream, even when
   * another conversation is open by then (for the conversation list).
   */
  onTitle?: (conversationId: string, title: string) => void;
  /**
   * Called with each failure of a call to the server and its conversation, still open: the app
   * answers `unauthorized` and `not_found` by navigating (`conversations.ts`).
   */
  onFailure?: (failure: ApiFailure, conversationId: string) => void;
  /** Called after each call to the server that succeeded: a read, or a stream that started. */
  onSuccess?: () => void;
  /**
   * Called once a reply of Murphy's is complete: its tools may have touched the reminders (#281).
   * Also once a reply cut short or failed is over, when one of its tools did touch them (#283):
   * the server keeps what the tool did, the phone must follow.
   */
  onReplyComplete?: () => void;
}

/**
 * A message sent again from those waiting, stopped before the server answered (another
 * conversation opened), keeps its conversation held this long: the server may still save it, and
 * the sender of the other conversations must find it there rather than send it again (#463).
 */
export const WAITING_HOLD_AFTER_STOP_MS = 5_000;

/**
 * Deltas are gathered for this long before the text is updated: the streaming cell renders at
 * most this often, however small the chunks.
 */
export const DELTA_FLUSH_MS = 50;

/**
 * Once a reply has sources, its text is renumbered (`renumberCitations`, which reads the whole
 * text) at most this often: the text then grows a few times per second instead of twenty.
 */
export const SOURCES_FLUSH_MS = 250;

/**
 * While an action of the open conversation runs and no reply streams (whose events would bring its
 * end), its state is read again this often, in ms, until it ends: a decision taken here, answered
 * while the app was away, or one read running.
 */
export const ACTION_POLL_MS = 2_500;

/**
 * The most reads in a row for actions that keep running: about a minute. They start again when
 * the app comes back to the foreground, or when the conversation opens again.
 */
export const MAX_ACTION_POLLS = 24;

/**
 * While the server still writes a reply this app no longer follows (#526: the network changed,
 * the conversation was left then opened again), the conversation is read again this often, in ms,
 * until the reply is over.
 */
export const REPLY_POLL_MS = 2_000;

/**
 * Reads of that reply that fail wait twice as long each time, up to this, in ms: the network may
 * be gone for a while. Its return (`reload`) or the conversation opened again reads at once.
 */
const REPLY_POLL_MAX_MS = 30_000;

/** Like the server, a reply counts as written from its first visible character on. */
const VISIBLE = /\S/;

/** The message with this text and these sources: `sources` is left out when there are none. */
function withSources(
  message: ChatMessage,
  content: string,
  sources: readonly ReplySource[],
): ChatMessage {
  if (sources.length > 0) return { ...message, content, sources };
  const next = { ...message, content };
  delete next.sources;
  return next;
}

/** Whether two sources hold the same fields, of the same values: sources hold plain values. */
function sameSource(a: ReplySource, b: ReplySource | undefined): boolean {
  if (b === undefined) return false;
  const fields = Object.entries(a);
  return (
    fields.length === Object.keys(b).length &&
    fields.every(([key, value]) => (b as Record<string, unknown>)[key] === value)
  );
}

function sameSources(a: readonly ReplySource[], b: readonly ReplySource[]): boolean {
  return a.length === b.length && a.every((source, index) => sameSource(source, b[index]));
}

/** The message with these tool steps: `activity` is left out when there are none. */
function withActivity(message: ChatMessage, steps: readonly ActivityStep[]): ChatMessage {
  if (steps.length > 0) return { ...message, activity: steps };
  const next = { ...message };
  delete next.activity;
  return next;
}

/** The message with these memory events: `memory` is left out when there are none. */
function withMemory(message: ChatMessage, events: readonly ChatMemoryEvent[]): ChatMessage {
  if (events.length > 0) return { ...message, memory: events };
  const next = { ...message };
  delete next.memory;
  return next;
}

/** The message with these actions: `actions` is left out when there are none. */
function withActions(message: ChatMessage, actions: readonly Action[]): ChatMessage {
  if (actions.length > 0) return { ...message, actions };
  const next = { ...message };
  delete next.actions;
  return next;
}

/**
 * How far an action went: it never goes back. Waiting, then running or not confirmed (a retry goes
 * from one to the other), then done or cancelled, which never change again.
 */
const ACTION_PROGRESS: Readonly<Record<ActionState, number>> = {
  pending: 0,
  running: 1,
  failed: 1,
  done: 2,
  cancelled: 2,
};
const DECIDED = ACTION_PROGRESS.done;

/**
 * The action to show once `next` comes, when `known` is shown: `next`, unless it would take the
 * card back (an answer, an event or a read that comes late), then `known`. One exception: an
 * action the card knows failed may wait again (« Revoir » reread the service) — the only way the
 * server answers `pending` for a failed one, and the answers that carry it are fresh (a late read
 * is set aside by its number before this sees it).
 */
function laterAction(known: Action | undefined, next: Action): Action {
  if (known === undefined) return next;
  const before = ACTION_PROGRESS[known.state];
  const after = ACTION_PROGRESS[next.state];
  return after > before ||
    (after === before && before !== DECIDED) ||
    (known.state === 'failed' && next.state === 'pending')
    ? next
    : known;
}

/** The action, added at the end, or in place of the one of the same id already there. */
function addAction(actions: readonly Action[], action: Action): readonly Action[] {
  const index = actions.findIndex((known) => known.id === action.id);
  return index === -1
    ? [...actions, action]
    : actions.with(index, laterAction(actions[index], action));
}

/** Every action shown, by id. */
function shownActions(messages: Readonly<Record<string, ChatMessage>>): Map<string, Action> {
  return new Map(
    Object.values(messages).flatMap((item) => (item.actions ?? []).map((a) => [a.id, a])),
  );
}

/** The event, added at the end, or in place of the one of the same id already there. */
function addMemoryEvent(
  events: readonly ChatMemoryEvent[],
  event: MemoryEvent,
): readonly ChatMemoryEvent[] {
  const index = events.findIndex((known) => known.id === event.id);
  return index === -1 ? [...events, event] : events.with(index, event);
}

function fromServer(message: ServerMessage): ChatMessage {
  const item = withActions(
    withMemory(
      withActivity(
        withSources(
          {
            key: message.id,
            id: message.id,
            role: message.role,
            content: message.content,
            // The reply the server still writes: under way, not interrupted (#526).
            status: message.replying === true ? 'streaming' : message.status,
          },
          message.content,
          message.sources ?? [],
        ),
        message.activity ?? [],
      ),
      message.memory ?? [],
    ),
    message.actions ?? [],
  );
  const photos = message.photos ?? [];
  const documents = message.documents ?? [];
  return {
    ...item,
    ...(photos.length > 0 && { photos }),
    ...(documents.length > 0 && { documents }),
  };
}

/** A message sent here whose request failed `offline`: the server may hold it or not. */
interface PendingCheck {
  text: string;
  /** The ids of its photos, sent before it, in order. */
  photoIds: readonly string[];
  /** The ids of its documents, in order. */
  documentIds: readonly string[];
  /** The ids of the messages shown when it was sent. */
  knownIds: ReadonlySet<string>;
}

/** Whether two lists of ids hold the same ids, in the same order. */
function sameIds(ids: readonly string[], expected: readonly string[]): boolean {
  return ids.length === expected.length && ids.every((id, index) => id === expected[index]);
}

/**
 * Whether the server saved it: its last message of the user is a new one, with this text, these
 * photos and these documents.
 */
function isSaved(messages: ServerMessage[], check: PendingCheck): boolean {
  const lastUser = messages.findLast((message) => message.role === 'user');
  if (lastUser?.content !== check.text || check.knownIds.has(lastUser.id)) return false;
  return (
    sameIds(
      (lastUser.photos ?? []).map((photo) => photo.id),
      check.photoIds,
    ) &&
    sameIds(
      (lastUser.documents ?? []).map((document) => document.id),
      check.documentIds,
    )
  );
}

/** Whether the server refused a message because it lost one of its photos. */
function isPhotoExpired(failure: ApiFailure): boolean {
  return (
    failure.kind === 'server' && failure.status === 400 && failure.message === PHOTO_EXPIRED_MESSAGE
  );
}

/**
 * The key of the reply `retry` generates again: the last message the server holds (unsent ones
 * are local only), when it is a reply in `error` or `interrupted`; otherwise `null`.
 */
export function retryableReply({
  keys,
  messages,
}: {
  keys: readonly string[];
  messages: Readonly<Record<string, ChatMessage>>;
}): string | null {
  // From the end: every cell asks on each change of the store, so this stops at the last message.
  const key = keys.findLast((k) => {
    const item = messages[k];
    return item !== undefined && item.status !== 'unsent';
  });
  const last = key === undefined ? undefined : messages[key];
  const failed = last?.status === 'error' || last?.status === 'interrupted';
  return last?.role === 'assistant' && failed ? last.key : null;
}

/** Whether the reply is coming: a send or a retry. Only then can a tool be at work. */
export function isLive(status: ChatMessageStatus | undefined): boolean {
  return status === 'streaming' || status === 'retrying';
}

interface Conversation {
  keys: readonly string[];
  messages: Readonly<Record<string, ChatMessage>>;
}

/**
 * The message of the owner a reply answers: the message just before it. `undefined` for a key
 * that is not a reply, or a reply that follows no message of the owner.
 */
function answeredBy({ keys, messages }: Conversation, replyKey: string): ChatMessage | undefined {
  if (messages[replyKey]?.role !== 'assistant') return undefined;
  const index = keys.lastIndexOf(replyKey);
  const answered = index > 0 ? messages[keys[index - 1] ?? ''] : undefined;
  return answered?.role === 'user' ? answered : undefined;
}

/**
 * How many photos the message of the owner that a reply answers carries. 0 for a key that is not
 * a reply, or a reply to a message without any.
 */
export function photosAnswered(conversation: Conversation, replyKey: string): number {
  return answeredBy(conversation, replyKey)?.photos?.length ?? 0;
}

/**
 * How many documents the message of the owner that a reply answers carries. 0 for a key that is
 * not a reply, or a reply to a message without any.
 */
export function documentsAnswered(conversation: Conversation, replyKey: string): number {
  return answeredBy(conversation, replyKey)?.documents?.length ?? 0;
}

/** The answer of a read still current: the messages, or a failure and the conversation read. */
type ReadResult =
  | { ok: true; messages: ServerMessage[]; seq: number }
  | { ok: false; failure: ApiFailure; conversationId: string };

/** How a message is sent: `spoken`, said aloud in the hands-free mode (#415). */
interface SendOptions {
  spoken?: boolean;
}

/** A message of the user sent here, from its photos to its reply. */
interface OutgoingMessage {
  conversationId: string;
  /** Its bubble. */
  userKey: string;
  /** The bubble of its reply, added once its photos are sent. */
  replyKey: string;
  text: string;
  localPhotos: readonly LocalPhoto[];
  /** Its documents, already on the server: the message carries their ids. */
  documents: readonly DocumentFile[];
  /** The ids of the messages shown when it was sent (`PendingCheck`). */
  knownIds: ReadonlySet<string>;
  /** Said aloud: Murphy answers short, to be heard (#415). */
  spoken: boolean;
}

/** The bubble a reply stream writes to. */
interface ReplyTarget {
  /** The conversation of the stream. */
  conversationId: string;
  /** The local message of the user, which `start` gives its server id (a send only). */
  userKey: string | null;
  replyKey: string;
  /**
   * A retry: the status the reply had. Its text and this status stay until the new reply brings
   * visible text, and come back if it ends before.
   */
  previousStatus: ChatMessageStatus | null;
  /**
   * A message with attachments: stopped before `start`, the server may lack it, so the read that
   * follows checks it (`isSaved`), and it stays unsent with them if the server lacks it.
   */
  stoppedCheck?: PendingCheck;
  /** The request failed before the stream opened. */
  onFailure(failure: ApiFailure): void;
}

export function createMessageStore(deps: MessageStoreDeps): MessageStore {
  const photoFiles = deps.photoFiles ?? devicePhotoFiles;
  const outbox = deps.outbox ?? memoryChatOutbox();
  /**
   * The messages sent again from those waiting, by key, until the server holds them (`start`) or
   * they end otherwise: offline again, they wait again under the same id (#463).
   */
  const waitingSent = new Map<string, Waiting>();
  /**
   * The conversations held (`ChatOutbox.hold`) by a message sent again from those waiting, by its
   * key, until the server holds it or the send fails: the sender of the other conversations
   * (`waitingSender.ts`) leaves them alone meanwhile, even once the screen left them.
   */
  const holding = new Map<string, string>();
  /** The messages sent here said aloud (#415): waiting, they keep it. Gone with the conversation. */
  const spokenKeys = new Set<string>();
  /** The messages waiting cancelled in this run of the app, by id: never shown again. */
  const cancelledWaiting = new Set<string>();
  /** Bumped by `open`: the answers and stream events of a conversation left since are ignored. */
  let generation = 0;
  let localCount = 0;
  /** The stream of the reply in progress, until `done` or its end. */
  let active: StreamControl | null = null;
  /**
   * Bumped by each send and each retry: a read started before it describes an older
   * conversation, so its answer and its error are both ignored.
   */
  let sends = 0;
  /** The messages awaiting the check that follows an `offline` failure, by key. */
  const checking = new Map<string, PendingCheck>();
  /**
   * A read asked by the end of a stream was overtaken by a quick send: it is done again after
   * the next `done`, or at the next end of a stream.
   */
  let staleRead = false;
  /** The next read of the running actions, `null` when none is planned. */
  let pollTimer: unknown = null;
  /** The reads in a row for actions that keep running (`MAX_ACTION_POLLS`). */
  let polls = 0;
  /** Why running actions are not read now: none, they are. */
  const watchPauses = new Set<ActionWatchPause>();
  /** Numbers each read of the messages, in the order they start. */
  let readSeq = 0;
  /**
   * For each action shown, the read its state is newer than, or equal to: the latest read shown
   * for it, or every read started before it came from a decision or from the stream. An older
   * read leaves it as it is, and shows the others.
   */
  const actionSeen = new Map<string, number>();
  /**
   * The server still writes the last reply, which no stream of this app follows (#526): the
   * conversation is read again every `REPLY_POLL_MS` until it is over.
   */
  let replyWatched = false;
  /** The next read of that reply, `null` when none is planned. */
  let replyTimer: unknown = null;
  /** The reads of that reply that failed in a row: the next one waits longer. */
  let replyFailures = 0;
  /** The turn the reply followed answers (`startTurn`): asked again meanwhile, it does not wait. */
  let followedTurn: AppTurn | null = null;
  /** Actions read again during a reply: the read is done at its end. */
  let readAfterReply = false;
  /** What waits for that read, called once it is done; gone with the conversation left. */
  let afterReplyRead: (() => void)[] = [];
  /**
   * The actions confirmed during a reply whose confirmation failed: whether it went through is
   * read at the reply's end (#371). Gone with the conversation left: the read waited for will
   * never come, its follow-ups were thrown with it (#371).
   */
  const confirmedDuringReply = new Set<string>();
  /**
   * The turns asked during a reply (`startTurnAfterReply`), launched one by one at its end; gone
   * with the conversation left.
   */
  let turnsAfterReply: AppTurn[] = [];
  /**
   * The `startTurn` under way, before their reply streams or they give up: `stop` cancels them
   * there, while their conversation is read and nothing streams yet to stop (#522).
   */
  const launches = new Set<{ stopped: boolean }>();
  /**
   * The first read of the conversation `open` left for, while it runs: a second `open` of the
   * same conversation shares it rather than leave again, which would make it out of date (#538).
   * The briefing opens the screen as soon as it knows the conversation, its turn reading it.
   */
  let opening: { generation: number; done: Promise<void> } | null = null;

  return create<MessagesState>()((set, get) => {
    /** Tells `turnsStarting` afresh. */
    function countTurns(): void {
      set({ turnsStarting: launches.size + turnsAfterReply.length });
    }

    function stopPolling(): void {
      deps.timers.clearTimeout(pollTimer);
      pollTimer = null;
    }

    /**
     * Plans the next read of the actions when one of the open conversation runs and no reply
     * streams, unless one is planned, the app is in the background, or the cap is reached.
     */
    function watchRunning(): void {
      const { conversationId, replying, messages } = get();
      if (pollTimer !== null || watchPauses.size > 0 || replying || conversationId === null) return;
      const running = Object.values(messages).some(
        (item) => item.actions?.some((action) => action.state === 'running') === true,
      );
      if (!running) {
        polls = 0;
        return;
      }
      if (polls >= MAX_ACTION_POLLS) return;
      pollTimer = deps.timers.setTimeout(() => {
        pollTimer = null;
        polls += 1;
        void get().refreshActions();
      }, ACTION_POLL_MS);
    }

    /**
     * After each read shown: the reply the server still writes (`streaming` once read) is followed
     * by reading the conversation again until it is over; the send button is a stop button
     * meanwhile. Once over, the reply is over for the screen too (`replyOver`).
     */
    function watchServerReply(): void {
      const writing = Object.values(get().messages).some((item) => item.status === 'streaming');
      if (!writing) {
        if (!replyWatched) return;
        endReplyWatch();
        replyOver();
        return;
      }
      // A stream of this app follows it already.
      if (active !== null) return;
      if (!replyWatched) {
        replyWatched = true;
        stopPolling();
        set({ replying: true });
      }
      planReplyRead();
    }

    /** Plans the next read of the reply the server writes, unless one is planned or paused. */
    function planReplyRead(): void {
      if (!replyWatched || replyTimer !== null || watchPauses.size > 0) return;
      const delay = Math.min(REPLY_POLL_MS * 2 ** replyFailures, REPLY_POLL_MAX_MS);
      replyTimer = deps.timers.setTimeout(() => {
        replyTimer = null;
        void readReply();
      }, delay);
    }

    /**
     * Reads the reply the server writes, now. A failure is said once for the reads that fail in a
     * row, and the next read waits longer (`planReplyRead`).
     */
    async function readReply(): Promise<void> {
      deps.timers.clearTimeout(replyTimer);
      replyTimer = null;
      const result = await fetchMessages();
      if (result === null || !replyWatched) return;
      if (!result.ok) {
        if (replyFailures === 0) fail(result.failure, result.conversationId);
        replyFailures += 1;
        planReplyRead();
        return;
      }
      replyFailures = 0;
      showMessages(result.messages, result.seq);
    }

    function endReplyWatch(): void {
      replyWatched = false;
      replyFailures = 0;
      deps.timers.clearTimeout(replyTimer);
      replyTimer = null;
    }

    /**
     * Asks the server to stop the reply of `conversationId` (#526): leaving no longer does. The
     * reply it no longer follows is then read again at once. A request that fails changes
     * nothing: the reply goes on, and a read shows it.
     */
    async function stopOnServer(conversationId: string): Promise<void> {
      try {
        await deps.api.stopReply(conversationId);
      } catch {
        // The reply goes on: the next read shows it.
      }
      if (!replyWatched || get().conversationId !== conversationId) return;
      void readReply();
    }

    function patch(key: string, change: Partial<ChatMessage>): void {
      const current = get().messages[key];
      if (current === undefined) return;
      set({ messages: { ...get().messages, [key]: { ...current, ...change } } });
    }

    function remove(key: string): void {
      const { keys, messages } = get();
      if (messages[key] === undefined) return;
      set({
        keys: keys.filter((k) => k !== key),
        messages: Object.fromEntries(Object.entries(messages).filter(([k]) => k !== key)),
      });
    }

    /**
     * Rewrites the memory events of every message with `change` (`null`: the event goes). The
     * messages whose events are unchanged keep their object, and the store is left alone when no
     * event changed.
     */
    function changeMemory(change: (event: ChatMemoryEvent) => ChatMemoryEvent | null): void {
      const { messages } = get();
      const changed = Object.values(messages).flatMap((item): [string, ChatMessage][] => {
        const known = item.memory;
        if (known === undefined) return [];
        const events = known.flatMap((event) => {
          const result = change(event);
          return result === null ? [] : [result];
        });
        const same =
          events.length === known.length && events.every((event, index) => event === known[index]);
        return same ? [] : [[item.key, withMemory(item, events)]];
      });
      if (changed.length > 0) set({ messages: { ...messages, ...Object.fromEntries(changed) } });
    }

    /** Every read started so far is older than this action, which just came. */
    function actionCame(actionId: string): void {
      actionSeen.set(actionId, readSeq);
    }

    /**
     * The actions of a message the read numbered `seq` gives: each one it is newer for as read,
     * none of them taken back (`laterAction`); the others as shown.
     */
    function readActions(
      known: ReadonlyMap<string, Action>,
      read: readonly Action[],
      seq: number,
    ): readonly Action[] {
      return read.map((action) => {
        if (seq <= (actionSeen.get(action.id) ?? 0)) return known.get(action.id) ?? action;
        actionSeen.set(action.id, seq);
        return laterAction(known.get(action.id), action);
      });
    }

    /**
     * The actions of the read numbered `seq` on the messages shown, and only them (`readActions`):
     * an action the server no longer has goes.
     */
    function showActions(read: readonly ServerMessage[], seq: number): void {
      const { messages } = get();
      const known = shownActions(messages);
      const byId = new Map(read.map((message) => [message.id, message.actions ?? []]));
      const changed = Object.values(messages).flatMap((item): [string, ChatMessage][] => {
        const readOnes = item.id === null ? undefined : byId.get(item.id);
        if (readOnes === undefined) return [];
        const actions = readActions(known, readOnes, seq);
        if (actions.length === 0 && item.actions === undefined) return [];
        return [[item.key, withActions(item, actions)]];
      });
      if (changed.length > 0) set({ messages: { ...messages, ...Object.fromEntries(changed) } });
    }

    /** Deletes the files of the photos of these messages, sent here. */
    function discardPhotos(items: readonly ChatMessage[]): void {
      for (const item of items) {
        for (const photo of item.localPhotos ?? []) photoFiles.remove(photo.uri);
      }
    }

    /** The server holds the message `key`: its files go, and its bubble shows the server's copies. */
    function serverHolds(key: string): void {
      const item = get().messages[key];
      if (item?.localPhotos === undefined) return;
      discardPhotos([item]);
      const held: ChatMessage = { ...item };
      delete held.localPhotos;
      set({ messages: { ...get().messages, [key]: held } });
    }

    function fail(failure: ApiFailure, conversationId: string): void {
      set({ error: failureMessage(failure), errorCode: null, errorKind: failure.kind });
      deps.onFailure?.(failure, conversationId);
    }

    /** The reply, or the upload of its photos, is over for the user: the send button comes back. */
    function replyOver(): void {
      active = null;
      followedTurn = null;
      set({ replying: false });
      // The stream no longer brings the decisions: an action still running is read again, the
      // count afresh, and a read asked during the reply is done now — its follow-ups once the
      // read succeeds (#371).
      polls = 0;
      if (readAfterReply) void get().refreshActions();
      watchRunning();
      // A turn asked meanwhile starts now (#499): its own end launches the next one.
      const { conversationId } = get();
      const next = turnsAfterReply.shift();
      if (next !== undefined && conversationId !== null) {
        void startTurnWith(conversationId, next, true);
      }
      countTurns();
    }

    /**
     * Keeps `turn` for the end of the reply in progress (#526), once: not when it waits already,
     * nor when it is the turn that reply answers (a second press). `false` when it is not kept.
     */
    function waitForReply(turn: AppTurn): boolean {
      const same = (known: AppTurn | null) => JSON.stringify(known) === JSON.stringify(turn);
      if (same(followedTurn) || turnsAfterReply.some(same)) return false;
      turnsAfterReply.push(turn);
      countTurns();
      return true;
    }

    /**
     * `startTurn`, counted among the turns starting (`turnsStarting`) until its reply streams or it
     * gives up. `queued`: a turn that waited for the end of a reply.
     */
    async function startTurnWith(
      conversationId: string,
      turn: AppTurn,
      queued: boolean,
    ): Promise<boolean> {
      const launch = { stopped: false };
      launches.add(launch);
      countTurns();
      try {
        return await launchTurn(conversationId, turn, launch, queued);
      } finally {
        // Its reply streams by now, or it gave up.
        launches.delete(launch);
        countTurns();
      }
    }

    /**
     * Launches a turn asked by the app (`startTurn`), once its conversation is read, unless
     * `launch` was stopped meanwhile. `queued`, a turn that waited for the end of a reply: refused
     * then (409), it was most often answered by that very reply, and says nothing.
     */
    async function launchTurn(
      conversationId: string,
      turn: AppTurn,
      launch: { stopped: boolean },
      queued: boolean,
    ): Promise<boolean> {
      await get().open(conversationId);
      if (launch.stopped || get().conversationId !== conversationId) return false;
      // A reply in progress there, followed or written by the server (#526): the turn waits.
      if (get().replying) return waitForReply(turn);
      if (!canSend()) return false;
      localCount += 1;
      const replyKey = `local-reply-${String(localCount)}`;
      set({
        keys: [...get().keys, replyKey],
        messages: {
          ...get().messages,
          [replyKey]: {
            key: replyKey,
            id: null,
            role: 'assistant',
            content: '',
            status: 'streaming',
          },
        },
      });
      follow(
        {
          conversationId,
          userKey: null,
          replyKey,
          previousStatus: null,
          onFailure(failure) {
            remove(replyKey);
            // 409 : un tour déjà fait ou en cours, une semaine qui n'est plus celle du
            // programme (#336), ou une discussion qui n'est pas celle d'un briefing (#386). La
            // discussion est relue pour montrer où en est le serveur ; son message reste à
            // l'écran, sauf pour un tour qui attendait la fin d'une réponse.
            const refused = failure.kind === 'server' && failure.status === 409;
            if (!(queued && refused)) fail(failure, conversationId);
            if (refused) void read(true);
          },
        },
        (handlers) => startAppTurn(deps.stream, conversationId, turn, handlers),
      );
      followedTurn = turn;
      return true;
    }

    /**
     * The send of the message `key`, sent again from those waiting, is over: its conversation is
     * free for the sender of the others — `later`, a while after, for the server to save it.
     */
    function releaseHold(key: string, later = false): void {
      const conversationId = holding.get(key);
      if (conversationId === undefined) return;
      holding.delete(key);
      if (!later) {
        outbox.release(conversationId);
        return;
      }
      deps.timers.setTimeout(() => {
        outbox.release(conversationId);
      }, WAITING_HOLD_AFTER_STOP_MS);
    }

    /** The keys of the messages waiting for the network, in their order. */
    function waitingKeys(): string[] {
      const { keys, messages } = get();
      return keys.filter((key) => messages[key]?.waiting !== undefined);
    }

    /** The messages waiting go last, in the order they were written. */
    function orderWaiting(): void {
      const { keys, messages } = get();
      const hour = (key: string) => messages[key]?.waiting?.at ?? '';
      const waiting = waitingKeys().sort((a, b) => hour(a).localeCompare(hour(b)));
      const others = keys.filter((key) => messages[key]?.waiting === undefined);
      const next = [...others, ...waiting];
      if (!sameIds(next, keys)) set({ keys: next });
    }

    /** The last message the server holds, as shown: the place of a message written now. */
    function lastServerId(): string | null {
      const { keys, messages } = get();
      const key = keys.findLast((one) => messages[one]?.id != null);
      return key === undefined ? null : (messages[key]?.id ?? null);
    }

    /** A new message waiting: its id on the phone, its place, its hour. */
    function newWaiting(spoken: boolean): Waiting {
      return {
        ...(spoken && { spoken: true }),
        id: newWaitingId(),
        afterId: lastServerId(),
        at: new Date().toISOString(),
      };
    }

    /** Whether the message may wait for the network: text only, neither photo nor document. */
    function canWait(key: string): boolean {
      const item = get().messages[key];
      return (
        item?.role === 'user' &&
        item.localPhotos === undefined &&
        item.photos === undefined &&
        item.documents === undefined
      );
    }

    /** The message `key` waits for the network, kept on the phone; sent again, under its id. */
    function keepWaiting(key: string): void {
      const { conversationId } = get();
      const item = get().messages[key];
      if (conversationId === null || item === undefined) return;
      const waiting = waitingSent.get(key) ?? newWaiting(spokenKeys.has(key));
      waitingSent.delete(key);
      releaseHold(key);
      patch(key, { status: 'unsent', waiting });
      orderWaiting();
      void outbox.add(conversationId, { ...waiting, text: item.content });
    }

    /** Written while others wait: it waits behind them, without trying the network. */
    function waitBehind(conversationId: string, text: string, spoken: boolean): void {
      localCount += 1;
      const key = `local-user-${String(localCount)}`;
      const waiting = newWaiting(spoken);
      set({
        keys: [...get().keys, key],
        messages: {
          ...get().messages,
          [key]: { key, id: null, role: 'user', content: text, status: 'unsent', waiting },
        },
      });
      orderWaiting();
      void outbox.add(conversationId, { ...waiting, text });
      // The network may be back: those waiting leave once the conversation is read.
      void get().reload();
    }

    /**
     * The message `key`, sent again from those waiting, no longer waits: the server holds it, or
     * it is « Non envoyé ». It leaves the phone.
     */
    function leftWaiting(key: string): void {
      releaseHold(key);
      const waiting = waitingSent.get(key);
      const { conversationId } = get();
      if (waiting === undefined || conversationId === null) return;
      waitingSent.delete(key);
      void outbox.remove(conversationId, waiting.id);
    }

    /**
     * After a read that reached the server: the messages waiting on the phone (kept before the app
     * closed) show, the ones the server already holds go (`savedWaiting`, against what was shown
     * before the read: `known`), and the first one left is sent.
     */
    async function settleWaiting(
      messages: readonly ServerMessage[],
      known: ReadonlySet<string>,
    ): Promise<void> {
      const { conversationId } = get();
      if (conversationId === null) return;
      const settleGeneration = generation;
      const stored = await outbox.list(conversationId);
      if (settleGeneration !== generation) return;
      const local = get().messages;
      const shown = new Map(
        waitingKeys().flatMap((key) => {
          const waiting = local[key]?.waiting;
          return waiting === undefined ? [] : [[waiting.id, key] as const];
        }),
      );
      const sending = new Set([...waitingSent.values()].map((waiting) => waiting.id));
      // Cancelled while the phone was read: neither shown again nor sent.
      const kept = stored.filter((one) => !cancelledWaiting.has(one.id));
      const all = [
        ...waitingKeys().flatMap((key): WaitingMessage[] => {
          const item = local[key];
          return item?.waiting === undefined ? [] : [{ ...item.waiting, text: item.content }];
        }),
        ...kept.filter((one) => !shown.has(one.id)),
      ].sort((a, b) => a.at.localeCompare(b.at));
      const saved = savedWaiting(messages, all, known);
      const restored: [string, ChatMessage][] = [];
      for (const one of all) {
        const key = shown.get(one.id);
        if (saved.has(one.id)) {
          if (key !== undefined) remove(key);
          void outbox.remove(conversationId, one.id);
        } else if (key === undefined && !sending.has(one.id)) {
          const restoredKey = `waiting-${one.id}`;
          const { text, ...waiting } = one;
          restored.push([
            restoredKey,
            { key: restoredKey, id: null, role: 'user', content: text, status: 'unsent', waiting },
          ]);
        }
      }
      if (restored.length > 0) {
        set({
          keys: [...get().keys, ...restored.map(([key]) => key)],
          messages: { ...get().messages, ...Object.fromEntries(restored) },
        });
      }
      orderWaiting();
      sendNextWaiting();
    }

    /**
     * Sends the first message waiting, when a send may start and no send of the messages waiting
     * from elsewhere holds the conversation: the others stay after it and its reply (#463).
     */
    function sendNextWaiting(): void {
      const { conversationId, messages } = get();
      const key = waitingKeys()[0];
      const item = key === undefined ? undefined : messages[key];
      if (key === undefined || item?.waiting === undefined) return;
      if (conversationId === null || !canSend() || !outbox.hold(conversationId)) return;
      // Kept before it goes: a copy the server makes of this send is no copy from elsewhere.
      const waiting: Waiting = { ...item.waiting, triedAt: new Date().toISOString() };
      void outbox.add(conversationId, { ...waiting, text: item.content });
      remove(key);
      sendText(conversationId, item.content, [], [], waiting.spoken === true, waiting);
      orderWaiting();
    }

    /** Whether a send, a resend or a retry may start now. */
    function canSend(): boolean {
      const { conversationId, loaded, replying } = get();
      return conversationId !== null && loaded && !replying;
    }

    /**
     * Reads the messages. `null` when the answer is out of date: another conversation opened, or
     * a message was sent.
     */
    async function fetchMessages(): Promise<ReadResult | null> {
      const id = get().conversationId;
      if (id === null) return null;
      const readGeneration = generation;
      const readSends = sends;
      readSeq += 1;
      const seq = readSeq;
      const outdated = () => readGeneration !== generation || readSends !== sends;
      try {
        const messages = await deps.api.listMessages(id);
        deps.onSuccess?.();
        return outdated() ? null : { ok: true, messages, seq };
      } catch (error) {
        return outdated() ? null : { ok: false, failure: failureOf(error), conversationId: id };
      }
    }

    /**
     * Shows the messages the server holds; the unsent ones stay after them, in their order. The
     * read numbered `seq`: when older than the actions shown, those it holds stay as shown.
     */
    function showMessages(
      messages: ServerMessage[],
      seq: number,
      extra: Partial<MessagesState> = {},
    ): void {
      // A fresh list settles the messages awaiting their check: the server shows its own copy,
      // or they are unsent.
      for (const [key, check] of checking) {
        if (!isSaved(messages, check)) patch(key, { status: 'unsent' });
        // Sent again from those waiting: held by the server now, or « Non envoyé ».
        leftWaiting(key);
      }
      checking.clear();
      const { keys, messages: local } = get();
      // What the screen showed before this read: a message waiting is not one of those.
      const shownIds = new Set(
        Object.values(local).flatMap((item) => (item.id === null ? [] : [item.id])),
      );
      const unsent = keys.flatMap((key) => {
        const item = local[key];
        return item?.status === 'unsent' ? [item] : [];
      });
      // The server shows its own copies of the photos sent: the files on the phone go.
      discardPhotos(Object.values(local).filter((item) => item.status !== 'unsent'));
      const known = shownActions(local);
      set({
        keys: [...messages.map((message) => message.id), ...unsent.map((item) => item.key)],
        messages: Object.fromEntries([
          ...messages.map((message): [string, ChatMessage] => {
            const item = fromServer(message);
            const actions = readActions(known, item.actions ?? [], seq);
            return [message.id, withActions(item, actions)];
          }),
          ...unsent.map((item): [string, ChatMessage] => [item.key, item]),
        ]),
        loaded: true,
        error: null,
        errorCode: null,
        errorKind: null,
        ...extra,
      });
      watchServerReply();
      watchRunning();
      void settleWaiting(messages, shownIds);
    }

    /**
     * `afterStream`: the end of a stream, or a retry refused with a 409, reads again. Its error stays on screen, and a read
     * overtaken by a send is done again later (`staleRead`).
     */
    async function read(afterStream = false): Promise<void> {
      const readGeneration = generation;
      const result = await fetchMessages();
      if (result === null) {
        if (afterStream && readGeneration === generation) staleRead = true;
        return;
      }
      if (!result.ok) {
        fail(result.failure, result.conversationId);
        return;
      }
      showMessages(
        result.messages,
        result.seq,
        afterStream
          ? { error: get().error, errorCode: get().errorCode, errorKind: get().errorKind }
          : {},
      );
    }

    /**
     * After an `offline` failure: the server saves the message before its headers, so it may
     * hold it. The messages are read first; only a message the server lacks becomes `unsent`,
     * as does one whose read fails or is overtaken by another send. A read that lands first
     * settles it the same way (`showMessages`).
     */
    async function confirmUnsent(userKey: string, failure: ApiFailure): Promise<void> {
      const result = await fetchMessages();
      const check = checking.get(userKey);
      // Settled by another read, or another conversation opened.
      if (check === undefined) return;
      if (result?.ok !== true) {
        // The error of the send stays on screen.
        checking.delete(userKey);
        // Neither the send nor the read reach the server: the message waits for the network
        // (#463). One with attachments stays « Non envoyé », as one overtaken by another send.
        const unreachable = result?.failure.kind === 'offline';
        if (failure.kind === 'offline' && unreachable && canWait(userKey)) keepWaiting(userKey);
        else {
          patch(userKey, { status: 'unsent' });
          leftWaiting(userKey);
        }
        return;
      }
      showMessages(
        result.messages,
        result.seq,
        isSaved(result.messages, check)
          ? {}
          : { error: failureMessage(failure), errorKind: failure.kind },
      );
    }

    /**
     * Follows a reply stream into `target`: deltas gathered every `DELTA_FLUSH_MS`, `done`,
     * title, errors, and the end (`stopped`, `cut`, `error`). Starts the reply for the screen.
     */
    function follow(target: ReplyTarget, openStream: (handlers: StreamHandlers) => StreamControl) {
      const { conversationId, userKey, replyKey, previousStatus } = target;
      const followGeneration = generation;
      sends += 1;
      // The stream brings the decisions: running actions are read again at its end.
      stopPolling();
      set({ replying: true, error: null, errorCode: null, errorKind: null });

      let started = false;
      let failed = false;
      let errorCode: StreamErrorCode | null = null;
      /** Every delta so far: it replaces the text of the bubble once it holds a visible one. */
      let received = '';
      /** Every source of the reply so far, numbered as the model cites them (`sources` event). */
      let sources: readonly ReplySource[] = [];
      /**
       * The tool steps of this reply. `null` for a retry until its first step or its first visible
       * text: the steps of the old reply stay until then, like its text.
       */
      let steps: readonly ActivityStep[] | null = previousStatus === null ? [] : null;
      /** A retry: the steps of the old reply, which come back with its text if it ends before. */
      const previousSteps = get().messages[replyKey]?.activity ?? [];
      let flushTimer: unknown = null;
      /** A tool of this reply changed the lists: the pages that show them read them again. */
      let listsTouched = false;
      /** A tool of this reply changed the reminders or the timers (#283). */
      let remindersTouched = false;
      /** A tool of this reply changed a slot of the week of meals (#602). */
      let mealsTouched = false;
      const current = () => followGeneration === generation;
      const visible = () => VISIBLE.test(received);

      /** Gathers what comes until the next flush: longer once the text must be renumbered. */
      function scheduleFlush(): void {
        flushTimer ??= deps.timers.setTimeout(
          flush,
          sources.length > 0 ? SOURCES_FLUSH_MS : DELTA_FLUSH_MS,
        );
      }

      /**
       * Shows the text received so far. With sources, it is renumbered and only the sources it
       * cites are kept (`renumberCitations`), as the server saves them when the reply stops.
       */
      function flush(): void {
        deps.timers.clearTimeout(flushTimer);
        flushTimer = null;
        if (!visible()) return;
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        const cited =
          sources.length > 0 ? renumberCitations(received, sources) : { text: received, sources };
        // A retry: its first visible text replaces the old one, its steps too, and the reply is
        // streaming.
        const retrying = reply.status === 'retrying';
        if (retrying) steps ??= [];
        const shownSources = reply.sources ?? [];
        const unchangedSources = sameSources(shownSources, cited.sources);
        if (!retrying && unchangedSources && reply.content === cited.text) return;
        // The same list as shown keeps its array: the pill of the sources does not render again.
        const next = withSources(
          reply,
          cited.text,
          unchangedSources ? shownSources : cited.sources,
        );
        set({
          messages: {
            ...get().messages,
            [replyKey]: retrying
              ? { ...withActivity(next, steps ?? []), status: 'streaming' }
              : next,
          },
        });
      }

      /** Shows the steps of this reply: called once it owns them (`steps` is not `null`). */
      function showSteps(next: readonly ActivityStep[]): void {
        steps = next;
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        set({ messages: { ...get().messages, [replyKey]: withActivity(reply, next) } });
      }

      /** At the end of the stream, a step without its result was cut short. */
      function cancelRunning(): void {
        if (steps?.some((step) => step.state === 'running') !== true) return;
        showSteps(
          steps.map((step) => (step.state === 'running' ? { ...step, state: 'cancelled' } : step)),
        );
      }

      /**
       * Shows an action of the reply at once, as its memory events: the server saved it with the
       * reply, which keeps it even if it stops or is tried again.
       */
      function showAction(action: Action): void {
        const reply = get().messages[replyKey];
        if (reply === undefined) return;
        actionCame(action.id);
        set({
          messages: {
            ...get().messages,
            [replyKey]: withActions(reply, addAction(reply.actions ?? [], action)),
          },
        });
      }

      /**
       * Once the reply is over, done or not: if one of its tools changed the lists, the pages
       * that show them read them again (#277) — once, a stopped or failed reply included, the
       * server keeping what the tool did.
       */
      function tellListsChanged(): void {
        if (!listsTouched) return;
        listsTouched = false;
        notifyListsChanged();
      }

      /**
       * Once the reply is over, done or not: if one of its tools changed the reminders or the
       * timers, the pages that show them read them again (#283), once.
       */
      function tellRemindersChanged(): void {
        if (!remindersTouched) return;
        remindersTouched = false;
        notifyRemindersChanged();
      }

      /**
       * Once the reply is over, done or not: if one of its tools changed a slot of the week of
       * meals, what follows the week aligns on it again (#602), once.
       */
      function tellMealsChanged(): void {
        if (!mealsTouched) return;
        mealsTouched = false;
        notifyMealsChanged();
      }

      /** The reply is over for the user: the send button comes back. */
      function release(): void {
        if (active !== control) return;
        replyOver();
      }

      // `open` stops following the reply in progress, and a stopped stream reports nothing but `onEnd`;
      // a stream left during its title phase reports only `onTitle` and `onEnd`. These two are
      // the only handlers that can run after another conversation opened.
      const control = openStream({
        onStart({ userMessageId, assistantMessageId }) {
          started = true;
          deps.onSuccess?.();
          if (userKey !== null && userMessageId !== undefined) {
            patch(userKey, { id: userMessageId });
            serverHolds(userKey);
            leftWaiting(userKey);
          }
          if (userKey !== null) releaseHold(userKey);
          patch(replyKey, { id: assistantMessageId });
        },
        onDelta(chunk) {
          received += chunk;
          scheduleFlush();
        },
        onSources(list) {
          sources = list;
          scheduleFlush();
        },
        onMemory(event) {
          // Shown at once: the server saved it with the reply, which keeps it even if it stops
          // or is tried again.
          const reply = get().messages[replyKey];
          if (reply === undefined) return;
          set({
            messages: {
              ...get().messages,
              [replyKey]: withMemory(reply, addMemoryEvent(reply.memory ?? [], event)),
            },
          });
        },
        onActionProposed(action) {
          showAction(action);
        },
        onActionDecided(action) {
          showAction(action);
        },
        onToolStart({ toolCallId, tool, label, detail }) {
          const known = steps ?? [];
          if (known.length >= MAX_TOOL_CALLS_PER_REPLY) return;
          if (known.some((step) => step.toolCallId === toolCallId)) return;
          showSteps([
            ...known,
            {
              toolCallId,
              ...(tool !== undefined && { tool }),
              label,
              state: 'running',
              ...(detail !== undefined && { detail }),
            },
          ]);
        },
        onToolResult({
          toolCallId,
          label,
          state = 'done',
          list,
          reminder,
          timer,
          mail,
          recipe,
          meal,
          detail,
        }) {
          const index =
            steps?.findIndex(
              (step) => step.toolCallId === toolCallId && step.state === 'running',
            ) ?? -1;
          const step = steps?.[index];
          if (steps === null || step === undefined) return;
          if (state === 'done' && (step.tool === 'lists' || list !== undefined))
            listsTouched = true;
          if (
            state === 'done' &&
            (step.tool === 'reminders' ||
              step.tool === 'timers' ||
              reminder !== undefined ||
              timer !== undefined)
          )
            remindersTouched = true;
          if (state === 'done' && meal?.action === 'changed') mealsTouched = true;
          showSteps(
            steps.with(index, {
              ...step,
              label,
              state,
              ...(list !== undefined && { list }),
              ...(reminder !== undefined && { reminder }),
              ...(timer !== undefined && { timer }),
              ...(mail !== undefined && { mail }),
              ...(recipe !== undefined && { recipe }),
              ...(meal !== undefined && { meal }),
              ...(detail !== undefined && { detail }),
            }),
          );
        },
        onDone() {
          flush();
          cancelRunning();
          patch(replyKey, { status: 'complete' });
          release();
          deps.onReplyComplete?.();
          tellListsChanged();
          tellRemindersChanged();
          tellMealsChanged();
          if (staleRead) {
            staleRead = false;
            void read(true);
          }
          // The messages written without the network leave one after the other (#463).
          sendNextWaiting();
        },
        onTitle(title) {
          deps.onTitle?.(conversationId, title);
        },
        onError({ code, message }) {
          errorCode = code;
          set({ error: message, errorCode: code, errorKind: null });
        },
        onFailure(failure) {
          failed = true;
          target.onFailure(failure);
        },
        onEnd(reason) {
          // Sent again from those waiting and not held by the server: the send is over. Stopped
          // (another conversation opened), the server may still save it: held a while longer.
          if (!started && userKey !== null) releaseHold(userKey, reason === 'stopped');
          if (!current()) {
            deps.timers.clearTimeout(flushTimer);
            // Another conversation opened: the reminder its tools created must still ring, and
            // the pages that show the lists or the reminders still read them again (#342).
            if (remindersTouched) deps.onReplyComplete?.();
            tellListsChanged();
            tellRemindersChanged();
            tellMealsChanged();
            return;
          }
          flush();
          cancelRunning();
          release();
          tellListsChanged();
          // Done, the reply already said it was complete; cut short or failed, a reminder its
          // tools created still has to ring.
          if (reason !== 'done' && remindersTouched) deps.onReplyComplete?.();
          tellRemindersChanged();
          tellMealsChanged();
          if (reason === 'done' || failed) return;
          if (previousStatus !== null && !visible()) {
            // A retry with no visible text yet: the server kept the reply as it was, its steps
            // included, even after a tool of the retry started.
            const reply = get().messages[replyKey];
            if (reply !== undefined) {
              set({
                messages: {
                  ...get().messages,
                  [replyKey]: { ...withActivity(reply, previousSteps), status: previousStatus },
                },
              });
            }
          } else if (reason === 'stopped' && !started) {
            remove(replyKey);
            if (userKey !== null && target.stoppedCheck !== undefined)
              checking.set(userKey, target.stoppedCheck);
          } else {
            // As saved by the server: only `interrupted` keeps a reply interrupted.
            const failedReply = reason === 'error' && errorCode !== 'interrupted';
            patch(replyKey, { status: failedReply ? 'error' : 'interrupted' });
          }
          // Read what the server holds: a message stopped before `start` may be saved, a cut
          // may have saved more than what arrived here, and a retry that failed kept its row.
          if (
            !started ||
            reason === 'cut' ||
            (reason === 'error' && previousStatus !== null) ||
            staleRead
          ) {
            staleRead = false;
            void read(true);
          }
          // The server answered, with an error: the next message waiting goes (#463). A cut is
          // read again first, and the read that reaches the server sends it.
          if (reason === 'error' && started) sendNextWaiting();
        },
      });
      active = control;
    }

    /**
     * Leaves the open conversation for `conversationId` (`null`: none): stops following the reply
     * in progress, which the server finishes all the same (#526), and empties the screen. The answers and stream events of the conversation left
     * are ignored from now on. `loaded` for a conversation known to be empty (just created here).
     */
    function leave(conversationId: string | null, loaded = false): void {
      generation += 1;
      checking.clear();
      // Still kept on the phone: read again, and checked, when the conversation opens again.
      waitingSent.clear();
      spokenKeys.clear();
      staleRead = false;
      // The actions of the conversation left are no longer read; those of the next one afresh.
      stopPolling();
      polls = 0;
      endReplyWatch();
      followedTurn = null;
      readAfterReply = false;
      afterReplyRead = [];
      confirmedDuringReply.clear();
      turnsAfterReply = [];
      actionSeen.clear();
      const previous = active;
      active = null;
      // The messages left go, unsent ones included: their photos are no longer needed.
      discardPhotos(Object.values(get().messages));
      set({
        conversationId,
        keys: [],
        messages: {},
        loaded,
        replying: false,
        turnsStarting: launches.size,
        error: null,
        errorCode: null,
        errorKind: null,
      });
      previous?.stop();
    }

    /**
     * Sends `text`, its photos (`localPhotos`) and its documents, as a new message of the user at
     * the end.
     */
    function sendText(
      conversationId: string,
      text: string,
      localPhotos: readonly LocalPhoto[] = [],
      documents: readonly DocumentFile[] = [],
      spoken = false,
      /** Sent again from those waiting (#463). */
      waiting?: Waiting,
    ): void {
      localCount += 1;
      const userKey = `local-user-${String(localCount)}`;
      const replyKey = `local-reply-${String(localCount)}`;
      if (waiting !== undefined) {
        waitingSent.set(userKey, waiting);
        holding.set(userKey, conversationId);
      }
      if (spoken) spokenKeys.add(userKey);
      const knownIds: ReadonlySet<string> = new Set(
        Object.values(get().messages).flatMap((item) => (item.id === null ? [] : [item.id])),
      );
      const withPhotos = localPhotos.length > 0;
      set({
        keys: [...get().keys, userKey],
        messages: {
          ...get().messages,
          [userKey]: {
            key: userKey,
            id: null,
            role: 'user',
            content: text,
            status: withPhotos ? 'sending' : 'complete',
            ...(withPhotos && { localPhotos }),
            ...(documents.length > 0 && { documents }),
          },
        },
      });
      const message = {
        conversationId,
        userKey,
        replyKey,
        text,
        localPhotos,
        documents,
        knownIds,
        spoken,
      };
      if (withPhotos) uploadPhotos(message, false);
      else startReply(message, [], false);
    }

    /**
     * Sends the photos of a message, one after the other, then the message (`startReply`). The
     * send button is a stop button meanwhile: `stop` aborts the upload, and the message is unsent,
     * as after a failed upload, whose failure shows. `retried`: the photos are sent again because
     * the server lost one (`isPhotoExpired`).
     */
    function uploadPhotos(message: OutgoingMessage, retried: boolean): void {
      const { conversationId, userKey, localPhotos } = message;
      const uploadGeneration = generation;
      const controller = new AbortController();
      /** The upload is over, as `status`: the send button comes back. */
      const end = (status: ChatMessageStatus) => {
        patch(userKey, { status });
        replyOver();
      };
      const control: StreamControl = {
        stop() {
          const wasCurrent = current();
          controller.abort();
          if (wasCurrent) end('unsent');
        },
      };
      // Still the upload of the open conversation, neither stopped nor left.
      const current = () => active === control && uploadGeneration === generation;
      sends += 1;
      stopPolling();
      active = control;
      set({ replying: true, error: null, errorCode: null, errorKind: null });

      void (async () => {
        const files = await Promise.all(
          localPhotos.map((photo) => photoFiles.read(photo.uri).catch(() => null)),
        );
        if (!current()) return;
        const ready = files.flatMap((bytes) => (bytes === null ? [] : [bytes]));
        if (ready.length < files.length) {
          dropMissingPhotos(
            message,
            (_, index) => files[index] !== null,
            files.length - ready.length,
          );
          return;
        }
        const uploaded: Photo[] = [];
        for (const bytes of ready) {
          try {
            uploaded.push(await deps.api.uploadPhoto(bytes, controller.signal));
          } catch (error) {
            if (!current()) return;
            end('unsent');
            fail(failureOf(error), conversationId);
            return;
          }
        }
        if (!current()) return;
        deps.onSuccess?.();
        active = null;
        // The server holds them now: the reply knows how many photos it looks at.
        patch(userKey, { status: 'complete', photos: uploaded });
        startReply(
          message,
          uploaded.map((photo) => photo.id),
          retried,
        );
      })();
    }

    /**
     * Some photos of `message` are gone from the phone (the system may clear the cache of an app):
     * nothing can bring them back, so they leave the message, which stays unsent with the rest; with
     * neither text nor photo left, it goes. Either way, the error says it, and « Réessayer » can
     * send what is left.
     */
    function dropMissingPhotos(
      message: OutgoingMessage,
      present: (photo: LocalPhoto, index: number) => boolean,
      missing: number,
    ): void {
      const { userKey, text, localPhotos, documents } = message;
      const left = localPhotos.filter(present);
      const item = get().messages[userKey];
      // Nothing left to send: no text, no photo, no document.
      const empty = left.length === 0 && text === '' && documents.length === 0;
      if (empty) {
        remove(userKey);
      } else if (item !== undefined) {
        const unsent: ChatMessage = { ...item, status: 'unsent', localPhotos: left };
        if (left.length === 0) delete unsent.localPhotos;
        // The server's copies of an earlier upload (a photo it lost since) are not what is left:
        // the bubble shows the photos left, which « Réessayer » sends again.
        delete unsent.photos;
        set({ messages: { ...get().messages, [userKey]: unsent } });
      }
      replyOver();
      set({
        error: empty ? MESSAGE_PHOTOS_GONE : photosGone(missing),
        errorCode: null,
        errorKind: null,
      });
    }

    /**
     * Sends the message itself, with the ids of its photos, and follows the reply. A message the
     * server refused because it lost a photo is sent again, photos first, once.
     */
    function startReply(
      message: OutgoingMessage,
      photoIds: readonly string[],
      retried: boolean,
    ): void {
      const { conversationId, userKey, replyKey, text, knownIds, spoken } = message;
      const documentIds = message.documents.map((document) => document.id);
      const check: PendingCheck = { text, photoIds, documentIds, knownIds };
      set({
        keys: [...get().keys, replyKey],
        messages: {
          ...get().messages,
          [replyKey]: {
            key: replyKey,
            id: null,
            role: 'assistant',
            content: '',
            status: 'streaming',
          },
        },
      });
      follow(
        {
          conversationId,
          userKey,
          replyKey,
          previousStatus: null,
          ...(photoIds.length + documentIds.length > 0 && { stoppedCheck: check }),
          onFailure(failure) {
            remove(replyKey);
            if (!retried && isPhotoExpired(failure)) {
              patch(userKey, { status: 'sending' });
              uploadPhotos(message, true);
              return;
            }
            fail(failure, conversationId);
            if (failure.kind === 'offline') {
              checking.set(userKey, check);
              void confirmUnsent(userKey, failure);
            } else {
              patch(userKey, { status: 'unsent' });
              leftWaiting(userKey);
            }
          },
        },
        (handlers) =>
          sendMessage(deps.stream, conversationId, text, handlers, photoIds, documentIds, {
            spoken,
          }),
      );
    }

    return {
      conversationId: null,
      keys: [],
      messages: {},
      loaded: false,
      replying: false,
      turnsStarting: 0,
      error: null,
      errorCode: null,
      errorKind: null,
      sendingActions: {},

      open(conversationId) {
        const state = get();
        if (conversationId === state.conversationId && state.loaded) {
          // The conversation on screen, opened again (back from Réglages): nothing is reset and
          // a reply in progress goes on. Outside a reply, its messages are read again. Its running
          // actions are read again from zero, once this read or the stream ends.
          polls = 0;
          if (replyWatched) return readReply();
          return state.replying ? Promise.resolve() : read();
        }
        // Opened a moment ago, its first read still on its way: the same read answers both.
        if (conversationId === state.conversationId && opening?.generation === generation) {
          return opening.done;
        }
        leave(conversationId);
        const done = read().finally(() => {
          if (opening?.done === done) opening = null;
        });
        opening = { generation, done };
        return done;
      },

      reload() {
        // Like `open`: the reply in progress is not read over; the one the server writes is read
        // at once (#526): the network came back, the app is back in the foreground.
        if (replyWatched) return readReply();
        if (get().replying) return Promise.resolve();
        return read();
      },

      sendFirst(conversationId, content, photos = [], documents = [], options = {}) {
        const text = messageContent(content, photos.length + documents.length);
        if (text === null) return false;
        // Created here a moment ago: it has no messages to read.
        leave(conversationId, true);
        sendText(conversationId, text, photos, documents, options.spoken === true);
        return true;
      },

      send(content, photos = [], documents = [], options = {}) {
        const { conversationId } = get();
        const text = messageContent(content, photos.length + documents.length);
        if (conversationId === null || !canSend() || text === null) return false;
        if (photos.length + documents.length === 0 && waitingKeys().length > 0) {
          // Others wait for the network: this one waits behind them, in its order (#463).
          waitBehind(conversationId, text, options.spoken === true);
          return true;
        }
        sendText(conversationId, text, photos, documents, options.spoken === true);
        return true;
      },

      resend(key) {
        const { conversationId, messages } = get();
        const message = messages[key];
        if (conversationId === null || !canSend() || message?.status !== 'unsent') return false;
        if (message.waiting !== undefined) return false;
        remove(key);
        sendText(conversationId, message.content, message.localPhotos, message.documents);
        return true;
      },

      cancelWaiting(key) {
        const { conversationId, messages } = get();
        const waiting = messages[key]?.waiting;
        if (conversationId === null || waiting === undefined) return false;
        cancelledWaiting.add(waiting.id);
        remove(key);
        void outbox.remove(conversationId, waiting.id);
        return true;
      },

      retry() {
        const state = get();
        const { conversationId, messages } = state;
        const key = retryableReply(state);
        const last = key === null ? undefined : messages[key];
        if (conversationId === null || !canSend() || last === undefined) return false;
        const previousStatus = last.status;
        // A step of the old reply still running (read while it was coming) ran for nothing: it
        // must not show as the tool at work of the retry.
        set({
          messages: {
            ...messages,
            [last.key]: {
              ...withActivity(
                last,
                (last.activity ?? []).map((step) =>
                  step.state === 'running' ? { ...step, state: 'cancelled' } : step,
                ),
              ),
              status: 'retrying',
            },
          },
        });
        follow(
          {
            conversationId,
            userKey: null,
            replyKey: last.key,
            previousStatus,
            onFailure(failure) {
              patch(last.key, { status: previousStatus });
              fail(failure, conversationId);
              // 409: a reply is under way, or done elsewhere (« Rien à réessayer. »). The messages
              // are read again to show where the server is; its error stays on screen.
              if (failure.kind === 'server' && failure.status === 409) void read(true);
            },
          },
          (handlers) => retryLastReply(deps.stream, conversationId, handlers),
        );
        return true;
      },

      startTurn(conversationId, turn) {
        return startTurnWith(conversationId, turn, false);
      },

      startTurnAfterReply(conversationId, turn) {
        const { conversationId: open, replying } = get();
        if (open === conversationId && replying) {
          turnsAfterReply.push(turn);
          countTurns();
          return;
        }
        void get().startTurn(conversationId, turn);
      },

      stop() {
        const { conversationId, replying } = get();
        // The server goes on with a reply this app leaves (#526): only this asks it to stop.
        if (conversationId !== null && replying) void stopOnServer(conversationId);
        // A turn still reading its conversation never starts (#522).
        for (const launch of launches) launch.stopped = true;
        active?.stop();
      },

      reset() {
        leave(null);
      },

      applyMemoryEvents(events) {
        const byId = new Map(events.map((event) => [event.id, event]));
        changeMemory((event) => byId.get(event.id) ?? event);
      },

      markMemoryCorrected(factId, { text, origin }) {
        changeMemory((event) =>
          event.factId === factId
            ? { ...event, trace: { kind: 'corrected', text, origin } }
            : event,
        );
      },

      markMemoryDeleted(factId, text) {
        changeMemory((event) => {
          if (event.factId === factId) return { ...event, trace: { kind: 'deleted', text } };
          return event.kind === 'forgotten' && event.replacedBy === factId ? null : event;
        });
      },

      startSending(actionId, decision) {
        const { sendingActions } = get();
        if (sendingActions[actionId] !== undefined) return false;
        set({ sendingActions: { ...sendingActions, [actionId]: decision } });
        return true;
      },

      endSending(actionId) {
        const { sendingActions } = get();
        if (sendingActions[actionId] === undefined) return;
        set({
          sendingActions: Object.fromEntries(
            Object.entries(sendingActions).filter(([id]) => id !== actionId),
          ),
        });
      },

      applyAction(action) {
        const { messages } = get();
        const item = Object.values(messages).find(
          (known) => known.actions?.some(({ id }) => id === action.id) === true,
        );
        if (item === undefined) return;
        actionCame(action.id);
        set({
          messages: {
            ...messages,
            [item.key]: withActions(item, addAction(item.actions ?? [], action)),
          },
        });
      },

      shownAction(actionId) {
        return shownActions(get().messages).get(actionId);
      },

      confirmedDuringReply: {
        mark(actionId) {
          confirmedDuringReply.add(actionId);
        },
        take(actionId) {
          return confirmedDuringReply.delete(actionId);
        },
      },

      async refreshActions(afterRead) {
        const { conversationId: id, replying } = get();
        if (id === null) return 'read';
        if (replying) {
          readAfterReply = true;
          if (afterRead !== undefined) afterReplyRead.push(afterRead);
          return 'later';
        }
        const readGeneration = generation;
        readSeq += 1;
        const seq = readSeq;
        let read: ServerMessage[];
        try {
          read = await deps.api.listMessages(id);
        } catch {
          // Read again at the next interval, if an action still runs. What waited for the read
          // at the reply's end stays kept for the next read that succeeds (#371).
          if (readGeneration === generation) watchRunning();
          return 'failed';
        }
        if (readGeneration !== generation) return 'read';
        showActions(read, seq);
        watchRunning();
        // The read waited for at the reply's end is done: what followed it follows now, the
        // actions shown where the read left them (#371).
        const waiting = afterReplyRead;
        afterReplyRead = [];
        readAfterReply = false;
        for (const after of waiting) after();
        return 'read';
      },

      pauseActionWatch(reason) {
        watchPauses.add(reason);
        stopPolling();
        deps.timers.clearTimeout(replyTimer);
        replyTimer = null;
      },

      resumeActionWatch(reason) {
        watchPauses.delete(reason);
        polls = 0;
        planReplyRead();
        watchRunning();
      },
    };
  });
}

/** The app's message store: its titles, failures and successes go to the conversation list. */
export const useMessageStore = createMessageStore({
  api,
  stream: streamDeps,
  timers: systemTimers,
  outbox: chatOutbox,
  onTitle(conversationId, title) {
    useConversationStore.getState().applyTitle(conversationId, title);
  },
  onFailure(failure, conversationId) {
    useConversationStore.getState().reportFailure(failure, conversationId);
  },
  onSuccess() {
    useConversationStore.getState().reportSuccess();
  },
  onReplyComplete() {
    void syncAppReminders();
    // Murphy a pu changer le jour du bilan ou archiver le programme (#336).
    void syncTrainingReview();
  },
});

/** One message, by key: the cell re-renders only when this message changes. */
export function useChatMessage(key: string): ChatMessage | undefined {
  return useMessageStore((state) => state.messages[key]);
}
