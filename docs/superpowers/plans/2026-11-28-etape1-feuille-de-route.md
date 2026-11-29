# Étape 1 — Feuille de route

Design de référence : [`docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`](../specs/2026-11-28-etape1-discussion-murphy-design.md)

L'étape 1 est découpée en **trois plans**. Chacun aboutit à un logiciel qui fonctionne et qui est testé. On ne commence un plan que quand le précédent est terminé, fusionné et vert dans le CI. Chaque ligne ci-dessous devient **une issue GitHub** dans le jalon « Étape 1 ».

Le plan 1 est entièrement détaillé. Les plans 2 et 3 seront détaillés juste avant leur démarrage, au même niveau de précision, en partant de l'état réel du dépôt.

## Plan 1 — Fondations du dépôt et CI (détaillé)

Fichier : [`2026-11-28-plan1-fondations-ci.md`](2026-11-28-plan1-fondations-ci.md)

1. Prérequis du poste (Node, pnpm, gh)
2. Dépôt Git et fichiers de base
3. Monorepo pnpm et TypeScript strict
4. Package `shared` : événements de streaming (TDD)
5. ESLint et Prettier
6. Knip, secretlint et hooks Git (lefthook)
7. Documentation pour les contributeurs et les agents (README, CONTRIBUTING, CLAUDE.md)
8. Modèles d'issue et de PR, Dependabot
9. Workflow CI qualité (et SonarCloud)
10. Workflow sécurité (CodeQL, Semgrep, OSV-Scanner, Gitleaks)
11. Création du dépôt GitHub public, étiquettes, jalons, tableau
12. Protection de `main` et vérification du CI sur une PR
13. Création des issues des plans 2 et 3

## Points d'attention pour la rédaction des plans 2 et 3

Ils viennent de la revue qualité du plan 1.

- **TypeScript 6 ne charge plus les `@types` automatiquement** : `apps/server/tsconfig.json` doit déclarer `"types": ["node"]`.
- **Ordre de l'`extends` dans l'appli** : `["../../tsconfig.base.json", "expo/tsconfig.base"]`. Expo doit venir **en dernier** pour que ses réglages `lib`, `module` et `target` l'emportent.
- **`@murphy/shared` exporte du `.ts` brut** : le bundle du serveur (tsup) doit l'inclure avec `noExternal: ['@murphy/shared']`, sinon Node chargera du `.ts` et plantera.
- **`noPropertyAccessFromIndexSignature` impose `process.env['X']`**. Or Expo ne remplace que `process.env.EXPO_PUBLIC_*` écrit avec un point. Si on utilise ces variables, il faut les déclarer dans `NodeJS.ProcessEnv`.
- **`exactOptionalPropertyTypes` peut gêner** avec certaines props React Native et Expo Router. Le désactiver localement dans `apps/mobile` seulement si c'est vraiment bloquant.
- **`strictDepBuilds` est activé** : better-sqlite3 devra être autorisé explicitement (`pnpm approve-builds better-sqlite3`).
- **Chaque nouveau package doit définir les scripts `typecheck`, `test` et `test:coverage`**, sinon `pnpm -r` le saute sans rien dire.
- **Lecture du flux dans l'appli** : utiliser `splitSseBlocks` et `decodeStreamEvent` de `@murphy/shared`, en ignorant les `null` (commentaires de maintien de connexion, types inconnus). À la fin du flux, appeler une dernière fois `splitSseBlocks(rest + '\n\n')` pour ne pas perdre le dernier événement.
- **Versions communes** : `zod`, `typescript`, `vitest` et `@vitest/coverage-v8` passent par le `catalog:` de `pnpm-workspace.yaml`. Les nouveaux packages doivent l'utiliser (`"zod": "catalog:"`).

## Plan 2 — Serveur Murphy (terminé)

**Statut : terminé** (2026-11-29). Toutes les tâches ci-dessous sont faites ; seule reste la vérification à la main contre le vrai modèle (`pnpm smoke`). La mesure de la durée du titre et de la fréquence des réponses vides par `pnpm smoke` n'est pas faite : elle est reportée à l'issue #55. Documentation du serveur : `apps/server/README.md`.

Fichier : [`2026-11-28-plan2-serveur.md`](2026-11-28-plan2-serveur.md)

Notes issues des revues (exigences complémentaires par tâche) : [`2026-11-28-plan2-notes-de-revue.md`](2026-11-28-plan2-notes-de-revue.md)

1. Schémas d'API partagés (conversations, messages, requêtes) dans `shared`
2. Chargement et validation de la configuration (`.env`), refus de démarrer s'il en manque
3. Base SQLite : schéma Drizzle, migrations, accès aux conversations et aux messages
4. Authentification par code d'accès (Bearer, comparaison en temps constant)
5. Routes `/health` et CRUD des conversations
6. Faux modèle compatible OpenAI pour les tests (streaming, erreur, coupure, lenteur)
7. Service modèle (Vercel AI SDK, fournisseur openai-compatible) et sélection des 50 derniers messages
8. Route `POST /conversations/:id/messages` en SSE (`delta`, `done`) avec enregistrement
9. Erreurs du flux : erreur du modèle, délai de 60 s, coupure, stop → statuts `error` / `interrupted`
   - 9b. Reprise d'une réponse (`POST /conversations/:id/messages/retry`)
10. Génération du titre et titre de secours
11. Journaux pino avec masquage des secrets
12. Script `pnpm smoke` contre le vrai modèle, avec test des appels d'outils
13. Test de performance : délai ajouté avant le premier mot < 50 ms, dans le CI
14. Dockerfile et publication sur GHCR
15. `.env.example` et documentation du serveur

## Plan 3 — Appli mobile (détaillé)

Fichier : [`2026-11-29-plan3-appli.md`](2026-11-29-plan3-appli.md)

L'ordre est choisi pour que le propriétaire puisse **tester une discussion avec Murphy sur son téléphone dès la fin de la tâche 6**, c'est-à-dire avec une version minimale. Le reste vient s'ajouter ensuite.

**Version minimale, testable sur le téléphone**
1. Création de l'appli Expo (`apps/mobile`, Expo Router) intégrée au monorepo, au lint, à tsc, à Jest et au CI, avec HTTP en clair autorisé et alertes d'outillage documentées
2. Thème (couleurs, arrondis) et police Plus Jakarta Sans
3. Client API (authentification, erreurs, délai, 5xx hors enveloppe)
4. Réglages : stockage chiffré, écran, test de connexion
5. Client de streaming SSE (`expo/fetch` + `splitSseBlocks` + `decodeStreamEvent`, délais de connexion et d'inactivité)
6. Écran de discussion : FlashList, bulles, Markdown, streaming, stop, copier, clavier, accès aux Réglages → **point de test sur le téléphone**

**Version complète**
7. Composant `<Murphy mood>` avec ses quatre humeurs
8. État de l'appli, en deux tâches :
   - 8a. État des messages (non envoyé, reprise, coupure)
   - 8b. État des conversations (titre, code refusé, conversation introuvable, retour au premier plan)
9. Menu de côté : conversations groupées par date
10. Écran Nouvelle discussion
11. Appui long : renommer, supprimer avec confirmation
12. Erreurs et humeurs, en deux tâches :
   - 12a. Bandeau « Murphy fait dodo »
   - 12b. Humeurs et réponses interrompues
13. Tests de bout en bout Maestro et job CI avec émulateur Android
14. Performance : Reassure, taille du bundle, temps de démarrage
15. EAS Build (APK) et EAS Update
