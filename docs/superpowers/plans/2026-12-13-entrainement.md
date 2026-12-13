# Étape Entraînement : plan

Design : [2026-12-13-entrainement-design.md](../specs/2026-12-13-entrainement-design.md). Maquette validée le 2026-12-13 : [maquette](../specs/maquettes/2026-12-13-entrainement.html).

Le propriétaire a donné son feu vert le 2026-12-13 (« go lance tout »). Les issues sont dans le jalon « Plus tard — Muscu et préparation physique ».

## Méthode

- **Code.** Il est écrit par des agents Claude, un worktree par issue (`~/Documents/Perso/.murphy-work/wt/wt-<n>`), en partant de `dev` et en visant `dev`.
- **TDD strict.** Test rouge d'abord. Pendant le travail, seulement les tests liés au changement. La suite complète passe par `full-suite` avec `check-lite`, en fin d'issue.
- **Relecture.** Chaque PR est relue par deux agents indépendants : l'un cherche les bugs et les failles de sécurité, l'autre vérifie la conformité à l'issue, les tests et la propreté. Les corrections suivent, puis une relecture de contrôle.
- **Fusion.** Elle a lieu quand le CI est vert, avec trois e2e verts pour une PR qui touche l'interface, et quand les relectures n'ont plus de remarque.
- **Écart avec le design.** S'il y en a un, il est signalé dans la PR et dans l'issue.

## Lot 1 — Fondations, catalogue, page

| # | Issue | Dépend de |
|---|---|---|
| E1 | `shared` : schémas zod de l'entraînement (profil, douleurs, programme, semaine, séance, exercices, journaux, ressenti, cartes des outils) | — |
| E2 | `serveur` : tables, migrations et routes (profil, douleurs, programme, semaine, séance, séries, sortie, ressenti, déplacer, reporter, sauter, historique, progrès, réponse du lendemain matin) | E1 |
| E3 | `serveur` : catalogue d'exercices Everkinetic (script d'import épinglé, table `exercises`, images servies, recherche, `exercises.fr.json` sous CC BY-SA 4.0 avec mention de la source) | E1 |
| E4 | `serveur` : outils de Murphy (`training_read`, `exercise_search`, `training_program_propose`, `training_week_propose`, `training_session_change`, `training_log`, `training_pain_update`) et consignes en français (prudence avec les douleurs, signes d'alerte, recherches citées) | E2, E3 |
| E5 | `mobile` : entrée du menu des outils et page Entraînement (onglets Semaine, Historique, Profil ; état vide « Construire mon programme avec Murphy ») | E2 |
| E6 | `mobile` : fiche d'exercice (dessins inversés, étapes, muscles, conseil lié à une douleur) et écran « Crédits » des Réglages | E3, E5 |
| E7 | `mobile` : cartes de l'entraînement dans la discussion (programme, semaine, séance, séance enregistrée, douleur) | E4 |

## Lot 2 — Séances et ressenti

| # | Issue | Dépend de |
|---|---|---|
| E8 | `mobile` : écran de séance de salle ou de maison (séries à cocher, charge et répétitions modifiables, temps de repos, menu ⋮ : déplacer, reporter, sauter, remplacer) | E5, E6 |
| E9 | `mobile` : sortie de course prévue (blocs) et écran « Ma sortie » | E5 |
| E10 | `serveur` : tours lancés par l'appli (discussion « Entraînement · semaine N », consigne du serveur sans bulle du propriétaire), testés de bout en bout avec le faux modèle | E4 |
| E11 | `mobile` : écran de ressenti, puis ouverture de l'après-séance (E10) | E8, E9, E10 |
| E12 | `mobile` : notification du lendemain matin sur les douleurs, avec les boutons « Mieux », « Pareil », « Moins bien » et la file hors ligne de #311 | E11 |

## Lot 3 — Bilan et agenda

| # | Issue | Dépend de |
|---|---|---|
| E13 | `mobile` : notification répétée du bilan (jour et heure du profil), qui ouvre le bilan (E10) | E10 |
| E14 | `serveur` et `mobile` : séances envoyées dans l'agenda à la validation d'une semaine, et événement qui suit un déplacement | E4, #313, #314 |
| E15 | `mobile` : parcours Maestro de l'entraînement (construire le programme, faire une séance, déplacer, fiche) | E8, E11 |

## Ordre de lancement

1. E1 seul : tout en dépend.
2. E2 et E3 en parallèle.
3. E4 et E5 en parallèle.
4. E6, E7, puis le lot 2, puis le lot 3. E14 attend que #313 et #314 soient faites.

## Points ouverts, tranchés pendant la réalisation

- **Seuils de douleur.** Ils sont vérifiés dans les publications d'origine (Thomeé, Silbernagel) avant d'entrer dans les consignes, avec les sources en commentaire.
- **Temps de repos.** Sonnerie ou simple affichage : on décide à l'essai sur le téléphone.
