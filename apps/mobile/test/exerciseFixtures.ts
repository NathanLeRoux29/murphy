import type { TrainingExercise } from '@murphy/shared';

export const EXERCISE_ID = '6a1f3c2e-4b5d-4e6f-8a9b-0c1d2e3f4a5b';

/** An entry of Everkinetic, translated, with its two drawings. */
export function squat(overrides: Partial<TrainingExercise> = {}): TrainingExercise {
  return {
    id: EXERCISE_ID,
    slug: 'squats-using-dumbbells',
    name: 'Squat avec haltères',
    translated: true,
    primaryMuscles: ['quadriceps', 'fessiers'],
    equipment: ['haltères'],
    level: 'beginner',
    source: 'everkinetic',
    steps: [
      'Pieds un peu plus larges que les hanches, un haltère dans chaque main.',
      'Descends en poussant les hanches en arrière, le dos droit.',
      'Remonte en poussant dans le sol.',
    ],
    mistakes: ['Les genoux qui rentrent vers l’intérieur.', 'Les talons qui décollent.'],
    secondaryMuscles: ['ischio-jambiers'],
    images: {
      start: 'exercises/squats-using-dumbbells-start.svg',
      end: 'exercises/squats-using-dumbbells-end.svg',
    },
    license: 'CC BY-SA 4.0',
    ...overrides,
  };
}

/** A stretch of free-exercise-db, translated, with its two photos. */
export function catStretch(overrides: Partial<TrainingExercise> = {}): TrainingExercise {
  return squat({
    slug: 'fedb-cat-stretch',
    name: 'Étirement du chat',
    primaryMuscles: ['bas du dos (lombaires)'],
    secondaryMuscles: ['milieu du dos'],
    equipment: ['poids du corps'],
    source: 'free-exercise-db',
    steps: ['Mets-toi à quatre pattes au sol.', 'Arrondis le dos.', 'Tiens 15 secondes.'],
    mistakes: [],
    images: {
      start: 'exercises/fedb-cat-stretch-start.jpg',
      end: 'exercises/fedb-cat-stretch-end.jpg',
    },
    license: 'Unlicense',
    ...overrides,
  });
}

/** A drawing as the catalog serves it: the white sheet, the figure in grey. */
export function drawing(height: number): string {
  return (
    '<svg width="194pt" height="400" viewBox="0 0 194 300" xmlns="http://www.w3.org/2000/svg">' +
    '<g fill="#FFF"><path d="M0 0h194v300H0V0"/></g>' +
    `<g fill="#333"><path d="M60 40h30v${String(height)}H60z"/></g>` +
    '</svg>'
  );
}

export function svgResponse(text: string, etag?: string): Response {
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      ...(etag !== undefined && { etag }),
    },
  });
}
