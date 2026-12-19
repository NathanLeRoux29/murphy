import type { Action, TrainingPlannedSession } from '@murphy/shared';

import { createDb, type Db } from '../src/db/client.js';
import { toSdkTools, type ToolDefinition, type ToolResult } from '../src/tools/registry.js';
import { migrationsFolder } from './helpers.js';
import { toolContext } from './toolContext.js';

/*
 * The bench of the training tools' tests: a base on a clock of its own (Wednesday 16 December
 * 2026 at noon, the same day in every time zone of the tests), a catalog of three entries, the
 * sessions a plan holds, and the two moments of a write tool: the model's call, which proposes an
 * action, and the owner's confirmation, which carries it out.
 */

export const SQUAT_ID = '00000000-0000-4000-8000-00000000cafe';
export const LUNGE_ID = '00000000-0000-4000-8000-00000000beef';
/** An entry of the catalog without its drawings (#394). */
export const ROW_ID = '00000000-0000-4000-8000-00000000f00d';
export const UNKNOWN_ID = '00000000-0000-4000-8000-0000000000ff';

/** The SDK's execute options (tool call id, messages…), unused by the definitions themselves. */
const NO_OPTIONS = {} as never;

/** An entry of the catalog, as the import saves it: its drawings, unless `drawn` is false. */
function entry(id: string, slug: string, name: string, english: string, drawn = true) {
  return {
    exercise: {
      id,
      slug,
      name,
      translated: true,
      primaryMuscles: ['quadriceps'],
      secondaryMuscles: [],
      equipment: ['haltères'],
      level: 'beginner' as const,
      source: 'everkinetic' as const,
      steps: [],
      mistakes: [],
      images: drawn
        ? { start: `exercises/${slug}-start.svg`, end: `exercises/${slug}-end.svg` }
        : null,
      license: 'CC BY-SA 4.0',
    },
    english: { name: english, primaryMuscles: [], secondaryMuscles: [], equipment: [] },
  };
}

/** The catalog of the tests: the squat and the lunge, drawn; the row, without drawings. */
export function seedCatalog(db: Db): void {
  db.exercises.save([
    entry(SQUAT_ID, 'dumbbell-squat', 'Squat avec haltères', 'Dumbbell squat'),
    entry(LUNGE_ID, 'dumbbell-lunge', 'Fente avant', 'Dumbbell lunge'),
    entry(ROW_ID, 'bent-over-row', 'Rowing buste penché', 'Bent over row', false),
  ]);
}

/** A gym session on Thursday 17 December 2026, the squat in it. */
export function gym(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'gym',
    title: 'Salle · bas du corps',
    day: '2026-12-17',
    time: '18:30',
    plannedMinutes: 60,
    why: 'Le renfo du genou.',
    exercises: [
      {
        exerciseId: SQUAT_ID,
        name: 'Squat avec haltères',
        sets: 3,
        reps: 10,
        durationSeconds: null,
        loadKg: 16,
        restSeconds: 90,
        painTip: null,
      },
      {
        exerciseId: null,
        name: 'Gainage',
        sets: 3,
        reps: null,
        durationSeconds: 45,
        loadKg: null,
        restSeconds: 60,
        painTip: 'Garde le bassin neutre.',
      },
    ],
    runBlocks: [],
    ...overrides,
  };
}

/** A run on Saturday 19 December 2026. */
export function run(overrides: Partial<TrainingPlannedSession> = {}): TrainingPlannedSession {
  return {
    type: 'run',
    title: 'Footing',
    day: '2026-12-19',
    time: null,
    plannedMinutes: 45,
    why: null,
    exercises: [],
    runBlocks: [
      {
        label: 'Footing',
        durationSeconds: 2_700,
        distanceMeters: null,
        repetitions: null,
        paceMinSecondsPerKm: 390,
        paceMaxSecondsPerKm: 420,
        expectedFeeling: 'Tu peux parler',
      },
    ],
    ...overrides,
  };
}

