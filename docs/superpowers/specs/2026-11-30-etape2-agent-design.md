# Étape 2 — Murphy agent : design

- **Date** : 2026-11-30
- **Statut** : remplacé le 2026-12-02 — les §2.1 points 1, 2 et 5 (personnalité, socle d'outils, premiers outils) forment l'étape 2 actuelle, le point 3 (confirmation avant action) passe à l'étape 5 (agenda) ; le reste sera rediscuté étape par étape avec le propriétaire (voir [`../plans/feuille-de-route.md`](../plans/feuille-de-route.md))
- **Design de référence de l'étape 1** : [`2026-11-28-etape1-discussion-murphy-design.md`](2026-11-28-etape1-discussion-murphy-design.md)

## 1. Contexte

L'étape 1 est fusionnée ; il reste la tâche 14 (performances du plan 3) chez un autre agent. Murphy discute en direct depuis l'appli Android, avec historique, titres automatiques et un serveur branché sur le vrai modèle (`glm-5`, joint par une API compatible OpenAI). Le propriétaire installe l'APK lui-même (build sur le PC, copie par câble — voir `apps/mobile/README.md`).

L'étape 2 fait de Murphy un **agent** : il ne se contente plus de répondre, il **fait des choses** (appeler des outils), **retient** ce qui compte (mémoire), et **voit** ce qu'on lui montre (photos, documents). Elle remplace l'étape 2 du plan initial (« Gmail + Agenda ») : l'agenda devient un outil parmi d'autres, branché une fois le socle en place.

## 2. Périmètre

### 2.1 Inclus

1. **Personnalité modifiable dans l'appli** : un texte (caractère, ton, consignes permanentes) édité depuis l'appli, appliqué par le serveur à chaque réponse.
2. **Socle d'outils (function calling)** : le serveur déclare des outils au modèle, exécute les appels, renvoie les résultats au modèle, et annonce les étapes à l'appli pendant le flux.
3. **Confirmation avant action** : tout outil qui modifie quelque chose hors de la conversation (agenda, fichiers…) montre d'abord ce qu'il va faire et attend l'accord du propriétaire.
4. **Mémoire personnelle** : des faits sur le propriétaire (prénom, goûts, habitudes), notés par Murphy, gardés d'une conversation à l'autre, injectés dans ses réponses. Murphy **pose des questions** quand il lui manque une information utile (jamais en rafale : au plus une question par réponse), et le propriétaire peut **voir, corriger et effacer** sa mémoire depuis l'appli.
5. **Premiers outils** : météo (la ville est donnée dans la conversation, sans géolocalisation), date et heure. L'outil de mémoire vient avec le plan C, sur le socle du plan B.
6. **Photos** : envoyer une photo depuis l'appli ; le modèle la voit (vérifié le 2026-11-30 avec une image de test). La photo est réduite avant l'envoi et n'est pas conservée plus longtemps que le message.
7. **Documents** : joindre un PDF ou un texte ; le serveur en extrait le texte pour le modèle.
8. **Recherche web** : un outil qui va chercher sur Internet ce que Murphy ne sait pas.

### 2.2 Exclus (plus tard, ou en attente)

- **Agenda Google et Gmail** : outil à brancher après le socle ; demande un projet Google Cloud et un consentement OAuth (administratif, pas pressé — décision du propriétaire).
- **Images et GIF générés** : la passerelle du modèle n'expose aucun modèle d'image (vérifié le 2026-11-30). À reprendre quand l'entreprise en exposera un, ou avec une autre voie.
- **Voix (TTS/STT)** : pas une priorité ; quand ce sera le moment, commencer par la voix du téléphone (gratuite, hors ligne) avant toute voix serveur.
- **Notifications** (rappels qui sortent de l'appli) : plus tard.
- **Géolocalisation** : Murphy demande la ville dans la conversation, il ne suit pas la position du téléphone.

## 3. Choix de conception

### 3.1 La personnalité

- Un seul texte de personnalité (pas de réglages à cases) : titre, contenu, enregistré par le serveur.
- Édition dans l'appli (écran « Personnalité » accessible depuis les Réglages) ; la valeur part au serveur, qui la garde en base et la place en tête de chaque requête au modèle.
- Une personnalité par défaut est fournie (Murphy tel qu'on le connaît : direct, chaleureux, un peu taquin), modifiable et réinitialisable.
- Le texte est plafonné à 4 000 caractères pour ne pas noyer les conversations.

### 3.2 La mémoire

- **Ce qui est retenu** : des faits courts et datés (« prénom : Camille », « préfère les réponses courtes »), chacun avec sa source (déclaré par le propriétaire, déduit par Murphy) et sa date.
- **Qui décide** : Murphy propose un fait quand il l'apprend ; le fait est écrit direct (pas de file d'attente à valider), mais l'appli l'affiche (« Murphy a retenu : … ») et tout est corrigeable après coup.
- **Comment il interroge** : au plus une question par réponse, et seulement si l'information manque au moment d'en avoir besoin ; jamais deux jours de suite la même.
- **Où c'est gardé** : table SQLite côté serveur, une ligne par fait ; elle ne sort jamais du serveur, et seul le résumé des faits pertinents entre dans la requête au modèle. Le sort des faits liés à une conversation supprimée est à trancher dans le plan C (les garder est le principe d'une mémoire, mais ce sera documenté et effaçable).
- **L'appli** : écran « Mémoire » (liste, corriger, supprimer, tout effacer), et un mot visible quand un fait vient d'être noté.

### 3.3 Le socle d'outils

- Déclaration des outils côté serveur (schéma des paramètres + fonction d'exécution) ; le modèle ne voit que les descriptions.
- Trois familles d'outils :
  - **lecture** (météo, heure, recherche web, lecture de la mémoire) : exécutés puis renvoyés au modèle sans arrêter la réponse ;
  - **écriture** (agenda plus tard, mémo important…) : la réponse se met en pause, l'appli montre l'action proposée et deux boutons (Faire / Annuler) ; le flux reprend avec le résultat ;
  - **échec** : un outil qui échoue renvoie l'erreur au modèle, qui s'adapte ou s'excuse — jamais de crash de la discussion.
- Chaque appel d'outil est **visible dans la discussion** (bulle discrète « Murphy regarde la météo à \[la ville\]… »), pour que l'attente s'explique.
- Le faux modèle des tests appelle des outils scénarisés : le CI continue de ne jamais joindre le vrai modèle.

### 3.4 Photos et documents

- L'appli propose appareil photo, galerie et fichiers ; la photo est **compressée** avant envoi (côté téléphone, maximum ~1 200 px, JPEG) pour limiter la charge.
- Le serveur garde la pièce jointe le temps du message (fichier sous `data/`, chemin en base) ; supprimer le message supprime le fichier, et supprimer une conversation purge les pièces jointes qui restent.
- Documents : PDF converti en texte côté serveur, plafonné (les premières pages), le reste est signalé.
- Les images vont au modèle en base64 dans la requête (l'API du modèle les accepte déjà).

### 3.5 La recherche web

- Un outil de plus sur le socle ; le choix du service est une **question ouverte** (§6) : auto-hébergé (SearXNG) pour la vie privée, ou service distant avec clé.
- Murphy cite ses sources (liens cliquables dans la réponse, comme les liens Markdown de l'étape 1).

## 4. Architecture (delta par rapport à l'étape 1)

- **`packages/shared`** : schémas des nouveaux événements de flux (`tool-start`, `tool-result`, `action-proposed`, `action-decided`), des pièces jointes et de la mémoire ; l'appli et le serveur partagent les mêmes types.
- **Serveur** :
  - registre d'outils (nom, schéma, exécution, famille lecture/écriture) ;
  - boucle d'agent : requête → appel d'outil → exécution → nouvelle requête (limitée, par exemple 8 tours) → réponse ;
  - tables : `memories` (fait, source, date, conversation d'origine), `attachments` (chemin, type, message), `settings` (personnalité) ;
  - nouvelle route `GET /personality` et `PUT /personality`, puis `GET /memory`, `PATCH /memory/:id`, `DELETE /memory/:id` ;
  - les messages acceptent des pièces jointes (multipart) ; le flux SSE reste le même canal, avec les nouveaux événements.
- **Appli** :
  - écrans « Personnalité » et « Mémoire » ;
  - bouton « + » dans la barre de saisie (photo, galerie, document) avec aperçu avant envoi ;
  - bulles d'outils et carte de confirmation (Faire / Annuler) dans le fil de discussion ;
  - la mascotte gagne un état « travaille » (loupe ?) pour les appels d'outils.

## 5. Gestion des erreurs

- Outil en échec (pas de réseau, service saturé) : le modèle reçoit l'erreur et reformule ; si l'outil essentiel échoue deux fois, réponse honnête + humeur « oups ».
- Photo trop grosse ou format inconnu : refus immédiat dans l'appli, avant l'envoi.
- Document illisible : Murphy le dit, et demande autre chose.
- Confirmation refusée : l'outil est annulé proprement, Murphy poursuit sans l'avoir fait.

## 6. Questions ouvertes (à trancher pendant l'étape)

1. **Service de recherche web** : SearXNG auto-hébergé (préférable pour la vie privée, mais à installer et maintenir) ou API distante (Brave, exa…) avec clé ? À décider avant le plan de la recherche.
2. **Modèle d'image sur la passerelle** : le propriétaire croit qu'il en existe ; la liste des modèles annoncés par l'API n'en montre aucun. À demander à l'entreprise (un modèle d'image exposé en API ouverte suffirait à brancher l'outil).
3. **Agenda Google** : créer le projet Google Cloud quand la brique sera prise (un consentement OAuth en mode « test » suffit pour un usage personnel).
4. **Actions sans confirmation** : le propriétaire pense que certaines écritures bénignes pourraient passer sans demander (la lecture, déjà, ne demande jamais). À arbitrer plus tard, outil par outil ; en attendant, toute écriture demande l'accord.
5. **Limite des pièces jointes** : taille maximale à fixer (proposition : 5 Mo par fichier, 3 fichiers par message).

## 7. Tests (TDD, comme l'étape 1)

- Socle d'outils : le faux modèle appelle un outil scénarisé (succès, échec, deux outils de suite, boucle limitée).
- Confirmation : une écriture sans accord n'exécute rien (test du serveur et de l'appli).
- Mémoire : noter, lister, corriger, supprimer ; l'injection dans la requête (le prompt contient les faits pertinents, pas les autres).
- Personnalité : sans personnalité enregistrée, la valeur par défaut part ; après modification, la nouvelle part.
- Photos : image réduite côté appli (test sur la compression), pièce jointe supprimée avec le message.
- Vision : le serveur construit bien la requête en base64 (test avec le faux modèle qui « voit »).
- Recherche web : le faux service répond, Murphy cite la source.
- E2E Maestro : un parcours avec photo (faux modèle qui lit une image ?) — à trancher à l'écriture du plan ; au minimum, un parcours d'outil météo scénarisé et un parcours de confirmation.

## 8. Découpage prévu

1. **Plan A — Personnalité** (petit, indépendant : livrable seul).
2. **Plan B — Socle d'outils + premiers outils** (météo, heure).
3. **Plan C — Mémoire complète** (questions de Murphy, écran de gestion).
4. **Plan D — Photos et documents** (y compris la purge des pièces jointes à la suppression d'une conversation).
5. **Plan E — Recherche web** (après décision sur le service).
6. **Plan F — Agenda Google** (après création du projet Google Cloud).

Chaque plan aboutit à quelque chose d'utilisable et testé sur le téléphone, comme pour l'étape 1.
