import type { Message } from '@murphy/shared';
import type { Db } from '../db/client.js';
import { TRAINING_PAIN_TOOL_NAME } from './trainingPain.js';
import { TRAINING_PHASES_TOOL_NAME } from './trainingPhases.js';
import { TRAINING_PROGRAM_TOOL_NAME, TRAINING_WEEK_TOOL_NAME } from './trainingPlan.js';
import { EXERCISE_SEARCH_TOOL_NAME, TRAINING_READ_TOOL_NAME } from './trainingRead.js';
import { TRAINING_LOG_TOOL_NAME, TRAINING_SESSION_CHANGE_TOOL_NAME } from './trainingSession.js';

/**
 * The tools of the training held back outside its conversations (#524): all but `training_read`,
 * which stays offered everywhere. They weigh about 24 000 characters of schemas: a request that
 * has nothing to do with the training (« ajoute du lait ») goes without them, and they come in the
 * reply once the model has read the training.
 */
export const TRAINING_HELD_TOOL_NAMES: readonly string[] = [
  EXERCISE_SEARCH_TOOL_NAME,
  TRAINING_PROGRAM_TOOL_NAME,
  TRAINING_WEEK_TOOL_NAME,
  TRAINING_PHASES_TOOL_NAME,
  TRAINING_SESSION_CHANGE_TOOL_NAME,
  TRAINING_LOG_TOOL_NAME,
  TRAINING_PAIN_TOOL_NAME,
];

function isTrainingTool(name: string | undefined): boolean {
  return name === TRAINING_READ_TOOL_NAME || TRAINING_HELD_TOOL_NAMES.includes(name ?? '');
}

/**
 * Whether the conversation is one of the training, where all its tools are offered from the start:
 * that of a week or of a session (#333, #449), or one where a reply already read the training or
 * proposed one of its cards (the next message, « vas-y », needs the writes at once).
 */
export function trainingConversation(
  db: Pick<Db, 'training'>,
  conversationId: string,
  history: readonly Message[],
): boolean {
  return (
    db.training.conversationWeek(conversationId) !== undefined ||
    db.training.conversationSession(conversationId) !== undefined ||
    history.some(
      ({ activity, actions }) =>
        (activity ?? []).some(({ tool }) => isTrainingTool(tool)) ||
        (actions ?? []).some(({ tool }) => isTrainingTool(tool)),
    )
  );
}
