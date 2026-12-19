import {
  MAX_PHOTOS_PER_MESSAGE,
  PHOTO_EXPIRED_MESSAGE,
  type DocumentFile,
  type Message,
} from '@murphy/shared';
import { waitFor } from '@testing-library/react-native';

import { createApiClient, type Settings } from '../../src/api/client';
import type { StreamDeps } from '../../src/api/stream';
import type { LocalPhoto } from '../../src/photos/files';
import { messageContent } from '../../src/state/messageContent';
import { createMessageStore, photosAnswered, type MessageStore } from '../../src/state/messages';
import {
  CONVERSATION_ID,
  OTHER_CONVERSATION_ID,
  done,
  envelope,
  fakeStream,
  hang,
  json,
  message,
  serve,
  start,
  type FakeStream,
  type Request,
} from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';
import { manualTimers } from '../timers';

const BASE = TEST_SETTINGS.serverUrl;
const MESSAGES_PATH = `/conversations/${CONVERSATION_ID}/messages`;

function photoId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function localPhoto(name: string): LocalPhoto {
  return { uri: `file:///cache/ImageManipulator/${name}.jpg`, width: 1600, height: 1200 };
}

const PHOTO_A = localPhoto('a');
const PHOTO_B = localPhoto('b');

interface Harness {
  store: MessageStore;
  requests: Request[];
  streams: FakeStream[];
  /** The files of the prepared photos still on the phone, with their bytes. */
  files: Map<string, Uint8Array<ArrayBuffer>>;
  /** The messages the server holds. */
  serverMessages: Message[];
}

/**
 * A store wired to a fake server, whose photos get ids 1, 2, 3… in the order they arrive, and to a
 * fake disk holding `PHOTO_A` and `PHOTO_B`. `handler` answers first; `undefined` falls back.
 */
function setup(handler?: (request: Request) => Response | Promise<Response> | undefined): Harness {
  const fetchMock = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const timers = manualTimers();
  const streams: FakeStream[] = [];
  const serverMessages: Message[] = [];
  const files = new Map<string, Uint8Array<ArrayBuffer>>([
    [PHOTO_A.uri, new Uint8Array([0xff, 0xd8, 0xa, 0xff, 0xd9])],
    [PHOTO_B.uri, new Uint8Array([0xff, 0xd8, 0xb, 0xff, 0xd9])],
  ]);
  let photos = 0;
  const getSettings = (): Settings => TEST_SETTINGS;
  const requests = serve(fetchMock, BASE, (request) => {
    const answer = handler?.(request);
    if (answer !== undefined) return answer;
    if (request.method === 'POST' && request.path === '/photos') {
      photos += 1;
      return json({ id: photoId(photos), width: 1600, height: 1200 }, 201);
    }
    if (request.method === 'GET' && request.path.endsWith('/messages'))
      return json({ messages: request.path === MESSAGES_PATH ? serverMessages : [] });
    if (request.method === 'POST' && request.path.endsWith('/messages')) {
      const stream = fakeStream(request.signal);
      streams.push(stream);
      return stream.response;
    }
    throw new Error(`Requête inattendue : ${request.method} ${request.path}`);
  });
  const stream: StreamDeps = {
    getSettings,
    fetch: fetchMock,
    sleep: () => Promise.resolve(),
    timers,
  };
  const store = createMessageStore({
    api: createApiClient({ getSettings, fetch: fetchMock, timers }),
    stream,
    timers,
    photoFiles: {
      read(uri) {
        const data = files.get(uri);
        return data === undefined ? Promise.reject(new Error('absent')) : Promise.resolve(data);
      },
      remove(uri) {
        files.delete(uri);
      },
    },
  });
  return { store, requests, streams, files, serverMessages };
}

async function openConversation(harness: Harness): Promise<void> {
  await harness.store.getState().open(CONVERSATION_ID);
}

function photoUploads(harness: Harness): Request[] {
  return harness.requests.filter((r) => r.method === 'POST' && r.path === '/photos');
}

