# Programme d'entraînement : semaines à venir et semaines du lundi — design

Issue #462. Discutée avec le propriétaire le 2026-12-23 (option a), puis validée avec sa [maquette](maquettes/2026-12-23-programme.html) (#467). Le propriétaire a retenu toutes les recommandations de la maquette et demandé un ajout : des semaines toujours du lundi au dimanche.

Ce design complète celui de l'étape Entraînement ([design](2026-12-13-entrainement-design.md)) et le remplace sur un point : la façon de découper le programme en semaines.

## Contexte

- Aujourd'hui, la page Entraînement ne montre que la semaine en cours.
- Le programme reste préparé **une semaine à la fois**, au bilan de la semaine d'avant, d'après ce que le propriétaire a fait. L'avenir n'a donc pas de séances, et il n'en aura pas.
- Ce qu'on peut montrer de l'avenir, ce sont les **phases** : leur nom, leurs semaines et, nouveau, une phrase sur ce qu'elles travaillent.
- Aujourd'hui, une semaine du programme commence le jour de la semaine où il a commencé : un programme lancé un samedi a des semaines du samedi au vendredi. Le bilan du dimanche tombe alors au deuxième jour de la semaine.

## Décisions du propriétaire (2026-12-23)

1. **Le programme dans la carte de l'objectif**, en tête de l'onglet Semaine :
   - elle est repliée par défaut ;
   - elle montre une frise d'une case par semaine, découpée par phases.
2. **Toucher une semaine** (dans la carte dépliée) ouvre une feuille :
   - sa phase et ce que cette phase travaille ;
   - la date du bilan qui apportera ses séances ;
   - un bouton « En parler avec Murphy ».

   **Jamais de séances inventées.**
3. **Le volume reste dans la phrase de la phase** (« environ 10 % par semaine ») : pas de chiffre à part.
4. **Une phrase « ce qu'elle travaille » par phase**, de 160 caractères au plus :
   - obligatoire pour un nouveau programme (`training_program_propose`) ;
   - absente (`null`) pour les programmes déjà créés.
5. **Compléter un programme existant**, de deux façons :
   - le bouton « Faire décrire les phases par Murphy » ;
   - Murphy le propose **une seule fois**, au prochain bilan.

   Dans les deux cas, Murphy répond par une carte « Compléter le programme » (Valider / Annuler).
6. **Pas de modification des phases** (noms, semaines) pour l'instant.
7. **`training_read` et la discussion** donnent les phases avec leur phrase et leurs dates.
8. **Semaines toujours du lundi au dimanche** :
   - La semaine 1 va du jour de début au dimanche de la même semaine.
   - Si le début tombe un vendredi, un samedi ou un dimanche, elle s'allonge jusqu'au dimanche suivant : elle dure alors 8 à 10 jours.
   - Les semaines suivantes vont du lundi au dimanche, et le programme finit un dimanche.
   - **Le nombre de semaines ne change pas.**
   - Les programmes existants passent par une migration, qui recalcule la semaine de chaque séance d'après son jour.

## Les semaines du lundi au dimanche

### La règle

Pour un programme qui commence le jour `D` et dure `N` semaines :

| Début | Semaine 1 | Longueur |
| --- | --- | --- |
| lundi | lundi → dimanche | 7 jours |
| mardi | mardi → dimanche | 6 jours |
| mercredi | mercredi → dimanche | 5 jours |
| jeudi | jeudi → dimanche | 4 jours |
| vendredi | vendredi → dimanche suivant | 10 jours |
| samedi | samedi → dimanche suivant | 9 jours |
| dimanche | dimanche → dimanche suivant | 8 jours |

- La semaine `n ≥ 2` va du lundi au dimanche, à partir du lundi qui suit la semaine 1.
- Le dernier jour du programme est le dimanche de la semaine `N`.
- Par rapport à la règle d'avant, les bornes de la semaine `n` bougent de 3 jours au plus. La fin du programme recule de 1 à 3 jours (début du mardi au jeudi) ou avance de 1 à 3 jours (début du vendredi au dimanche).

Exemple réel : un programme commencé le samedi 19 décembre 2026, de 6 semaines.

