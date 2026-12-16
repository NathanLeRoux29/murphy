import { useLocalSearchParams } from 'expo-router';

import { TrainingFeeling } from '../../components/TrainingFeeling';
import { uuidParam } from '../../navigation/params';

/**
 * The feeling at the end of a session (`/feeling/:id`, issue #334), opened by « Terminer la
 * séance », by a run just noted, or by « Mon ressenti » on a session done without it.
 */
export default function FeelingScreen() {
  const params = useLocalSearchParams<{ id: string }>();
  return <TrainingFeeling sessionId={uuidParam(params.id)} />;
}
