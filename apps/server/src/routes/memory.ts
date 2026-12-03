import {
  memoryFactRequestSchema,
  type MemoryFact,
  type MemoryListResponse,
  type UndoMemoryEventResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import type { Db } from '../db/client.js';
import { FACT_NOT_FOUND, INVALID_FACT_TEXT, MemoryError } from '../db/memory.js';
import { AppError, conflict, invalidRequest, notFound } from '../errors.js';
import { parseId } from './params.js';

interface MemoryRoutesOptions {
  db: Db;
}

const INVALID_FACT_ID = 'Identifiant de fait invalide.';
const INVALID_EVENT_ID = "Identifiant d'événement invalide.";

/** The text of the body, validated with the shared schema (the store checks it again). */
function bodyText(body: unknown): string {
  const parsed = memoryFactRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequest(INVALID_FACT_TEXT);
  return parsed.data.text;
}

/** A refusal of the memory as the HTTP error the app shows. */
function httpError(error: MemoryError): AppError {
  switch (error.reason) {
    case 'invalid':
    case 'secret':
      return invalidRequest(error.message);
    case 'fact_not_found':
    case 'message_not_found':
    case 'event_not_found':
      return notFound(error.message);
    case 'full':
    case 'changed':
    case 'undone':
      return conflict(error.message);
  }
}

/** Runs a write of the memory, its refusal turned into the HTTP error. */
function write<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof MemoryError) throw httpError(error);
    throw error;
  }
}

export const memoryRoutes: FastifyPluginCallback<MemoryRoutesOptions> = (app, { db }, done) => {
  app.get('/memory', (): MemoryListResponse => ({ facts: db.memory.list() }));

  app.post('/memory', (request, reply): MemoryFact => {
    const fact = write(() => db.memory.add(bodyText(request.body)));
    void reply.code(201);
    return fact;
  });

  app.patch('/memory/:id', (request): MemoryFact => {
    const id = parseId(request.params, INVALID_FACT_ID);
    return write(() => db.memory.correct(id, bodyText(request.body), 'said'));
  });

  app.delete('/memory/:id', (request, reply) => {
    const id = parseId(request.params, INVALID_FACT_ID);
    if (!db.memory.remove(id)) throw notFound(FACT_NOT_FOUND);
    return reply.code(204).send();
  });

  app.delete('/memory', (_request, reply) => {
    db.memory.clear();
    return reply.code(204).send();
  });

  app.post('/memory/events/:id/undo', (request): UndoMemoryEventResponse => {
    const id = parseId(request.params, INVALID_EVENT_ID);
    return { events: write(() => db.memory.undo(id)) };
  });

  done();
};
