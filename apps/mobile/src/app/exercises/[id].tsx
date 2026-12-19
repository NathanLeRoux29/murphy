import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';

import { trainingApi } from '../../api';
import { ExerciseSheet } from '../../components/ExerciseSheet';
import { uuidParam } from '../../navigation/params';

/**
 * The tip Murphy tied to a pain for this exercise, as the session that opened the sheet holds it:
 * read from the server, never from the address — a `murphy://` link may come from anywhere, and
 * the yellow frame must only say what Murphy wrote (review of #348). `null` until it is read,
 * without a session, or when the session cannot be read or holds no tip for the exercise.
 */
function useSessionTip(exerciseId: string | undefined, sessionId: string | undefined) {
  // The tip, with the exercise and the session it was read for: another address shows none of it.
  const [read, setRead] = useState<{ key: string; tip: string | null } | null>(null);
  const key = `${exerciseId ?? ''}#${sessionId ?? ''}`;
  useEffect(() => {
    if (exerciseId === undefined || sessionId === undefined) return undefined;
    let current = true;
    trainingApi.getSession(sessionId).then(
      (session) => {
        const planned = session.exercises.find((exercise) => exercise.exerciseId === exerciseId);
        if (current) setRead({ key: `${exerciseId}#${sessionId}`, tip: planned?.painTip ?? null });
      },
      () => {
        // Without the session, the sheet shows the exercise alone: the tip is a bonus.
      },
    );
    return () => {
      current = false;
    };
  }, [exerciseId, sessionId]);
  return read?.key === key ? read.tip : null;
}

/**
 * The sheet of an exercise of the catalog (`/exercises/:id`, issue #329). The session's screen
 * (#331) opens it with the session's id (`?session=…`): the tip tied to a pain comes from there,
 * and the band of the session's timer stays at the bottom (#406).
 */
export default function ExerciseScreen() {
  const params = useLocalSearchParams<{ id: string; session?: string }>();
  const exerciseId = uuidParam(params.id);
  const sessionId = uuidParam(params.session);
  const painTip = useSessionTip(exerciseId, sessionId);
  return <ExerciseSheet exerciseId={exerciseId} painTip={painTip} sessionId={sessionId} />;
}