function messagePosts(harness: Harness): Request[] {
  return harness.requests.filter((r) => r.method === 'POST' && r.path === MESSAGES_PATH);
}

function lastUser(store: MessageStore) {
  const { keys, messages } = store.getState();
  return keys.map((key) => messages[key]).findLast((item) => item?.role === 'user');
}

async function waitForStreams(harness: Harness, count: number): Promise<FakeStream> {
  await waitFor(() => {
    expect(harness.streams).toHaveLength(count);
  });
  const stream = harness.streams[count - 1];
  if (stream === undefined) throw new Error('Flux absent');
  return stream;
}

describe('texte d’un message', () => {
  it('nettoie le texte, facultatif seulement avec une photo, et refuse plus de 3 photos', () => {
    expect(messageContent('  Salut  ', 0)).toBe('Salut');
    expect(messageContent('  ', 0)).toBeNull();
    expect(messageContent('  ', 1)).toBe('');
    expect(messageContent('Trois', MAX_PHOTOS_PER_MESSAGE)).toBe('Trois');
    expect(messageContent('Quatre', MAX_PHOTOS_PER_MESSAGE + 1)).toBeNull();
    expect(messageContent('a'.repeat(20_001), 1)).toBeNull();
  });
});

describe('envoi d’un message avec des photos', () => {
  it('montre tout de suite la bulle avec ses photos, envoie chaque photo puis le message', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('  ', [PHOTO_A, PHOTO_B])).toBe(true);

    expect(lastUser(harness.store)).toMatchObject({
      content: '',
      status: 'sending',
      localPhotos: [PHOTO_A, PHOTO_B],
    });
    expect(harness.store.getState().replying).toBe(true);

    const stream = await waitForStreams(harness, 1);
    expect(photoUploads(harness).map((r) => r.bytes)).toEqual([
      harness.files.get(PHOTO_A.uri),
      harness.files.get(PHOTO_B.uri),
    ]);
    expect(messagePosts(harness)[0]?.body).toEqual({
      content: '',
      photos: [photoId(1), photoId(2)],
    });
    // Reçues par le serveur : la réponse sait combien de photos elle regarde.
    expect(lastUser(harness.store)).toMatchObject({
      status: 'complete',
      photos: [
        { id: photoId(1), width: 1600, height: 1200 },
        { id: photoId(2), width: 1600, height: 1200 },
      ],
    });
    expect(photosAnswered(harness.store.getState(), harness.store.getState().keys[1] ?? '')).toBe(
      2,
    );

    stream.push(start, done);
    stream.close();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    // Le serveur a le message : la bulle montre ses copies à lui.
    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
  });

  it('n’ajoute aucune liste de photos à un message sans photo', async () => {
    const harness = setup();
    await openConversation(harness);

    harness.store.getState().send('Salut');

    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
    expect(lastUser(harness.store)).not.toHaveProperty('photos');
    expect(lastUser(harness.store)?.status).toBe('complete');
    await waitForStreams(harness, 1);
    expect(photoUploads(harness)).toHaveLength(0);
    expect(messagePosts(harness)[0]?.body).toEqual({ content: 'Salut' });
  });

  it('refuse un message vide sans photo, ou avec plus de 3 photos', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('  ')).toBe(false);
    expect(
      harness.store.getState().send('Quatre', [PHOTO_A, PHOTO_B, localPhoto('c'), localPhoto('d')]),
    ).toBe(false);
    expect(harness.store.getState().keys).toHaveLength(0);
  });

  it.each([
    [413, 'invalid_request', 'Requête invalide.'],
    [415, 'invalid_request', 'La photo doit être envoyée en image/jpeg.'],
    [400, 'invalid_request', 'La photo doit être un fichier JPEG valide.'],
    [507, 'internal', 'Le disque du serveur est plein : la photo n’a pas pu être enregistrée.'],
  ])(
    'envoi d’une photo refusé (%i) : non envoyé, avec le message du serveur',
    async (status, code, text) => {
      const harness = setup((request) =>
        request.path === '/photos' ? envelope(status, code, text) : undefined,
      );
      await openConversation(harness);

      harness.store.getState().send('Regarde', [PHOTO_A]);

      await waitFor(() => {
        expect(lastUser(harness.store)?.status).toBe('unsent');
      });
      expect(harness.store.getState().error).toBe(text);
      expect(harness.store.getState().replying).toBe(false);
      expect(messagePosts(harness)).toHaveLength(0);
      expect(lastUser(harness.store)?.localPhotos).toEqual([PHOTO_A]);
      expect(harness.files.has(PHOTO_A.uri)).toBe(true);
    },
  );

  it('photo disparue du téléphone : retirée du message, qui reste non envoyé et part sans elle', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.files.delete(PHOTO_A.uri);

    harness.store.getState().send('Regarde', [PHOTO_A, PHOTO_B]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)?.localPhotos).toEqual([PHOTO_B]);
    expect(harness.store.getState().error).toBe(
      'Une photo n’est plus sur le téléphone : elle a été retirée du message.',
    );
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.requests.filter((r) => r.method === 'POST')).toHaveLength(0);

    expect(harness.store.getState().resend(lastUser(harness.store)?.key ?? '')).toBe(true);
    await waitForStreams(harness, 1);
    expect(messagePosts(harness)[0]?.body).toEqual({ content: 'Regarde', photos: [photoId(1)] });
  });

  it('photo disparue avant le renvoi d’une photo expirée : la bulle ne garde pas les copies du serveur', async () => {
    const disk: { files?: Map<string, Uint8Array<ArrayBuffer>> } = {};
    const harness = setup((request) => {
      if (request.path !== MESSAGES_PATH || request.method !== 'POST') return undefined;
      // Le serveur a perdu la photo, et le système a vidé le cache du téléphone entre-temps.
      disk.files?.delete(PHOTO_A.uri);
      return envelope(400, 'invalid_request', PHOTO_EXPIRED_MESSAGE);
    });
    disk.files = harness.files;
    await openConversation(harness);

    harness.store.getState().send('Et ça ?', [PHOTO_A]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
    expect(lastUser(harness.store)).not.toHaveProperty('photos');
    expect(harness.store.getState().error).toBe(
      'Une photo n’est plus sur le téléphone : elle a été retirée du message.',
    );
  });

  it('plusieurs photos disparues : le message le dit au pluriel', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.files.delete(PHOTO_A.uri);
    harness.files.delete(PHOTO_B.uri);

    harness.store.getState().send('Regarde', [PHOTO_A, PHOTO_B]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
    expect(harness.store.getState().error).toBe(
      '2 photos ne sont plus sur le téléphone : elles ont été retirées du message.',
    );
  });

  it('plus aucune photo ni texte : le message est retiré, et l’erreur le dit', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.files.delete(PHOTO_A.uri);

    harness.store.getState().send('', [PHOTO_A]);

    await waitFor(() => {
      expect(harness.store.getState().keys).toHaveLength(0);
    });
    expect(harness.store.getState().error).toBe(
      'Ce message n’a plus de photo sur le téléphone : il a été retiré.',
    );
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  });

  it('« Arrêter » pendant l’envoi des photos l’annule : non envoyé, sans erreur', async () => {
    const harness = setup((request) => (request.path === '/photos' ? hang(request) : undefined));
    await openConversation(harness);

    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitFor(() => {
      expect(photoUploads(harness)).toHaveLength(1);
    });
    harness.store.getState().stop();

    expect(photoUploads(harness)[0]?.signal?.aborted).toBe(true);
    expect(lastUser(harness.store)?.status).toBe('unsent');
    expect(harness.store.getState().replying).toBe(false);
    expect(harness.store.getState().error).toBeNull();
    await Promise.resolve();
    expect(messagePosts(harness)).toHaveLength(0);
  });

  it('« Arrêter » après l’envoi du message mais avant « start » : non envoyé si le serveur ne l’a pas', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitForStreams(harness, 1);

    harness.store.getState().stop();

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)?.localPhotos).toEqual([PHOTO_A]);
    expect(harness.files.has(PHOTO_A.uri)).toBe(true);
  });

  it('« Arrêter » après l’envoi du message mais avant « start » : reçu si le serveur l’a', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitForStreams(harness, 1);
    harness.serverMessages.push({
      ...message('user', 'Regarde'),
      photos: [{ id: photoId(1), width: 1600, height: 1200 }],
    });

    harness.store.getState().stop();

    await waitFor(() => {
      expect(harness.store.getState().keys).toEqual([harness.serverMessages[0]?.id]);
    });
    expect(harness.files.has(PHOTO_A.uri)).toBe(false);
  });

  it('la lecture des actions demandée pendant l’envoi des photos se fait à son arrêt', async () => {
    const harness = setup((request) => (request.path === '/photos' ? hang(request) : undefined));
    await openConversation(harness);

    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitFor(() => {
      expect(photoUploads(harness)).toHaveLength(1);
    });
    await expect(harness.store.getState().refreshActions()).resolves.toBe('later');
    const reads = () =>
      harness.requests.filter((r) => r.method === 'GET' && r.path === MESSAGES_PATH).length;
    const before = reads();
    harness.store.getState().stop();

    await waitFor(() => {
      expect(reads()).toBe(before + 1);
    });
  });

  it('quitter la discussion pendant l’envoi des photos l’annule, sans rien envoyer ensuite', async () => {
    const harness = setup((request) => (request.path === '/photos' ? hang(request) : undefined));
    await openConversation(harness);

    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitFor(() => {
      expect(photoUploads(harness)).toHaveLength(1);
    });
    await harness.store.getState().open(OTHER_CONVERSATION_ID);

    expect(photoUploads(harness)[0]?.signal?.aborted).toBe(true);
    expect(harness.store.getState().keys).toHaveLength(0);
    expect(harness.store.getState().error).toBeNull();
    expect(messagePosts(harness)).toHaveLength(0);
  });

  it('« Réessayer » renvoie toutes les photos du message non envoyé, puis le message', async () => {
    let refuse = true;
    const harness = setup((request) => {
      if (request.path !== '/photos' || !refuse) return undefined;
      refuse = false;
      return envelope(507, 'internal', 'Disque plein.');
    });
    await openConversation(harness);
    harness.store.getState().send('Laquelle ?', [PHOTO_A, PHOTO_B]);
    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    const key = lastUser(harness.store)?.key ?? '';

    expect(harness.store.getState().resend(key)).toBe(true);

    expect(lastUser(harness.store)).toMatchObject({
      content: 'Laquelle ?',
      status: 'sending',
      localPhotos: [PHOTO_A, PHOTO_B],
    });
    await waitForStreams(harness, 1);
    expect(photoUploads(harness)).toHaveLength(3);
    expect(messagePosts(harness)[0]?.body).toEqual({
      content: 'Laquelle ?',
      photos: [photoId(1), photoId(2)],
    });
  });

  it('photo expirée : renvoie les photos puis le message, sans rien demander', async () => {
    let expired = 1;
    const harness = setup((request) => {
      if (request.path !== MESSAGES_PATH || request.method !== 'POST' || expired === 0)
        return undefined;
      expired -= 1;
      return envelope(400, 'invalid_request', PHOTO_EXPIRED_MESSAGE);
    });
    await openConversation(harness);

    harness.store.getState().send('Et ça ?', [PHOTO_A]);

    await waitForStreams(harness, 1);
    expect(photoUploads(harness)).toHaveLength(2);
    expect(messagePosts(harness).map((r) => r.body)).toEqual([
      { content: 'Et ça ?', photos: [photoId(1)] },
      { content: 'Et ça ?', photos: [photoId(2)] },
    ]);
    expect(harness.store.getState().error).toBeNull();
    expect(lastUser(harness.store)?.status).toBe('complete');
    expect(harness.store.getState().keys).toHaveLength(2);
  });

  it('photo encore expirée au second essai : non envoyé, avec le message du serveur', async () => {
    const harness = setup((request) =>
      request.path === MESSAGES_PATH && request.method === 'POST'
        ? envelope(400, 'invalid_request', PHOTO_EXPIRED_MESSAGE)
        : undefined,
    );
    await openConversation(harness);

    harness.store.getState().send('Et ça ?', [PHOTO_A]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(messagePosts(harness)).toHaveLength(2);
    expect(harness.store.getState().error).toBe(PHOTO_EXPIRED_MESSAGE);
    expect(harness.store.getState().replying).toBe(false);
  });

  it('réseau coupé à l’envoi du message : reçu si le serveur a ce texte avec ces photos', async () => {
    const harness = setup((request) =>
      request.path === MESSAGES_PATH && request.method === 'POST'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await openConversation(harness);
    harness.serverMessages.push({
      ...message('user', 'Et ça ?'),
      photos: [{ id: photoId(1), width: 1600, height: 1200 }],
    });

    harness.store.getState().send('Et ça ?', [PHOTO_A]);

    await waitFor(() => {
      expect(harness.store.getState().keys).toEqual([harness.serverMessages[0]?.id]);
    });
    expect(harness.store.getState().error).toBeNull();
  });

  it('réseau coupé à l’envoi du message : non envoyé si le serveur a ce texte avec d’autres photos', async () => {
    const harness = setup((request) =>
      request.path === MESSAGES_PATH && request.method === 'POST'
        ? Promise.reject(new TypeError('Network request failed'))
        : undefined,
    );
    await openConversation(harness);
    harness.serverMessages.push({
      ...message('user', 'Et ça ?'),
      photos: [{ id: photoId(9), width: 1600, height: 1200 }],
    });

    harness.store.getState().send('Et ça ?', [PHOTO_A]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)?.localPhotos).toEqual([PHOTO_A]);
  });

  it('premier message d’une discussion créée ici, avec ses photos', async () => {
    const harness = setup();

    expect(harness.store.getState().sendFirst(CONVERSATION_ID, '', [PHOTO_A])).toBe(true);

    await waitForStreams(harness, 1);
    expect(messagePosts(harness)[0]?.body).toEqual({ content: '', photos: [photoId(1)] });
    expect(harness.store.getState().sendFirst(CONVERSATION_ID, '  ')).toBe(false);
  });
});

