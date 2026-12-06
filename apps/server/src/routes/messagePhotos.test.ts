import fs from 'node:fs';
import path from 'node:path';
import {
  apiErrorSchema,
  messageListResponseSchema,
  photoSchema,
  type Message,
  type Photo,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';
import { plainJpeg } from '../../test/jpeg.js';
import { PHOTO_INSTRUCTIONS } from '../llm/chatInstructions.js';
import { PHOTO_NOTE } from '../llm/history.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const INVALID_MESSAGE = 'Le message doit contenir entre 1 et 20000 caractères.';
const INVALID_PHOTO_MESSAGE =
  'Le message doit contenir un texte de 20000 caractères au plus, de 1 à 3 photos différentes, ou les deux.';
const PHOTO_EXPIRED = 'Une photo a expiré, renvoie-la.';
const NOTE_PART = { type: 'text', text: PHOTO_NOTE };

async function uploadPhoto(server: TestServer, width = 16, height = 8): Promise<Photo> {
  const response = await fetch(`${server.url}/photos`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'image/jpeg' },
    body: new Uint8Array(plainJpeg(width, height)),
  });
  expect(response.status).toBe(201);
  return photoSchema.parse(await response.json());
}

function post(server: TestServer, conversationId: string, body: unknown): Promise<Response> {
  return fetch(`${server.url}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function retry(server: TestServer, conversationId: string): Promise<Response> {
  return fetch(`${server.url}/conversations/${conversationId}/messages/retry`, {
    method: 'POST',
    headers: server.authHeaders,
  });
}

async function expectInvalid(response: Response, message: string): Promise<void> {
  expect(response.status).toBe(400);
  expect(apiErrorSchema.parse(await response.json()).error).toEqual({
    code: 'invalid_request',
    message,
  });
}

function expectCompleted(events: StreamEvent[]): void {
  const types = events.map((event) => event.type);
  expect(types).toContain('done');
  expect(types).not.toContain('error');
}

async function getMessages(server: TestServer, conversationId: string): Promise<Message[]> {
  const response = await fetch(`${server.url}/conversations/${conversationId}/messages`, {
    headers: server.authHeaders,
  });
  expect(response.status).toBe(200);
  return messageListResponseSchema.parse(await response.json()).messages;
}

/** The stored file of a photo, as the model gets it. */
function fileOf(server: TestServer, photoId: string): Buffer {
  return fs.readFileSync(path.join(server.photosDir, `${photoId}.jpg`));
}

/** An image part of a request, as the model gets it: the JPEG in base64. */
function imagePart(server: TestServer, photoId: string) {
  const url = `data:image/jpeg;base64,${fileOf(server, photoId).toString('base64')}`;
  return { type: 'image_url', image_url: { url } };
}

interface RequestBody {
  messages: { role: string; content: unknown }[];
}

/** The reply requests the fake model received, in order. */
function replyRequests(server: TestServer): RequestBody[] {
  return server.fake.requests
    .filter((request) => request.stream)
    .map((request) => request.body as RequestBody);
}

/** The messages after the system instructions of the last reply request. */
function lastHistory(server: TestServer): { role: string; content: unknown }[] {
  return (replyRequests(server).at(-1)?.messages ?? []).filter(({ role }) => role !== 'system');
}

function titleRequests(server: TestServer) {
  return server.fake.requests.filter((request) => !request.stream);
}

describe('photos in a message', () => {
  it('attaches the photos to the message of the owner, in the order given, and lists them', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const first = await uploadPhoto(server, 16, 8);
    const second = await uploadPhoto(server, 8, 16);
    const third = await uploadPhoto(server, 32, 8);

    expectCompleted(
      await readSse(
        await post(server, id, { content: 'Regarde', photos: [third.id, first.id, second.id] }),
      ),
    );

    const messages = await getMessages(server, id);
    expect(messages.map(({ photos }) => photos)).toEqual([[third, first, second], undefined]);
    expect(messages[0]?.content).toBe('Regarde');
  });

  it('keeps a message without photo as before: same answer, no photos field', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();

    expectCompleted(await readSse(await post(server, id, { content: 'Salut', photos: [] })));

    const raw = (await (
      await fetch(`${server.url}/conversations/${id}/messages`, { headers: server.authHeaders })
    ).json()) as { messages: Record<string, unknown>[] };
    expect(raw.messages.every((message) => !('photos' in message))).toBe(true);
    expect(lastHistory(server)).toEqual([{ role: 'user', content: 'Salut' }]);
  });

  it('takes a photo alone: saved with an empty text, sent as an image without any empty text', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const photo = await uploadPhoto(server);

    expectCompleted(await readSse(await post(server, id, { photos: [photo.id] })));

    expect((await getMessages(server, id))[0]).toMatchObject({ content: '', photos: [photo] });
    expect(lastHistory(server)).toEqual([{ role: 'user', content: [imagePart(server, photo.id)] }]);
  });

  it('sends the photos as images in base64, then the text', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const first = await uploadPhoto(server);
    const second = await uploadPhoto(server, 8, 16);

    await readSse(await post(server, id, { content: 'Lequel ?', photos: [second.id, first.id] }));

    expect(lastHistory(server)).toEqual([
      {
        role: 'user',
        content: [
          imagePart(server, second.id),
          imagePart(server, first.id),
          { type: 'text', text: 'Lequel ?' },
        ],
      },
    ]);
  });

  describe('refusals: 400, nothing saved, the photos still free', () => {
    function expectNothingSaved(server: TestServer, conversationId: string, photos: Photo[]) {
      expect(server.db.messages.list(conversationId)).toEqual([]);
      for (const photo of photos) expect(server.db.photos.get(photo.id)?.messageId).toBeNull();
      expect(server.fake.requests).toHaveLength(0);
    }

    it('refuses a fourth photo', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const photos = [
        await uploadPhoto(server),
        await uploadPhoto(server),
        await uploadPhoto(server),
        await uploadPhoto(server),
      ];

      const ids = photos.map((photo) => photo.id);
      await expectInvalid(
        await post(server, id, { content: 'Salut', photos: ids }),
        INVALID_PHOTO_MESSAGE,
      );
      expectNothingSaved(server, id, photos);
    });

    it('refuses the same photo twice', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const photo = await uploadPhoto(server);

      await expectInvalid(
        await post(server, id, { content: 'Salut', photos: [photo.id, photo.id] }),
        INVALID_PHOTO_MESSAGE,
      );
      expectNothingSaved(server, id, [photo]);
    });

    it('refuses an empty text without photo, with the message of a text, even with an empty list', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();

      await expectInvalid(await post(server, id, { content: ' ' }), INVALID_MESSAGE);
      await expectInvalid(await post(server, id, {}), INVALID_MESSAGE);
      // No photo named: the message stays the one of a text, as before photos.
      await expectInvalid(await post(server, id, { content: '', photos: [] }), INVALID_MESSAGE);
      await expectInvalid(await post(server, id, { content: '', photos: 'non' }), INVALID_MESSAGE);
      await expectInvalid(
        await post(server, id, { content: 'a'.repeat(20_001), photos: [] }),
        INVALID_MESSAGE,
      );
      expectNothingSaved(server, id, []);
    });

    it('refuses an unknown photo, as expired: the app sends it again', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const known = await uploadPhoto(server);

      await expectInvalid(
        await post(server, id, { content: 'Salut', photos: [known.id, UNKNOWN_ID] }),
        PHOTO_EXPIRED,
      );
      expectNothingSaved(server, id, [known]);
    });

    it('refuses a photo already taken by another message, which keeps it', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const taken = await uploadPhoto(server);
      const free = await uploadPhoto(server);
      await readSse(await post(server, id, { content: 'Avant', photos: [taken.id] }));
      const before = server.db.messages.list(id);
      const requests = server.fake.requests.length;

      await expectInvalid(
        await post(server, id, { content: 'Encore', photos: [free.id, taken.id] }),
        PHOTO_EXPIRED,
      );

      expect(server.db.messages.list(id)).toEqual(before);
      expect(server.db.photos.get(free.id)?.messageId).toBeNull();
      expect(server.db.photos.get(taken.id)?.messageId).toBe(before[0]?.id);
      expect(server.fake.requests).toHaveLength(requests);
      // The conversation is free again: the next message goes through.
      expectCompleted(
        await readSse(await post(server, id, { content: 'Encore', photos: [free.id] })),
      );
    });
  });

  describe('what the model sees', () => {
    it('sends the photos of the last two messages that carry any, notes for the older ones, in order', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const oldest = await uploadPhoto(server);
      await readSse(await post(server, id, { content: 'Un', photos: [oldest.id] }));
      await readSse(await post(server, id, { content: 'Sans photo' }));
      const middle = [await uploadPhoto(server), await uploadPhoto(server)];
      await readSse(await post(server, id, { photos: middle.map((photo) => photo.id) }));
      const last = await uploadPhoto(server);

      await readSse(await post(server, id, { content: 'Et celle-ci ?', photos: [last.id] }));

      expect(lastHistory(server)).toEqual([
        { role: 'user', content: [NOTE_PART, { type: 'text', text: 'Un' }] },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'Sans photo' },
        { role: 'assistant', content: 'ok' },
        {
          role: 'user',
          content: middle.map((photo) => imagePart(server, photo.id)),
        },
        { role: 'assistant', content: 'ok' },
        {
          role: 'user',
          content: [imagePart(server, last.id), { type: 'text', text: 'Et celle-ci ?' }],
        },
      ]);
    });

    it('gives the note for a photo whose file is gone', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const gone = await uploadPhoto(server);
      const kept = await uploadPhoto(server);
      fs.rmSync(path.join(server.photosDir, `${gone.id}.jpg`));

      expectCompleted(
        await readSse(await post(server, id, { content: 'Vois', photos: [gone.id, kept.id] })),
      );

      expect(lastHistory(server)).toEqual([
        {
          role: 'user',
          content: [NOTE_PART, imagePart(server, kept.id), { type: 'text', text: 'Vois' }],
        },
      ]);
    });

    it('gives the note for a photo whose file cannot be read, and logs its code, never a path', async () => {
      const lines: string[] = [];
      const server = await startTestServer({
        logLevel: 'info',
        loggerStream: { write: (line: string) => void lines.push(line) },
      });
      const { id } = server.db.conversations.create();
      const broken = await uploadPhoto(server);
      // A folder in place of the file: opening works, reading fails (`EISDIR`).
      const file = path.join(server.photosDir, `${broken.id}.jpg`);
      fs.rmSync(file);
      fs.mkdirSync(file);

      expectCompleted(await readSse(await post(server, id, { photos: [broken.id] })));

      // A single text part goes as a plain text: the provider flattens it.
      expect(lastHistory(server)).toEqual([{ role: 'user', content: PHOTO_NOTE }]);
      const entries = lines.map((line) => JSON.parse(line) as { msg?: unknown });
      expect(entries.filter((entry) => entry.msg === 'photo file not read')).toEqual([
        expect.objectContaining({ level: 40, photoId: broken.id, code: 'EISDIR' }),
      ]);
      expect(lines.join('\n')).not.toContain(server.photosDir);
    });

    it('adds the photo rules to the instructions only in a conversation that holds photos', async () => {
      const server = await startTestServer();
      const plain = server.db.conversations.create();
      await readSse(await post(server, plain.id, { content: 'Salut' }));
      const withPhotos = server.db.conversations.create();
      const photo = await uploadPhoto(server);
      await readSse(await post(server, withPhotos.id, { photos: [photo.id] }));

      const [first, second] = replyRequests(server).map(
        (body) => body.messages.find(({ role }) => role === 'system')?.content,
      );
      expect(first).not.toContain(PHOTO_INSTRUCTIONS);
      expect(second).toContain(PHOTO_INSTRUCTIONS);
    });
  });

  describe('naming the conversation', () => {
    it('titles a conversation started by a photo alone « Photo », without asking the model', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const photo = await uploadPhoto(server);

      const events = await readSse(await post(server, id, { photos: [photo.id] }));

      expect(events.at(-1)).toEqual({ type: 'title', title: 'Photo' });
      expect(server.db.conversations.get(id)?.title).toBe('Photo');
      expect(titleRequests(server)).toHaveLength(0);
    });

    it('titles it « Photos » from two photos on', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const photos = [await uploadPhoto(server), await uploadPhoto(server)];

      const events = await readSse(await post(server, id, { photos: photos.map((p) => p.id) }));

      expect(events.at(-1)).toEqual({ type: 'title', title: 'Photos' });
      expect(titleRequests(server)).toHaveLength(0);
    });

    it('asks the model for a title from the text of a first message with photos', async () => {
      const server = await startTestServer();
      server.fake.enqueueJson({ kind: 'json', content: 'Plante verte' });
      const { id } = server.db.conversations.create();
      const photo = await uploadPhoto(server);

      const events = await readSse(
        await post(server, id, { content: 'Quelle est cette plante ?', photos: [photo.id] }),
      );

      expect(events.at(-1)).toEqual({ type: 'title', title: 'Plante verte' });
      const body = titleRequests(server)[0]?.body as RequestBody;
      expect(body.messages.find(({ role }) => role === 'user')?.content).toBe(
        'Quelle est cette plante ?',
      );
    });
  });

  describe('retry', () => {
    it('sends the photos of the message again, and keeps them and their files', async () => {
      const server = await startTestServer();
      server.fake.enqueueStream({ kind: 'error', status: 500 });
      const { id } = server.db.conversations.create();
      const photo = await uploadPhoto(server);
      await readSse(await post(server, id, { content: 'Vois', photos: [photo.id] }));

      expectCompleted(await readSse(await retry(server, id)));

      const [failed, retried] = replyRequests(server);
      expect(retried?.messages).toEqual(failed?.messages);
      expect(lastHistory(server)).toEqual([
        { role: 'user', content: [imagePart(server, photo.id), { type: 'text', text: 'Vois' }] },
      ]);
      expect((await getMessages(server, id)).map(({ photos }) => photos)).toEqual([
        [photo],
        undefined,
      ]);
      expect(fs.existsSync(path.join(server.photosDir, `${photo.id}.jpg`))).toBe(true);
    });
  });

  it('erases the files of the photos with their conversation', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const photo = await uploadPhoto(server);
    const loose = await uploadPhoto(server);
    await readSse(await post(server, id, { content: 'Vois', photos: [photo.id] }));

    const response = await fetch(`${server.url}/conversations/${id}`, {
      method: 'DELETE',
      headers: server.authHeaders,
    });

    expect(response.status).toBe(204);
    expect(server.db.photos.get(photo.id)).toBeUndefined();
    expect(fs.existsSync(path.join(server.photosDir, `${photo.id}.jpg`))).toBe(false);
    expect(fs.existsSync(path.join(server.photosDir, `${loose.id}.jpg`))).toBe(true);
  });
});
