import { trainingNoteSchema } from '@murphy/shared';
import { useLocalSearchParams } from 'expo-router';

import { ExerciseSheet } from '../../components/ExerciseSheet';
import { uuidParam } from '../../navigation/params';

/**
 * The tip tied to a pain, as the session's screen passes it (#331): one line of a note, as the
 * server keeps it (cleaned, 300 characters at most); anything else (absent, repeated, empty, too
 * long) is left out.
 */
function painTipParam(value: string | string[] | undefined): string | null {
  if (typeof value !== 'string') return null;
  const tip = trainingNoteSchema.safeParse(value);
  return tip.success ? tip.data : null;
}

/**
 * The sheet of an exercise of the catalog (`/exercises/:id`, issue #329). The session's screen
 * (#331) opens it with the tip it holds for the exercise (`?painTip=…`).
 */
export default function ExerciseScreen() {
  const params = useLocalSearchParams<{ id: string; painTip?: string }>();
  return <ExerciseSheet exerciseId={uuidParam(params.id)} painTip={painTipParam(params.painTip)} />;
}
