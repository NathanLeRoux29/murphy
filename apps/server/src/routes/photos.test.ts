import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apiErrorSchema, MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, photoSchema } from '@murphy/shared';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDb } from '../db/client.js';
import Fastify from 'fastify';
import { registerCore } from '../core.js';
import { PhotoFileError } from '../photos/files.js';
import type { Photos } from '../photos/service.js';
import { photoRoutes } from './photos.js';
import { buildTestApp, migrationsFolder, TEST_TOKEN, type TestApp } from '../../test/helpers.js';
import {
  buildJpeg,
  COMMENT,
  EXIF_WITH_GPS,
  FAKE_GPS,
  JFIF,
  jpegOfSize,
  jpegWithScanData,
  MOTION_PHOTO_VIDEO,
  plainJpeg,
} from '../../test/jpeg.js';
import { manualTimers } from '../../test/timers.js';
import { PHOTO_PURGE_INTERVAL_MS, UNATTACHED_PHOTO_TTL_MS } from '../photos/service.js';

const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';
const MINUTE = 60_000;
const INVALID_PHOTO = 'La photo doit être un fichier JPEG valide.';
const PHOTO_TOO_LARGE = `La photo dépasse ${String(MAX_PHOTO_SIDE)} px de côté.`;
const NOT_JPEG = 'La photo doit être envoyée en image/jpeg.';

function expectError(body: unknown, code: string, message: string): void {
  expect(apiErrorSchema.parse(body).error).toEqual({ code, message });
}

