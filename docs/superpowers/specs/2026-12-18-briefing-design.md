# Briefing du matin — design

Validé par le propriétaire le 2026-12-18. Maquette validée : [maquette](maquettes/2026-12-18-briefing.html) (PR #382), avec le conseil en texte simple (pas d'encadré).

## But

Chaque matin, Murphy prépare la journée du propriétaire en quelques lignes : météo, agenda, séance d'entraînement, rappels et listes, puis un ou deux conseils s'il en voit.

## Décisions

- **Contenu** : météo, agenda du jour, séance du jour, rappels du jour, éléments non cochés de la liste fixe « À faire ». Les rubriques vides sont omises.
- **Listes** (modifié le 2026-12-20, #457) : le briefing ne lit plus que la liste fixe « À faire ». Les autres listes (Films, Courses…) n'en sont pas : elles ne sont pas toutes des choses à faire.
- **Forme** : une ligne par rubrique, son nom en gras, puis 1 ou 2 conseils en texte simple quand Murphy en voit (« Pluie à midi : ta course passe mieux ce soir. »). Pas de rendu spécial dans l'appli.
- **Moment** : une notification locale chaque jour à une heure réglable (7 h 30 par défaut), avec un interrupteur pour la couper.
- **Endroit** : une discussion par jour, « Briefing du vendredi 18 décembre ». Le propriétaire peut y répondre comme dans toute discussion.
- **Rédigé au toucher** : la notification ne contient pas le briefing. La toucher ouvre la discussion du jour et lance un tour de Murphy, qui lit les données à ce moment-là.
- **Une fois par jour** : si la discussion du jour existe déjà, la notification et le menu la rouvrent sans relancer Murphy.
- **Météo** : la ville est celle que Murphy connaît par sa fiche mémoire. S'il ne la connaît pas, il omet la météo et demande la ville à la fin (« Dis-moi ta ville et je te donnerai la météo chaque matin. »), puis la retient avec l'outil `memory`.
- **Rattrapage** : une entrée « Briefing du jour » (icône Lucide `sunrise`) en tête du menu des outils ouvre le briefing du jour, ou le fait rédiger s'il n'existe pas.

## Ce que voit le propriétaire

1. **Réglages** : une ligne « Briefing du matin » sous « Agenda Google », avec l'heure à droite (« 7 h 30 ») ou « Désactivé ». Elle ouvre l'écran « Briefing du matin ».
2. **Écran « Briefing du matin »** : interrupteur « Briefing chaque matin », ligne « Heure » qui ouvre le sélecteur d'heure natif (grisée quand le briefing est coupé), texte d'explication : « Chaque matin, Murphy te prépare ta journée : météo, agenda, séance, rappels et listes. Touche la notification pour l'ouvrir. »
3. **Notification** : titre « Briefing du matin », texte « Touche pour que Murphy prépare ta journée. », canal des rappels.
4. **Discussion** : « Murphy réfléchit… » pendant la lecture des données, puis le briefing en Markdown.

## Architecture

Le mécanisme est celui du bilan de la semaine de l'entraînement (#336) : une notification locale programmée par le téléphone, un tour lancé par l'appli et une consigne écrite par le serveur. Ce mécanisme est aujourd'hui propre à l'entraînement : le briefing a ses propres schéma, route et table, et réutilise les briques de fond (colonne `prompt` de la réponse, `promptNote`, `replyInConversation`).

### Partagé (`packages/shared`)

- `briefingSettingsSchema` : `{ enabled: boolean, time: "HH:MM" }`, défaut `{ enabled: true, time: "07:30" }`.
- `briefingTurnRequestSchema` : `{ date: "YYYY-MM-DD" }`, le jour local du téléphone (comme les phrases d'accueil).

### Serveur

- **Réglages** : rangés dans la table `settings` (clé `briefing`), lus et écrits par `GET` et `PUT /briefing/settings`. Une valeur absente ou illisible donne le défaut.
- **Discussion du jour** : une table `briefing_conversations` (`day` unique → `conversation_id`, cascade à la suppression de la discussion). `POST /briefing/conversation` avec `{ date }` crée ou retrouve la discussion du jour ; le titre « Briefing du vendredi 18 décembre » est posé à la création (pas de titre généré). Une date à plus d'un jour de celle du serveur est refusée (400), comme pour les phrases d'accueil.
- **Tour** : `POST /conversations/:id/briefing-turn` lance la réponse, seulement dans une discussion de briefing (409 sinon). La consigne est refusée si elle a déjà reçu une réponse complète (409 `ALREADY_ANSWERED`, comme pour l'entraînement) ; une réponse incomplète est régénérée.
- **Consigne** (en français, dans le code, insérée par `promptNote`) : rédiger le briefing du jour indiqué ; lire l'agenda (`calendar_events`), la séance (`training_read`, partie `week`), les rappels (`reminders`, action `list`, ceux qui sonnent ce jour-là) et la liste « À faire » (`lists`, action `read`, ses éléments à faire seulement ; aucune autre liste, modifié le 2026-12-20, #457) ; chercher la météo de la ville de la fiche mémoire avec `web_search` ; une ligne par rubrique, nom en gras, rubriques vides omises ; 1 ou 2 conseils seulement s'ils sont utiles ; sans ville connue, omettre la météo et la demander à la fin. La consigne ne contient que la date : aucun texte de l'utilisateur.
- **Ce qui manque** : agenda Google déconnecté, la rubrique est omise et Murphy le dit en une phrase ; recherche web en échec, pas de météo ; aucune autre erreur n'empêche le briefing.

### Appli

- **Écran** `app/briefing-settings.tsx` et ligne des Réglages ; l'heure passe par le sélecteur natif déjà utilisé par l'agenda et les rappels.
- **Notification** : `alignBriefing()` (comme `alignWeekReview`) programme une notification quotidienne `identifier: 'morning-briefing'`, `data: { murphy: 'briefing' }`, à l'heure des réglages, ou l'annule si le briefing est coupé. Elle tourne au démarrage, au retour au premier plan et après un changement de réglage.
- **Toucher** : `respond.ts` reconnaît `murphy === 'briefing'` et appelle `openBriefing()` : `POST /briefing/conversation` avec le jour local, puis `startTurn` (sauf si la discussion a déjà son briefing), rafraîchissement de la liste et navigation vers la discussion. Échec : une alerte « Briefing du matin ».
- **Menu des outils** : l'entrée « Briefing du jour » appelle le même `openBriefing()`.

## Tests

- Serveur : réglages (défaut, lecture, écriture, valeur illisible), discussion du jour (création, reprise, titre, date refusée), tour (consigne, 409 hors briefing, `ALREADY_ANSWERED`, régénération), avec le faux modèle.
- Appli : alignement de la notification (activé, coupé, heure changée), écran de réglage, toucher de la notification, entrée du menu.
- Parcours Maestro : régler l'heure dans les Réglages, ouvrir « Briefing du jour » depuis le menu, voir le briefing du faux modèle, rouvrir sans nouveau tour.

## Hors de l'étape

- Briefing préparé à l'avance par le serveur (approche B, écartée).
- Encadré spécial pour le conseil.
- Heures différentes en semaine et le week-end.
- Position du téléphone pour la météo.

## Essai réel

Avec un nouvel APK : régler le briefing à dans 2 minutes, toucher la notification, vérifier les rubriques (agenda, séance, rappels, listes, météo) ; le toucher de nouveau rouvre la même discussion sans nouveau tour ; couper le briefing, plus de notification le lendemain.
