# Cuisine B — repas de la semaine et courses (#596) — design

Maquette validée : `maquettes/2026-12-29-semaine-courses.html`.

L'étape Cuisine compte trois sous-étapes :

- **A** : le carnet de recettes, fini ;
- **B** : les repas de la semaine et les courses, l'objet de ce document ;
- **C** : le frigo et le placard.

## Les choix du propriétaire

Ces choix ont été faits le 2026-12-29.

- **Où** : un onglet « Semaine » dans la page Cuisine (Carnet | Semaine). L'agenda ne reçoit pas les repas.
- **Quoi** :
  - deux cases par jour, midi et soir, remplies au choix ; une case vide veut dire « rien de prévu » ;
  - une case contient une recette du carnet, **ou** un texte libre, **ou** « restes de » une autre case ;
  - une case avec une recette porte un nombre de parts.
- **Période** :
  - la semaine va du lundi au dimanche ;
  - on voit la semaine en cours et la suivante ;
  - les semaines passées restent consultables et modifiables ;
  - l'historique sert à Murphy pour varier.
- **Murphy propose, le propriétaire valide** :
  - une carte remplit plusieurs cases ;
  - le changement d'**une** case demandé se fait directement, avec une bulle avant/après ;
  - le propriétaire peut aussi remplir une case lui-même.
- **Ce sur quoi Murphy s'appuie** :
  - le carnet d'abord : favoris, « à refaire », recettes pas cuisinées depuis longtemps ;
  - une ou deux idées nouvelles ;
  - les contraintes mémorisées ;
  - l'agenda et les séances d'entraînement ;
  - la saison.
- **Courses** :
  - c'est la liste « Courses » des Listes existantes ;
  - les ingrédients de la semaine sont additionnés ;
  - « Faire les courses » montre tout, coché ; le propriétaire décoche ce qu'il a déjà, et le reste part dans la liste ;
  - les éléments ont un **rayon** facultatif, et seule la liste « Courses » s'affiche par rayon.
- **Parts et restes** : choisir des restes ajoute des parts au repas d'origine, pour ne pas compter les ingrédients deux fois.
- **Rappels** :
  - le briefing dit les repas du jour et ce qui se prépare à l'avance ;
  - une notification « Je te prépare la semaine ? » arrive un jour et à une heure choisis, si la semaine suivante est vide ;
  - une notification « Ce soir : … » arrive à une heure choisie, avec un bouton « Cuisiner ».
  - Les deux notifications sont coupées au départ.
- **Hors de B** : le frigo et le placard (C), la nutrition, les prix, les magasins, le partage avec d'autres personnes.

## Ce qui existe et sert

- **Carnet (A)** :
  - `packages/shared/src/recipes.ts`, `recipeText.ts` (`parseIngredientLine`, `recipeSearchKey`) et `recipeQuantities.ts` (`scaleQuantity`, `formatQuantity`) ;
  - côté serveur, `db/recipes.ts`, `routes/recipes.ts` et les outils `recipes`, `recipes_save` et `recipes_delete` ;
  - côté appli, `app/recipes/` et le mode cuisine `app/recipes/[id]/cook.tsx`.
