# Cuisine C — frigo et placard (#615) — design

Maquette validée : `maquettes/2026-12-30-frigo-placard.html`.

L'étape Cuisine compte trois sous-étapes :

- **A** : le carnet de recettes, fini ;
- **B** : les repas de la semaine et les courses, fini ;
- **C** : le frigo et le placard, l'objet de ce document.

## Les choix du propriétaire

Ces choix ont été faits le 2026-12-30.

- **Où** : un onglet « Placard » dans la page Cuisine (Carnet | Semaine | Placard), rangé en trois endroits : **Frigo**, **Congélateur** et **Placard**. L'endroit est deviné et modifiable.
- **Un produit** : un nom, une **quantité facultative** (« 6 œufs », ou juste « riz ») et une **date limite facultative**.
- **Ce qui remplit le stock**, les quatre voies :
  - cocher « acheté » dans la liste « Courses » ;
  - le dire à Murphy ;
  - une photo du frigo ou d'un ticket, qui donne une carte à valider ;
  - à la main.
- **Ce qui s'en sert**, les quatre usages :
  - « Faire les courses » arrive déjà décoché pour ce que le propriétaire a ;
  - « qu'est-ce que je fais avec ça ? » : Murphy propose des recettes avec ce qu'il y a ;
  - quand Murphy remplit la semaine, il privilégie le stock, surtout ce qui expire bientôt ;
  - « À finir vite » au briefing.
- **Fin du mode cuisine** : retirer ce qui a été utilisé est **proposé**, jamais fait sans le propriétaire.
- **Produits de base** (sel, poivre, huile, vinaigre, épices, sucre, farine) : supposés toujours là. Ils ne sont jamais dans le stock ; « plus d'huile » les met dans Courses.
- **Hors de C** : la nutrition, les prix, les codes-barres, le partage avec d'autres personnes, une notification dédiée aux dates (le briefing suffit).

Choix de la maquette, validés avec elle :

- les courses cochées vont au placard, **sauf** les rayons Hygiène et Maison et les éléments sans rayon ; décocher reprend ce que la coche avait ajouté ; « Retirer les cochés » ne touche pas au placard ;
- une photo ne donne **pas** de date devinée, et ce qui n'est pas un aliment arrive décoché ;
- à la fin du mode cuisine, un produit sans quantité arrive décoché ;
- « À finir vite » couvre ce qui est dépassé et ce qui expire jusqu'à après-demain, cinq produits au plus.

## Ce qui existe et sert

- **Carnet (A)** : `recipeText.ts` (`parseIngredientLine`, `ingredientNameKey`), `recipeQuantities.ts` (`scaleQuantity`, `formatQuantity`), le mode cuisine `app/recipes/[id]/cook.tsx` (`finish`) ; la lecture d'une photo par le modèle, déjà utilisée pour les recettes.
- **Semaine et courses (B)** :
  - `packages/shared/src/shopping.ts` : `AISLES`, `guessAisle`, `pantryStaple`, `mergeShoppingItem`, `shoppingItemText`, l'addition d'unités compatibles (`addAmounts`) ;
  - `apps/server/src/meals/shopping.ts` (`addShoppingItems`), `routes/meals.ts` (`GET /meals/shopping`) ;
  - l'écran `app/recipes/shopping.tsx` et la liste « Courses » groupée par rayon ;
  - la rubrique Repas du briefing (`llm/briefingTurn.ts`).
- **Listes** : `db/lists.ts` (`setItemChecked`), la route `PATCH /lists/:id/items/:itemId/checked` et l'action `check`/`uncheck` de l'outil `lists`.
- **Cartes et bulles** : `tools/proposeAction.ts`, `components/ActionCards.tsx`, `ChangeBubble`.
- **Hors connexion** : les copies de la semaine et de la liste « Courses » (B), l'état `connectivity`.

## Données

### Schémas partagés (`packages/shared/src/pantry.ts`)

- **`PANTRY_PLACES`** : `fridge` (Frigo), `freezer` (Congélateur), `pantry` (Placard), dans cet ordre.
- **`PantryItem`** :
  - `id`, `name` (1 à 120 caractères) ;
  - `quantity` (positive) et `unit`, tous deux `null` ou tous deux présents (`unit` peut être `null` avec une quantité : « 6 œufs ») ;
  - `place` ;
  - `expiresOn` (`YYYY-MM-DD`) ou `null` ;
  - `createdAt`, `updatedAt`.
