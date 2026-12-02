# Étape 2 — Feuille de route

> **Remplacée le 2026-12-02.** Les plans A et B forment l'étape 2 actuelle (« Socle de l'agent »). Les plans C à F sont redistribués dans les étapes 3, 4, 5 et 7 et seront rediscutés avec le propriétaire avant de démarrer. Ne pas enchaîner les plans décrits ci-dessous : voir [`feuille-de-route.md`](feuille-de-route.md) et `CONTRIBUTING.md`, « Démarrer une étape ».

Design de référence : [`docs/superpowers/specs/2026-11-30-etape2-agent-design.md`](../specs/2026-11-30-etape2-agent-design.md)

L'étape 2 est découpée en **six plans**. Chacun aboutit à un logiciel qui fonctionne et qui est testé. On ne commence un plan que quand le précédent est terminé, fusionné et vert dans le CI. Chaque tâche des plans devient **une issue GitHub** dans le jalon « Étape 2 ».

Seul le plan A est entièrement détaillé. Les plans suivants seront détaillés juste avant leur démarrage, au même niveau de précision, en partant de l'état réel du dépôt.

## Plan A — Personnalité (détaillé)

Fichier : [`2026-11-30-planA-personnalite.md`](2026-11-30-planA-personnalite.md)

Le plus petit livrable de l'étape, et il est indépendant : à la fin, le propriétaire écrit qui est Murphy depuis son téléphone, et Murphy répond en conséquence.

1. Schéma partagé de la personnalité (`packages/shared`)
2. Table `settings` et accès en base (`apps/server`)
3. Routes `GET`/`PUT /personality` (`apps/server`)
4. Le serveur envoie la personnalité enregistrée
5. Client API de l'appli
6. Écran « Personnalité »
7. Vérification sur le téléphone (point de test propriétaire)

## Plan B — Socle d'outils + premiers outils

Registre d'outils côté serveur (nom, schéma des paramètres, exécution, famille lecture/écriture), boucle d'agent limitée en tours, nouveaux événements de flux dans `shared` (`tool-start`, `tool-result`, `action-proposed`, `action-decided`), affichage dans l'appli (bulle « Murphy regarde… », carte de confirmation Faire/Annuler). Premiers outils : météo (ville donnée dans la conversation), date et heure. Le faux modèle du CI appelle des outils scénarisés : le CI ne joint jamais le vrai modèle.

## Plan C — Mémoire complète

Table `memories` (fait, source, date, conversation d'origine), outil de lecture/écriture de la mémoire sur le socle du plan B, injection des faits pertinents dans la requête, questions de Murphy (au plus une par réponse, pas de répétition), routes `GET /memory`, `PATCH /memory/:id`, `DELETE /memory/:id`, écran « Mémoire » dans l'appli (lister, corriger, supprimer, tout effacer).

## Plan D — Photos et documents

Pièces jointes : appareil photo, galerie et fichiers depuis l'appli, compression de l'image côté téléphone (~1 200 px, JPEG), stockage côté serveur sous `data/` avec chemin en base, suppression du fichier avec le message, vision du modèle (image en base64 dans la requête — le modèle la voit déjà), extraction du texte des PDF avec plafonnage.

## Plan E — Recherche web

Un outil de plus sur le socle. Dépend d'une décision (question ouverte n° 1 de la spec) : SearXNG auto-hébergé ou API distante avec clé. Murphy cite ses sources en liens cliquables.

## Plan F — Agenda Google

Outil d'écriture sur le socle (donc avec confirmation avant action). Dépend de la création du projet Google Cloud et du consentement OAuth par le propriétaire (question ouverte n° 3 de la spec). Remplace la partie agenda de l'ancienne étape 2 du plan initial ; la partie Gmail reste à redécider à ce moment.

## Points d'attention transverses

- **Le CI ne joint jamais le vrai modèle** : tout nouveau comportement se teste avec le faux modèle (`apps/server/test/fakeLlm.ts`), y compris les appels d'outils et la vision.
- **Le socle avant les outils** : les plans C, D, E et F ajoutent chacun « juste un outil » ou « juste un type de pièce jointe » ; si le socle du plan B est bien fait, ces plans restent petits. Si un plan révèle un manque du socle, on l'étend d'abord avec un test.
- **Dépôt public** : la personnalité, la mémoire et les pièces jointes contiennent des données personnelles ; rien de tout cela ne sort du serveur du propriétaire, et aucun exemple réaliste (prénom, ville réelle…) ne va dans les tests ou la documentation suivis par Git.
- **Versions communes** (`zod`, `typescript`, `vitest`) : passer par le `catalog:` de `pnpm-workspace.yaml`.
- **Tâche 14 de l'étape 1** (performances, issue #31) appartient à un autre agent : ne pas la dupliquer dans l'étape 2.
