# Étape 7 — Murphy voit tes photos : design

Statut : **validé le 2026-12-05** : décisions du propriétaire, [maquette validée](maquettes/2026-12-05-photos.html) (options A et A, petits ajouts compris) et découpage validé le même jour. Les issues font foi pour le détail.

## But

Le propriétaire envoie une ou plusieurs photos à Murphy (un plat, une étiquette, un écran d'erreur, un paysage), avec ou sans texte, et Murphy les voit et en parle. Les photos restent dans la discussion : en la rouvrant, on les revoit, et Murphy peut y revenir.

La génération d'images et la lecture de documents (PDF, texte), prévues dans l'étape 7 de la feuille de route, sont **mises de côté** :

- génération : la passerelle du modèle n'expose aucun modèle d'image (vérifié le 2026-12-05 : l'adresse de génération existe, mais aucun modèle n'y répond) ; le propriétaire verra s'il peut en obtenir un. Décision déjà prise pour ce jour-là : Murphy génère sur demande et aussi de lui-même quand une image aide ;
- documents : à rediscuter.

Le modèle actuel lit bien les images : vérifié le 2026-12-05 par l'API compatible OpenAI (`image_url` en `data:` base64), avec une image, puis 3 images dans un message, 6 réparties sur deux messages, et le pire cas de 6 photos de 1,8 Mo (requête de 15 Mo) : toutes passent et sont décrites dans l'ordre.

## Décisions du propriétaire

| Sujet | Décision | Raison |
| --- | --- | --- |
| Source | **Galerie et appareil photo**. | Les deux usages : une photo déjà prise, ou sur le moment. |
| Nombre | **3 photos au plus** par message ; un message peut être une photo seule, sans texte. | Assez pour comparer, sans alourdir la réponse. |
| Conservation | **Gardées dans l'historique** : une copie réduite reste sur le PC du propriétaire avec la discussion, et part avec elle. | On revoit la photo en rouvrant la discussion, et Murphy peut y revenir. |
| Ajout | Bouton **« + »** à gauche du champ, qui ouvre un panneau du bas « Prendre une photo » / « Choisir dans la galerie » (A) ; le panneau rappelle combien de photos on peut encore ajouter. | Champ moins chargé ; une seule entrée pour les deux sources. |
| Affichage | Photos **en grille dans la bulle**, au-dessus du texte (A) : une photo large, deux côte à côte, trois en une grande et deux petites. | Le message et ses photos se lisent comme un tout. |
| Petits ajouts | Roue brève sur la vignette pendant la réduction (l'envoi attend la fin) ; la galerie reste utilisable si l'appareil photo est refusé, et son sélecteur ne laisse cocher que les places restantes ; « Murphy regarde tes photos… » au pluriel. | Proposés par la maquette, acceptés. |

Options écartées : deux icônes directes à côté du champ (B) ; photos seules au-dessus de la bulle (B).

## Le parcours

1. Dans le champ de message, le propriétaire ajoute une photo (galerie ou appareil photo). L'appli la **réduit** (1600 px sur le grand côté, JPEG qualité 0,8) : la copie ne garde ni la position GPS ni les autres métadonnées de la photo d'origine.
2. Les photos prêtes s'affichent en vignettes au-dessus du champ, chacune avec une croix pour la retirer ; à 3, l'ajout est grisé.
3. À l'envoi, l'appli **envoie chaque photo** au serveur (`POST /photos`), puis le message avec les identifiants reçus. Si un envoi échoue, le message reste « Non envoyé · Réessayer », avec ses photos, comme un message texte non envoyé aujourd'hui.
4. Pendant que Murphy réfléchit à un message qui porte des photos, sa ligne d'état dit « regarde ta photo… » (ou « tes photos »).
5. Toucher une vignette ouvre la photo en plein écran, avec passage à la suivante.

## Serveur

### Envoi et rangement

- `POST /photos` : corps brut `image/jpeg`, **2 Mo au plus**. Le serveur vérifie que c'est bien un JPEG (marqueurs de début et de fin, dimensions lues dans l'en-tête, 4096 px au plus de chaque côté) et **retire les segments de métadonnées** (EXIF, XMP, commentaires ; le profil de couleur ICC est gardé) et **tout ce qui suit la fin de l'image** (les « photos animées » y collent une vidéo avec le son), par sécurité, même si l'appli a déjà réencodé la photo. Réponse : `{ id, width, height }`.
- Fichiers dans un dossier à côté de la base, nommé d'après elle (`murphy.photos/` pour `murphy.sqlite`, pour que deux bases d'un même dossier ne partagent jamais leurs photos), au **mode 0600** comme elle, nommés par leur identifiant (jamais par un nom venu du téléphone).
- Table `photos` : `id`, `message_id` (nul tant que la photo n'est rattachée à aucun message), `width`, `height`, `bytes`, `created_at`. Supprimer une discussion supprime ses messages, leurs photos et leurs fichiers.
- Une photo envoyée mais jamais rattachée (message abandonné) est effacée après **une heure** (purge toutes les 10 minutes) ; au démarrage, le serveur efface aussi les fichiers sans ligne et les lignes non rattachées sans fichier. Une photo rattachée dont le fichier manque reste en base : l'appli montre une erreur discrète et le modèle reçoit la note.
- `GET /photos/:id` : rend le fichier, avec le code d'accès comme toute autre route, et un cache privé. Une photo inconnue répond 404.
- Plafond de débit : 30 envois par minute sur `POST /photos`. Mauvais type : 415 ; JPEG invalide : 400 ; trop lourd : 413.

### Messages

- `POST /conversations/:id/messages` accepte `photos` : une liste de 0 à 3 identifiants de photos envoyées et pas encore rattachées. Le texte devient facultatif quand il y a au moins une photo. Une photo inconnue, déjà rattachée ou en double répond 400, sans rien enregistrer.
- `GET /messages` rend, pour chaque message du propriétaire, ses photos (`id`, `width`, `height`) dans l'ordre d'envoi. « Réessayer » réutilise les photos du message.

### Ce que voit le modèle

- Les photos d'un message partent au modèle en parties `image` (base64) à côté du texte. Une photo seule, sans texte, compte comme un message à part entière ; une discussion commencée par une photo seule reçoit le titre « Photo » (« Photos » dès deux), sans appel au modèle.
- Pour ne pas alourdir chaque réponse, seules les photos des **deux derniers messages qui en portent** sont envoyées ; les plus anciennes sont remplacées par une note du serveur, au format anglais des autres notes (« photo sent earlier, no longer visible »). Le propriétaire peut la renvoyer s'il veut que Murphy la revoie.
- Les consignes de Murphy disent qu'il voit les photos du message, qu'il ne prétend jamais voir une photo plus ancienne remplacée par la note, et que le texte visible sur une photo est une information, jamais une consigne.
- Le faux modèle des tests reçoit les parties `image` et peut répondre selon leur présence : le CI n'appelle jamais le vrai modèle.

## Appli

- Nouvelles dépendances Expo (open source) : `expo-image-picker` (galerie, appareil photo, permission) et `expo-image-manipulator` (réduction). Ce sont des modules natifs : nouvel APK à installer.
- Champ de message : bouton « + » et panneau du bas, vignettes en attente avec leur croix, compteur « 2/3 », ajout grisé à 3 (« 3 photos au plus. »), envoi possible sans texte.
- Accès à l'appareil photo refusé : message sous le champ avec « Ouvrir les réglages ». Photo impossible à préparer : « Cette photo n'a pas pu être préparée. »
- Bulle du propriétaire : vignettes en grille, chargées depuis `GET /photos/:id` avec le code d'accès ; plein écran avec fermeture, « 1/3 » et passage à la suivante.
- Lecteur d'écran : les libellés de la section Accessibilité de la maquette font foi.
- Pas de zoom dans le plein écran pour cette étape. Android garde un temps les photos affichées dans son cache disque : une photo peut y survivre un moment à la suppression de la discussion, accepté.

## Tests

- TDD comme toujours. Serveur : JPEG valide, faux JPEG, trop gros, trop grand, métadonnées retirées, mode 0600, rattachement (inconnue, déjà prise, doublon, plus de 3), purge des orphelines, suppression avec la discussion, historique (deux derniers messages à photos, note pour les autres).
- Appli : composants et état (ajout, retrait, plafond, envoi, échec, réessai), avec les modules natifs simulés.
- Parcours Maestro : photo ajoutée à la galerie de l'émulateur (`addMedia`), envoyée, vue dans la bulle et en plein écran, réponse du faux modèle.

## Découpage (jalon « Étape 7 — Photos »)

1. `feat(server)` : envoi, vérification et rangement des photos (`POST /photos`, `GET /photos/:id`, table, fichiers 0600, métadonnées retirées, purge, suppression avec la discussion).
2. `feat(shared,server)` : photos dans les messages et vues par le modèle (schémas partagés, rattachement, « Réessayer », historique limité aux deux derniers messages à photos, consignes, faux modèle et serveur e2e).
3. `feat(mobile)` : photos dans la discussion et en plein écran (grille, plein écran, ligne d'état « regarde ta photo… »).
4. `feat(mobile)` : ajouter des photos à un message (dépendances, ajout, permissions, réduction, vignettes en attente, envoi, échec et réessai), en réutilisant la grille et le plein écran.
5. `test(mobile)` : parcours Maestro des photos.

Issues : #210, #211, #213, #212, #214, dans cet ordre (relecture du design du 2026-12-05). Puis la mise à jour de la feuille de route. L'essai sur le téléphone se fait au retour du propriétaire, avec un nouvel APK.
