import {
  MAX_TRAINING_PROGRAM_WEEKS,
  trainingFeedbackRequestSchema,
  trainingNextMorningRequestSchema,
  trainingPainCreateRequestSchema,
  trainingPainUpdateRequestSchema,
  trainingProfileRequestSchema,
  trainingProfileUpdateRequestSchema,
  trainingRunLogRequestSchema,
  trainingSessionRescheduleRequestSchema,
  trainingSetLogRequestSchema,
  trainingTurnRequestSchema,
  type TrainingActiveProgramResponse,
  type TrainingExerciseProgressResponse,
  type TrainingHistoryResponse,
  type TrainingPain,
  type TrainingPainHistoryResponse,
  type TrainingPainLog,
  type TrainingPainsResponse,
  type TrainingProfile,
  type TrainingProfileResponse,
  type TrainingProgressResponse,
  type TrainingSessionDetail,
  type TrainingSetLog,
  type TrainingTurnConversationResponse,
  type TrainingWeekResponse,
} from '@murphy/shared';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  INVALID_FEEDBACK,
  INVALID_NEXT_MORNING,
  INVALID_PAIN,
  INVALID_PROFILE,
  INVALID_RESCHEDULE,
  INVALID_RUN,
  INVALID_SET,
  PAIN_NOT_FOUND,
  SESSION_NOT_FOUND,
  guarded,
  WEEK_NOT_FOUND,
} from '../db/trainingError.js';
import { invalidRequest, notFound } from '../errors.js';
import { INVALID_TURN, trainingTurnConversation } from '../llm/trainingTurn.js';
import { localDateTime, serverTimeZone } from '../tools/date.js';
import { parseId } from './params.js';

interface TrainingRoutesOptions {
  db: Db;
}

const INVALID_PAIN_ID = 'Identifiant de douleur invalide.';
const INVALID_SESSION_ID = 'Identifiant de séance invalide.';
const INVALID_EXERCISE_ID = "Identifiant d'exercice invalide.";
const INVALID_WEEK = `Numéro de semaine invalide : de 1 à ${String(MAX_TRAINING_PROGRAM_WEEKS)}.`;
const EXERCISE_NOT_IN_SESSIONS = 'Aucune séance ne contient cet exercice.';
/** A week of the path: digits alone, no sign, no leading zero, no exponent; then 1 to 52. */
const weekNumberSchema = z
  .string()
  .regex(/^[1-9]\d{0,2}$/)
  .transform(Number)
  .pipe(z.int().min(1).max(MAX_TRAINING_PROGRAM_WEEKS));

/** The body, as `schema` makes it, or a 400 with `message`. */
function body<S extends z.ZodType>(schema: S, value: unknown, message: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw invalidRequest(message);
  return parsed.data;
}

/** The day and the hour of the server, in its time zone, on the clock of the base. */
function serverNow(db: Db): { today: string; time: string } {
  const { day, time } = localDateTime(new Date(db.now()), serverTimeZone());
  return { today: day, time };
}

