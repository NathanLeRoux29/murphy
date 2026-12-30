import {
  encodeStreamEvent,
  type Action,
  type Aisle,
  type Conversation,
  type ConversationSource,
  type ListToolResult,
  type MailCardResult,
  type MealToolResult,
  type Message,
  type RecipeToolResult,
  type ReminderRepeat,
  type ReminderToolResult,
  type ReplySource,
  type Source,
  type TimerToolResult,
  type StreamEvent,
  type ToolResultState,
} from '@murphy/shared';

/**
 * A stand-in for the Murphy server, behind a fake `fetch`: the tests decide every answer, and no
 * test ever reaches a real server. Stream answers are fed by hand, event by event.
 */

export const CONVERSATION_ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';
export const OTHER_CONVERSATION_ID = '7f0c2b1e-8a3d-4e5f-9b6a-2c1d0e9f8a7b';
export const USER_ID = '40411e6d-fa34-4a15-b5ae-8d33a00f5ab6';
export const ASSISTANT_ID = '43531d85-3bde-4d34-9ed3-94eb257af57a';

export function conversation(id: string, title: string | null = 'Recettes'): Conversation {
  return {
    id,
    title,
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:00:00.000Z',
  };
}

let messageCount = 0;

/** A saved message, with a fresh valid id. */
export function message(
  role: Message['role'],
  content: string,
  status: Message['status'] = 'complete',
  conversationId = CONVERSATION_ID,
): Message {
  messageCount += 1;
  const suffix = messageCount.toString(16).padStart(12, '0');
  return {
    id: `00000000-0000-4000-8000-${suffix}`,
    conversationId,
    role,
    content,
    status,
    createdAt: '2026-11-29T10:00:00.000Z',
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function envelope(status: number, code: string, text: string): Response {
  return json({ error: { code, message: text } }, status);
}

export const start: StreamEvent = {
  type: 'start',
  userMessageId: USER_ID,
  assistantMessageId: ASSISTANT_ID,
};
export const done: StreamEvent = { type: 'done', messageId: ASSISTANT_ID };

export function delta(text: string): StreamEvent {
  return { type: 'delta', text };
}

/** A web page Murphy saw, on a made-up site: never a real one (public repo). */
export function source(number: number, site: string, title = `Page de ${site}`): Source {
  return { number, url: `https://${site}/page`, title, site };
}

/** A message of an earlier conversation, cited as source `number`. */
export function conversationSource(
  number: number,
  title = 'Recette du far breton',
): ConversationSource {
  return {
    kind: 'conversation',
    number,
    conversationId: '00000000-0000-4000-8000-0000000000c1',
    messageId: '00000000-0000-4000-8000-0000000000a1',
    title,
    // L'instant est pris en milieu de matinée UTC : le 12 novembre reste le 12 novembre dans
    // tous les fuseaux des tests (UTC, America/New_York, Pacific/Kiritimati).
    date: '2026-11-12T08:30:00.000Z',
  };
}

/** Every source of the reply so far, as the server sends them. */
export function sourcesEvent(...sources: ReplySource[]): StreamEvent {
  return { type: 'sources', sources };
}

/** The id of the n-th tool call of a reply (n from 1). */
export function toolCallId(n: number): string {
  return `5e1f0c2a-7b3d-4c8e-9a6f-${n.toString(16).padStart(12, '0')}`;
}

/**
 * A tool starts: its label is made up here, the app shows the server's as it comes. Without
 * `tool`, as an older server sends it.
 */
export function toolStart(
  n: number,
  label = `fait l’étape ${String(n)}`,
  tool?: string,
  detail?: string,
): StreamEvent {
  return {
    type: 'tool-start',
    toolCallId: toolCallId(n),
    ...(tool !== undefined && { tool }),
    label,
    ...(detail !== undefined && { detail }),
  };
}

/**
 * A tool ends, with its label in the past tense. Without `tool` nor `state`, as an older server
 * sends it. `list` carries the card of an action of Murphy on the lists (#277).
 */
export function toolResult(
  n: number,
  label = `a fait l’étape ${String(n)}`,
  more: {
    tool?: string;
    state?: ToolResultState;
    list?: ListToolResult;
    reminder?: ReminderToolResult;
    timer?: TimerToolResult;
    mail?: MailCardResult;
    recipe?: RecipeToolResult;
    meal?: MealToolResult;
    detail?: string;
  } = {},
): StreamEvent {
  return { type: 'tool-result', toolCallId: toolCallId(n), label, ...more };
}

/** The id of the n-th list of the card fixtures, like the lists server's. */
export function listId(n: number): string {
  return `${String(n).padStart(8, '0')}-2222-4222-8222-222222222222`;
}

/** The id of the n-th item of the card fixtures. */
function cardItemId(n: number): string {
  return `${String(n).padStart(8, '0')}-3333-4333-8333-333333333333`;
}

/**
 * The card of an action of Murphy on the lists, as the server builds it for the app
 * (`listToolResultSchema`): the list aimed at, the items touched, plain names and texts.
 */
export function listCard(
  action: ListToolResult['action'],
  name = 'Courses',
  items: { text: string; checked?: boolean; aisle?: Aisle }[] = [],
): ListToolResult {
  const list: ListToolResult['list'] = { id: listId(1), name };
  const touched = items.map((item, index) => ({
    id: cardItemId(index + 1),
    text: item.text,
    ...(item.checked !== undefined && { checked: item.checked }),
    ...(item.aisle !== undefined && { aisle: item.aisle }),
  }));
  switch (action) {
    case 'created':
    case 'renamed':
      return { action, list };
    case 'added':
    case 'checked':
    case 'unchecked':
    case 'removed_item':
      return { action, list, items: touched };
  }
}

export const REMINDER_CARD_ID = '00000001-4444-4444-8444-444444444444';
export const TIMER_CARD_ID = '00000001-5555-4555-8555-555555555555';

/**
 * The card of an action of Murphy on the reminders (`reminderToolResultSchema`): by default the
 * mockup's, « Sortir les poubelles » every Monday at 08:00, Paris time, next on Monday 14 December.
 */
export function reminderCard(
  action: ReminderToolResult['action'] = 'created',
  more: { text?: string; dueAt?: string; repeat?: ReminderRepeat; seriesTime?: string } = {},
): ReminderToolResult {
  return {
    action,
    reminder: {
      id: REMINDER_CARD_ID,
      text: more.text ?? 'Sortir les poubelles',
      dueAt: more.dueAt ?? '2026-12-14T07:00:00.000Z',
      timeZone: 'Europe/Paris',
      repeat: more.repeat ?? { kind: 'weekly', weekdays: [1] },
      seriesTime: more.seriesTime ?? '08:00',
    },
  };
}

/** The card of a timer Murphy launched (`timerToolResultSchema`): « Pâtes », 12 minutes. */
export function timerCard(
  more: { label?: string | null; endsAt?: string; durationMs?: number } = {},
): TimerToolResult {
  return {
    action: 'launched',
    timer: {
      id: TIMER_CARD_ID,
      label: more.label === undefined ? 'Pâtes' : more.label,
      endsAt: more.endsAt ?? '2026-12-14T12:12:00.000Z',
      durationMs: more.durationMs ?? 12 * 60_000,
    },
  };
}

/** The card of a timer Murphy stopped: what it still shows of it, its label and its end. */
export function stoppedTimerCard(label: string | null = 'Pâtes'): TimerToolResult {
  return {
    action: 'cancelled',
    timer: { id: TIMER_CARD_ID, label, endsAt: '2026-12-14T12:12:00.000Z' },
  };
}

export const ACTION_ID = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f00000001';

/** What the server adds to an issue's arguments (#185): the app reads none of it. */
export const ISSUE_CONTEXT = {
  appVersion: '0.4.0',
  platform: 'android 15',
  previousTools: ['web_search'],
  tools: ['memory_save'],
  date: '2026-12-04',
};

/**
 * An issue Murphy proposed, waiting for the owner (`pending`), as the server builds its card: on a
 * made-up repository, never a real one (public repo). `more` changes its state, result…
 */
export function issueAction(more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: 'report_issue',
    state: 'pending',
    proposal: {
      title: 'fix(mobile): la liste des sources ne défile pas',
      detail:
        'Ce qui se passe\nLa liste des sources reste hors de l’écran (vu par ＠murphy).\n\nCe qui était attendu\nElle descend toute seule.\n\nContexte\nAppli 0.4.0, android 15',
    },
    args: {
      kind: 'bug',
      title: 'fix(mobile): la liste des sources ne défile pas',
      body: 'La liste des sources reste hors de l’écran. Attendu : elle descend toute seule.',
      scope: 'mobile',
      // Filled by the server, never by the app: sent back as it is, the server keeps its own.
      context: ISSUE_CONTEXT,
    },
    ...more,
  };
}

/** The same issue once created on the made-up repository. */
export function createdIssue(): Action {
  return issueAction({
    state: 'done',
    result: { label: 'Issue #182', url: 'https://example.org/depot/issues/182' },
  });
}

/** The reference of the owner's calendar, as the server gives it: never a Google id. */
export const CALENDAR_REF = 'cal-1a2b3c4d';
/** Another calendar the owner may write to. */
export const OTHER_CALENDAR_REF = 'cal-2b3c4d5e';

/** A creation in the owner's agenda, waiting for the owner, as the server builds its card. */
export function calendarAction(more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: 'calendar_create_event',
    state: 'pending',
    proposal: {
      title: 'Nouvel événement : Garagiste : révision de la voiture',
      detail:
        'Créer « Garagiste : révision de la voiture » le mardi 8 décembre, de 14 h 30 à 15 h 30, ' +
        'à Garage du centre (agenda Perso).',
      calendar: {
        operation: 'create',
        event: {
          title: 'Garagiste : révision de la voiture',
          start: '2026-12-08T14:30',
          end: '2026-12-08T15:30',
          allDay: false,
          location: 'Garage du centre',
          calendar: { ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true },
        },
        writableCalendars: [
          { ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true },
          { ref: OTHER_CALENDAR_REF, name: 'Famille', color: '#86EFAC', primary: false },
        ],
        timeZone: 'Europe/Paris',
      },
    },
    args: {
      title: 'Garagiste : révision de la voiture',
      start: '2026-12-08T14:30',
      end: '2026-12-08T15:30',
      allDay: false,
      location: 'Garage du centre',
      calendar: CALENDAR_REF,
    },
    ...more,
  };
}

