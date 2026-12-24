# Progrès de l'entraînement : design (#529)

Maquette validée par le propriétaire le 2026-12-24 : `maquettes/2026-12-24-progres.html`.

## Le besoin

L'onglet Historique ne montre la progression que d'un seul exercice : le dernier fait avec une charge (`progressExerciseOf`, `GET /training/progress/:id`). Le propriétaire veut voir la progression de plusieurs exercices et pouvoir choisir lesquels regarder.

## Les choix du propriétaire

- **Affichage** : une liste de tous les exercices faits. Chaque ligne a une mini-courbe, la dernière valeur et une flèche de tendance. Toucher une ligne ouvre la grande courbe de l'exercice. Il n'y a rien à configurer.
- **Mesure** : elle dépend du genre de l'exercice.
  - Avec charge : la charge max de la séance.
  - Au poids du corps : les répétitions max en une série.
  - Chronométré : la durée max d'une série.
- **Course** : une ligne « Course » qui regroupe toutes les sorties. Sa page a deux courbes au choix, l'allure et la distance.
- **Emplacement** : l'onglet Historique garde un aperçu des 3 exercices faits le plus récemment, avec un lien « Voir tous les progrès (N) ». Ce lien ouvre un écran dédié.

## Règles

| Genre | Reconnu à | Mesure | Mieux si |
|---|---|---|---|
| Avec charge | au moins une série notée avec une charge de plus de 0 kg | la charge max de la séance (kg) | plus haut |
| Poids du corps | des séries avec répétitions, sans charge ou à 0 kg | les répétitions max en une série | plus haut |
| Chronométré | des séries avec une durée | la durée max d'une série (s) | plus haut |
| Course | les sorties notées (`training_run_logs`) | l'allure moyenne (s/km) ; la distance (m) | allure plus basse ; distance plus haute |

- **Un exercice** :
  - pour un exercice du catalogue, c'est son `exercise_id` ;
  - pour un exercice libre, c'est son nom, normalisé comme ailleurs dans le code.

  Le même exercice, d'une séance à l'autre, forme une seule courbe.
- **Le genre** est calculé sur l'ensemble des séries notées de l'exercice : s'il y a de la charge, c'est un exercice avec charge ; sinon, s'il y a une durée, il est chronométré ; sinon, il est au poids du corps.
- **Les points** : un point par séance faite qui a au moins une série notée de cet exercice, à la date de la séance, du plus ancien au plus récent.
- **La tendance** compare le dernier point au précédent. La flèche est verte si c'est mieux, rouge si c'est moins bien, grise si c'est égal. Avec un seul point, l'écran affiche « 1re fois ».
- **L'ordre de la liste** : l'exercice fait le plus récemment d'abord ; à égalité, celui qui compte le plus de séances. La course est rangée parmi les exercices, à la date de sa dernière sortie.
- **La course** : une sortie sans distance (ou sans durée) apparaît dans la liste des sorties, mais n'a aucun point sur les courbes. L'allure est la durée divisée par la distance.

## Serveur

- `GET /training/progress` rend toutes les courbes en une seule lecture, pour les séances faites uniquement :
  ```
  {
    exercises: [{
      key, exerciseId | null, name,
      kind: 'load' | 'reps' | 'duration',
      points: [{ sessionId, day, value, sets: [{ reps, loadKg, durationSeconds }] }]
    }],
    runs: [{ sessionId, day, type, title, distanceMeters | null, durationSeconds, elevationGainMeters | null }]
  }
  ```
  `sets` contient les séries telles qu'elles ont été notées : l'écran d'un exercice résume ainsi « 3 × 10 à 40 kg » sans relecture.
- Le schéma zod se trouve dans `packages/shared/src/training.ts`, à côté de `trainingExerciseProgressResponseSchema`. La lecture de chaque élément suit `readEach`, comme ailleurs.
- `GET /training/progress/:id` reste disponible.

## Appli

- **Onglet Historique** (`TrainingHistory.tsx`) :
  - la section « Progrès » montre les 3 premières lignes de la liste, puis « Voir tous les progrès (N) » ;
  - quand il n'y a encore aucun point : « Tes progrès apparaîtront ici dès ta première série notée. ».
- **Écran Progrès** : toutes les lignes. Toucher une ligne ouvre l'écran de l'exercice ou celui de la course.
- **Écran d'un exercice** :
  - la grande courbe (`LineChart`) ;
  - le record (valeur et date) ;
  - un second chiffre :
    - « depuis la 1re séance » pour un exercice avec charge ;
    - « total de la dernière séance » pour un exercice au poids du corps ;
    - « durée totale de la dernière séance » pour un exercice chronométré ;
  - la liste des séances, la plus récente d'abord, chacune ouvrant sa séance ;
  - le lien « Fiche de l'exercice » pour un exercice du catalogue.
- **Écran de la course** :
  - la bascule Allure / Distance ;
  - deux chiffres : la meilleure allure et la plus longue sortie ;
  - la liste des sorties, chacune ouvrant sa séance.
- **Échecs de lecture** : même comportement que `useFocusLoad` (#520). Sans données, un message avec « Réessayer » ; avec des données déjà affichées, le bandeau « Pas pu actualiser ».
- Les textes visibles sont en français, les identifiants en anglais.

## Hors de cette étape

- choisir la période affichée ;
- comparer deux exercices sur la même courbe ;
- la force estimée (1RM) ;
- demander ses progrès à Murphy dans une discussion.

## Découpage

1. **Serveur** : la route `GET /training/progress`, son schéma partagé et ses tests.
2. **Appli** : l'aperçu dans l'Historique et l'écran Progrès (liste, mini-courbes, tendance).
3. **Appli** : l'écran d'un exercice et l'écran de la course.
