# Règles du projet Murphy pour les agents

- Lire d'abord la feuille de route globale (`docs/superpowers/plans/feuille-de-route.md`), puis la spec et le plan de l'étape en cours (`docs/superpowers/specs/`, `docs/superpowers/plans/`).
- **Aucune étape ni fonctionnalité ne démarre sans le propriétaire** : pause, discussion des choix avec lui, maquette validée s'il y a de l'interface, découpage en issues validé, puis seulement la réalisation (voir `CONTRIBUTING.md`, « Démarrer une étape »). Ne jamais enchaîner sur l'étape suivante de sa propre initiative.
- Suivre `CONTRIBUTING.md` : cycle d'issue, branches `<type>/<numéro>-<résumé>`, commits et titres de PR au format `type(portée): résumé en français` (le titre de PR devient le commit squashé).
- Aucune signature d'outil dans les messages de commit ni dans les descriptions de PR (pas de `Co-Authored-By` ajouté par un outil, pas de mention « Generated with… »).
- **TDD strict** : aucun code de production sans un test qui a d'abord échoué.
- Chaque PR est relue par plusieurs agents indépendants (bugs, sécurité, propreté) avant fusion.
- Dépôt **public** : ne jamais écrire d'URL de modèle, de clé, de code d'accès, de nom de personne, d'e-mail ni de chemin absolu (`/home/...`) dans un fichier suivi par Git.
- **Ne jamais supprimer de fichier, de branche ni d'historique sans demande explicite du propriétaire.** Modifier ou retirer des lignes de code dans le cadre de la tâche est normal ; si Knip signale un fichier entier inutilisé, le signaler au propriétaire au lieu de le supprimer.
- Deux branches longues : `dev` (par défaut, reçoit toutes les PR) et `main` (version stable). Partir de `dev` et viser `dev` ; la PR `dev → main` ne s'ouvre qu'avec l'accord du propriétaire.
- Ne jamais pousser directement sur `dev` ou `main` ni contourner le hook pre-commit (`--no-verify`). La fusion d'une PR se fait quand le CI est vert et que les revues n'ont plus de remarque.
- Node 24 (`.nvmrc`). Si `node`/`pnpm` est introuvable dans un shell non interactif : `. "$NVM_DIR/nvm.sh" && nvm use` avant la commande.
- Code et identifiants en anglais ; textes visibles par l'utilisateur et docs en français.
- L'agent s'appelle **Murphy** dans l'interface ; le nom du modèle n'apparaît que dans les Réglages.
- Versions partagées (`zod`, `typescript`, `vitest`…) : passer par le `catalog:` de `pnpm-workspace.yaml`.
- Avant de déclarer une tâche finie : `pnpm check` doit passer.
- Le CI n'appelle jamais le vrai modèle : utiliser le faux modèle des tests (`apps/server/test/fakeLlm.ts`).
