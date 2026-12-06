import { MAX_PHOTO_BYTES, MAX_PHOTO_SIDE, type Photo } from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { AppError, invalidRequest, notFound } from '../errors.js';
import { PhotoFileError } from '../photos/files.js';
import { cleanJpeg } from '../photos/jpeg.js';
import type { Photos } from '../photos/service.js';
import { parseId } from './params.js';

interface PhotoRoutesOptions {
  photos: Photos;
}

const INVALID_PHOTO = 'La photo doit être un fichier JPEG valide.';
const NOT_JPEG = 'La photo doit être envoyée en image/jpeg.';
const DISK_FULL = "Le disque du serveur est plein : la photo n'a pas pu être enregistrée.";
const PHOTO_TOO_LARGE = `La photo dépasse ${String(MAX_PHOTO_SIDE)} px de côté.`;

/** Photos a minute and per address, far below the limit of the other routes: each one is stored. */
const PHOTO_RATE_LIMIT_MAX = 30;

/** The file never changes under its id: the app may keep it as long as it likes, for itself. */
const CACHE_CONTROL = 'private, max-age=31536000, immutable';

export const photoRoutes: FastifyPluginCallback<PhotoRoutesOptions> = (app, { photos }, done) => {
  // The raw JPEG body is read by this plugin's routes alone: the others still refuse it (415).
  app.addContentTypeParser(
    'image/jpeg',
    { parseAs: 'buffer', bodyLimit: MAX_PHOTO_BYTES },
    (_request, body, parsed) => {
      parsed(null, body);
    },
  );

  const uploadOptions = {
    // Fastify's default is 1 MiB, below the heaviest photo.
    bodyLimit: MAX_PHOTO_BYTES,
    config: { rateLimit: { max: PHOTO_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
  };

  app.post('/photos', uploadOptions, async (request, reply): Promise<Photo> => {
    const body = request.body;
    // No body, or one read by another parser (JSON): not sent as a JPEG.
    if (!Buffer.isBuffer(body)) throw new AppError(415, 'invalid_request', NOT_JPEG);
    const checked = cleanJpeg(body, MAX_PHOTO_SIDE);
    if (!checked.ok) {
      throw invalidRequest(checked.reason === 'too_large' ? PHOTO_TOO_LARGE : INVALID_PHOTO);
    }
    const { width, height } = checked;
    let id: string;
    try {
      ({ id } = await photos.save(checked.data, { width, height }));
    } catch (error) {
      if (!(error instanceof PhotoFileError) || error.code !== 'ENOSPC') throw error;
      request.log.error({ code: error.code }, 'photo not stored');
      throw new AppError(507, 'internal', DISK_FULL);
    }
    void reply.code(201);
    return { id, width, height };
  });

  app.get('/photos/:id', async (request, reply) => {
    const id = parseId(request.params, 'Identifiant de photo invalide.');
    const data = await photos.read(id);
    if (data === undefined) throw notFound('Photo introuvable.');
    return reply
      .type('image/jpeg')
      .header('cache-control', CACHE_CONTROL)
      .header('x-content-type-options', 'nosniff')
      .send(data);
  });

  done();
};
