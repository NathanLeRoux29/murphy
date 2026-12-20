import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';

import { expoBackgroundTaskMemory, resetExpoBackgroundTask } from './expoBackgroundTaskStandIn';
import { resetExpoTaskManager } from './expoTaskManagerStandIn';

/**
 * La doublure de `expo-background-task` refuse ce que le vrai module refuse : une tâche jamais
 * définie ne s'enregistre pas, et une tâche déjà enregistrée ne l'est pas deux fois.
 */

beforeEach(() => {
  resetExpoTaskManager();
  resetExpoBackgroundTask();
});

describe('la doublure de expo-background-task', () => {
  it('refuse une tâche que TaskManager ne connaît pas, comme le vrai module', async () => {
    await expect(BackgroundTask.registerTaskAsync('inconnue')).rejects.toThrow(
      "Task 'inconnue' is not defined",
    );
    expect(expoBackgroundTaskMemory.registered.size).toBe(0);
  });

  it('n’enregistre pas deux fois la même tâche : les options d’origine restent', async () => {
    TaskManager.defineTask('releve', () => Promise.resolve());

    await BackgroundTask.registerTaskAsync('releve', { minimumInterval: 15 });
    await BackgroundTask.registerTaskAsync('releve', { minimumInterval: 60 });

    expect(expoBackgroundTaskMemory.registered.get('releve')).toEqual({ minimumInterval: 15 });
    expect(expoBackgroundTaskMemory.calls).toEqual(['register:releve']);
  });

  it('ne retire rien quand la tâche n’est pas enregistrée', async () => {
    await BackgroundTask.unregisterTaskAsync('releve');
    expect(expoBackgroundTaskMemory.calls).toEqual([]);
  });
});
