# Étape 6 — Outils du quotidien : design

Étape 6 de la [feuille de route](../plans/feuille-de-route.md). Discutée avec le propriétaire le 2026-12-07.

## But

Donner à Murphy trois outils du quotidien :

- **calculer** juste (calculs, unités, devises) ;
- tenir des **listes** (courses, tâches, idées…) ;
- poser des **rappels** et des **minuteurs** qui sonnent sur le téléphone.

Chacun peut aussi se gérer à la main dans l'appli.

## Décisions du propriétaire (2026-12-07)

**Outils retenus.** Calculs et conversions, listes, rappels et minuteurs.

**Écartés ou reportés.**

- La **météo dédiée** (Open-Meteo) est abandonnée : le propriétaire la trouve moins bonne que la recherche web, qui reste la voie de la météo.
- Mis de côté **pour plus tard**, pour qu'on s'y penche vraiment : un **briefing du matin**, des **fils d'actualité** (RSS) et le suivi des **dépenses**.

**Menu des outils, à droite.** Le menu de gauche garde les discussions. Un second menu, à droite, s'ouvre avec un bouton en haut à droite de l'écran de discussion et regroupe les outils : Listes et Rappels aujourd'hui, Cuisine et Muscu plus tard. Comme le bord droit de l'écran sert déjà au geste « Retour » d'Android, ce menu s'ouvre **par son bouton** ; il se ferme en glissant vers la droite ou en touchant à côté.

**Icônes.** Pas d'emoji : des icônes **Lucide** (bibliothèque libre, licence ISC). Elles ont le même style en traits que les icônes déjà dessinées à la main dans l'appli. Toute l'appli est homogénéisée : les icônes dessinées à la main et les signes en texte (« ＋ », « ⚙ »…) passent à Lucide.

**Listes.**

- Une entrée **« Listes »** dans le menu des outils ouvre une page avec toutes les listes.
- Un élément de liste est **juste un texte**.
- Un élément coché passe **barré en bas** de la liste. Un bouton « Vider les cochés » les retire.

**Rappels.**

- Une page **« Rappels »** à part, elle aussi dans le menu des outils.
- Un rappel est une **notification normale** : elle respecte le mode silencieux.
- Un **minuteur** sonne **comme une alarme**, même en silencieux, jusqu'à ce qu'on l'arrête.
- Les rappels peuvent **se répéter**.
- La notification porte un bouton **« Reporter »** et un bouton **« Fait »**.

**Notifications.** Elles sont **programmées par le téléphone** (notifications locales), et non envoyées par le serveur. Les notifications envoyées par le serveur passeraient par Firebase, un service de Google : c'est contraire à la règle « logiciels libres et hébergés chez soi ». Elles dépendraient aussi du PC allumé.

**Ordre de réalisation.**

1. Calculs.
2. Icônes Lucide dans toute l'appli, puis le menu des outils à droite.
3. Listes.
4. Rappels.

Maquette validée le 2026-12-07 : [`maquettes/2026-12-07-listes-rappels.html`](maquettes/2026-12-07-listes-rappels.html). Le propriétaire a validé les listes, leurs cartes dans la discussion, les rappels dans la discussion, et les notifications telles qu'Android permet de les dessiner.

## 6 a — Calculs et conversions

### L'outil `calculate`

Il prend une expression et rend le résultat.

**Moteur.** Il s'appuie sur **mathjs**, une bibliothèque libre, dans un espace restreint :

- pas d'`import`, pas de `createUnit`, pas d'`evaluate` imbriqué ;
- pas de fonctions qui touchent à l'environnement ;
- un délai et une taille d'expression bornés.

Il couvre l'arithmétique exacte, les pourcentages et les unités (« 3,5 mi en km », « 180 °F en °C »).

**Devises.** Les taux viennent du fichier quotidien public de la Banque centrale européenne : gratuit, sans compte, mis à jour vers 16 h, heure de Francfort.

- Le serveur le relit **au plus une fois par jour**, le garde en mémoire et donne **la date du taux** dans la réponse.
- Si la BCE est injoignable, il reprend le dernier taux connu en le disant. Sans aucun taux, il renvoie une erreur claire.

**Consignes.** Murphy appelle l'outil dès qu'un résultat chiffré compte, au lieu de calculer de tête.

**Bulle d'outil.** Elle affiche « Murphy calcule ».

**Erreurs.** Une expression invalide renvoie un message court au modèle, sans trace de pile.

**Tests.** Une fausse BCE sert les tests : le CI n'appelle jamais le vrai site.

## 6 b — Icônes et menu des outils

- **Lucide** (`lucide-react-native`, sur `react-native-svg` déjà présent) remplace les icônes dessinées à la main (photos, chevrons…) et les signes en texte des boutons (« ＋ Nouvelle discussion », « ⚙ Réglages »…). Les icônes restent décoratives : chaque bouton garde son étiquette pour le lecteur d'écran.
- **Menu des outils** : un tiroir à droite, ouvert par un bouton en haut à droite de l'écran de discussion (icône « grille »). Il liste les outils disponibles avec un petit compteur (« 5 à faire », « 2 aujourd'hui »). Les outils à venir n'y apparaissent qu'une fois réalisés.

