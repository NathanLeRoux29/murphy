import {
  trainingActiveProgramResponseSchema,
  trainingExerciseProgressResponseSchema,
  trainingHistoryResponseSchema,
  trainingPainHistoryResponseSchema,
  trainingPainSchema,
  trainingPainsResponseSchema,
  trainingProfileResponseSchema,
  type TrainingActiveProgramResponse,
  type TrainingExerciseProgressResponse,
  type TrainingHistoryResponse,
  type TrainingPain,
  type TrainingPainCreateRequest,
  type TrainingPainHistoryResponse,
  type TrainingProfile,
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
}

export function createTrainingClient(deps: ApiClientDeps): TrainingClient {
  const request = createRequester(deps);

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
  };
}