/** The profile « Créer le programme » writes. */
export const PROFILE = {
  goal: 'Remise en forme, puis un trail',
  goalDay: null,
  level: 'beginner' as const,
  equipment: ['salle'],
  availability: {
    sessionsPerWeek: 3,
    maxWeekdayMinutes: 60,
    maxWeekendMinutes: 120,
    excludedWeekdays: [],
  },
  reviewWeekday: 0,
  reviewTime: '19:00',
};

export interface TrainingBench {
  db: Db;
  /**
   * The model calls the tool in a fresh reply — of the bench's conversation, or of `elsewhere`
   * (a conversation of the base) —: what it reads, and the action proposed.
   */
  call(
    input: unknown,
    elsewhere?: string,
  ): Promise<{ result: unknown; action: Action | undefined }>;
  /** The owner confirms the action: the tool runs on its saved arguments, under its id. */
  confirm(action: Action | undefined): Promise<ToolResult>;
  /**
   * « Revoir »: the server arguments collected again, as the review of an action failed as
   * changed does; the action keeps its id.
   */
  review(action: Action | undefined): Promise<Action>;
  /** An active program of four weeks from Monday 14 December, the gym and the run in its first. */
  seedProgram(sessions?: TrainingPlannedSession[]): {
    programId: string;
    gymId: string;
    runId: string;
  };
  /** The clock of the base set to `instant` (ISO), as days pass between a card and its answer. */
  travel(instant: string): void;
  close(): void;
}

/** A bench for one tool: its base, its catalog, its conversation. */
export function trainingBench(tool: ToolDefinition): TrainingBench {
  let clock = Date.parse('2026-12-16T12:00:00.000Z');
  const db = createDb(':memory:', { migrationsFolder, now: () => (clock += 1_000) });
  seedCatalog(db);
  const conversationId = db.conversations.create().id;
  return {
    db,
    async call(input, elsewhere) {
      const inConversation = elsewhere ?? conversationId;
      const messageId = db.messages.append({
        conversationId: inConversation,
        role: 'assistant',
        content: '',
        status: 'interrupted',
      }).id;
      const sdk = toSdkTools(
        [tool],
        toolContext({
          db,
          conversationId: inConversation,
          actions: {
            messageId,
            proposed: () => undefined,
            client: {},
            previousTools: [],
            toolsUsed: () => [],
          },
        }),
      );
      const result: unknown = await sdk[tool.name]?.execute?.(input, NO_OPTIONS);
      return { result, action: db.actions.byMessage(inConversation).get(messageId)?.[0] };
    },
    confirm(action) {
      if (action === undefined) throw new Error('No action proposed.');
      return tool.execute(
        tool.parameters.parse(action.args),
        toolContext({ db, conversationId, actionId: action.id }),
      );
    },
    async review(action) {
      if (action === undefined) throw new Error('No action proposed.');
      if (tool.serverArgs === undefined) return action;
      const { key } = tool.serverArgs;
      const modelArgs = Object.fromEntries(
        Object.entries(action.args).filter(([name]) => name !== key),
      );
      const collected = await tool.serverArgs.collect(
        toolContext({ db, conversationId }),
        modelArgs,
      );
      return { ...action, args: { ...modelArgs, [key]: collected } as Action['args'] };
    },
    seedProgram(sessions = [gym(), run()]) {
      const program = db.training.createProgram({
        title: 'Remise en forme',
        goal: 'Courir un trail',
        startDay: '2026-12-14',
        weeks: 4,
        phases: [{ name: 'Reprise', startWeek: 1, endWeek: 4 }],
        sessions,
      });
      const week = db.training.week(program.id, 1);
      return { programId: program.id, gymId: week[0]?.id ?? '', runId: week[1]?.id ?? '' };
    },
    travel(instant) {
      clock = Date.parse(instant);
    },
    close() {
      db.close();
    },
  };
}
