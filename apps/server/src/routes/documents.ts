import {
  DOCUMENT_NAME_HEADER,
  DOCUMENT_PASSWORD_MESSAGE,
  DOCUMENT_TOO_COMPLEX_MESSAGE,
  DOCUMENT_TOO_LARGE_MESSAGE,
  DOCUMENT_UNREADABLE_MESSAGE,
  DOCUMENT_UNSUPPORTED_MESSAGE,
  DOCUMENTS_BUSY_MESSAGE,
  MAX_DOCUMENT_BYTES,
  PDF_PASSWORD_MESSAGE,
  type DocumentFile,
} from '@murphy/shared';
import type { FastifyPluginCallback, FastifyReply } from 'fastify';

import { MEDIA_TYPE_READINGS } from '../documents/bounds.js';
import type { DocumentFailure } from '../documents/errors.js';
import type { DocumentExtraction, DocumentExtractor } from '../documents/extraction.js';
import { RENDERED_PAGE_SIDE, type RenderedPage } from '../documents/rendering.js';
import { DocumentFileError, type Documents } from '../documents/service.js';
import { cleanJpeg } from '../photos/jpeg.js';
import { documentName, sniffDocument } from '../documents/sniff.js';
import { AppError, invalidRequest, notFound, unavailable } from '../errors.js';
import { clientGoneSignal } from './actions.js';
import { parseId } from './params.js';

interface DocumentRoutesOptions {
  documents: Documents;
  extractor: DocumentExtractor;
}

const CONTENT_TYPE = 'application/octet-stream';
const NOT_OCTET_STREAM = `Le document doit être envoyé en ${CONTENT_TYPE}.`;
const DISK_FULL = "Le disque du serveur est plein : le document n'a pas pu être enregistré.";

/** Documents a minute and per address, as the photos: each one is read in a process, and stored. */
const DOCUMENT_RATE_LIMIT_MAX = 30;

/** The file never changes under its id: the app may keep it as long as it likes, for itself. */
const CACHE_CONTROL = 'private, max-age=31536000, immutable';

/**
 * The answer of each refusal: 415 for a kind Murphy does not read, 503 when too many documents
 * wait their turn, 400 for the others.
 */
function refusal(reason: DocumentFailure | 'busy', pdf: boolean): AppError {
  switch (reason) {
    case 'busy':
      return unavailable(DOCUMENTS_BUSY_MESSAGE);
    case 'unsupported':
      return new AppError(415, 'invalid_request', DOCUMENT_UNSUPPORTED_MESSAGE);
    case 'password':
      return invalidRequest(pdf ? PDF_PASSWORD_MESSAGE : DOCUMENT_PASSWORD_MESSAGE);
    case 'unreadable':
      return invalidRequest(DOCUMENT_UNREADABLE_MESSAGE);
    case 'too_complex':
      return invalidRequest(DOCUMENT_TOO_COMPLEX_MESSAGE);
  }
}

/**
 * `Content-Disposition` of a document: its name in ASCII for the old readers (what is not ASCII,
 * and the quotes, become `_`), and in UTF-8 (RFC 6266). The name has no control character.
 */
