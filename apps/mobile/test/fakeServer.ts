import {
  encodeStreamEvent,
  type Action,
  type Conversation,
  type ConversationSource,
  type Message,
  type ReplySource,
  type Source,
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
    date: '2026-11-12T18:30:00.000Z',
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
): StreamEvent {
  return {
    type: 'tool-start',
    toolCallId: toolCallId(n),
    ...(tool !== undefined && { tool }),
    label,
  };
}

/**
 * A tool ends, with its label in the past tense. Without `tool` nor `state`, as an older server
 * sends it.
 */
export function toolResult(
  n: number,
  label = `a fait l’étape ${String(n)}`,
  more: { tool?: string; state?: ToolResultState } = {},
): StreamEvent {
  return { type: 'tool-result', toolCallId: toolCallId(n), label, ...more };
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