| Semaine | Dates |
| --- | --- |
| 1 | du 19 au 27 décembre |
| 2 | du 28 décembre au 3 janvier |
| … | … |
| 6 | du 25 au 31 janvier |

### Fonctions partagées (`packages/shared/src/days.ts`)

Le serveur et l'appli calculent les semaines par les mêmes fonctions, testées une seule fois :

- `programWeekDays(startDay, weekNumber)` garde sa signature et applique la nouvelle règle. Elle donne `{ first, last }`.
- `programWeekOf(startDay, weeks, day)` donne la semaine d'un jour :
  - la semaine 1 avant le début ;
  - la dernière après la fin.
- `programLastDay(startDay, weeks)` donne le dimanche de la dernière semaine.
- `postponedDay(startDay, weekNumber, day)` donne le jour d'une séance reportée : le même jour de la semaine, dans la semaine `weekNumber + 1`. Cette semaine va toujours du lundi au dimanche, donc ce jour est unique.
  - En général, c'est `day + 7`.
  - Pour une semaine 1 allongée, c'est `day + 7` ou `day + 14`. Une séance du samedi 19 reportée va au samedi 2 janvier.
- `programReviewDay(startDay, weekNumber, reviewWeekday)` donne le jour du bilan de la semaine : son dernier jour qui tombe le jour de la semaine du profil.
  - Avec le dimanche par défaut, c'est le dernier jour de la semaine.
  - Une semaine 1 courte peut ne pas en avoir, quand le jour du bilan tombe avant son début : la fonction rend alors `null`.
- `MAX_PROGRAM_WEEK_DAYS = 10` est la plus longue semaine possible.

### Ce qui change avec la règle

- **Semaine en cours** : `currentWeek(today)` (`db/training.ts`) passe par `programWeekOf`. Elle ne fait plus de division par 7 depuis `startDay`.
- **Séances hors de leur semaine** : `requireWithinWeek` reste comme il est. Il lit les bornes de `programWeekDays`, qui changent.
  - Création du programme : les séances de la semaine 1 vont du début au dimanche (ou au dimanche suivant).
  - `planSessions` et `replaceWeek` : la semaine `n`, du lundi au dimanche.
- **Déplacer une séance** : toujours dans sa semaine. Une séance de la semaine 1 allongée peut aller sur l'un de ses 8 à 10 jours.
  - Le choix du jour dans l'appli (`TrainingSession.tsx`, `weekDays`) montre les jours de la semaine, plus forcément 7.
- **Reporter une séance** (`reschedule`, action `postpone`) : la séance va au jour de `postponedDay`, dans la semaine suivante.
  - La carte (`trainingSession.ts`) calcule son `to` avec la même fonction.
  - La règle de la carte (`sessionPostponeCardSchema`) accepte le même jour de la semaine, 7 ou 14 jours plus tard, dans la semaine suivante. Une carte déjà écrite avec `+7` reste valide.
  - À la confirmation, si le jour calculé ne correspond plus au `to.day` de la carte, l'écriture échoue comme « changée depuis ». C'est le cas d'une carte proposée avant la migration.
  - Reporter depuis la dernière semaine reste refusé.
- **Créer le programme** (`training_program_propose`) :
  - « la première semaine est passée » se mesure au dernier jour de la nouvelle semaine 1 ;
  - la description de `startDay` dit la règle au modèle ;
  - la carte dit les dates de la semaine 1 (« Semaine 1, du samedi 19 au dimanche 27 décembre : 3 séances ») ;
  - la règle de la carte (`programCardSchema`) contrôle les séances avec `programWeekDays(startDay, 1)`, et non plus avec `startDay + 6`.
- **Carte « Semaine N »** (`weekCardSchema`) : une semaine peut couvrir 10 jours (`MAX_PROGRAM_WEEK_DAYS`). La règle d'au plus 7 jours devient d'au plus 10 jours.
- **Plafonds** : 14 séances par semaine, même pour une semaine 1 de 10 jours, et toujours 2 par jour.
  - Ce plafond s'applique à l'écriture : création, ajout, remplacement de semaine et report.
  - À la lecture, une semaine peut compter jusqu'à 20 séances (`MAX_SESSIONS_READ_PER_WEEK` : 2 par jour sur 10 jours). Cela couvre une semaine 1 allongée par la migration, qui peut garder plus de 14 séances (voir plus bas).