/**
 * A creation that repeats (issue #313): the sport every Tuesday from Tuesday 8 December on, its
 * first occurrences crossing the dentist a week later.
 */
export function calendarRepeatAction(more: Partial<Action> = {}): Action {
  const base = calendarAction();
  const card = base.proposal.calendar;
  if (card === undefined) throw new Error('Aucune carte d’agenda.');
  return calendarAction({
    proposal: {
      title: 'Nouvel événement : Sport',
      detail:
        'Créer « Sport » le mardi 8 décembre, de 18 h à 21 h 30 (agenda Perso).\n' +
        'Répétition : Chaque semaine, le mardi · sans fin.',
      calendar: {
        ...card,
        event: {
          title: 'Sport',
          start: '2026-12-08T18:00',
          end: '2026-12-08T21:30',
          allDay: false,
          calendar: { ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true },
        },
        recurrence: 'Chaque semaine, le mardi · sans fin',
        overlaps: {
          count: 1,
          items: [{ title: 'Dentiste', start: '2026-12-15T18:00', end: '2026-12-15T19:00' }],
        },
      },
    },
    args: {
      title: 'Sport',
      start: '2026-12-08T18:00',
      end: '2026-12-08T21:30',
      allDay: false,
      repeat: { frequency: 'weekly' },
    },
    ...more,
  });
}

