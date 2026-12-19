import fs from 'node:fs';
import path from 'node:path';
import {
  apiErrorSchema,
  DOCUMENT_EXPIRED_MESSAGE,
  DOCUMENT_NAME_HEADER,
  documentSchema,
  messageListResponseSchema,
  photoSchema,
  type DocumentFile,
  type Message,
  type Photo,
  type StreamEvent,
} from '@murphy/shared';
import { describe, expect, it } from 'vitest';
import { buildPicturePdf, jpegPicture } from '../../test/documents.js';
import { readSse, startTestServer, type TestServer } from '../../test/helpers.js';
import { plainJpeg } from '../../test/jpeg.js';
import type { NewDocument } from '../db/documents.js';
import { DOCUMENT_INSTRUCTIONS } from '../llm/chatInstructions.js';
import {
  DOCUMENT_END_NOTE,
  DOCUMENT_TEXT_NOTE,
  SCANNED_IMAGES_NOTE,
  SCANNED_UNREADABLE_NOTE,
} from '../llm/documents.js';
import { DOCUMENT_EARLIER_NOTE } from '../llm/history.js';
import { DOCUMENTS_TOOL_NAME } from '../tools/documents.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const INVALID_ATTACHMENTS_MESSAGE =
  'Le message doit contenir un texte de 20000 caractères au plus, de 1 à 3 pièces jointes ' +
  'différentes (photos et documents), ou les deux.';

const CONTRACT: NewDocument = {
  name: 'contrat.pdf',
  kind: 'pdf',
  mediaType: 'application/pdf',
  bytes: 1234,
  pages: 2,
  parts: [
    { position: 1, text: 'Contrat de location.' },
    { position: 2, text: 'Article 4 : préavis de trois mois.' },
  ],
};

/** A document received by the server, attached to nothing yet, as the app reads it. */
function received(server: TestServer, document: NewDocument = CONTRACT): DocumentFile {
  const { id, name, kind, bytes, pages, sheets } = server.db.documents.create(document);
  return {
    id,
    name,
    kind,
    bytes,
    ...(pages === null ? {} : { pages }),
    ...(sheets === null ? {} : { sheets }),
  };
}