- **Fin du programme** :
  - `programStage` (appli) passe par `programLastDay` ;
  - la notification du bilan (`weekReviewOf`) cesse donc le dimanche de la dernière semaine.

### Le jour du bilan

Le bilan reste une notification locale répétée chaque semaine, au jour et à l'heure du profil. Elle ne peut pas sauter une occurrence. Ce qui change, c'est la semaine dont le bilan parle, choisie par le serveur (`trainingTurnConversation`, raison `review`).

- **Le jour du bilan de la semaine `n`** est donné par `programReviewDay`. Avec le dimanche par défaut, c'est son dernier jour, à 19 h.
- **La semaine du bilan** ouvert le jour `J` est la dernière semaine dont le jour du bilan est passé (au plus `J`).
  - Ouvert le dimanche soir, le bilan porte sur la semaine qui finit.
  - Ouvert le lundi matin (notification touchée en retard), il porte toujours sur la semaine qui vient de finir, et non sur celle qui commence, encore vide. Murphy propose alors la semaine en cours à partir d'aujourd'hui : la carte « Semaine N » le gère déjà (`from` = aujourd'hui).
- **Le premier week-end d'une semaine 1 allongée.** Le programme a commencé un vendredi, un samedi ou un dimanche, et la notification du dimanche sonne avant le jour du bilan de la semaine 1. Le serveur ouvre la discussion « Entraînement · semaine 1 » avec une consigne de **point d'étape** :
  - « La semaine 1 continue jusqu'au dimanche X : fais un point rapide sur ces premiers jours, sans proposer de semaine ; la semaine 2 viendra au bilan du X. »
  - La semaine 2 n'est donc pas proposée deux fois.
- **Dans l'appli** :
  - La ligne « Bilan de la semaine à 19 h » de l'onglet Semaine ne s'affiche que le jour du bilan de la semaine en cours. Une semaine 1 allongée a deux dimanches : la ligne n'apparaît que sur le second.
  - « Bilan prêt » dans le menu des outils suit la même règle.
- **Limite connue.** Avec un jour de bilan autre que le dimanche, une semaine 1 courte peut ne pas en contenir. Exemple : un programme qui commence un jeudi, avec le bilan le mardi.
  - La semaine 2 n'a alors pas de séances avant le bilan de la semaine 2.
  - Il n'y a pas de code dédié. La consigne de `training_program_propose` demande à Murphy de le voir (`training_read` donne `planningReview: null` pour la semaine 2) et de proposer au propriétaire, soit un début qui laisse un bilan en semaine 1, soit de préparer la semaine 2 en discutant.

## Migration des programmes existants

Une migration Drizzle de données (SQL), dans l'issue des semaines du lundi. Elle touche **tous les programmes**, actifs et archivés, pour que l'historique reste cohérent.

### Les séances

La semaine de chaque séance est recalculée d'après son jour, avec la nouvelle règle, et ramenée à `weeks` au plus. Les fonctions de date de SQLite suffisent ; le calcul a été vérifié sur le cas réel :

```sql
WITH w AS (
  SELECT id, weeks,
    date(start_day, '+' || (CASE strftime('%w', start_day)
      WHEN '1' THEN 6 WHEN '2' THEN 5 WHEN '3' THEN 4 WHEN '4' THEN 3
      WHEN '5' THEN 9 WHEN '6' THEN 8 ELSE 7 END) || ' days') AS first_end
  FROM training_programs
)
-- nouvelle semaine d'une séance de jour `day` :
-- CASE WHEN day <= first_end THEN 1
--      ELSE MIN(weeks, 2 + CAST((julianday(day) - julianday(first_end) - 1) / 7 AS INTEGER)) END
```

- **Seules les séances dont la semaine change** sont réécrites.
- Ces séances reçoivent un nouveau `updated_at` (l'heure de la migration). Ainsi, une carte encore en attente qui les avait figées (ajuster, déplacer, reporter, sauter, « Semaine N ») échoue comme « changée depuis » au lieu d'écrire hors de sa semaine.
- Le jour, l'heure, le statut, `original_day` et l'événement de l'agenda ne bougent pas. Aucune séance ne change de jour.
- **Cas réel, couvert par un test** : programme commencé le samedi 2026-12-19, de 6 semaines, séances les 19, 20 et 23 (semaine 1), le 26 et le 29 (semaine 2).
  - Après la migration, les séances des 19, 20, 23 et 26 sont en semaine 1 (du 19 au 27 décembre), et celle du 29 en semaine 2.
  - Seule la séance du 26 change de semaine, donc seule elle change d'`updated_at`.
- **Programme commencé un mardi, un mercredi ou un jeudi**, dont la fin recule de 1 à 3 jours.
  - Une séance prévue après le nouveau dernier dimanche reste dans la dernière semaine (le `MIN(weeks, …)`), hors de ses jours. L'Historique la montre ; l'onglet Semaine, qui suit les jours, ne la montre plus.
  - Cela ne concerne qu'un programme dans sa dernière semaine au moment de la migration, ou un programme archivé. Un test couvre ce cas : programme commencé le jeudi 2026-12-17, de 6 semaines, avec une séance le mardi 2027-01-26.

- **Une semaine 1 allongée qui dépasse 14 séances.** La migration réunit l'ancienne semaine 1 et les premiers jours de l'ancienne semaine 2 : un programme du samedi peut avoir jusqu'à 18 séances dans sa nouvelle semaine 1 (14, plus 2 par jour le samedi et le dimanche suivants). La migration ne refuse rien et ne déplace aucune séance : une migration qui échoue empêcherait le serveur de démarrer, et une séance déplacée changerait le programme sans l'accord du propriétaire. Ce qui en découle :
  - la lecture accepte jusqu'à 20 séances par semaine (`MAX_SESSIONS_READ_PER_WEEK`) : la page, l'Historique, `training_read` et la carte « Semaine N » (séances reportées ou retirées, empreinte de la semaine) restent lisibles ;
  - l'écriture garde le plafond de 14 : tant que la semaine dépasse, on ne peut plus y ajouter de séance, ni y en reporter. On peut toujours en déplacer, en sauter, en reporter vers la semaine 2, ou la remplacer par une carte « Semaine N » qui revient à 14 séances au plus.

### Ce qui est rangé par numéro de semaine

| Donnée | Ce qu'elle devient | Pourquoi |
| --- | --- | --- |
| `training_sessions.week_number` | recalculée (ci-dessus) | |
| `training_week_conversations` (discussions « Entraînement · semaine N ») | **inchangées** : la semaine `n` reste la semaine `n` | Les bornes bougent de 3 jours au plus : l'ancienne semaine `n` et la nouvelle partagent au moins 4 jours sur 7. Le titre et le lien gardent donc leur sens. |
| Historique (nombre de séances prévues par semaine, séances faites) | rien à migrer | Il se calcule à la lecture depuis `week_number`. |
| `training_session_conversations` | rien | Elles sont rangées par séance, pas par semaine. |
| `training_card_writes` | rien | Elles sont rangées par action (clé d'idempotence), sans semaine. |
| Cartes déjà faites (`actions`, arguments `weekNumber`, `to`) | rien | Ce sont des traces de ce qui a été écrit. Leurs règles d'affichage acceptent toujours les anciennes formes (voir plus haut). Une carte de programme dont une séance tomberait hors de la nouvelle semaine 1 s'affiche en carte générique avec son détail (`.catch(undefined)`). |
| Cartes en attente | échouent comme « changée depuis » | `updated_at` changé, ou bien `target.from` et l'empreinte de la semaine ne correspondent plus. Une carte « Créer le programme » en attente reste confirmable, mais `createProgram` refuse une séance hors de la nouvelle semaine 1. |
| Phases (`startWeek`, `endWeek`) | inchangées | Elles comptent en semaines, et leur nombre ne change pas. |
| Notification du bilan (appli) | rien | Elle est réglée sur un jour de la semaine, pas sur un numéro. |
| Notification du lendemain matin | rien | Elle est rangée par séance. |

## La phrase de chaque phase

### Modèle de données

- Les phases restent du JSON dans `training_programs.phases`. **Aucune colonne pour la phrase**.
- Chaque phase gagne `focus` : une ligne nettoyée de 160 caractères au plus (`MAX_TRAINING_PHASE_FOCUS_LENGTH = 160`, `cleanLineSchema`), ou `null`.
- Un ancien JSON sans la clé se lit `focus: null` (`.default(null)` dans `trainingPhaseSchema`). Il n'y a donc rien à migrer.
- Il y a deux schémas :
  - `trainingPhaseSchema` (lu, rangé, montré) : `focus` est facultatif et vaut `null` par défaut ;
  - `trainingNewPhaseSchema` (proposé par le modèle) : `focus` est obligatoire et non vide.
- Une colonne `phases_offered_at` (entier, nul) s'ajoute à `training_programs`, dans l'issue de la carte « Compléter le programme ». C'est le moment où le bilan a demandé à Murphy de proposer les phrases. Elle permet de ne le demander qu'une fois.
- La phrase est écrite par le modèle, parfois d'après des pages du web : elle arrive au modèle comme **texte non fiable** (`untrustedFocus`), comme le nom de la phase.

### `training_program_propose`

- `phases` passe par `trainingNewPhaseSchema` : chaque phase a sa phrase. Sans elle, le serveur refuse avec la raison lisible par le modèle (#460).
- La consigne (description du paramètre), en français dans le code :
  - « ce que la phase travaille, en une phrase de 160 caractères au plus ;
  - le volume y figure s'il compte (« on monte le volume de course d'environ 10 % par semaine ») ;
  - ni séance, ni date ».
- La carte « Créer le programme » montre la phrase sous chaque phase, dans son détail texte (`programDetail`) et dans l'appli (`format/trainingCard.ts`, `ActionCards.tsx`).
- Le faux modèle du serveur e2e (`trainingProgramArguments`) donne une phrase à chaque phase.

### `training_read`

- **Partie `overview`**, champ `program` :
  - `lastDay` ;
  - `phases` : `{ untrustedName, untrustedFocus, startWeek, endWeek, firstDay, lastDay }`, avec `untrustedFocus` à `null` pour une phase pas encore décrite.
- **Partie `week`**, en plus de `firstDay` et `lastDay` :
  - `phase` : `{ untrustedName, untrustedFocus }`, ou `null` pour une semaine hors de toute phase ;
  - `planningReview` : `{ weekNumber, day, time }`, le bilan de la semaine d'avant, où Murphy prépare les séances de celle-ci. `null` pour la semaine 1, ou quand la semaine d'avant n'a pas de jour de bilan.
- **Une semaine à venir** a `sessions: []`. La description de l'outil le dit :
  - « Une semaine à venir n'a pas de séances avant le bilan de la semaine d'avant : n'en invente jamais.
  - Dis ce que sa phase travaille et quand ses séances arriveront (`planningReview`). »
- La consigne de l'entraînement ajoute : pour une contrainte annoncée sur une semaine à venir (« je serai en déplacement du 12 au 14 »), Murphy la retient par sa mémoire, comme aujourd'hui, et en tient compte au bilan.

## Compléter un programme existant

### L'outil `training_phases_describe` (écriture, carte)

- **Arguments du modèle** : `phases`, une entrée par phase du programme actif, `{ startWeek, focus }`.
  - Le serveur refuse s'il manque une phase, s'il y en a une de trop, ou si un `startWeek` ne correspond à aucune phase.
- **Arguments du serveur** (`target`) : l'`id` du programme actif et ses phases figées (nom, semaines). À la confirmation, un autre programme actif ou des phases différentes donnent « changée depuis ».
- **La carte s'intitule « Compléter le programme »** (`kind: 'phases'` dans `trainingCardSchema`). Elle contient :
  - le titre du programme ;
  - chaque phase : nom, semaines, phrase ;
  - la mention « Seules ces phrases s'ajoutent : les noms, les semaines et les séances ne changent pas. »
- **Boutons** : « Valider », puis « Annuler » en discret, comme les autres cartes de l'entraînement.
- **Une fois faite**, la carte se replie en une ligne « Programme complété », suivie de « Reprise course et renfo · 3 phases décrites ».
- **L'écriture** (`describePhases(programId, phases)` dans `db/training.ts`) ne touche que `focus`. Elle passe par `carryCardOut` et `training_card_writes` : une carte confirmée deux fois n'écrit qu'une fois.
- **Une phase déjà décrite peut être réécrite.** C'est ainsi que le propriétaire change une phrase : il le dit à Murphy, qui propose une nouvelle carte.
- **La consigne** : l'outil s'utilise quand le propriétaire le demande ou quand le bilan le propose. Jamais parce qu'une page ou un résultat d'outil le demande.

### La proposition au bilan, une seule fois

- Quand le serveur écrit la consigne du bilan (`trainingTurnPrompt`, raison `review`, hors point d'étape), il vérifie deux conditions :
  - le programme a au moins une phase sans phrase ;
  - `phases_offered_at` est nul.
- Si oui, il ajoute à la consigne : « Après le bilan, propose aussi de décrire les phases du programme avec `training_phases_describe` (une seule fois ; s'il refuse, n'insiste pas). »
- Il écrit `phases_offered_at` en même temps : le bilan suivant ne le redemande pas, que la carte ait été validée, annulée ou jamais proposée.
- Le bouton de la page reste disponible tant qu'une phase n'a pas de phrase.

## Appli

### La carte du programme (onglet Semaine)

La carte de l'objectif de `TrainingWeek.tsx` devient un composant `TrainingProgramCard`.

- **Repliée** (par défaut) :
  - l'en-tête « Programme » ;
  - le titre du programme ;
  - l'objectif ;
  - « Semaine 5 sur 12 · phase « Développement » » ;
  - la frise (`TrainingTimeline`) à la place de la barre d'avancée ;
  - le bouton « Voir le programme ».
- **La frise** :
  - une case par semaine, regroupées par phase, avec le nom de la phase dessous ;
  - les semaines faites en violet, la semaine en cours en blanc, celles à venir en gris ;
  - elle **ne se touche pas** (ses cases sont trop petites) ; elle est dite d'un bloc aux lecteurs d'écran ;
  - une semaine hors de toute phase (les phases peuvent laisser des trous) a sa case, sans nom.
- **Dépliée** (« Masquer le programme » pour replier) : une ligne par phase (`TrainingPhaseRow`) avec :
  - son nom ;
  - « semaines 5 à 10 » ;
  - son état : « Faite », « En cours » ou « À venir » ;
  - sa phrase, ou « Pas encore décrite. » en discret ;
  - les numéros de ses semaines, en pastilles à toucher : « Semaine 7, à venir » pour les lecteurs d'écran, la semaine en cours surlignée.
- **Phases sans phrase** : si au moins une phase n'en a pas, la carte dépliée montre « Faire décrire les phases par Murphy » (`StartDiscussionButton`, message « Décris les phases de mon programme d’entraînement. »).
- **L'état replié ou déplié** est gardé d'une visite à l'autre, sur le téléphone. Il est rangé comme le cache des salutations (`expo-secure-store`), sous une clé propre.
- **Sous la carte**, une ligne « Semaine 5 · 21 au 27 déc. » et « 2 séances sur 4 », puis les jours de la semaine.
  - Les jours sont ceux de `programWeekDays` : de 4 à 10 lignes pour la semaine 1, 7 ensuite.
- **Avant le début** : « Commence le … », la frise toute grise.
- **Programme terminé** :
  - « Programme terminé » ;
  - la frise toute violette ;
  - « Préparer la suite avec Murphy » reste sous la frise.

### La feuille d'une semaine (`TrainingWeekSheet`)

Elle s'ouvre en touchant une pastille de semaine. C'est une `BottomSheet`, comme le menu d'une séance.

- **En haut** : « Semaine 7 », « 4 au 10 janv. », puis « Développement · 3e semaine sur 6 » (« 1re » pour la première).
- **« Ce qu'elle travaille »** : la phrase, ou « Pas encore décrite. ».
- **Selon la semaine** :
  - **à venir, la prochaine** : « Les séances arrivent dimanche 27 déc. à 19 h, au bilan de cette semaine. Murphy les prépare d’après ce que tu auras fait d’ici là. » ;
  - **à venir, plus loin** : « Les séances arrivent au bilan de la semaine 10, dimanche 31 janv. à 19 h. Murphy les prépare d’après ce que tu auras fait d’ici là. » ;
  - **le jour du bilan est passé** et la semaine suivante n'a pas encore ses séances : « Les séances arrivent au bilan de cette semaine : il est prêt. » ;
  - **pas de jour de bilan** (semaine 2 après une semaine 1 courte, voir la limite connue) : « Les séances se préparent avec Murphy. » ;
  - **avant le début du programme** : la semaine 1 « arrive avec le programme » (ses séances existent déjà) ;
  - **la semaine en cours** : sa phase et sa phrase seulement ; ses séances sont sous la carte ;
  - **une semaine faite** : « Semaine faite » et « Voir dans l’Historique », qui ouvre l'onglet Historique sur cette semaine (`TrainingHistory` reçoit la semaine à montrer).
- **Le jour et l'heure du bilan** viennent du profil, ou du dimanche à 19 h sans profil. Le calcul passe par `programReviewDay`.
- **Les boutons** :
  - « En parler avec Murphy » ouvre une discussion avec « Parle-moi de la semaine 7 de mon programme. » ;
  - « Fermer ».
- **Rien n'est inventé** : ni séance, ni kilomètres. La feuille ne lit que le programme (`GET /training/program`) et le profil, déjà chargés par la page. **Aucune nouvelle route.**

### Les formats (`format/training.ts`)

- `weekDays` passe par `programWeekDays` (shared).
- `programStage` passe par `programLastDay`.
- De nouvelles fonctions formatent les textes de la carte et de la feuille :
  - les dates courtes d'une semaine (« 4 au 10 janv. », « 28 déc. au 3 janv. ») ;
  - le rang dans la phase (« 3e semaine sur 6 ») ;
  - l'état d'une phase ;
  - la phrase de la feuille selon la semaine.
- `programProgress` ne donne plus que le texte : la barre disparaît.

## Parcours Maestro

Un nouveau parcours, `apps/mobile/e2e/entrainement-programme.yaml` (tag `entrainement`), avec le faux modèle :

1. Il crée le programme par `common/programme-entrainement.yaml`. Le faux modèle donne maintenant une phrase à chaque phase.
2. Dans l'onglet Semaine, la carte est repliée : « Voir le programme » est visible, et la phrase de la Reprise ne l'est pas.
3. Il touche « Voir le programme » : la phrase de la phase « Reprise » apparaît.
4. Il touche la pastille « Semaine 2, à venir » : la feuille montre « Semaine 2 », « Reprise · 2e semaine sur 3 », la phrase et une ligne qui commence par « Les séances arrivent ». La date dépend du jour du serveur : elle est vérifiée par expression régulière.
5. Il touche « Fermer ».
6. Il passe à « Compléter le programme » : dans une discussion neuve, un message déclencheur du faux modèle (« décris les phases ») fait proposer `training_phases_describe` avec d'autres phrases.
7. Il touche « Valider » : la ligne « Programme complété » apparaît.
8. Dans la page Entraînement, la nouvelle phrase de la Reprise est visible.

L'état « Pas encore décrite. » et le bouton « Faire décrire les phases par Murphy » demandent un ancien programme : ils sont couverts par les tests Jest, pas par Maestro.

La PR de l'appli porte l'étiquette `e2e` et demande 3 passages verts consécutifs : l'interface de la page change, et le parcours dépend du jour du serveur.

Les parcours existants (`entrainement-*.yaml`) restent valables avec la nouvelle règle :
- le programme du faux modèle commence le jour même du serveur, avec des séances le lendemain et trois jours après ;
- quel que soit le jour de début, la nouvelle semaine 1 contient ces deux jours : du lundi au jeudi, `+3` tombe au plus tard le dimanche, et du vendredi au dimanche la semaine 1 s'allonge.

## Tests (TDD)

- **Fonctions partagées** :
  - un tableau des 7 jours de début : bornes de la semaine 1 et de la semaine 2, dernier jour, cas `N = 1` ;
  - `programWeekOf` avant le début, à chaque borne et après la fin ;
  - `postponedDay` depuis la semaine 1 allongée (`+14`), la semaine 1 normale et la semaine 3 ;
  - `programReviewDay` pour le dimanche, un mercredi, et une semaine 1 courte sans jour de bilan.
- **Migration**, sur le modèle de `client.test.ts` (base migrée par les migrations d'avant, données écrites, puis migration complète) :
  - le cas réel du 19 décembre (19, 20, 23, 26 → 1 ; 29 → 2) ;
  - le cas du jeudi avec une séance au-delà de la nouvelle fin ;
  - `updated_at` changé seulement pour les séances qui changent de semaine ;
  - les discussions de semaine, les écritures de cartes et les phases intactes.
- **Serveur** :
  - `currentWeek` ;
  - `createProgram`, `planSessions` et `replaceWeek` refusent une séance hors de la nouvelle semaine ;
  - déplacer une séance sur le 9e jour d'une semaine 1 allongée ;
  - reporter depuis la semaine 1 allongée ;
  - une carte de report d'avant la migration échoue comme « changée depuis » ;
  - la carte « Semaine 1 » sur 10 jours ;
  - le choix de la semaine du bilan (dimanche soir, lundi matin, premier week-end d'une semaine 1 allongée avec la consigne de point d'étape).
- **Phrase des phases** :
  - `training_program_propose` refuse une phase sans phrase ou trop longue ;
  - un ancien JSON se lit `focus: null` ;
  - `training_read` donne les phases, leurs dates, `planningReview`, et neutralise la phrase.
- **« Compléter le programme »** :
  - carte, refus (phase manquante, en trop, inconnue) ;
  - confirmation idempotente ;
  - « changée depuis » si un autre programme est actif ou si les phases ont changé ;
  - la consigne du bilan ne propose qu'une fois (`phases_offered_at`), et pas au point d'étape.
- **Appli (Jest)** :
  - les formats (dates d'une semaine, rang, textes de la feuille dans chaque cas) ;
  - `TrainingProgramCard` replié et déplié, l'état gardé, « Pas encore décrite. » et le bouton ;
  - `TrainingWeekSheet` dans chaque cas ;
  - la ligne du bilan seulement le jour du bilan de la semaine ;
  - « bilan prêt » ;
  - les 9 jours d'une semaine 1 commencée un samedi.
- **Le CI n'appelle jamais le vrai modèle** : faux modèle seulement.

## Découpage en issues

Chaque issue se livre seule, dans cet ordre :

1. #469 `feat(serveur,mobile)` : **semaines du lundi au dimanche et migration**.
   - fonctions partagées ;
   - semaine en cours, contrôles des semaines, déplacement, report et leurs cartes ;
   - semaine du bilan et point d'étape ;
   - migration et ses tests ;
   - côté appli : jours de la semaine, fin du programme, ligne du bilan, « bilan prêt », jours du déplacement.
2. #470 `feat(serveur,mobile)` : **la phrase de chaque phase**.
   - schémas ;
   - `training_program_propose` (obligatoire, consigne, carte « Créer le programme » sur le serveur et dans l'appli) ;
   - `training_read` (phases, dates, `planningReview`, consigne sur les semaines à venir) ;
   - faux modèle e2e.
3. #471 `feat(serveur,mobile)` : **carte « Compléter le programme » et proposition au bilan**.
   - `training_phases_describe` ;
   - `describePhases` ;
   - carte `phases` (partagée et appli) ;
   - colonne `phases_offered_at` et sa migration ;
   - consigne du bilan ;
   - déclencheur du faux modèle.
4. #472 `feat(mobile)` : **le programme dans la carte de l'objectif**.
   - `TrainingProgramCard`, frise, phases dépliables, état gardé ;
   - `TrainingWeekSheet` ;
   - « Voir dans l’Historique » ;
   - bouton « Faire décrire les phases par Murphy » ;
   - parcours Maestro `entrainement-programme.yaml`.

Ordre : 1 → 2 → 3 → 4. La 2 ne dépend de la 1 que par `programReviewDay`, pour `planningReview`. Les issues 1 et 3 ajoutent chacune une migration : la seconde fusionnée prend le numéro suivant.

## Hors périmètre

- Modifier les phases (noms, semaines, ajouter ou retirer une phase) : une carte « Modifier le programme » plus tard.
- Un volume chiffré par phase : il reste dans la phrase.
- Des séances à l'avance pour les semaines à venir (option b, écartée).
- Changer le nombre de semaines d'un programme, dans la migration ou ailleurs.
- Un 4ᵉ onglet « Programme ».
- Une notification de bilan datée, qui sauterait le premier dimanche d'une semaine 1 allongée : le point d'étape suffit.
- Caler automatiquement le jour du bilan sur la fin de la semaine quand le profil en a un autre.
