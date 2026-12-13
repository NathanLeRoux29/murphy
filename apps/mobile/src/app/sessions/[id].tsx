import { useLocalSearchParams } from 'expo-router';

import { TrainingSession } from '../../components/TrainingSession';
import { uuidParam } from '../../navigation/params';

/**
 * The screen of a session of the training (`/sessions/:id`, issue #331), opened from the
 * Entraînement page: « Commencer la séance du jour », or a touch on a session of the week.
 */
export default function SessionScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  return <TrainingSession sessionId={uuidParam(params.id)} />;
}
