# Étape 5 — Agenda Google : plan

Design : [`../specs/2026-12-05-etape5-agenda-design.md`](../specs/2026-12-05-etape5-agenda-design.md), validé par le propriétaire le 2026-12-06. Maquette validée : [`../specs/maquettes/2026-12-05-agenda.html`](../specs/maquettes/2026-12-05-agenda.html), carte de création A (compacte). Jalon GitHub « Étape 5 — Agenda Google », issue mère #238. Chaque issue suit le cycle de `CONTRIBUTING.md` (TDD, `pnpm check`, relectures par plusieurs agents, PR vers `dev`) ; les issues font foi pour le détail. Le découpage est à valider par le propriétaire avant toute réalisation.

## Décisions du 2026-12-06

- Toutes les recommandations du design, telles quelles ; carte de création A ; rappels par défaut de l'agenda Google, aucun réglage sur la carte ; invités et Google Meet hors de l'étape.
- API REST de Google Calendar appelée directement par `fetch`, comme le client GitHub (`apps/server/src/tools/github.ts`) ; pas le serveur MCP de Google, piste de l'étape 8.
- Côté Google, fait par le propriétaire : appli publiée en production sans vérification, droit `.../auth/calendar`, client OAuth « Application de bureau », identifiants dans son `.env`.

## Ordre

| Ordre | Issue | Contenu | Dépend de |
| --- | --- | --- | --- |
| 1 | #239 | Connexion à Google : configuration, table `google_connection`, commandes `google:connect` et `google:disconnect` (PKCE, adresse locale), jetons d'accès, `invalid_grant`, route `GET /calendar/status`, faux Google | — |
| 2 | #240 | Client Google Calendar en lecture et outil `calendar_events` : tous les agendas, fuseau de l'agenda, journée entière, récurrence, descriptions comme information, consignes | #239 |
| 3 | #241 | Extensions de la confirmation asynchrone : proposition asynchrone qui lit un service, `ProposalUnavailable`, motif d'échec (`outage`, `disconnected`, `changed`, `gone`), décision `review` (« Revoir »), note au modèle | — |
| 4 | #242 | Outils d'écriture `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` : carte partagée, création sans doublon, `etag` / `If-Match`, récurrence, chevauchement | #240, #241 |
| 5 | #243 | Appli : cartes de l'agenda (A), états et motifs d'échec, « Revoir », panneau « Modifier » avec les sélecteurs du téléphone | #242 |
| 6 | #244 | Appli : ligne « Agenda Google » dans les Réglages et son détail | #239 |
| 7 | #245 | Parcours Maestro de l'agenda | toutes |

#241 ne touche pas à Google : elle avance en parallèle de #239 et #240, testée avec l'outil d'écriture de test. #244 peut commencer dès #239. #239 et #241 ajoutent chacune une migration Drizzle (table `google_connection`, colonne `failure` des actions) : la seconde fusionnée régénère la sienne après la première, pour garder une suite de migrations sans trou ni doublon.

Chaque issue serveur ajoute ses scénarios au faux modèle (`apps/server/test/fakeLlm.ts`) et au serveur de bout en bout (`apps/server/test/e2eServer.ts`), et complète le faux Google (`apps/server/test/fakeGoogle.ts`) et le README du serveur ; #245 s'appuie sur eux pour que les parcours ne joignent jamais Google ni le vrai modèle.

## Écart avec le découpage provisoire du design

Le code actuel bâtit la carte d'une action de façon synchrone à partir des seuls arguments (`ToolDefinition.proposal(args)`, `serverArgs.collect(context)`), sans motif d'échec, et une action `failed` ne peut que se réessayer ou s'annuler. L'agenda doit lire Google pour bâtir sa carte (version de l'événement, valeurs « avant », chevauchements), dire pourquoi une écriture a échoué et « Revoir » une proposition : ces extensions forment #241, à part. La connexion (#239) et le client en lecture (#240) sont aussi séparés.

## Écarts assumés avec la maquette

Relevés en préparant les issues, à confirmer avec le découpage :

- « Ce que Murphy a fait » affiche le libellé de fin du serveur avec une majuscule (`ToolSteps.tsx`) : « A regardé ton agenda », pas « Regarde ton agenda » (#240).
- Textes d'échec et de « Revoir » courts : « L'événement a changé depuis la proposition. » et « Revue avec la version actuelle de Google Agenda. » ; la nouvelle heure apparaît en « avant » après « Revoir » (#243).
- Pas d'heure de l'action dans le statut (« ✓ Créé dans Perso ») : une action ne porte aucune date (#243).
- Le choix « Seulement celui-ci » / « Tous les suivants » n'est montré que sur une carte en attente, car le serveur refuse de modifier une action en échec (#243) ; corrigé dans la maquette.

## Points délicats

Détaillés dans les sections « Précisions » des issues :

- jeton de rafraîchissement rangé dans la base (mode 0600), jamais journalisé ni renvoyé (#239) ;
- PKCE `S256`, `state` et adresse locale `127.0.0.1` de `google:connect`, adresse de retour collée pour Docker (#239) ;
- `invalid_grant` : connexion `expired`, « agenda déconnecté » pour le modèle, « Reconnecte l'agenda depuis le PC » dans les Réglages (#239, #240, #244) ;
- création sans doublon : identifiant de l'événement dérivé de l'identifiant de l'action (#242) ;
- `etag` / `If-Match` : « L'événement a changé depuis la proposition », « Revoir » (#241, #242, #243) ;
- fuseau de l'agenda, journée entière (fin exclue chez Google), récurrence (« seulement celui-ci » par défaut) (#240, #242) ;
- chevauchement signalé sans rien bloquer (#242, #243) ;
- titres, lieux et descriptions de l'agenda traités comme une information, jamais comme une consigne (#240, #242) ;
- délai de 10 s, redirections refusées, taille bornée (#239, #240, #242) ;
- le CI ne joint jamais Google : faux Google partout (toutes).

## Essai réel

À la fin de l'étape, le propriétaire compile un nouvel APK (sélecteurs de date et d'heure natifs) et lance `google:connect` sur le PC. Sur le téléphone : les Réglages montrent « Agenda Google : connecté » et la liste des agendas ; « qu'est-ce que j'ai demain ? » liste les événements de tous les agendas, avec leur nom ; un ajout qui chevauche un rendez-vous donne une carte avec l'avertissement ; « Modifier » change l'heure et l'avertissement disparaît ; « Créer » crée l'événement dans Google Agenda, avec les rappels par défaut ; un déplacement donne une carte « avant → après » ; la suppression d'un événement qui se répète ne supprime que celui-ci ; un événement changé dans Google Agenda entre la proposition et « Appliquer » donne « L'événement a changé depuis la proposition » et « Revoir ».