export const trainingRoutes: FastifyPluginCallback<TrainingRoutesOptions> = (app, { db }, done) => {
  const { training } = db;

  app.get('/training/profile', (): TrainingProfileResponse =>
    guarded(() => ({ profile: training.getProfile() ?? null })),
  );

  app.put('/training/profile', (request): TrainingProfile => {
    const profile = body(trainingProfileRequestSchema, request.body, INVALID_PROFILE);
    return guarded(() => training.putProfile(profile));
  });

  app.patch('/training/profile', (request): TrainingProfile => {
    const change = body(trainingProfileUpdateRequestSchema, request.body, INVALID_PROFILE);
    return guarded(() => training.updateProfile(change));
  });

  app.get('/training/pains', (): TrainingPainsResponse =>
    guarded(() => ({ pains: training.listPains() })),
  );

  app.post('/training/pains', (request, reply): TrainingPain => {
    const pain = body(trainingPainCreateRequestSchema, request.body, INVALID_PAIN);
    const created = guarded(() => training.createPain(pain));
    void reply.code(201);
    return created;
  });

  app.patch('/training/pains/:id', (request): TrainingPain => {
    const id = parseId(request.params, INVALID_PAIN_ID);
    const change = body(trainingPainUpdateRequestSchema, request.body, INVALID_PAIN);
    return guarded(() => training.updatePain(id, change));
  });

  app.get('/training/pains/:id/history', (request): TrainingPainHistoryResponse => {
    const id = parseId(request.params, INVALID_PAIN_ID);
    const history = guarded(() => training.painHistory(id));
    if (history === undefined) throw notFound(PAIN_NOT_FOUND);
    return history;
  });

  app.get('/training/program', (): TrainingActiveProgramResponse =>
    guarded(() => {
      // One instant for the week and for what the app calls « today » and the hour: the same day.
      const now = serverNow(db);
      const program = training.activeProgram();
      const currentWeek = training.currentWeek(now.today);
      if (program === undefined || currentWeek === undefined) {
        return { program: null, currentWeek: null, sessions: [], ...now };
      }
      return { program, currentWeek, sessions: training.week(program.id, currentWeek), ...now };
    }),
  );

  // The conversation where the app launches a turn (#333) — of the week, or of the session after
  // it (#449): `POST /conversations/:id/training-turn`.
  app.post('/training/conversation', (request): TrainingTurnConversationResponse => {
    const turn = body(trainingTurnRequestSchema, request.body, INVALID_TURN);
    return guarded(() => trainingTurnConversation(db, turn, serverNow(db).today));
  });

  app.get('/training/weeks/:n', (request): TrainingWeekResponse => {
    const parsed = weekNumberSchema.safeParse((request.params as { n?: unknown }).n);
    if (!parsed.success) throw invalidRequest(INVALID_WEEK);
    const weekNumber = parsed.data;
    return guarded(() => {
      const program = training.activeProgram();
      if (program === undefined) return { program: null, weekNumber, sessions: [] };
      if (weekNumber > program.weeks) throw notFound(WEEK_NOT_FOUND);
      return { program, weekNumber, sessions: training.week(program.id, weekNumber) };
    });
  });

  app.get('/training/sessions/:id', (request): TrainingSessionDetail => {
    const id = parseId(request.params, INVALID_SESSION_ID);
    const session = guarded(() => training.getSession(id));
    if (session === undefined) throw notFound(SESSION_NOT_FOUND);
    return session;
  });

  app.post('/training/sessions/:id/sets', (request): TrainingSetLog => {
    const id = parseId(request.params, INVALID_SESSION_ID);
    const set = body(trainingSetLogRequestSchema, request.body, INVALID_SET);
    return guarded(() => training.logSet(id, set));
  });

  app.post('/training/sessions/:id/run', (request): TrainingSessionDetail => {
    const id = parseId(request.params, INVALID_SESSION_ID);
    const run = body(trainingRunLogRequestSchema, request.body, INVALID_RUN);
    return guarded(() => training.logRun(id, run));
  });

  app.post('/training/sessions/:id/feedback', (request): TrainingSessionDetail => {
    const id = parseId(request.params, INVALID_SESSION_ID);
    const feedback = body(trainingFeedbackRequestSchema, request.body, INVALID_FEEDBACK);
    return guarded(() => training.giveFeedback(id, feedback));
  });

  app.post('/training/sessions/:id/reschedule', (request): TrainingSessionDetail => {
    const id = parseId(request.params, INVALID_SESSION_ID);
    const change = body(trainingSessionRescheduleRequestSchema, request.body, INVALID_RESCHEDULE);
    return guarded(() => training.reschedule(id, change));
  });

  app.get('/training/history', (): TrainingHistoryResponse =>
    guarded(() => ({ weeks: training.history() })),
  );

  app.get('/training/progress', (): TrainingProgressResponse => guarded(() => training.progress()));

  app.get('/training/progress/:id', (request): TrainingExerciseProgressResponse => {
    const id = parseId(request.params, INVALID_EXERCISE_ID);
    const progress = guarded(() => training.exerciseProgress(id));
    if (progress === undefined) throw notFound(EXERCISE_NOT_IN_SESSIONS);
    return progress;
  });

  app.post('/training/next-morning', (request): TrainingPainLog => {
    const answer = body(trainingNextMorningRequestSchema, request.body, INVALID_NEXT_MORNING);
    return guarded(() => training.answerNextMorning(answer));
  });

  done();
};