function mode(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

function upload(test: TestApp, body: Buffer | string, contentType = 'image/jpeg') {
  return test.app.inject({
    method: 'POST',
    url: '/photos',
    headers: { ...test.authHeaders, 'content-type': contentType },
    payload: body,
  });
}

async function uploaded(test: TestApp, body: Buffer = plainJpeg()) {
  const response = await upload(test, body);
  expect(response.statusCode).toBe(201);
  return photoSchema.parse(response.json());
}

/** What the folder of the photos holds; nothing when the app never created it. */
function filesIn(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

/** A message of the owner, in a conversation of its own unless given one. */
function userMessage(test: TestApp, conversationId = test.db.conversations.create().id): string {
  return test.db.messages.append({
    conversationId,
    role: 'user',
    content: 'Regarde',
    status: 'complete',
  }).id;
}

describe('POST /photos', () => {
  it('stores a JPEG under an id of the server, readable by the server alone (201)', async () => {
    const test = await buildTestApp();
    const response = await upload(test, plainJpeg(640, 480));
    expect(response.statusCode).toBe(201);
    const photo = photoSchema.parse(response.json());
    expect(response.json()).toEqual({ id: photo.id, width: 640, height: 480 });

    const file = path.join(test.photosDir, `${photo.id}.jpg`);
    expect(filesIn(test.photosDir)).toEqual([`${photo.id}.jpg`]);
    expect(mode(test.photosDir)).toBe(0o700);
    expect(mode(file)).toBe(0o600);
    expect(fs.readFileSync(file)).toEqual(plainJpeg(640, 480));
    expect(test.db.photos.get(photo.id)).toMatchObject({
      messageId: null,
      width: 640,
      height: 480,
      bytes: plainJpeg(640, 480).length,
    });
  });

  it('removes the metadata before storing: no GPS position is kept', async () => {
    const test = await buildTestApp();
    const sent = buildJpeg({ before: [JFIF, EXIF_WITH_GPS, COMMENT] });
    const photo = await uploaded(test, sent);
    const stored = fs.readFileSync(path.join(test.photosDir, `${photo.id}.jpg`));
    expect(stored.includes(FAKE_GPS)).toBe(false);
    expect(stored).toEqual(buildJpeg({ before: [JFIF] }));
    expect(test.db.photos.get(photo.id)?.bytes).toBe(stored.length);
  });

  const valid = plainJpeg();
  it.each([
    ['a PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])],
    ['some text', Buffer.from('Bonjour, je ne suis pas une photo.')],
    ['a JPEG cut short', valid.subarray(0, valid.length - 2)],
    ['an empty body', Buffer.alloc(0)],
  ])('refuses %s without writing anything (400)', async (_name, body) => {
    const test = await buildTestApp();
    const response = await upload(test, body);
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', INVALID_PHOTO);
    expect(filesIn(test.photosDir)).toEqual([]);
    expect(test.db.photos.ids()).toEqual([]);
  });

  it('refuses a photo with a side over the limit (400)', async () => {
    const test = await buildTestApp();
    const response = await upload(test, plainJpeg(MAX_PHOTO_SIDE + 1, 10));
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', PHOTO_TOO_LARGE);
    expect(filesIn(test.photosDir)).toEqual([]);
  });

  it('takes a photo of the largest weight, and refuses one byte more (413)', async () => {
    const test = await buildTestApp();
    await uploaded(test, jpegOfSize(MAX_PHOTO_BYTES));
    const response = await upload(test, jpegOfSize(MAX_PHOTO_BYTES + 1));
    expect(response.statusCode).toBe(413);
    expectError(response.json(), 'invalid_request', 'Requête invalide.');
    expect(test.db.photos.ids()).toHaveLength(1);
  });

  it.each([
    ['another image type', 'image/png', valid],
    ['JSON', 'application/json', '{}'],
  ])('refuses %s (415)', async (_name, contentType, body) => {
    const test = await buildTestApp();
    const response = await upload(test, body, contentType);
    expect(response.statusCode).toBe(415);
    expect(apiErrorSchema.parse(response.json()).error.code).toBe('invalid_request');
    expect(test.db.photos.ids()).toEqual([]);
  });

  it('refuses a request without a content type (415)', async () => {
    const test = await buildTestApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/photos',
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(415);
    expectError(response.json(), 'invalid_request', NOT_JPEG);
  });

  it('keeps the JPEG body to this route: the others refuse it (415)', async () => {
    const test = await buildTestApp();
    expect((await upload(test, valid)).statusCode).toBe(201);
    const elsewhere = await test.app.inject({
      method: 'POST',
      url: '/conversations',
      headers: { ...test.authHeaders, 'content-type': 'image/jpeg' },
      payload: valid,
    });
    expect(elsewhere.statusCode).toBe(415);
  });

  it('requires the access code, before reading the body', async () => {
    const test = await buildTestApp();
    // Read, these bodies would give 413 and 400: the 401 comes first.
    for (const payload of [jpegOfSize(MAX_PHOTO_BYTES + 1), Buffer.from('pas une photo')]) {
      const response = await test.app.inject({
        method: 'POST',
        url: '/photos',
        headers: { 'content-type': 'image/jpeg' },
        payload,
      });
      expect(response.statusCode).toBe(401);
    }
    expect(filesIn(test.photosDir)).toEqual([]);
  });

  it('takes 30 photos a minute at most (429)', async () => {
    const test = await buildTestApp();
    for (let i = 0; i < 30; i += 1) expect((await upload(test, valid)).statusCode).toBe(201);
    const limited = await upload(test, valid);
    expect(limited.statusCode).toBe(429);
    expectError(limited.json(), 'rate_limited', 'Trop de requêtes. Réessaie dans un instant.');
    expect(test.db.photos.ids()).toHaveLength(30);
  });

  it('counts the photos apart: they spend nothing of the other routes, nor these of them', async () => {
    const test = await buildTestApp({ options: { rateLimitMax: 3 } });
    for (let i = 0; i < 5; i += 1) expect((await upload(test, valid)).statusCode).toBe(201);
    const others: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await test.app.inject({
        method: 'GET',
        url: '/health',
        headers: test.authHeaders,
      });
      others.push(response.statusCode);
    }
    expect(others).toEqual([200, 200, 200, 429]);
    expect((await upload(test, valid)).statusCode).toBe(201);
  });

  it('says in French that the disk is full (507)', async () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });
    onTestFinished(() => app.close());
    await registerCore(app, { rateLimitMax: 100, accessToken: TEST_TOKEN });
    const full: Photos = {
      save: () => Promise.reject(new PhotoFileError({ code: 'ENOSPC' })),
      read: () => Promise.resolve(undefined),
      eraseFiles: () => Promise.resolve(),
      start: () => Promise.resolve(),
      close: () => undefined,
    };
    await app.register(photoRoutes, { photos: full });
    const response = await app.inject({
      method: 'POST',
      url: '/photos',
      headers: { authorization: `Bearer ${TEST_TOKEN}`, 'content-type': 'image/jpeg' },
      payload: valid,
    });
    expect(response.statusCode).toBe(507);
    expectError(
      response.json(),
      'internal',
      "Le disque du serveur est plein : la photo n'a pas pu être enregistrée.",
    );
    expect(lines.map((line) => JSON.parse(line) as Record<string, unknown>)).toContainEqual(
      expect.objectContaining({ msg: 'photo not stored', code: 'ENOSPC' }),
    );
  });

  it('drops what follows the end of the image: the video of a motion photo', async () => {
    const test = await buildTestApp();
    const photo = await uploaded(test, Buffer.concat([valid, MOTION_PHOTO_VIDEO]));
    expect(fs.readFileSync(path.join(test.photosDir, `${photo.id}.jpg`))).toEqual(valid);
  });

  it('keeps no row when the file cannot be written, nor its path in the log (500)', async () => {
    const lines: string[] = [];
    const test = await buildTestApp({
      logLevel: 'error',
      loggerStream: { write: (line) => lines.push(line) },
    });
    fs.rmSync(test.photosDir, { recursive: true });
    const response = await upload(test, valid);
    expect(response.statusCode).toBe(500);
    expect(test.db.photos.ids()).toEqual([]);
    expect(lines.join('\n')).toContain('ENOENT');
    expect(lines.join('\n')).not.toContain(test.photosDir);
  });
});

