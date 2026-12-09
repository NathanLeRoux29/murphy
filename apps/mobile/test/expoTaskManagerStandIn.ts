/**
 * The stand-in of `expo-task-manager`, mapped onto the module by jest.config.js
 * (`moduleNameMapper`): the real one speaks to native modules that do not exist under Jest. The
 * tasks defined by the app are kept in memory; the tests can invoke them like Android would.
 */

export interface TaskManagerTaskBody<T = unknown> {
  data?: T;
  error?: unknown;
  executionInfo: { eventName?: string; options?: Record<string, unknown> };
}

/** What the app defined since the last reset: the task's name, and its executor. */
const memory = { tasks: new Map<string, (body: TaskManagerTaskBody) => Promise<unknown>>() };

/** Empties the stand-in between tests. */
export function resetExpoTaskManager(): void {
  memory.tasks.clear();
}

export const TaskManager = {
  defineTask<T>(
    taskName: string,
    taskExecutor: (body: TaskManagerTaskBody<T>) => Promise<unknown>,
  ): void {
    memory.tasks.set(taskName, taskExecutor as (body: TaskManagerTaskBody) => Promise<unknown>);
  },
  isTaskDefined: (taskName: string): boolean => memory.tasks.has(taskName),
};

/** The real module exports `defineTask` at the first level: `import * as TaskManager` reads it there. */
export const defineTask: typeof TaskManager.defineTask = (name, executor) => {
  TaskManager.defineTask(name, executor);
};
export const isTaskDefined: typeof TaskManager.isTaskDefined = (name) => {
  return TaskManager.isTaskDefined(name);
};

/** The memory of the stand-in, for the tests that read or invoke what the app defined. */
export const expoTaskManagerMemory = memory;