describe('copies réduites des photos', () => {
  it('effacées dès que le serveur a reçu le message : la bulle montre alors ses copies à lui', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.store.getState().send('Regarde', [PHOTO_A]);
    const stream = await waitForStreams(harness, 1);
    expect(harness.files.has(PHOTO_A.uri)).toBe(true);

    stream.push(start);
    await waitFor(() => {
      expect(harness.files.has(PHOTO_A.uri)).toBe(false);
    });

    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
    expect(lastUser(harness.store)?.photos).toEqual([
      { id: photoId(1), width: 1600, height: 1200 },
    ]);
    // Arrêtée ensuite, la réponse ne rend pas les copies effacées.
    harness.store.getState().stop();
    await waitFor(() => {
      expect(harness.store.getState().replying).toBe(false);
    });
    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
  });

  it('gardées pour un message non envoyé relu, effacées en quittant la discussion', async () => {
    const harness = setup((request) =>
      request.path === '/photos' ? envelope(507, 'internal', 'Disque plein.') : undefined,
    );
    await openConversation(harness);
    harness.store.getState().send('Regarde', [PHOTO_A]);
    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });

    await harness.store.getState().reload();
    expect(harness.files.has(PHOTO_A.uri)).toBe(true);
    expect(lastUser(harness.store)?.localPhotos).toEqual([PHOTO_A]);

    await harness.store.getState().open(OTHER_CONVERSATION_ID);
    expect(harness.files.has(PHOTO_A.uri)).toBe(false);
  });
});

