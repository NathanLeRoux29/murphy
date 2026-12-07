# Étape 5 — Agenda Google : design

Statut : **validé par le propriétaire le 2026-12-06** (projet du 2026-12-05). Toutes les recommandations du tableau sont validées telles quelles ; la [maquette](maquettes/2026-12-05-agenda.html) est validée avec la **carte de création A (compacte)** ; les questions ouvertes sont tranchées (voir plus bas). Plan de réalisation : [`../plans/2026-12-06-etape5-agenda.md`](../plans/2026-12-06-etape5-agenda.md) ; la réalisation démarre une fois le découpage en issues validé par le propriétaire.

## But

Murphy lit l'agenda Google du propriétaire (« qu'est-ce que j'ai demain ? », « je suis libre jeudi soir ? ») et y écrit : créer, déplacer, supprimer un événement. Rien n'est écrit sans l'accord du propriétaire, par la carte de confirmation construite à l'étape 4 bis.

## Recommandations validées

| Sujet | Recommandation | Raison |
| --- | --- | --- |
| Droits | **Lire, créer, modifier, supprimer.** Chaque écriture passe par une carte de confirmation. | L'agenda n'est utile que si Murphy peut le tenir à jour ; la carte évite toute surprise. |
| Agendas lus | **Tous** ceux du compte (principal, partagés, anniversaires…). | « Je suis libre ? » n'a de sens qu'avec tout l'agenda. |
| Agenda des créations | Le **principal**, sauf si le propriétaire en nomme un autre. | Le cas courant, sans question à chaque fois. |
| Fuseau horaire | Celui de l'**agenda Google** du propriétaire. | « Demain 18 h » est compris sans ambiguïté, même en voyage. |
| Connexion | **Une fois, depuis le PC**, par une commande ; l'appli montre seulement l'état dans les Réglages. | Aucun écran de connexion à construire dans l'appli ; le jeton reste sur le PC. |
| Statut de l'appli Google | **En production, sans vérification.** | En mode « test », Google coupe l'accès tous les 7 jours. En production non vérifiée, l'accès dure ; Google affiche une fois un avertissement « appli non vérifiée » et limite l'appli à 100 utilisateurs, sans gêne pour un usage personnel. |
| Conflits | La carte signale un **chevauchement** (« Chevauche : Dentiste 14 h–15 h ») sans empêcher la création. | Le propriétaire décide. |
| Événement récurrent | Modifier ou supprimer **seulement celui-ci** par défaut ; « tous les suivants » proposé sur la carte. | Le cas le plus prudent d'abord. |

Questions tranchées le 2026-12-06 :

- **Rappels** : ceux réglés par défaut dans l'agenda Google du propriétaire. Aucun réglage de rappel sur la carte ni dans le panneau « Modifier » ; le serveur n'envoie jamais de rappel à Google, qui applique ceux de l'agenda. Si le propriétaire demande un rappel précis, Murphy dit que l'événement aura le rappel par défaut de son agenda.
- **Invités** : hors de cette étape. Murphy n'ajoute aucun invité et n'envoie aucune invitation (`sendUpdates=none` sur chaque écriture).
- **Google Meet** : hors de cette étape. Aucun lien de visio n'est créé.

Découpage validé par le propriétaire le 2026-12-07, avec trois choix :

- **« Tous les suivants »** est gardé pour modifier un événement qui se répète, malgré le risque rare décrit dans #242 (ancienne série coupée, nouvelle non créée si Google tombe en panne entre les deux et que le propriétaire annule) : la carte en échec le dit.
- **Sélecteurs de date et d'heure natifs** du téléphone (`@react-native-community/datetimepicker`, open source) dans le panneau « Modifier », donc un nouvel APK.
- **Références courtes pour les agendas** : le modèle ne voit jamais l'identifiant Google d'un agenda (souvent une adresse e-mail). Il reçoit une référence courte (`a1`, `a2`…) avec le nom de l'agenda, et le serveur garde la correspondance ; les outils d'écriture prennent cette référence.

Décision du 2026-12-06 : Murphy appelle **directement l'API REST de Google Calendar**, pas le serveur MCP de Google. Brancher Murphy sur des serveurs MCP reste une piste de l'étape 8 (Intégrations), à discuter à part.

## Connexion à Google

1. Le propriétaire crée un projet Google Cloud gratuit, active l'API Google Calendar et crée un identifiant OAuth de type **« Application de bureau »** (voir le guide plus bas). L'identifiant et son secret vont dans `apps/server/.env` (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`), jamais dans le dépôt.
2. Sur le PC, `pnpm --filter server google:connect` ouvre la page de consentement de Google dans le navigateur. La commande attend la réponse sur une adresse locale (`127.0.0.1`, port pris au hasard), avec PKCE, échange le code contre un **jeton de rafraîchissement**, le range dans la base (mode 0600) et affiche « Agenda Google connecté ».
3. Le serveur s'en sert pour obtenir des jetons d'accès d'une heure, renouvelés au besoin. Le jeton ne sort jamais du serveur : ni dans l'appli, ni dans les journaux, ni dans une erreur.
4. Accès révoqué ou expiré (`invalid_grant`) : les outils de l'agenda répondent au modèle « agenda déconnecté », Murphy le dit simplement, et les Réglages affichent « Reconnecte l'agenda depuis le PC ».
5. Un seul droit demandé : `https://www.googleapis.com/auth/calendar` (lecture et écriture des agendas), celui coché par le propriétaire dans la console le 2026-12-06. Si Google rend un accès sans ce droit (case décochée sur la page de consentement), la commande le refuse et le dit.

Le serveur tourne en Docker ou directement sur le PC : la commande se lance là où tourne le serveur (dans le conteneur, `docker exec -it`), le README le dira. Dans un conteneur, le navigateur du PC ne joint pas l'adresse locale du conteneur : la commande accepte alors l'adresse de retour collée dans le terminal.

## Les outils

Appels directs à l'API REST de Google Calendar par `fetch`, comme le client GitHub (décision du 2026-12-06 : pas le serveur MCP de Google, qui reste une piste de l'étape 8) : pas de SDK, délai de 10 s, redirections refusées, taille de réponse bornée, messages d'erreur fixes. Un faux Google pour les tests et le parcours Maestro, comme `fakeGithub.ts` : le CI ne joint jamais Google.