- **Listes** :
  - côté serveur, `db/lists.ts`, `routes/lists.ts` et les outils `lists` (carte d'ajout) et `lists_delete` ;
  - côté appli, `app/(drawer)/lists.tsx`, `components/ListCards.tsx` et `format/lists.ts`.
  - La recherche d'une liste par nom ignore la casse, les accents et l'article (« les courses » trouve « Courses »).
- **Briefing** : `llm/briefingTurn.ts` écrit la consigne du jour. Les réglages vivent sur le serveur (`BriefingSettings`) et la notification est locale (`reminders/briefing.ts`, `alignBriefing`).
- **Cartes et bulles** : `tools/proposeAction.ts`, `components/ActionCards.tsx`, et les bulles avant/après de `recipes update`.
- **Hors connexion** : la copie de la semaine d'entraînement (`training/weekCopy.ts`, `training/offline.ts`) et l'état `connectivity`.

## Données

### Schémas partagés (`packages/shared/src/meals.ts`, `shopping.ts`)

- **`MealSlot`** :
  - `id`, `date` (`YYYY-MM-DD`) et `meal` (`lunch` | `dinner`) ;
  - le contenu, un seul des trois :
    - `recipe { id, title, totalMinutes|null, hasPhoto, servings }`, où `servings` vaut de 1 à 50 ;
    - `text` (1 à 120 caractères) ;
    - `leftoversOf { slotId, date, meal, title }` ;
  - `leftoverServings` : les parts gardées pour les restes, seulement sur une case recette (0 par défaut) ;
  - `createdAt` et `updatedAt`.
- **`MealWeek`** : `start` (le lundi, `YYYY-MM-DD`) et `slots` (les cases remplies, triées).
- **`MealSettings`** :
  - `prepareWeek { enabled, day 1–7, time HH:MM }`, par défaut désactivé, dimanche, 10:00 ;
  - `beforeCooking { enabled, time }`, par défaut désactivé, 18:30 ;
  - `defaultServings`, de 1 à 50, 2 par défaut.
- **Rayons** (`AISLES`) : une liste fixe, dans l'ordre d'un magasin. Les éléments sans rayon s'affichent en dernier.

  | Clé | Libellé |
  |---|---|
  | `produce` | Fruits et légumes |
  | `butcher` | Boucherie |
  | `fish` | Poissonnerie |
  | `dairy` | Crèmerie |
  | `bakery` | Boulangerie |
  | `grocery` | Épicerie |
  | `frozen` | Surgelés |
  | `drinks` | Boissons |
  | `hygiene` | Hygiène |
  | `home` | Maison |
  | `null` | Sans rayon |

- **Fonctions pures**, testées par tables de cas :
  - **`weekStart(date)`** donne le lundi de la semaine, et **`weekDays(start)`** ses 7 jours.
  - **`shoppingNeeds(slots, recipes, from)`** additionne les ingrédients des cases recette à partir du jour `from`, en ignorant les jours passés et les cases de restes.
    - Les quantités sont calculées avec `scaleQuantity` pour `servings + leftoverServings`.
    - Deux ingrédients ne se regroupent que si leur clé de nom est la même (`recipeSearchKey`) et leurs unités compatibles :
      - même unité ;
      - g et kg ;
      - ml, cl, dl et l ;
      - aucune unité des deux côtés.
    - Le résultat est une liste de `{ quantity|null, unit|null, name, aisle, from: [titres] }`, avec l'unité la plus lisible (1 200 g → 1,2 kg).
  - **`guessAisle(name)`** devine le rayon grâce à un dictionnaire français de mots courants, avec les pluriels et sans accents (« oignon » → produce, « crème » → dairy, « lardons » → butcher). Il rend `null` s'il ne trouve pas.
  - **`pantryStaple(ingredient)`** dit si l'ingrédient arrive décoché dans « Faire les courses » : ingrédient sans quantité, sel, poivre, épices, huile, vinaigre.
  - **`mergeShoppingItem(existingText, need)`** combine un élément déjà dans « Courses » et un nouvel ingrédient. Il lit l'élément avec `parseIngredientLine` ; si le nom et l'unité vont ensemble, il rend le texte additionné (« 200 g farine » + 300 g → « 500 g farine ») ; sinon `null`, et l'ingrédient s'ajoute en nouvel élément.
  - **`advancePrep(recipe)`** repère dans les étapes et la remarque ce qui se prépare à l'avance : décongeler, faire mariner, faire tremper, « la veille », « une nuit ». Il rend une courte phrase par ingrédient ou par étape, sans rien inventer.

### Base (serveur)

- **Table `meal_slots`** :
  - colonnes :
    - `id`, `date` et `meal` ;
    - `recipe_id`, référence à `recipes` ;
    - `text` ;
    - `leftovers_of`, référence à une autre case, `ON DELETE CASCADE` ;
    - `servings`, `leftover_servings` et les dates ;
  - contraintes :
    - `UNIQUE(date, meal)` ;
    - `CHECK` : exactement un des trois contenus.
- **Recette supprimée** : dans la même transaction, chaque case qui la porte devient un texte avec son titre. Les restes de ces cases restent, et pointent vers une case texte.
- **Restes** :
  - en poser ajoute leurs parts au `leftover_servings` de la case d'origine ;
  - les retirer, ou retirer la case d'origine, les enlève (cascade).
  - Les restes ne peuvent venir que d'une case des 3 jours d'avant, et jamais d'une case de restes.
- **Historique** : les cases de plus de 400 jours sont effacées au démarrage.
- **Table `meal_settings`** : une ligne unique.
- **`list_items.aisle`** : nouvelle colonne, nullable, limitée aux clés d'`AISLES`. Les éléments existants passent à `null`.

## Serveur

### Routes (code d'accès)

- `GET /meals/week?start=YYYY-MM-DD` rend une `MealWeek`. Sans `start`, c'est la semaine en cours, selon le fuseau du serveur.
- `PUT /meals/slots/:date/:meal` remplit ou remplace une case : `{ recipeId, servings }`, `{ text }` ou `{ leftoversOf: slotId, servings }`.
- `PATCH /meals/slots/:date/:meal` change seulement les parts : `{ servings }`.
- `DELETE /meals/slots/:date/:meal` vide la case. Si elle a des restes, la requête doit porter `?withLeftovers=true`, sinon elle est refusée (409, en français).
- `GET /meals/shopping?start=…&from=…` rend `shoppingNeeds`, chaque besoin avec son `aisle` et son `staple`.
- `POST /meals/shopping` ajoute les besoins cochés à la liste « Courses » : `{ items: [{ quantity, unit, name, aisle }] }`.
  - La liste est trouvée par son nom, comme le fait l'outil `lists`. Si elle n'existe pas, elle est créée sous le nom « Courses », puisque c'est le geste du propriétaire.
  - Chaque besoin passe par `mergeShoppingItem` sur les éléments **non cochés** de la liste. On ajoute ou on met à jour, dans une transaction.
  - La limite d'éléments d'une liste reste la même.
  - La réponse donne le nombre d'éléments ajoutés et le nombre de mis à jour.
- `GET /meals/settings` et `PUT /meals/settings`.
- **Listes** :
  - `PATCH /lists/:id/items/:itemId` accepte `aisle` ;
  - les réponses des listes portent `aisle`.

### Outils du modèle

- **`meals`** :
  - `read { start? }` rend la semaine (cases, titres, parts, restes), plus `advancePrep` pour les cases du jour et du lendemain ;
  - `history { weeks ≤ 8 }` rend les recettes des semaines passées, pour varier ;
  - `set { date, meal, recipeId | text, servings? }` et `clear { date, meal }` changent **une** case, directement, avec une bulle avant/après :
    - `clear` refuse une case qui a des restes, et Murphy doit alors le dire au propriétaire ;
    - `set` sur une case pleine la remplace, et la bulle le montre ;
  - `shopping { start? }` rend les besoins additionnés, et dit à l'appli d'afficher le bouton « Faire les courses » sous la réponse. Murphy ne coche ni ne décoche rien à la place du propriétaire.
- **`meals_plan`** (carte) : `{ start, slots: [{ date, meal, recipeId | newRecipe | text | leftoversOf, servings }] }`.
  - **La carte** :
    - montre une ligne par case, avec une case à cocher, et toutes les lignes cochées au départ ;
    - précise si une case est déjà remplie (« remplace : … ») ;
    - appelle `newRecipe` une recette nouvelle ; elle est mise en forme comme pour `recipes_save` (origine `murphy`).
  - **À la confirmation**, avec les lignes cochées :
    - les nouvelles recettes entrent dans le carnet, puis les cases sont écrites, le tout dans une transaction ;
    - une case changée depuis la proposition est sautée, et la réponse la nomme ;
    - le plafond de 500 recettes s'applique.
- **`lists`** :
  - l'action `add` accepte un `aisle` facultatif par élément, que Murphy devine ;
  - la carte d'ajout montre le rayon.
- **Consignes, en français** :
  - pour une semaine, lire d'abord le carnet, l'historique, l'agenda et la séance ;
  - ne jamais remplir plusieurs cases sans carte, ne jamais écraser une case sans le dire ;
  - laisser libres les soirs pris ;
  - au plus deux recettes nouvelles par semaine ;
  - privilégier la saison et suivre les contraintes de la mémoire ;
  - pour les courses de la semaine, appeler `meals shopping` et laisser le propriétaire décocher.
- **Briefing** : `briefingPrompt` ajoute une rubrique **Repas**, lue avec `meals read`. Elle donne le midi et le soir du jour, puis une phrase `advancePrep` pour aujourd'hui ou demain.

## Appli

- **Page Cuisine** :
  - deux onglets, Carnet et Semaine ; l'onglet ouvert est retenu ;
  - le bouton de réglages (`SlidersHorizontal`) ouvre `app/recipes/settings.tsx`.
- **Onglet Semaine** :
  - la grille montre 7 lignes et deux colonnes, Midi et Soir ;
  - aujourd'hui est en violet, et les jours passés sont estompés ;
  - les flèches mènent aux semaines passées et à la suivante, pas au-delà ;
  - une recette porte le trait de couleur de sa photo, un texte est en italique, et les restes ont l'icône `Package` ;
  - une semaine vide affiche l'écran « Rien de prévu », avec « Proposer la semaine » ;
  - « Proposer » ouvre une nouvelle discussion avec « Prépare-moi la semaine du … » dans la barre de saisie, sans l'envoyer, comme le partage ;
  - « Faire les courses » ouvre l'écran des courses.
- **Feuille d'une case** :
  - **case vide** : recherche dans le carnet, avec les filtres « à refaire », « favoris » et « ≤ 30 min » ; les suggestions mettent d'abord « à refaire », puis les recettes pas cuisinées depuis longtemps ; on peut aussi « Écrire un repas sans recette » ou choisir « Restes d'un autre repas » ;
  - **case remplie** : la recette, les parts (− / +), la phrase sur les restes, « Cuisiner » (le mode cuisine avec ces parts), « Ouvrir la recette », « Changer » et « Vider » (confirmation s'il y a des restes) ;
  - **restes** : les repas des 3 jours d'avant, et la phrase « le curry de mardi passe de 2 à 4 parts ».
- **Faire les courses** (`app/recipes/shopping.tsx`) :
  - l'écran couvre les besoins de la semaine affichée à partir d'aujourd'hui ;
  - ils sont groupés par rayon (`guessAisle`), cochés sauf les `staple` ;
  - une ligne grise donne d'où vient chaque besoin, ou les quantités additionnées ;
  - le bouton dit « Ajouter N éléments aux courses ». Après l'envoi, l'écran se ferme sur un message (« 6 ajoutés, 1 mis à jour ») avec « Voir la liste ».
- **Liste Courses** :
  - `lists.tsx` groupe par rayon la seule liste dont le nom est « Courses » (sans casse ni accents) ;
  - les éléments cochés restent en bas, comme aujourd'hui ;
  - toucher un élément ouvre la feuille de modification, avec les puces de rayon.
- **Cartes** :
  - « Remplir la semaine du … ? » montre une ligne par case avec une case à cocher, l'étincelle pour une nouvelle recette, « Voir tout » et un bouton qui dit le nombre de cases ;
  - la bulle avant/après d'une case ;
  - le bouton « Faire les courses » sous la réponse de `meals shopping` ;
  - le rayon dans la carte d'ajout aux listes.
- **Réglages de la Cuisine** :
  - « Préparer la semaine » (interrupteur, jour, heure), « Avant de cuisiner » (interrupteur, heure) et parts par défaut ;
  - ils sont rangés sur le serveur.
- **Notifications locales** :
  - elles suivent le modèle d'`alignBriefing` et sont réalignées à chaque lecture ou changement de la semaine, et à chaque changement de réglage ;
  - **« Je te prépare la semaine ? »** est programmée seulement si la semaine suivante est vide, au prochain jour et à la prochaine heure choisis. Toucher la notification ouvre la discussion avec la demande prête ; « Plus tard » la décale de 3 h.
  - **« Ce soir : <titre> »** est programmée pour chaque soir à venir des deux semaines qui porte une recette. Toucher la notification, ou « Cuisiner », ouvre le mode cuisine avec les parts ; « Voir la semaine » ouvre l'onglet.
  - Couper un réglage annule ses notifications.
- **Menu des outils** : le compteur de Cuisine dit « ce soir : <titre court> » quand un repas du soir est prévu, sinon le nombre de recettes.
- **Hors connexion** :
  - une copie de la semaine en cours et de la liste « Courses » est gardée sur le téléphone, rafraîchie à chaque lecture ;
  - sans réseau, l'onglet et la liste se lisent depuis la copie, avec le bandeau habituel ;
  - modifier demande le réseau.

## Sécurité

- **Cartes** : rien n'entre dans la semaine, le carnet ou les courses sans la carte ou le geste du propriétaire. La seule exception est le changement d'une case, demandé et montré par une bulle.
- **Textes des cases** : ils viennent du propriétaire ou d'une carte confirmée. Ils sont affichés comme du texte, jamais interprétés.
- **Validation** : toutes les entrées passent par les schémas partagés, avec des bornes de taille. Les routes sont protégées par le code d'accès.

## Découpage

1. **Données, routes et calculs** (partagé et serveur) :
   - schémas ;
   - `weekStart`, `shoppingNeeds`, `guessAisle`, `pantryStaple`, `mergeShoppingItem` et `advancePrep` ;
   - tables `meal_slots` et `meal_settings`, colonne `list_items.aisle` ;
   - routes `/meals` et `aisle` des listes ;
   - recette supprimée qui devient texte ;
   - README.
2. **Murphy** (serveur, après 1) :
   - outils `meals` et `meals_plan` ;
   - `aisle` dans `lists add` ;
   - consignes, rubrique Repas du briefing ;
   - README.
3. **Onglet Semaine** (appli, après 1) :
   - onglets, grille, feuille d'une case, restes ;
   - « Proposer » prérempli ;
   - compteur du menu ;
   - copie hors connexion de la semaine ;
   - parcours Maestro.
4. **Faire les courses et liste par rayon** (appli, après 1) :
   - écran des courses ;
   - liste « Courses » groupée par rayon, feuille de rayon ;
   - copie hors connexion de la liste.
5. **Cartes, réglages et notifications** (appli, après 2 et 3) :
   - carte « Remplir la semaine », bulle de case, bouton « Faire les courses », rayon dans la carte de liste ;
   - réglages de la Cuisine, deux notifications et leurs actions.

**e2e** :

- un parcours Maestro « Semaine » dans 3 : poser une recette dans une case, changer les parts, mettre des restes, vider la case ;
- un passage pour 3, un pour 4 (étendre le parcours jusqu'à « Faire les courses » et la liste groupée), un pour 5 si la notification ou la carte peut se jouer.

## Plan de test

- **Fonctions partagées** : une table de cas par fonction.
  - `weekStart` : changement d'année, dimanche.
  - `shoppingNeeds` : parts et restes, unités compatibles ou non, noms au pluriel ou accentués, jours passés ignorés, sans quantité.
  - `guessAisle` : mots courants, inconnus, pluriels.
  - `pantryStaple`.
  - `mergeShoppingItem` : même unité, g/kg, noms différents, élément libre (« Dentifrice »).
  - `advancePrep` : mots repérés, rien d'inventé.
- **Serveur** :
  - store : contraintes, restes (parts ajoutées et retirées, cascade, 3 jours, pas de restes de restes), recette supprimée qui devient texte, purge à 400 jours ;
  - routes : statuts, validation, ajout aux courses (liste créée, fusion, cochés ignorés, limite) ;
  - outils : chaque action, carte figée, lignes décochées, case changée entre-temps, nouvelle recette et plafond, bulles, refus de `clear` avec restes ;
  - briefing : la consigne contient la rubrique Repas.
- **Appli** :
  - grille : semaines, aujourd'hui, styles ;
  - feuille : choisir, texte, restes, parts, vider ;
  - « Proposer » prérempli ;
  - courses : coches, envoi, message ;
  - liste groupée et changement de rayon ;
  - cartes ;
  - réglages ;
  - alignement des notifications (semaine vide ou pleine, soirs avec recette, réglage coupé) ;
  - copies hors connexion.