describe('envoi d’un message avec des documents', () => {
  function document(n: number): DocumentFile {
    return {
      id: `00000000-0000-4000-8000-0000000000d${String(n)}`,
      name: `doc-${String(n)}.pdf`,
      kind: 'pdf',
      bytes: 1200,
      pages: 2,
    };
  }

  it('montre les documents dans la bulle et envoie leurs ids après les photos', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('Lis', [PHOTO_A], [document(1), document(2)])).toBe(true);

    expect(lastUser(harness.store)).toMatchObject({
      content: 'Lis',
      documents: [document(1), document(2)],
    });
    await waitForStreams(harness, 1);
    expect(messagePosts(harness)[0]?.body).toEqual({
      content: 'Lis',
      photos: [photoId(1)],
      documents: [document(1).id, document(2).id],
    });
  });

  it('un document seul, sans texte ni photo, part tout de suite', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(harness.store.getState().send('  ', [], [document(1)])).toBe(true);

    expect(lastUser(harness.store)).toMatchObject({ content: '', status: 'complete' });
    await waitForStreams(harness, 1);
    expect(photoUploads(harness)).toHaveLength(0);
    expect(messagePosts(harness)[0]?.body).toEqual({
      content: '',
      documents: [document(1).id],
    });
  });

  it('refuse plus de 3 pièces jointes, photos et documents ensemble', async () => {
    const harness = setup();
    await openConversation(harness);

    expect(
      harness.store.getState().send('Trop', [PHOTO_A, PHOTO_B], [document(1), document(2)]),
    ).toBe(false);
    expect(harness.store.getState().keys).toHaveLength(0);
  });

  it('sendFirst envoie aussi les documents', async () => {
    const harness = setup();

    expect(harness.store.getState().sendFirst(CONVERSATION_ID, '', [], [document(1)])).toBe(true);

    await waitForStreams(harness, 1);
    expect(messagePosts(harness)[0]?.body).toEqual({ content: '', documents: [document(1).id] });
  });

  it('« Réessayer » renvoie les mêmes documents', async () => {
    const harness = setup((request) =>
      request.method === 'POST' && request.path === MESSAGES_PATH
        ? envelope(400, 'invalid_request', 'Refusé.')
        : undefined,
    );
    await openConversation(harness);
    harness.store.getState().send('Lis', [], [document(1)]);
    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    const key = lastUser(harness.store)?.key ?? '';

    expect(harness.store.getState().resend(key)).toBe(true);

    await waitFor(() => {
      expect(messagePosts(harness)).toHaveLength(2);
    });
    expect(messagePosts(harness)[1]?.body).toEqual({
      content: 'Lis',
      documents: [document(1).id],
    });
    expect(lastUser(harness.store)?.documents).toEqual([document(1)]);
  });

  it('« Arrêter » avant « start » : reçu si le serveur a le message avec ses documents', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.store.getState().send('Lis', [], [document(1)]);
    await waitForStreams(harness, 1);
    harness.serverMessages.push({ ...message('user', 'Lis'), documents: [document(1)] });

    harness.store.getState().stop();

    await waitFor(() => {
      expect(harness.store.getState().keys).toEqual([harness.serverMessages[0]?.id]);
    });
  });

  it('« Arrêter » avant « start » : non envoyé si le serveur l’a sans ses documents', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.store.getState().send('Lis', [], [document(1)]);
    await waitForStreams(harness, 1);
    harness.serverMessages.push(message('user', 'Lis'));

    harness.store.getState().stop();

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)?.documents).toEqual([document(1)]);
  });

  it('une photo disparue du téléphone garde le message et ses documents', async () => {
    const harness = setup();
    await openConversation(harness);
    harness.files.delete(PHOTO_A.uri);

    harness.store.getState().send('', [PHOTO_A], [document(1)]);

    await waitFor(() => {
      expect(lastUser(harness.store)?.status).toBe('unsent');
    });
    expect(lastUser(harness.store)?.documents).toEqual([document(1)]);
    expect(lastUser(harness.store)).not.toHaveProperty('localPhotos');
  });
});