## 6 c — Listes

### Données (serveur, SQLite)

- **`lists`** : `id`, `name`, `createdAt`, `updatedAt`.
  - Le nom fait au plus 40 caractères.
  - Il est unique sans tenir compte de la casse ni des accents.
- **`list_items`** : `id`, `listId`, `text`, `checked`, `position`, `checkedAt`.
  - Le texte fait au plus 120 caractères.
  - Le nettoyage des caractères invisibles est le même que pour la mémoire.
- **Plafonds** : 50 listes, 300 éléments par liste.
- **Liste fixe « À faire »** (modifié le 2026-12-20, #457). Une colonne `fixed` la marque ; un index unique partiel garantit qu'une seule liste la porte. Elle existe toujours, compte dans les 50 listes, vient en tête, et ne peut être ni renommée ni supprimée (refus en français : « La liste « À faire » est fixe : elle ne peut être ni renommée ni supprimée. », 409 sur les routes). Ses éléments se gèrent comme ceux des autres listes. C'est la seule liste que lit le briefing du matin.
  - **Migration 0028** : si une liste existante porte un nom de liste de tâches (clé sans accents ni casse : « à faire », « tâches », « tâche », « to do », « todo », « to-do », « to do list », « todo list », « to-do list », « choses à faire », « liste de tâches », « liste des tâches », « mes tâches »), elle devient « À faire » : elle est renommée et garde ses éléments et ses dates. S'il y en a plusieurs, la première dans cet ordre l'emporte (les clés étant uniques, l'ordre suffit à départager) ; les autres restent des listes normales. Sinon, « À faire » est créée vide ; sur une base qui a déjà ses 50 listes, elle fait une 51ᵉ liste, et la création d'une liste reste refusée tant qu'il y en a 50 ou plus.

### Routes

Elles sont derrière le code d'accès, comme le reste :

- lister les listes, avec le nombre d'éléments à faire ;
- lire une liste ;
- créer, renommer et supprimer une liste ;
- ajouter des éléments ;
- cocher ou décocher un élément ;
- modifier le texte d'un élément ;
- supprimer un élément ;
- **vider les cochés**.

### Outils de Murphy

- **Lire.** Les noms des listes et leurs éléments arrivent au modèle comme **texte non fiable** : même encadrement que la mémoire, puisqu'un élément peut venir d'une page web.
- **Agir directement**, sans confirmation, parce que c'est réversible et local :
  - créer une liste ;
  - ajouter des éléments ;
  - cocher, décocher ;
  - retirer un élément ;
  - renommer.
- **Retrouver une liste.** Murphy la trouve par son nom, sans tenir compte de la casse ni des accents. « Ajoute du lait aux courses » vise la liste « Courses ». Si aucune liste ne correspond, il le dit au lieu d'en créer une en silence.
- **Supprimer une liste entière.** C'est une **proposition** sur la confirmation asynchrone existante : une carte à confirmer, comme pour les issues.
- **« À faire »** (modifié le 2026-12-20, #457). Sans liste nommée, Murphy réfléchit à la nature de l'élément : il lit les listes existantes si besoin et range l'élément dans celle qui lui correspond (« ajoute Dune », « note le film Dune » vont dans Films si cette liste existe). « À faire » est le choix par défaut, pour une vraie chose à faire quand aucune autre liste ne correspond (« ajoute appeler le plombier », « note qu'il faut que je… »). En cas de doute entre plusieurs listes, il demande au lieu de deviner. Une demande avec une heure (« rappelle-moi à 18 h… ») reste un rappel. Murphy ne renomme ni ne propose de supprimer « À faire » : l'outil refuse, en français, et il l'explique au propriétaire.
- **Dans la discussion**, chaque action sur une liste affiche une petite carte (« Ajouté à Courses : lait, œufs ») avec un lien vers la liste.

### Appli

**Menu des outils.** L'entrée « Listes », avec le nombre d'éléments à faire.

**Page « Listes ».**

- Les listes, avec le nombre d'éléments restant à faire ; « À faire » en tête (modifié le 2026-12-20, #457).
- Le bouton « Nouvelle liste ».

**Page d'une liste.**

- Le champ d'ajout en haut.
- Les éléments à faire, puis les éléments cochés, barrés, en bas.
- Le bouton « Vider les cochés ».
- Un appui long sur un élément pour le modifier ou le supprimer.
- Le menu de la liste pour la renommer ou la supprimer, avec confirmation. « À faire » n'a pas ce menu (modifié le 2026-12-20, #457).

**Synchronisation.** La page relit la liste à l'affichage et après chaque action de Murphy, comme les Réglages relisent l'agenda.

## 6 d — Rappels et minuteurs

### Données (serveur, SQLite)

**`reminders`** :

- `id`, `text` (au plus 120 caractères), `dueAt` (instant UTC), `timeZone` (celui du serveur) ;
- `repeat`, qui vaut :
  - `none` ;
  - `daily` ;
  - `weekly`, avec les jours de la semaine ;
  - `monthly`, avec le jour du mois ; le 31 tombe le dernier jour des mois plus courts ;
- `status` (`active`, `done`, `cancelled`), `doneAt`.

Un rappel répété garde son `dueAt` sur la **prochaine occurrence**. « Fait » ou l'heure passée le font avancer à la suivante.

**`timers`** : `id`, `label` (facultatif), `endsAt`, `status` (`running`, `done`, `cancelled`).

### Outils de Murphy

- Créer un rappel, avec ou sans répétition.
- Lister les rappels et les minuteurs.
- Annuler un rappel.
- Lancer et annuler un minuteur.

Ils agissent **directement**, sans carte de confirmation : rien ne sort de l'appli et tout se défait. La discussion montre une carte du rappel créé (texte, date et heure, répétition) avec un bouton **« Annuler »**.

**Heures ambiguës.** Murphy demande une précision plutôt que de deviner (« ce soir » sans heure, par exemple). Une heure déjà passée aujourd'hui vise demain, et Murphy le dit.

### Programmation sur le téléphone

- **Synchronisation.** L'appli relit les rappels et les minuteurs actifs dans plusieurs cas :
  - au démarrage ;
  - au retour au premier plan ;
  - après chaque réponse de Murphy qui en a créé ou changé ;
  - après chaque action dans la page Rappels.

  Elle aligne alors les notifications programmées dans Android (avec `expo-notifications`) : elle ajoute celles qui manquent, retire les annulées et déplace celles qui ont changé.
- **Rappels répétés.** L'appli programme les occurrences des 30 prochains jours, puis complète à chaque synchronisation.
- **Rappel.** C'est une notification normale, sur son propre canal : son et vibration du téléphone, et le mode silencieux est respecté. Elle porte trois boutons :
  - **« Dans 10 min »** et **« Dans 1 h »**, pour reporter ;
  - **« Fait »**.

  Ces boutons agissent sans ouvrir l'appli. L'action est envoyée au serveur dès qu'il est joignable, et mise en attente sinon. Toucher la notification ouvre la page Rappels.
- **Minuteur.** Il a un canal d'**alarme** : flux audio « alarme », qui sonne en mode silencieux. La notification porte un bouton **« Arrêter »**.
  - « Jusqu'à ce qu'on l'arrête » : si Expo ne permet pas une sonnerie qui se répète proprement, la sonnerie dure environ **une minute**. Cette limite est à vérifier pendant la réalisation et à signaler au propriétaire.
- **Autorisations.** À la première création d'un rappel, l'appli demande l'autorisation des notifications. Si Android l'exige, elle demande aussi celle des alarmes exactes, en expliquant pourquoi. Si l'autorisation est refusée, la page Rappels le dit et mène aux paramètres du téléphone.
- **Ce qui n'est pas couvert.** Un rappel créé ailleurs que depuis l'appli (aucun cas aujourd'hui) ne sonne qu'à la prochaine ouverture de l'appli.

### Page « Rappels »

Elle montre, de haut en bas :

1. les minuteurs en cours, avec un compte à rebours et un bouton « Arrêter » ;
2. les rappels à venir, triés par date, avec leur répétition ;
3. les rappels passés ou faits, repliés.

On y crée un rappel, on le modifie (texte, date et heure avec les sélecteurs natifs, répétition) et on l'annule.

## Sécurité et confidentialité

- **Données.** Les listes et les rappels sont des données personnelles : ils restent dans la base du serveur, derrière le code d'accès, et ne vont dans aucun journal.
- **Texte non fiable.** Le texte des listes et des rappels va au modèle comme texte non fiable.
- **Notifications.** Elles affichent le texte du rappel sur l'écran verrouillé, comme les rappels d'Android. Le masquer reste un réglage d'Android.
- **Expressions de calcul.** Elles sont évaluées dans l'espace restreint de mathjs. Rien n'est jamais évalué en JavaScript.

## Tests

Le TDD habituel s'applique :

- le faux modèle des tests pour Murphy ;
- une fausse BCE pour les devises.

Pour les notifications, les tests unitaires vérifient ce que l'appli demande à Android : programmation, annulation, boutons. Les parcours Maestro couvrent les pages Listes et Rappels et les cartes dans la discussion. Ils ne vérifient pas la sonnerie elle-même.

## Hors périmètre

- Le briefing du matin, les fils d'actualité et les dépenses (plus tard, voir plus haut).
- Le partage d'une liste avec quelqu'un d'autre.
- Les rappels liés à un lieu.
- Les notifications envoyées par le serveur.