/** The same creation once written in Google Agenda. */
export function createdEvent(): Action {
  return calendarAction({
    state: 'done',
    result: { label: 'Événement créé', url: 'https://calendar.exemple.test/event?eid=un' },
  });
}

/** A move of the dentist's appointment, from Tuesday to Friday. */
export function calendarUpdateAction(more: Partial<Action> = {}): Action {
  return calendarAction({
    tool: 'calendar_update_event',
    proposal: {
      title: "Modifier l'événement : Dentiste",
      detail:
        "Modifier « Dentiste » : l'horaire passe du mardi 8 décembre (14 h–15 h) au vendredi " +
        '11 décembre (9 h–10 h).',
      calendar: {
        operation: 'update',
        event: {
          title: 'Dentiste',
          start: '2026-12-11T09:00',
          end: '2026-12-11T10:00',
          allDay: false,
          calendar: { ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true },
        },
        before: {
          start: '2026-12-08T14:00',
          end: '2026-12-08T15:00',
          allDay: false,
        },
        overlaps: {
          count: 2,
          items: [
            {
              title: 'Formation premiers secours',
              start: '2026-12-11T09:00',
              end: '2026-12-11T12:00',
            },
            { title: 'Récupérer le colis', start: '2026-12-11T17:00', end: '2026-12-11T17:30' },
          ],
        },
        writableCalendars: [{ ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true }],
        timeZone: 'Europe/Paris',
      },
    },
    args: {
      calendar: CALENDAR_REF,
      eventId: 'evt-dentiste',
      start: '2026-12-11T09:00',
      end: '2026-12-11T10:00',
    },
    ...more,
  });
}