function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/gu, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export const documentRoutes: FastifyPluginCallback<DocumentRoutesOptions> = (
  app,
  { documents, extractor },
  done,
) => {
  // The raw body is read by this plugin's routes alone: the others still refuse it (415).
  app.addContentTypeParser(
    CONTENT_TYPE,
    { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES },
    (_request, body, parsed) => {
      parsed(null, body);
    },
  );

  // A document too heavy, or not sent as raw bytes, is told in French; the rest goes to the
  // server's handler.
  app.setErrorHandler((error, _request, reply) => {
    const { code } = error as { code?: unknown };
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply
        .code(413)
        .send({ error: { code: 'invalid_request', message: DOCUMENT_TOO_LARGE_MESSAGE } });
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      return reply
        .code(415)
        .send({ error: { code: 'invalid_request', message: NOT_OCTET_STREAM } });
    }
    throw error;
  });

  const uploadOptions = {
    // Fastify's default is 1 MiB, far below the heaviest document.
    bodyLimit: MAX_DOCUMENT_BYTES,
    config: { rateLimit: { max: DOCUMENT_RATE_LIMIT_MAX, timeWindow: '1 minute' } },
  };

  app.post(
    '/documents',
    uploadOptions,
    async (request, reply): Promise<DocumentFile | FastifyReply> => {
      const body = request.body;
      // No body, or one read by another parser (JSON): not sent as raw bytes.
      if (!Buffer.isBuffer(body)) throw new AppError(415, 'invalid_request', NOT_OCTET_STREAM);
      const name = documentName(request.headers[DOCUMENT_NAME_HEADER]);
      // What the bytes say first: nothing is started for a file Murphy does not read.
      const sniffed = sniffDocument(body, name);
      const pdf = sniffed.format === 'pdf';
      if (sniffed.format === 'unknown') throw refusal('unsupported', pdf);
      if (sniffed.format === 'encrypted-office') throw refusal('password', pdf);
      if (sniffed.format === 'empty') throw refusal('unreadable', pdf);
      // Its reading stops as soon as the client leaves, while it waits its turn as well.
      const gone = clientGoneSignal(reply);
      let extraction: DocumentExtraction;
      try {
        extraction = await extractor.extract(body, name, gone);
      } catch (error) {
        if (!gone.aborted) throw error;
        // Nobody to answer: nothing more is done, nothing is stored.
        request.log.info('document abandoned by its client');
        return reply.code(499).send();
      }
      if (!extraction.ok) throw refusal(extraction.reason, pdf);
      // Read as another format than its bytes have: not believed (the process read what came in).
      if (MEDIA_TYPE_READINGS[extraction.mediaType].format !== sniffed.format) {
        throw refusal('unreadable', pdf);
      }
      const { kind, mediaType, pages, sheets, parts } = extraction;
      // A scanned PDF has no text: its first pages are read as pictures, drawn by the process.
      // Each one checked as a photo is, copied without anything but its picture (the process
      // read what came in). A scan none of whose pages could be drawn (a plan drawn in lines, a
      // text turned into outlines) is kept all the same: Murphy says it cannot read it yet.
      const drawn: RenderedPage[] = [];
      for (const { position, data } of extraction.pageImages ?? []) {
        const checked = cleanJpeg(Buffer.from(data), RENDERED_PAGE_SIDE);
        if (checked.ok)
          drawn.push({
            position,
            width: checked.width,
            height: checked.height,
            data: checked.data,
          });
      }
      let id: string;
      try {
        ({ id } = await documents.save(
          body,
          {
            name,
            kind,
            mediaType,
            bytes: body.length,
            ...(pages === undefined ? {} : { pages }),
            ...(sheets === undefined ? {} : { sheets }),
            parts,
          },
          drawn,
        ));
      } catch (error) {
        if (!(error instanceof DocumentFileError) || error.code !== 'ENOSPC') throw error;
        request.log.error({ code: error.code }, 'document not stored');
        throw new AppError(507, 'internal', DISK_FULL);
      }
      void reply.code(201);
      return {
        id,
        name,
        kind,
        bytes: body.length,
        ...(pages === undefined ? {} : { pages }),
        ...(sheets === undefined ? {} : { sheets }),
      };
    },
  );

  app.get('/documents/:id', async (request, reply) => {
    const id = parseId(request.params, 'Identifiant de document invalide.');
    const opened = await documents.open(id);
    if (opened === undefined) throw notFound('Document introuvable.');
    const { document, data } = opened;
    return reply
      .type(document.mediaType)
      .header('cache-control', CACHE_CONTROL)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', contentDisposition(document.name))
      .send(data);
  });

  done();
};
