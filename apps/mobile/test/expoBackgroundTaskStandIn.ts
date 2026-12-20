/**
 * The stand-in of `expo-background-task`, mapped onto the module by jest.config.js
 * (`moduleNameMapper`): the real one speaks to WorkManager, which does not exist under Jest. The
 * tasks the app registers, with their options, are kept in memory. Like the real module, it
 * refuses a task never defined with TaskManager, registers a task only once (the first options
 * stay), and removes only a task registered.
 */

import { expoTaskManagerMemory } from './expoTaskManagerStandIn';

export const BackgroundTaskResult = { Success: 1, Failed: 2 } as const;
export const BackgroundTaskStatus = { Restricted: 1, Available: 2 } as const;

/** What the app registered since the last reset: the task's name, and its options. */
const memory = {
  registered: new Map<string, { minimumInterval?: number } | undefined>(),
  /** Every call, in order: `register:<name>` or `unregister:<name>`. */
  calls: [] as string[],
};

/** Empties the stand-in between tests. */
export function resetExpoBackgroundTask(): void {
  memory.registered.clear();
  memory.calls.length = 0;
}

export function registerTaskAsync(
  taskName: string,
  options?: { minimumInterval?: number },
): Promise<void> {
  if (!expoTaskManagerMemory.tasks.has(taskName)) {
    return Promise.reject(
      new Error(
        `Task '${taskName}' is not defined. You must define a task using TaskManager.defineTask before registering.`,
      ),
    );
  }
  if (memory.registered.has(taskName)) return Promise.resolve();
  memory.calls.push(`register:${taskName}`);
  memory.registered.set(taskName, options);
  return Promise.resolve();
}

export function unregisterTaskAsync(taskName: string): Promise<void> {
  if (!memory.registered.has(taskName)) return Promise.resolve();
  memory.calls.push(`unregister:${taskName}`);
  memory.registered.delete(taskName);
  return Promise.resolve();
}

export function getStatusAsync(): Promise<number> {
  return Promise.resolve(BackgroundTaskStatus.Available);
}

/** The memory of the stand-in, for the tests that read what the app registered. */
export const expoBackgroundTaskMemory = memory;