/** The deletion of a one-off dinner. */
export function calendarDeleteAction(more: Partial<Action> = {}): Action {
  return calendarAction({
    tool: 'calendar_delete_event',
    proposal: {
      title: 'Supprimer « Dîner chez Léa » ?',
      detail:
        'Supprimer « Dîner chez Léa » le samedi 12 décembre, de 20 h à 23 h, à Chez Léa (agenda ' +
        'Perso).',
      calendar: {
        operation: 'delete',
        event: {
          title: 'Dîner chez Léa',
          start: '2026-12-12T20:00',
          end: '2026-12-12T23:00',
          allDay: false,
          location: 'Chez Léa',
          description: 'Apporter le dessert.',
          calendar: { ref: CALENDAR_REF, name: 'Perso', color: '#A78BFA', primary: true },
        },
        timeZone: 'Europe/Paris',
      },
    },
    args: { calendar: CALENDAR_REF, eventId: 'evt-diner' },
    ...more,
  });
}

/** The deletion of one occurrence of the swimming series, which repeats every Tuesday. */
export function recurringDeleteAction(more: Partial<Action> = {}): Action {
  return calendarDeleteAction({
    proposal: {
      title: 'Supprimer « Natation » ?',
      detail:
        'Supprimer « Natation » le mardi 8 décembre, de 8 h 30 à 9 h 30, à Piscine municipale ' +
        '(agenda Sport). Se répète : chaque semaine, le mardi.',
      calendar: {
        operation: 'delete',
        event: {
          title: 'Natation',
          start: '2026-12-08T08:30',
          end: '2026-12-08T09:30',
          allDay: false,
          location: 'Piscine municipale',
          calendar: { ref: OTHER_CALENDAR_REF, name: 'Sport', color: '#FDBA74', primary: false },
        },
        recurrence: 'Chaque semaine, le mardi',
        scope: 'one',
        timeZone: 'Europe/Paris',
      },
    },
    args: {
      calendar: OTHER_CALENDAR_REF,
      eventId: 'serie-natation_20261208T073000Z',
      scope: 'one',
    },
    ...more,
  });
}

/**
 * The deletion of a whole list Murphy proposed (`lists_delete`), waiting for the owner: the
 * title and the detail the server's tool builds, the list named by its name.
 */
export function listDeleteAction(more: Partial<Action> = {}): Action {
  return {
    id: ACTION_ID,
    tool: 'lists_delete',
    state: 'pending',
    proposal: {
      title: 'Idées cadeaux · 5 éléments',
      detail:
        'La liste « Idées cadeaux » et ses 5 éléments seront supprimés. Cette action est définitive.',
    },
    args: { list: 'idées cadeaux' },
    ...more,
  };
}

/** An open SSE answer: the test pushes events, then closes it. */
export interface FakeStream {
  response: Response;
  push(...events: StreamEvent[]): void;
  close(): void;
  /** Whether the app aborted the request (stop, or another conversation opened). */
  aborted(): boolean;
}

export function fakeStream(signal?: AbortSignal | null): FakeStream {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let aborted = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const quietly = (action: () => void) => {
    try {
      action();
    } catch {
      // The stream is already closed or errored: the network has nobody left to talk to.
    }
  };
  // Like expo/fetch: aborting the request errors the body.
  signal?.addEventListener('abort', () => {
    aborted = true;
    quietly(() => {
      controller.error(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });
  return {
    response: new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    }),
    push: (...events) => {
      quietly(() => {
        controller.enqueue(
          new TextEncoder().encode(events.map((event) => encodeStreamEvent(event)).join('')),
        );
      });
    },
    close: () => {
      quietly(() => {
        controller.close();
      });
    },
    aborted: () => aborted,
  };
}

export interface Request {
  method: string;
  /** The path after the server address, e.g. `/conversations`. */
  path: string;
  body: unknown;
  /** A binary body (a photo), as sent. */
  bytes?: Uint8Array;
  signal: AbortSignal | null | undefined;
}

export type Handler = (request: Request) => Response | Promise<Response>;

/** A request that never gets an answer, until it is aborted. */
export function hang({ signal }: Request): Promise<Response> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });
}

/**
 * Wires `fetchMock` to `handler`. `base` is the server address of the settings: a request to
 * any other address fails the test.
 */
export function serve(
  fetchMock: jest.MockedFunction<typeof fetch>,
  base: string,
  handler: Handler,
): Request[] {
  const requests: Request[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(base)) throw new Error(`Adresse inattendue : ${url}`);
    const request: Request = {
      method: init?.method ?? 'GET',
      path: url.slice(base.length),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      ...(init?.body instanceof Uint8Array && { bytes: init.body }),
      signal: init?.signal,
    };
    requests.push(request);
    return Promise.resolve(handler(request));
  });
  return requests;
}