describe('GET /photos/:id', () => {
  it('serves the stored file, privately cached for good', async () => {
    const test = await buildTestApp();
    const photo = await uploaded(test, buildJpeg({ before: [JFIF, EXIF_WITH_GPS] }));
    const response = await test.app.inject({
      method: 'GET',
      url: `/photos/${photo.id}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/jpeg');
    expect(response.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload).toEqual(buildJpeg({ before: [JFIF] }));
  });

  it('requires the access code', async () => {
    const test = await buildTestApp();
    const photo = await uploaded(test);
    const response = await test.app.inject({ method: 'GET', url: `/photos/${photo.id}` });
    expect(response.statusCode).toBe(401);
  });

  it('writes no byte of the image in the log, sent or served', async () => {
    const lines: string[] = [];
    const test = await buildTestApp({
      logLevel: 'trace',
      loggerStream: { write: (line) => lines.push(line) },
    });
    const secret = Buffer.from('OCTETS-SECRETS-DE-LA-PHOTO');
    const photo = await uploaded(test, jpegWithScanData(secret));
    const served = await test.app.inject({
      method: 'GET',
      url: `/photos/${photo.id}`,
      headers: test.authHeaders,
    });
    expect(served.rawPayload.includes(secret)).toBe(true);
    const log = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const encoded of [
      secret.toString('latin1'),
      secret.toString('base64'),
      secret.toString('hex'),
      'OCTETS',
    ]) {
      expect(log).not.toContain(encoded);
    }
  });

  it('refuses a malformed id (400)', async () => {
    const test = await buildTestApp();
    const response = await test.app.inject({
      method: 'GET',
      url: '/photos/..%2Fmurphy.sqlite',
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(400);
    expectError(response.json(), 'invalid_request', 'Identifiant de photo invalide.');
  });

  it('writes no path in the log when the file cannot be read (500)', async () => {
    const lines: string[] = [];
    const test = await buildTestApp({
      logLevel: 'error',
      loggerStream: { write: (line) => lines.push(line) },
    });
    const photo = await uploaded(test);
    const file = path.join(test.photosDir, `${photo.id}.jpg`);
    fs.rmSync(file);
    fs.mkdirSync(file);
    const response = await test.app.inject({
      method: 'GET',
      url: `/photos/${photo.id}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(500);
    expect(lines.join('\n')).toContain('EISDIR');
    expect(lines.join('\n')).not.toContain(test.photosDir);
  });

  it('answers 404 when a link stands in the place of the file', async () => {
    const test = await buildTestApp();
    const photo = await uploaded(test);
    const file = path.join(test.photosDir, `${photo.id}.jpg`);
    const elsewhere = path.join(path.dirname(test.photosDir), 'elsewhere.jpg');
    fs.writeFileSync(elsewhere, plainJpeg());
    fs.rmSync(file);
    fs.symlinkSync(elsewhere, file);
    const response = await test.app.inject({
      method: 'GET',
      url: `/photos/${photo.id}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(404);
    expectError(response.json(), 'not_found', 'Photo introuvable.');
  });

  it('answers 404 for an unknown photo, and for one whose file is gone', async () => {
    const test = await buildTestApp();
    const photo = await uploaded(test);
    fs.rmSync(path.join(test.photosDir, `${photo.id}.jpg`));
    for (const id of [UNKNOWN_ID, photo.id]) {
      const response = await test.app.inject({
        method: 'GET',
        url: `/photos/${id}`,
        headers: test.authHeaders,
      });
      expect(response.statusCode).toBe(404);
      expectError(response.json(), 'not_found', 'Photo introuvable.');
    }
  });
});

describe('the photos attached to nothing', () => {
  it('are erased once an hour old, row and file, every 10 minutes; an attached photo stays', async () => {
    let clock = 0;
    const photoTimers = manualTimers();
    const test = await buildTestApp({ photoTimers, dbOptions: { now: () => clock } });
    const loose = await uploaded(test);
    const attached = await uploaded(test);
    test.db.photos.attach(attached.id, userMessage(test), 0);

    // 50 minutes later, five rounds: none is an hour old.
    clock = 50 * MINUTE;
    photoTimers.advance(50 * MINUTE);
    expect(test.db.photos.get(loose.id)).toBeDefined();

    clock = 60 * MINUTE;
    photoTimers.advance(10 * MINUTE);
    expect(test.db.photos.get(loose.id)).toBeUndefined();
    expect(test.db.photos.get(attached.id)).toBeDefined();
    await vi.waitFor(() => {
      expect(filesIn(test.photosDir)).toEqual([`${attached.id}.jpg`]);
    });
  });

  it('pins the age and the round of the purge', () => {
    expect(UNATTACHED_PHOTO_TTL_MS).toBe(60 * MINUTE);
    expect(PHOTO_PURGE_INTERVAL_MS).toBe(10 * MINUTE);
  });

  it('leave no timer behind once the app is closed', async () => {
    const photoTimers = manualTimers();
    const test = await buildTestApp({ photoTimers });
    expect(photoTimers.pending()).toBe(1);
    await test.app.close();
    expect(photoTimers.pending()).toBe(0);
  });
});

describe('the photos at startup', () => {
  it('log nothing when there is nothing to erase', async () => {
    const lines: string[] = [];
    await buildTestApp({ logLevel: 'info', loggerStream: { write: (line) => lines.push(line) } });
    expect(lines).toEqual([]);
  });

  it('lose the files without a row, the loose rows without a file, and the photos left too long', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'murphy-photos-startup-'));
    // Registered before the app's own cleanups: it runs once the app and the database are closed.
    onTestFinished(() => {
      fs.rmSync(root, { recursive: true, force: true });
    });
    const dbPath = path.join(root, 'murphy.sqlite');
    const photosDir = path.join(root, 'photos');
    let clock = 0;
    const db = createDb(dbPath, { migrationsFolder, now: () => clock });
    const size = { width: 16, height: 8, bytes: 10 };
    const kept = db.photos.create(size);
    const expired = db.photos.create(size);
    // Two rows whose file is gone: one attached to nothing, erased; one attached, kept (the app
    // shows it as a photo that cannot be loaded).
    db.photos.create(size);
    const attachedWithoutFile = db.photos.create(size);
    const conversationId = db.conversations.create().id;
    const messageId = db.messages.append({
      conversationId,
      role: 'user',
      content: 'Regarde',
      status: 'complete',
    }).id;
    db.photos.attach(kept.id, messageId, 0);
    db.photos.attach(attachedWithoutFile.id, messageId, 0);
    clock = 10;
    const recent = db.photos.create(size);
    db.close();
    fs.mkdirSync(photosDir);
    const strayId = '00000000-0000-4000-8000-0000000000aa';
    for (const name of [kept.id, recent.id, expired.id, strayId]) {
      fs.writeFileSync(path.join(photosDir, `${name}.jpg`), 'photo');
    }
    fs.writeFileSync(path.join(photosDir, `${strayId}.jpg.tmp`), 'cut short');
    fs.writeFileSync(path.join(photosDir, 'notes.txt'), 'not ours');

    // An hour later: `expired` is just due, `recent` is not.
    clock = UNATTACHED_PHOTO_TTL_MS;
    const lines: string[] = [];
    const test = await buildTestApp({
      dbPath,
      photosDir,
      photoTimers: manualTimers(),
      dbOptions: { now: () => clock },
      logLevel: 'info',
      loggerStream: { write: (line) => lines.push(line) },
    });

    expect(test.db.photos.ids().sort()).toEqual(
      [kept.id, attachedWithoutFile.id, recent.id].sort(),
    );
    await vi.waitFor(() => {
      expect(filesIn(photosDir)).toEqual(
        [`${kept.id}.jpg`, `${recent.id}.jpg`, 'notes.txt'].sort(),
      );
    });
    expect(mode(photosDir)).toBe(0o700);
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(
      expect.objectContaining({
        msg: 'photos cleaned at startup',
        filesWithoutRow: 1,
        temporaryFiles: 1,
        rowsWithoutFile: 1,
      }),
    );
    expect(logged).toContainEqual(
      expect.objectContaining({ msg: 'unattached photos erased', count: 1 }),
    );
  });
});

describe('deleting a conversation', () => {
  it('erases its photos, rows and files, and no other', async () => {
    const test = await buildTestApp();
    const conversationId = test.db.conversations.create().id;
    const first = await uploaded(test);
    const second = await uploaded(test);
    const elsewhere = await uploaded(test);
    const loose = await uploaded(test);
    test.db.photos.attach(first.id, userMessage(test, conversationId), 0);
    test.db.photos.attach(second.id, userMessage(test, conversationId), 0);
    test.db.photos.attach(elsewhere.id, userMessage(test), 0);

    const response = await test.app.inject({
      method: 'DELETE',
      url: `/conversations/${conversationId}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(204);
    expect(test.db.photos.ids().sort()).toEqual([elsewhere.id, loose.id].sort());
    expect(filesIn(test.photosDir)).toEqual([`${elsewhere.id}.jpg`, `${loose.id}.jpg`].sort());
  });

  it('logs a file it cannot erase, and deletes the conversation all the same', async () => {
    const lines: string[] = [];
    const test = await buildTestApp({
      logLevel: 'warn',
      loggerStream: { write: (line) => lines.push(line) },
    });
    const conversationId = test.db.conversations.create().id;
    const photo = await uploaded(test);
    test.db.photos.attach(photo.id, userMessage(test, conversationId), 0);
    // A folder in the place of the file: it cannot be unlinked.
    const file = path.join(test.photosDir, `${photo.id}.jpg`);
    fs.rmSync(file);
    fs.mkdirSync(path.join(file, 'inside'), { recursive: true });

    const response = await test.app.inject({
      method: 'DELETE',
      url: `/conversations/${conversationId}`,
      headers: test.authHeaders,
    });
    expect(response.statusCode).toBe(204);
    expect(test.db.conversations.get(conversationId)).toBeUndefined();
    expect(test.db.photos.ids()).toEqual([]);
    const logged = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(logged).toContainEqual(
      expect.objectContaining({ msg: 'photo file not erased', photoId: photo.id }),
    );
    expect(lines.join('\n')).not.toContain(test.photosDir);
  });
});