async function uploadPhoto(server: TestServer): Promise<Photo> {
  const response = await fetch(`${server.url}/photos`, {
    method: 'POST',
    headers: { ...server.authHeaders, 'content-type': 'image/jpeg' },
    body: new Uint8Array(plainJpeg(16, 8)),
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

interface RequestBody {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
}

function replyRequests(server: TestServer): RequestBody[] {
  return server.fake.requests
    .filter((request) => request.stream)
    .map((request) => request.body as RequestBody);
}

function lastHistory(server: TestServer): { role: string; content: unknown }[] {
  return (replyRequests(server).at(-1)?.messages ?? []).filter(({ role }) => role !== 'system');
}

/** The text of a message as the model got it: its text parts, one after the other. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return (content as { type: string; text?: string }[])
    .map((part) => (part.type === 'text' ? (part.text ?? '') : `<${part.type}>`))
    .join('\n');
}

describe('documents in a message', () => {
  it('attaches the documents to the message, in the order given, after its photos, and lists them', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const photo = await uploadPhoto(server);
    const first = received(server);
    const second = received(server, { ...CONTRACT, name: 'avenant.pdf' });

    expectCompleted(
      await readSse(
        await post(server, id, {
          content: 'Lis',
          photos: [photo.id],
          documents: [second.id, first.id],
        }),
      ),
    );

    const messages = await getMessages(server, id);
    expect(messages.map(({ documents }) => documents)).toEqual([[second, first], undefined]);
    expect(messages[0]?.photos).toEqual([photo]);
    expect(server.db.documents.get(second.id)).toMatchObject({ position: 1 });
    expect(server.db.documents.get(first.id)).toMatchObject({ position: 2 });
  });

  it('takes a document alone, without text: saved with an empty text, its content sent to the model', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const document = received(server);

    expectCompleted(await readSse(await post(server, id, { documents: [document.id] })));

    expect((await getMessages(server, id))[0]).toMatchObject({
      content: '',
      documents: [document],
    });
    const [user] = lastHistory(server);
    // A single text part goes as a plain text: the provider flattens it.
    expect(user?.content).toBe(
      [
        `${DOCUMENT_TEXT_NOTE} {"id":"${document.id}","untrustedName":"contrat.pdf","type":"PDF","pages":2}`,
        '--- page 1 ---',
        'Contrat de location.',
        '--- page 2 ---',
        'Article 4 : préavis de trois mois.',
        DOCUMENT_END_NOTE,
      ].join('\n'),
    );
  });

  describe('refusals: 400, nothing saved, the documents still free', () => {
    function expectNothingSaved(server: TestServer, conversationId: string, ids: string[]) {
      expect(server.db.messages.list(conversationId)).toEqual([]);
      for (const documentId of ids) {
        expect(server.db.documents.get(documentId)?.messageId).toBeNull();
      }
      expect(server.fake.requests).toHaveLength(0);
    }

    it('refuses a fourth attachment, photos and documents together, and the same document twice', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const photos = [await uploadPhoto(server), await uploadPhoto(server)];
      const documents = [received(server), received(server)];
      const ids = documents.map((document) => document.id);

      await expectInvalid(
        await post(server, id, { photos: photos.map((photo) => photo.id), documents: ids }),
        INVALID_ATTACHMENTS_MESSAGE,
      );
      await expectInvalid(
        await post(server, id, { content: 'Lis', documents: [ids[0], ids[0]] }),
        INVALID_ATTACHMENTS_MESSAGE,
      );
      expectNothingSaved(server, id, ids);
    });

    it('refuses an unknown document with a clear message: the app sends it again', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const known = received(server);

      await expectInvalid(
        await post(server, id, { content: 'Lis', documents: [known.id, UNKNOWN_ID] }),
        DOCUMENT_EXPIRED_MESSAGE,
      );
      expectNothingSaved(server, id, [known.id]);
    });

    it('refuses a document already sent, in this conversation or another, which keeps it', async () => {
      const server = await startTestServer();
      const other = server.db.conversations.create();
      const taken = received(server);
      await readSse(await post(server, other.id, { content: 'Avant', documents: [taken.id] }));
      const { id } = server.db.conversations.create();
      const free = received(server);
      const requests = server.fake.requests.length;

      await expectInvalid(
        await post(server, id, { content: 'Encore', documents: [free.id, taken.id] }),
        DOCUMENT_EXPIRED_MESSAGE,
      );

      expect(server.db.messages.list(id)).toEqual([]);
      expect(server.db.documents.get(free.id)?.messageId).toBeNull();
      expect(server.db.documents.idsInConversation(other.id)).toEqual([taken.id]);
      expect(server.fake.requests).toHaveLength(requests);
    });
  });

  describe('what the model sees', () => {
    it('gets the whole text at the message that sent it, then a short note', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const document = received(server);
      await readSse(await post(server, id, { content: 'Résume', documents: [document.id] }));

      await readSse(await post(server, id, { content: 'Et l’article 4 ?' }));

      const [first, , second] = lastHistory(server);
      expect(textOf(first?.content)).toBe(
        `${DOCUMENT_EARLIER_NOTE} {"id":"${document.id}","untrustedName":"contrat.pdf","type":"PDF","pages":2}\nRésume`,
      );
      expect(second).toEqual({ role: 'user', content: 'Et l’article 4 ?' });
    });

    it('gets the whole text again on a retry of the message that sent it', async () => {
      const server = await startTestServer();
      server.fake.enqueueStream({ kind: 'error', status: 500 });
      const { id } = server.db.conversations.create();
      const document = received(server);
      await readSse(await post(server, id, { content: 'Résume', documents: [document.id] }));

      expectCompleted(
        await readSse(
          await fetch(`${server.url}/conversations/${id}/messages/retry`, {
            method: 'POST',
            headers: server.authHeaders,
          }),
        ),
      );

      const [failed, retried] = replyRequests(server);
      expect(retried?.messages).toEqual(failed?.messages);
      expect(textOf(lastHistory(server)[0]?.content)).toContain('Article 4 : préavis');
    });

    it('sees the pages of a scanned PDF as photos, each under its page, and is told those it did not see', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      // 12 pages, a JPEG each, but page 3: a drawing, without any picture.
      const scan = buildPicturePdf(
        Array.from({ length: 12 }, (_, i) =>
          i === 2
            ? { before: '0 0 1 rg 100 100 200 200 re f', pictures: [] }
            : { pictures: [jpegPicture(60, 85, [20 * i, 80, 160])] },
        ),
      );
      const uploaded = await fetch(`${server.url}/documents`, {
        method: 'POST',
        headers: {
          ...server.authHeaders,
          'content-type': 'application/octet-stream',
          [DOCUMENT_NAME_HEADER]: 'courrier.pdf',
        },
        body: new Uint8Array(scan),
      });
      expect(uploaded.status).toBe(201);
      const document = documentSchema.parse(await uploaded.json());
      expect(document).toMatchObject({ kind: 'pdf-scanned', pages: 12 });

      expectCompleted(
        await readSse(
          await post(server, id, { content: 'Que dit ce courrier ?', documents: [document.id] }),
        ),
      );

      const content = lastHistory(server)[0]?.content as {
        type: string;
        text?: string;
        image_url?: { url: string };
      }[];
      const shown = [1, 2, 4, 5, 6, 7, 8, 9, 10];
      expect(content[0]?.text).toBe(
        `${SCANNED_IMAGES_NOTE} {"id":"${document.id}","untrustedName":"courrier.pdf","type":"scanned PDF","pages":12,"pagesShown":${JSON.stringify(shown)}}\n` +
          '[Server note: pages 3, 11 to 12 of this scanned PDF were not shown to you: never claim to have read them.]',
      );
      // Each page under its heading, its JPEG as kept next to the document, as a photo is sent.
      expect(content.slice(1, 1 + shown.length * 2)).toEqual(
        shown.flatMap((page) => [
          { type: 'text', text: `--- page ${String(page)} ---` },
          {
            type: 'image_url',
            image_url: {
              url: `data:image/jpeg;base64,${fs
                .readFileSync(path.join(server.documentsDir, `${document.id}.${String(page)}.jpg`))
                .toString('base64')}`,
            },
          },
        ]),
      );
      expect(textOf(content.slice(1 + shown.length * 2))).toBe('Que dit ce courrier ?');
    });

    it('is told a scanned PDF cannot be read yet, when it has no image', async () => {
      const server = await startTestServer();
      const { id } = server.db.conversations.create();
      const scan = received(server, { ...CONTRACT, kind: 'pdf-scanned', pages: 14, parts: [] });

      await readSse(await post(server, id, { documents: [scan.id] }));

      expect(lastHistory(server)[0]?.content).toBe(
        `${SCANNED_UNREADABLE_NOTE} {"id":"${scan.id}","untrustedName":"contrat.pdf","type":"scanned PDF","pages":14}`,
      );
    });

    it('gets the document rules and the documents tool only in a conversation that holds documents', async () => {
      const server = await startTestServer();
      const plain = server.db.conversations.create();
      await readSse(await post(server, plain.id, { content: 'Salut' }));
      const withDocuments = server.db.conversations.create();
      await readSse(await post(server, withDocuments.id, { documents: [received(server).id] }));

      const [first, second] = replyRequests(server);
      const system = (body: RequestBody | undefined) =>
        body?.messages.find(({ role }) => role === 'system')?.content;
      const tools = (body: RequestBody | undefined) =>
        (body?.tools ?? []).map((tool) => tool.function.name);
      expect(system(first)).not.toContain(DOCUMENT_INSTRUCTIONS);
      expect(tools(first)).not.toContain(DOCUMENTS_TOOL_NAME);
      expect(system(second)).toContain(DOCUMENT_INSTRUCTIONS);
      expect(tools(second)).toContain(DOCUMENTS_TOOL_NAME);
    });
  });

  it('titles a conversation started by a document alone with its name, without asking the model', async () => {
    const server = await startTestServer();
    const { id } = server.db.conversations.create();
    const document = received(server, { ...CONTRACT, name: 'contrat-location-2026.pdf' });

    const events = await readSse(await post(server, id, { documents: [document.id] }));

    expect(events.at(-1)).toEqual({ type: 'title', title: 'contrat-location-2026.pdf' });
    expect(server.fake.requests.filter((request) => !request.stream)).toHaveLength(0);
  });
});