- **`MAX_PANTRY_ITEMS`** : 500.
- **Fonctions pures**, testées par tables de cas :
  - **`alwaysInStock(name)`** : les produits de base, c'est-à-dire la liste de `pantryStaple` (sel, poivre, huile, vinaigre, épices) plus le sucre et la farine, sans la règle « sans quantité ». Jamais un produit des rayons Maison ou Hygiène.
  - **`guessPlace(name, aisle?)`** devine l'endroit :
    - Surgelés, ou un nom qui contient « surgelé » ou « congelé » → `freezer` ;
    - Crèmerie, Boucherie, Poissonnerie → `fridge` ;
    - Fruits et légumes → `fridge`, sauf une courte liste qui se garde à l'air (pommes de terre, oignons, ail, échalotes, bananes, courges) → `pantry` ;
    - le reste → `pantry`.
    - Sans rayon donné, il part de `guessAisle(name)`.
  - **`goesToPantry(aisle)`** : faux pour `hygiene`, `home` et `null`. C'est la règle des courses cochées.
  - **`mergePantryAmount(existing, added)`** additionne deux quantités si les unités vont ensemble (les mêmes règles que les courses) ; sinon `undefined`, et le produit est une nouvelle ligne. Deux produits sans quantité donnent un produit sans quantité.
  - **`pantryCover(need, items)`** dit ce que le stock couvre d'un besoin de courses (même clé de nom, unités compatibles) :
    - `{ covered: true, have }` si un produit sans quantité correspond, ou si la quantité suffit ;
    - `{ covered: false, have, toBuy }` si la quantité est partielle, `toBuy` étant la différence dans l'unité du besoin ;
    - `null` si rien ne correspond.
  - **`pantryUse(ingredients, items)`** donne, pour les ingrédients d'une recette aux parts cuisinées, les produits du stock qui correspondent : `{ itemId, name, place, take: { quantity, unit } | null, all }`. `take` est `null` pour un produit sans quantité ; `all` dit que tout le produit part.
  - **`expiringSoon(items, today, limit = 5)`** : les produits dépassés ou qui expirent jusqu'à `today + 2`, triés par date, au plus `limit`.
  - **`dueLabel(expiresOn, today)`** : « dépassé », « aujourd'hui », « demain », « dans N j ».

### Base (serveur)

- **Table `pantry_items`** : les colonnes du schéma. Un index sur `place`.
- **Ajout** : un produit qui a la même clé de nom (`ingredientNameKey`), le même endroit et une unité compatible est additionné (`mergePantryAmount`) ; sinon une ligne s'ajoute. La date limite gardée est la plus proche des deux.
- **Retrait** : une quantité qui tombe à 0 ou en dessous retire le produit.
- **Table `pantry_list_links`** : ce qu'une coche de « Courses » a ajouté.
  - Colonnes : `list_item_id` (clé, référence à `list_items`, `ON DELETE CASCADE`), `pantry_item_id` (référence à `pantry_items`, `ON DELETE CASCADE`), `quantity` et `unit` ajoutés.
  - Décocher retire ce que le lien dit, du produit lié, même si son endroit a changé, puis efface le lien. Si le produit n'existe plus, rien ne se passe.
- **Plafond** : un ajout qui dépasserait `MAX_PANTRY_ITEMS` est refusé (409), sauf pour une coche de « Courses », qui coche quand même sans rien ajouter.

## Serveur

### Routes (code d'accès)