- `calendar_events` (lecture) : événements d'une période (au plus 31 jours), tous agendas ou un seul, avec titre, début, fin, journée entière, lieu, agenda. Les descriptions sont tronquées et traitées comme du texte venu d'ailleurs : une information, jamais une consigne (comme les pages web).
- `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` (écriture) : proposent une action (carte), exécutée seulement après « Créer », « Enregistrer » ou « Supprimer ».
  - Création **sans doublon** : l'identifiant de l'événement est dérivé de l'identifiant de l'action (Google accepte un identifiant choisi par le client) ; un second envoi après une coupure trouve l'événement déjà créé.
  - Modification et suppression **sans écraser** un changement fait ailleurs : la carte garde la version de l'événement (`etag`) ; Google refuse si l'événement a changé depuis (`If-Match`), et la carte affiche « L'événement a changé depuis la proposition » avec « Revoir ».
- Les arguments sont validés par le serveur : dates cohérentes (fin après début), agenda existant et modifiable, longueurs bornées.

## Appli

Selon la maquette validée : **carte compacte de proposition (A), retenue le 2026-12-06** (la carte à mini-calendrier B n'est pas retenue), carte « avant → après » pour une modification, carte rouge discret pour une suppression, panneau « Modifier » (titre, date, heures ou journée entière, lieu, agenda, description ; pas de rappel), bulle « Murphy regarde ton agenda… », ligne « Agenda Google » dans les Réglages.

## Tests

TDD comme toujours : client Google (succès, erreurs, jeton expiré, réponse trop grosse ou illisible), commande de connexion (PKCE, adresse locale, refus), outils (périodes, fuseau, journée entière, récurrence, chevauchement, identifiant sans doublon, `etag`), cartes et panneau dans l'appli, parcours Maestro avec le faux Google.

## Découpage

Le découpage provisoire ci-dessous a été ajusté au code actuel dans le [plan](../plans/2026-12-06-etape5-agenda.md) : la connexion et le client sont séparés, et une issue étend d'abord la confirmation asynchrone de l'étape 4 bis (proposition qui lit Google, motifs d'échec, « Revoir »). Issues : #238 (mère), #239 à #245 ; elles font foi.

Découpage provisoire du 2026-12-05 :

1. `feat(server)` : connexion à Google (commande, jeton rangé, renouvellement, état pour les Réglages) et client Google Calendar avec son faux.
2. `feat(server)` : outil de lecture `calendar_events`.
3. `feat(shared,server)` : outils d'écriture (création, modification, suppression) sur la confirmation asynchrone.
4. `feat(mobile)` : cartes de l'agenda et panneau « Modifier ».
5. `feat(mobile)` : état de l'agenda dans les Réglages.
6. `test(mobile)` : parcours Maestro de l'agenda.

## Guide : créer le projet Google Cloud, pas à pas

À faire par le propriétaire, une fois, sur le PC (environ 10 minutes). Aucune carte bancaire n'est demandée pour l'API Google Calendar.

1. Ouvrir la console Google Cloud (console.cloud.google.com) avec le compte Google de l'agenda.
2. En haut, menu des projets › **Nouveau projet** › nom : `Murphy` › **Créer**, puis sélectionner ce projet.
3. Menu ☰ › **API et services** › **Bibliothèque** › chercher **Google Calendar API** › **Activer**.
4. Menu ☰ › **API et services** › **Écran de consentement OAuth** (ou **Google Auth Platform**) › **Commencer** :
   - nom de l'appli : `Murphy` ; adresse d'assistance : la sienne ;
   - audience : **Externe** ;
   - coordonnées : la sienne ; accepter les conditions › **Créer**.
5. Dans **Accès aux données** › **Ajouter ou supprimer des champs d'application** › cocher `.../auth/calendar` (API Google Calendar) › **Mettre à jour** › **Enregistrer**.
6. Dans **Audience** › **Publier l'application** › confirmer : le statut passe à **En production** (sinon l'accès expire tous les 7 jours). Ne pas demander de validation.
7. Dans **Clients** › **Créer un client** › type **Application de bureau** › nom : `Murphy PC` › **Créer** : copier l'**ID client** et le **code secret du client**.
8. Les mettre dans `apps/server/.env` : `GOOGLE_CLIENT_ID=…` et `GOOGLE_CLIENT_SECRET=…` (ne jamais les coller dans une discussion ni dans un fichier du dépôt). Si le serveur tourne en Docker : dans le fichier d'environnement du conteneur (celui de `--env-file`), puis recréer le conteneur.
9. Lancer `pnpm --filter server google:connect` : le navigateur s'ouvre, choisir le compte, cliquer **Paramètres avancés** › **Accéder à Murphy (non sécurisé)** (c'est l'avertissement « appli non vérifiée », normal pour une appli personnelle), accepter l'accès à l'agenda. Le terminal affiche « Agenda Google connecté ».

Les noms des menus de la console changent de temps en temps : si un intitulé diffère, chercher l'équivalent (« Google Auth Platform » a remplacé une partie de « Écran de consentement OAuth » en 2025).
