# Contribuer à Murphy

## Branches

- **`dev`** : branche par défaut. Toutes les PR partent de `dev` et y reviennent, en fusion **squash**.
- **`main`** : version stable, celle qui est installée sur le téléphone. Elle ne reçoit que des PR `dev → main`, en fusion **merge commit** (pour ne pas réécrire l'historique de `dev`), ouvertes quand le propriétaire a testé et validé `dev`. Titre de cette PR : `chore(release): version stable du AAAA-MM-JJ` ; il devient le titre du merge commit.

Les deux branches sont protégées (`.github/ruleset-dev.json`, `.github/ruleset-main.json`) : PR obligatoire, mêmes contrôles du CI obligatoires. Le contrôle `source-branch` (`.github/workflows/pr-main.yml`, obligatoire sur `main`) refuse toute PR vers `main` qui ne part pas de `dev`. L'analyse de sécurité hebdomadaire couvre `dev` et, pour les dépendances, `main`.

## Démarrer une étape

L'ordre des étapes est dans [`docs/superpowers/plans/feuille-de-route.md`](docs/superpowers/plans/feuille-de-route.md), qui suit les jalons GitHub. Une étape (ou une fonctionnalité) ne démarre jamais sans le propriétaire :

1. **Pause** : rien n'est codé ni planifié seul.
2. **Discussion** avec le propriétaire : ce que la fonctionnalité veut dire, les possibilités, les choix et leurs conséquences. Le propriétaire tranche.
3. **Maquette** validée par le propriétaire dès qu'il y a de l'interface.
4. **Spec et plan** écrits à partir de la discussion, puis **découpage en issues** dans le jalon de l'étape, validé par le propriétaire.
5. **Réalisation** : chaque issue suit le cycle ci-dessous.

## Cycle d'une issue

1. Prendre une issue **validée par le propriétaire** du jalon en cours et la faire passer en « En cours » (le propriétaire déplace la carte sur le tableau).
2. Créer une branche depuis `dev` : `git fetch && git switch -c <type>/<numéro>-<résumé> --no-track origin/dev` (ex. `feat/12-route-health`), puis la publier avec `git push -u origin HEAD`.
3. **TDD obligatoire** : écrire le test, le voir échouer, écrire le code minimal, le voir passer, nettoyer.
4. `pnpm check` doit passer en local.
5. Ouvrir une PR vers `dev` qui référence l'issue (`Closes #12`) et remplir le modèle de PR.
6. **Revue par plusieurs agents indépendants** : bugs, sécurité, propreté. Corriger, relancer une revue jusqu'à ce qu'il ne reste rien. Quand la PR est prête, et si elle touche `apps/mobile`, `packages/shared`, les dépendances ou le serveur de bout en bout (`apps/server/scripts/e2e-serve.ts` et ses faux services), poser l'étiquette `e2e` : elle lance les parcours Maestro des écrans touchés, ou tous si un fichier commun change. Une PR seulement côté serveur ne joue aucun parcours, même avec l'étiquette (voir le [README mobile](apps/mobile/README.md#tests-de-bout-en-bout-maestro)).

   **Quand tournent les parcours e2e.** Ils prennent plusieurs minutes et jusqu'à six émulateurs : ils ne tournent plus après chaque fusion sur `dev` (choix du propriétaire, pour ne plus attendre ni encombrer le CI). Ils tournent :
   - sur une PR qui porte l'étiquette `e2e`, pour celles qui en ont vraiment besoin : les parcours des écrans touchés ;
   - une fois par nuit sur `dev` (vers 2 h ou 3 h, heure de Paris), seulement si `dev` a reçu depuis le dernier run réussi des commits qui touchent l'appli, `packages/shared`, les dépendances ou configs de la racine, ce workflow ou le serveur de bout en bout : les parcours des écrans touchés, choisis comme sur une PR. Sinon, le run se termine aussitôt. Un changement seulement côté serveur ne les lance pas ;
   - à la demande, depuis l'onglet Actions (« Mobile E2E », « Run workflow »), par exemple à la fin d'une grosse étape ou après un changement du serveur qui touche ses réponses à l'appli : tous les parcours.

7. Fusionner (squash) quand le CI est vert et que les revues n'ont plus de remarque ; le titre de la PR suit le format de commit. L'issue se ferme automatiquement.

## Commits

Format : `type(portée): résumé en français`. Types : `feat`, `fix`, `test`, `refactor`, `chore`, `docs`, `ci`, `perf`.

Les messages de commit et les descriptions de PR ne contiennent aucune signature automatique d'outil (pas de ligne `Co-Authored-By` ajoutée par un outil, pas de mention « Generated with… »).

## Secrets

Le dépôt est **public**. Aucune URL de modèle, clé, code d'accès, nom de personne, e-mail ni chemin absolu dans un fichier suivi par Git. La configuration passe par `.env` (ignoré par Git). Le hook pre-commit (secretlint) et le CI (Gitleaks) bloquent les fuites.

## Dépendances

`strictDepBuilds` est activé : une dépendance qui exécute des scripts d'installation doit être autorisée explicitement (`pnpm approve-builds <paquet>`). Une PR Dependabot qui échoue pour cette raison est normale.
