import { useLocalSearchParams } from 'expo-router';

import { ExerciseProgress } from '../../components/TrainingProgressDetail';

/**
 * The progress of an exercise (`/progress/:key`, #547), opened from its line: `key` is the
 * server's, `exercise:<id>` for an exercise of the catalog, `name:<name>` for a free one.
 */
export default function ExerciseProgressScreen() {
  const { key } = useLocalSearchParams<{ key: string }>();
  return <ExerciseProgress progressKey={typeof key === 'string' ? key : ''} />;
}