- `GET /pantry` rend tous les produits, triés par endroit, puis par date (les dates d'abord), puis par nom.
- `POST /pantry` ajoute un produit : `{ name, quantity?, unit?, place?, expiresOn? }`. Sans `place`, c'est `guessPlace`. Un produit de base est refusé (400, en français : « Le sel est supposé toujours là. »).
- `PATCH /pantry/:id` change le nom, la quantité, l'endroit ou la date. Une quantité à 0 retire le produit (204).
- `DELETE /pantry/:id` retire le produit.
- `POST /pantry/:id/finish { restock }` retire le produit ; avec `restock: true`, il l'ajoute aussi à « Courses » par `addShoppingItems`, avec son rayon deviné. La réponse dit si l'élément a été ajouté ou fusionné.
- `POST /pantry/use { items: [{ id, quantity|null }] }` retire ce qui a été utilisé, dans une transaction : `quantity` est retirée (dans l'unité du produit), `null` retire tout.
- **Courses cochées** : `PATCH /lists/:id/items/:itemId/checked` et l'action `check`/`uncheck` de l'outil `lists` passent par une même fonction serveur. Si la liste est « Courses » (recherche par nom de B) et que `goesToPantry(aisle)` est vrai :
  - cocher lit l'élément avec `parseIngredientLine`, ajoute le produit à l'endroit `guessPlace(name, aisle)` et écrit le lien, dans la même transaction que la coche ;
  - un produit de base n'est pas ajouté ;
  - décocher reprend ce que le lien dit.
  - La réponse de la route gagne `pantry` : `{ action: 'added' | 'removed', name, place, quantity, unit }` ou `null`. Le résultat de l'outil le dit aussi, pour que Murphy puisse le mentionner.
- **`GET /meals/shopping`** : chaque besoin gagne `stock`, le résultat de `pantryCover` (ou `null`).

### Outils du modèle

- **`pantry`** :
  - `read { place? }` rend le stock, avec `expiringSoon` ;
  - `add { items ≤ 5 }`, `set { id | name, quantity?, unit?, place?, expiresOn? }`, `remove { id | name, quantity? }` changent le stock **directement**, avec une bulle avant/après par produit ;
  - un nom ambigu (deux produits) est refusé, et Murphy demande lequel ;
  - un produit de base est refusé avec une phrase qui propose de l'ajouter à « Courses ».
- **`pantry_add`** (carte) : `{ items: [{ name, quantity?, unit?, place, food }] }`, jusqu'à 60 produits.
  - La carte montre une ligne par produit avec une case à cocher, l'endroit en icône, et « déjà X → Y » quand le produit sera additionné. Les lignes `food: false` arrivent décochées.
  - À la confirmation, les lignes cochées sont ajoutées dans une transaction ; le plafond s'applique.
- **Consignes, en français** :
  - ce que le propriétaire dit de son stock, en mots, passe par `pantry` (direct) ; une photo du frigo ou d'un ticket, ou plus de cinq produits, passe par `pantry_add` (carte) ;
  - ne jamais deviner de date limite ; ne mettre que celle que le propriétaire donne ;
  - les produits de base vont dans « Courses », jamais dans le stock ;
  - pour « qu'est-ce que je fais avec ça ? », lire le stock et le carnet, mettre en avant ce qui expire bientôt, et dire ce qui manque ;
  - avant `meals_plan`, lire le stock et privilégier ce qui expire.
- **Briefing** : la rubrique Repas ajoute « À finir vite », lue avec `pantry read` (`expiringSoon`). Rien quand la liste est vide.

## Appli

- **Page Cuisine** : trois onglets, Carnet | Semaine | Placard ; l'onglet ouvert est retenu, comme en B.
- **Onglet Placard** :
  - trois sections avec leur icône (`Refrigerator`, `Snowflake`, `Archive`) et leur nombre ;
  - une ligne par produit : nom, quantité, pastille de date (`dueLabel`) en rouge pour « dépassé », en jaune pour « aujourd'hui » et « demain » ;
  - la loupe filtre par nom ;
  - le bouton + ouvre « Ajouter au placard » ;
  - l'écran vide dit d'où viennent les produits et propose « Ajouter un produit ».
- **Feuille d'un produit** : quantité (− / +), endroit (puces), date (Aucune, la date, Choisir), « Fini », « Fini, à racheter », « Retirer du placard ». Chaque changement s'enregistre tout de suite ; le nom se corrige d'un appui.
- **Ajouter au placard** : nom (obligatoire), quantité, unité, endroit (deviné à la frappe par `guessPlace`, modifiable), date (Aucune, Demain, Dans 3 j, Dans 1 sem., Choisir).
- **Liste Courses** : après une coche qui a ajouté au placard, un message en bas (« 4 œufs ajoutés au frigo ») avec « Annuler », qui décoche. Un retrait par décoche donne « … retirés du frigo ».
- **Faire les courses** : un besoin `stock.covered` arrive décoché, avec « tu en as … » en vert ; un besoin partiel arrive coché avec la quantité `toBuy` et la ligne grise « 45 cl − 20 cl que tu as ».
- **Fin du mode cuisine** : après `markCooked`, si `pantryUse` trouve des produits pour les ingrédients aux parts cuisinées, une feuille « Bon appétit ! » propose de les retirer (cochés, sauf les sans quantité) ; « Retirer N produits » appelle `POST /pantry/use`, « Ne rien retirer » ferme. La note de la recette est demandée après, comme aujourd'hui.
- **Cartes et bulles** : la carte « Ajouter N produits au placard ? » (lignes à cocher, « Voir tout », bouton qui dit le nombre) ; la bulle avant/après d'un produit (`ChangeBubble`).
- **Hors connexion** : une copie du stock est gardée sur le téléphone, rafraîchie à chaque lecture ; sans réseau, l'onglet se lit depuis la copie avec le bandeau habituel ; modifier demande le réseau.

## Sécurité

- **Cartes et gestes** : rien ne sort du stock sans le geste ou la demande du propriétaire. Une photo passe par une carte ; une phrase dite à Murphy se fait directement, montrée par une bulle.
- **Photo** : elle sert à la réponse et n'est pas gardée par le placard.
- **Textes** : les noms viennent du propriétaire, d'une liste qu'il a cochée, ou d'une carte confirmée ; ils sont affichés comme du texte.
- **Validation** : toutes les entrées passent par les schémas partagés, avec des bornes. Les routes sont protégées par le code d'accès.

## Découpage

1. **Données, routes et calculs** (partagé et serveur) :
   - schémas et fonctions pures ;
   - tables `pantry_items` et `pantry_list_links` ;
   - routes `/pantry`, coche de « Courses » vers le placard (route et outil `lists`), `stock` dans `GET /meals/shopping` ;
   - README.
2. **Murphy** (serveur, après 1) :
   - outils `pantry` et `pantry_add` ;
   - consignes, « À finir vite » au briefing ;
   - README.
3. **Onglet Placard** (appli, après 1) :
   - onglet, sections, pastilles, recherche, feuille d'un produit, ajout, écran vide ;
   - copie hors connexion ;
   - parcours Maestro.
4. **Courses et mode cuisine** (appli, après 1) :
   - message « ajouté au frigo » avec « Annuler » dans la liste Courses ;
   - « tu en as » dans « Faire les courses » ;
   - feuille de fin du mode cuisine.
5. **Cartes et bulles** (appli, après 2) :
   - carte « Ajouter au placard » ;
   - bulle avant/après d'un produit.

**e2e** :

- un parcours Maestro « Placard » dans 3 : ajouter un produit, changer sa quantité et sa date, « Fini » ;
- un passage pour 3 ; un pour 4 (cocher une course et la voir au placard) ; pas de passage pour 5 (les cartes sont couvertes par les tests de composants).

## Plan de test

- **Fonctions partagées** : une table de cas par fonction.
  - `alwaysInStock` : produits de base, avec ou sans accents et pluriels ; jamais Maison ou Hygiène.
  - `guessPlace` : chaque rayon, les exceptions des fruits et légumes, « surgelé ».
  - `goesToPantry`.
  - `mergePantryAmount` : même unité, g/kg, cl/l, sans quantité, unités qui ne vont pas.
  - `pantryCover` : suffisant, partiel, sans quantité, unités qui ne vont pas, nom au pluriel.
  - `pantryUse` : parts cuisinées, tout, sans quantité, ingrédient absent.
  - `expiringSoon` et `dueLabel` : bornes (hier, aujourd'hui, après-demain, dans 3 j), limite de cinq.
- **Serveur** :
  - store : fusion à l'ajout (et date la plus proche), retrait à 0, liens et décoche (endroit changé, produit disparu), plafond ;
  - routes : statuts, validation, produit de base refusé, `finish` avec et sans `restock`, `use` en transaction ;
  - coche de « Courses » : ajout, rayon exclu, produit de base, autre liste ignorée, décoche, même chemin pour l'outil `lists` ;
  - `GET /meals/shopping` porte `stock` ;
  - outils : chaque action, nom ambigu, produit de base, carte figée, lignes décochées, plafond ; bulles ;
  - briefing : la consigne contient « À finir vite ».
- **Appli** :
  - onglet : sections, tri, pastilles, recherche, écran vide ;
  - feuille : quantité, endroit, date, Fini, Fini à racheter ;
  - ajout : endroit deviné, date ;
  - liste Courses : message et Annuler ;
  - Faire les courses : couvert, partiel ;
  - fin du mode cuisine : feuille, coches, envoi, pas de feuille sans produit ;
  - carte et bulles ;
  - copie hors connexion.
