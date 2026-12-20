import {
  trainingActiveProgramResponseSchema,
  trainingExerciseProgressResponseSchema,
  trainingHistoryResponseSchema,
  trainingPainHistoryResponseSchema,
  trainingPainLogSchema,
  trainingPainSchema,
  trainingPainsResponseSchema,
  trainingProfileResponseSchema,
  trainingSessionDetailSchema,
  trainingSetLogSchema,
  trainingTurnConversationResponseSchema,
  trainingWeekResponseSchema,
  type TrainingActiveProgramResponse,
  type TrainingExerciseProgressResponse,
  type TrainingFeedbackRequest,
  type TrainingHistoryResponse,
  type TrainingNextMorningRequest,
  type TrainingPain,
  type TrainingPainCreateRequest,
  type TrainingPainHistoryResponse,
  type TrainingPainLog,
  type TrainingProfile,
  type TrainingRunLogRequest,
  type TrainingSessionDetail,
  type TrainingSessionRescheduleRequest,
  type TrainingSetLog,
  type TrainingSetLogRequest,
  type TrainingTurnConversationResponse,
  type TrainingTurnRequest,
  type TrainingWeekResponse,
} from '@murphy/shared';

import { createRequester, validate, type ApiClientDeps } from './client';

/**
 * The client of the training's routes (`/training`, #325): the Entraînement page and the count
 * of its entry in the tools menu use it. Same rules as the API client (access code, no redirect,
 * timeout); the server's own French messages (a ceiling reached) are shown as they are.
 */
export interface TrainingClient {
  /** The active program and its current week, in detail; `program` is `null` without any. */
  getProgram(): Promise<TrainingActiveProgramResponse>;
  /** The profile, `null` before the owner gave one. */
  getProfile(): Promise<TrainingProfile | null>;
  /** The pains, the active ones first, then the resolved ones. */
  getPains(): Promise<TrainingPain[]>;
  /** A pain and its readings, the oldest first. */
  getPainHistory(id: string): Promise<TrainingPainHistoryResponse>;
  /** Follows a new pain; refused (409) past the ceiling of pains followed. */
  createPain(pain: Partial<TrainingPainCreateRequest> & { zone: string }): Promise<TrainingPain>;
  /** The sessions done of the active program, by week, the most recent first. */
  getHistory(): Promise<TrainingHistoryResponse>;
  /** The workload of an exercise of the catalog, session by session, the oldest first. */
  getProgress(exerciseId: string): Promise<TrainingExerciseProgressResponse>;
  /** The week `weekNumber` of the active program, its sessions in detail. */
  getWeek(weekNumber: number): Promise<TrainingWeekResponse>;
  /** A session, its exercises and the sets already done of it (#331). */
  getSession(id: string): Promise<TrainingSessionDetail>;
  /**
   * A set done, sent as it is ticked; sent again (same exercise, same number), it replaces the
   * previous one: safe to repeat.
   */
  logSet(sessionId: string, set: TrainingSetLogRequest): Promise<TrainingSetLog>;
  /**
   * The run noted after a run (#332); the session, now done. Sent again, it replaces the
   * previous one: safe to repeat.
   */
  logRun(
    sessionId: string,
    run: Partial<TrainingRunLogRequest> & Pick<TrainingRunLogRequest, 'durationSeconds'>,
  ): Promise<TrainingSessionDetail>;
  /**
   * The feeling at the end of a session and the pains during it (#334); the session, now done.
   * Sent again, it replaces the previous one: safe to repeat.
   */
  giveFeedback(
    sessionId: string,
    feedback: TrainingFeedbackRequest,
  ): Promise<TrainingSessionDetail>;
  /**
   * How a pain noted during a session feels the next morning (#335). Refused (409) when the
   * session is not done or the pain was not noted during it. Sent again, it replaces the
   * previous answer: safe to repeat.
   */
  answerNextMorning(answer: TrainingNextMorningRequest): Promise<TrainingPainLog>;
  /**
   * Moves, postpones or skips a session; the session as it now stands. A postponement is not
   * safe to repeat (each one pushes a week further): it is sent once, never queued.
   */
  reschedule(
    sessionId: string,
    change: TrainingSessionRescheduleRequest,
  ): Promise<TrainingSessionDetail>;
  /**
   * The conversation where a turn of Murphy is launched (#333), created or found again: « Entraînement
   * · semaine N » of the current week for the review, the session's own after it (#449).
   */
  turnConversation(request: TrainingTurnRequest): Promise<TrainingTurnConversationResponse>;
}

export function createTrainingClient(deps: ApiClientDeps): TrainingClient {
  const request = createRequester(deps);

  /** A write of a session: `POST /training/sessions/:id/<what>`, its answer checked. */
  async function post<T>(
    sessionId: string,
    what: string,
    body: unknown,
    schema: Parameters<typeof validate<T>>[0],
  ): Promise<T> {
    const data = await request({
      method: 'POST',
      path: `/training/sessions/${encodeURIComponent(sessionId)}/${what}`,
      body,
      status: 200,
      conversationRoute: false,
    });
    return validate(schema, data);
  }

  /** A read of the training: `GET path`, its answer checked by `schema`. */
  async function read<T>(path: string, schema: Parameters<typeof validate<T>>[0]): Promise<T> {
    const data = await request({ method: 'GET', path, status: 200, conversationRoute: false });
    return validate(schema, data);
  }

  return {
    getProgram: () => read('/training/program', trainingActiveProgramResponseSchema),
    async getProfile() {
      return (await read('/training/profile', trainingProfileResponseSchema)).profile;
    },
    async getPains() {
      return (await read('/training/pains', trainingPainsResponseSchema)).pains;
    },
    getPainHistory: (id) =>
      read(`/training/pains/${encodeURIComponent(id)}/history`, trainingPainHistoryResponseSchema),
    async createPain(pain) {
      const data = await request({
        method: 'POST',
        path: '/training/pains',
        body: pain,
        status: 201,
        conversationRoute: false,
      });
      return validate(trainingPainSchema, data);
    },
    getHistory: () => read('/training/history', trainingHistoryResponseSchema),
    getProgress: (exerciseId) =>
      read(
        `/training/progress/${encodeURIComponent(exerciseId)}`,
        trainingExerciseProgressResponseSchema,
      ),
    getWeek: (weekNumber) =>
      read(`/training/weeks/${String(weekNumber)}`, trainingWeekResponseSchema),
    getSession: (id) =>
      read(`/training/sessions/${encodeURIComponent(id)}`, trainingSessionDetailSchema),
    logSet: (sessionId, set) => post(sessionId, 'sets', set, trainingSetLogSchema),
    logRun: (sessionId, run) => post(sessionId, 'run', run, trainingSessionDetailSchema),
    giveFeedback: (sessionId, feedback) =>
      post(sessionId, 'feedback', feedback, trainingSessionDetailSchema),
    async answerNextMorning(answer) {
      const data = await request({
        method: 'POST',
        path: '/training/next-morning',
        body: answer,
        status: 200,
        conversationRoute: false,
      });
      return validate(trainingPainLogSchema, data);
    },
    reschedule: (sessionId, change) =>
      post(sessionId, 'reschedule', change, trainingSessionDetailSchema),
    async turnConversation(turn) {
      const data = await request({
        method: 'POST',
        path: '/training/conversation',
        body: turn,
        status: 200,
        conversationRoute: false,
      });
      return validate(trainingTurnConversationResponseSchema, data);
    },
  };
}
