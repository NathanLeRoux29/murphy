# Contribuer à Murphy

## Cycle d'une issue

1. Prendre une issue du jalon en cours et la faire passer en « En cours » (le propriétaire déplace la carte sur le tableau).
2. Créer une branche : `git switch -c <type>/<numéro>-<résumé>` (ex. `feat/12-route-health`).
3. **TDD obligatoire** : écrire le test, le voir échouer, écrire le code minimal, le voir passer, nettoyer.
4. `pnpm check` doit passer en local.
5. Ouvrir une PR qui référence l'issue (`Closes #12`) et remplir le modèle de PR.
6. **Revue par plusieurs agents indépendants** : bugs, sécurité, propreté. Corriger, relancer une revue jusqu'à ce qu'il ne reste rien.
7. Fusionner (squash) quand le CI est vert et que les revues n'ont plus de remarque ; le titre de la PR suit le format de commit. L'issue se ferme automatiquement.

## Commits

Format : `type(portée): résumé en français`. Types : `feat`, `fix`, `test`, `refactor`, `chore`, `docs`, `ci`, `perf`.

Les messages de commit et les descriptions de PR ne contiennent aucune signature automatique d'outil (pas de ligne `Co-Authored-By` ajoutée par un outil, pas de mention « Generated with… »).

## Secrets

Le dépôt est **public**. Aucune URL de modèle, clé, code d'accès, nom de personne, e-mail ni chemin absolu dans un fichier suivi par Git. La configuration passe par `.env` (ignoré par Git). Le hook pre-commit (secretlint) et le CI (Gitleaks) bloquent les fuites.

## Dépendances

`strictDepBuilds` est activé : une dépendance qui exécute des scripts d'installation doit être autorisée explicitement (`pnpm approve-builds <paquet>`). Une PR Dependabot qui échoue pour cette raison est normale.
