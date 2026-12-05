# Étape 7 — Murphy voit tes photos : design

Statut : **validé le 2026-12-05** : décisions du propriétaire, [maquette validée](maquettes/2026-12-05-photos.html) (options A et A, petits ajouts compris) et découpage validé le même jour. Les issues font foi pour le détail.

## But

Le propriétaire envoie une ou plusieurs photos à Murphy (un plat, une étiquette, un écran d'erreur, un paysage), avec ou sans texte, et Murphy les voit et en parle. Les photos restent dans la discussion : en la rouvrant, on les revoit, et Murphy peut y revenir.

La génération d'images et la lecture de documents (PDF, texte), prévues dans l'étape 7 de la feuille de route, sont **mises de côté** :

- génération : la passerelle du modèle n'expose aucun modèle d'image (vérifié le 2026-12-05 : l'adresse de génération existe, mais aucun modèle n'y répond) ; le propriétaire verra s'il peut en obtenir un. Décision déjà prise pour ce jour-là : Murphy génère sur demande et aussi de lui-même quand une image aide ;
- documents : à rediscuter.

Le modèle actuel lit bien les images : vérifié le 2026-12-05 avec une image de test envoyée par l'API compatible OpenAI (`image_url` en `data:` base64).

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

- `POST /photos` : corps brut `image/jpeg`, **2 Mo au plus**. Le serveur vérifie que c'est bien un JPEG (marqueurs de début et de fin, dimensions lues dans l'en-tête, 4096 px au plus de chaque côté) et **retire les segments de métadonnées** (EXIF, XMP, commentaires) par sécurité, même si l'appli les a déjà retirés. Réponse : `{ id, width, height }`.
- Fichiers dans un dossier `photos/` à côté de la base, au **mode 0600** comme elle, nommés par leur identifiant (jamais par un nom venu du téléphone).
- Table `photos` : `id`, `message_id` (nul tant que la photo n'est rattachée à aucun message), `width`, `height`, `bytes`, `created_at`. Supprimer une discussion supprime ses messages, leurs photos et leurs fichiers.
- Une photo envoyée mais jamais rattachée (message abandonné) est effacée après **une heure** ; au démarrage, le serveur efface aussi les fichiers sans ligne et les lignes sans fichier.
- `GET /photos/:id` : rend le fichier, avec le code d'accès comme toute autre route, et un cache privé. Une photo inconnue répond 404.
- Plafond de débit sur `POST /photos`, comme sur l'envoi de messages.

### Messages

- `POST /conversations/:id/messages` accepte `photos` : une liste de 0 à 3 identifiants de photos envoyées et pas encore rattachées. Le texte devient facultatif quand il y a au moins une photo. Une photo inconnue, déjà rattachée ou en double répond 400, sans rien enregistrer.
- `GET /messages` rend, pour chaque message du propriétaire, ses photos (`id`, `width`, `height`) dans l'ordre d'envoi. « Réessayer » réutilise les photos du message.

### Ce que voit le modèle

- Les photos d'un message partent au modèle en parties `image` (base64) à côté du texte.
- Pour ne pas alourdir chaque réponse, seules les photos des **deux derniers messages qui en portent** sont envoyées ; les plus anciennes sont remplacées par une note du serveur « [photo envoyée plus tôt, plus visible] ». Le propriétaire peut la renvoyer s'il veut que Murphy la revoie.
- Les consignes de Murphy disent qu'il voit les photos du message et qu'il ne prétend jamais voir une photo plus ancienne remplacée par la note.
- Le faux modèle des tests reçoit les parties `image` et peut répondre selon leur présence : le CI n'appelle jamais le vrai modèle.

## Appli

- Nouvelles dépendances Expo (open source) : `expo-image-picker` (galerie, appareil photo, permission) et `expo-image-manipulator` (réduction). Ce sont des modules natifs : nouvel APK à installer.
- Champ de message : bouton « + » et panneau du bas, vignettes en attente avec leur croix, compteur « 2/3 », ajout grisé à 3 (« 3 photos au plus. »), envoi possible sans texte.
- Accès à l'appareil photo refusé : message sous le champ avec « Ouvrir les réglages ». Photo impossible à préparer : « Cette photo n'a pas pu être préparée. »
- Bulle du propriétaire : vignettes en grille, chargées depuis `GET /photos/:id` avec le code d'accès ; plein écran avec fermeture, « 1/3 » et passage à la suivante.
- Lecteur d'écran : « Photo 1 sur 3 », « Retirer la photo 1 », « Ouvrir la photo en grand ».

## Tests

- TDD comme toujours. Serveur : JPEG valide, faux JPEG, trop gros, trop grand, métadonnées retirées, mode 0600, rattachement (inconnue, déjà prise, doublon, plus de 3), purge des orphelines, suppression avec la discussion, historique (deux derniers messages à photos, note pour les autres).
- Appli : composants et état (ajout, retrait, plafond, envoi, échec, réessai), avec les modules natifs simulés.
- Parcours Maestro : photo ajoutée à la galerie de l'émulateur (`addMedia`), envoyée, vue dans la bulle et en plein écran, réponse du faux modèle.

## Découpage (jalon « Étape 7 — Photos »)

1. `feat(server)` : envoi, vérification et rangement des photos (`POST /photos`, `GET /photos/:id`, table, fichiers 0600, métadonnées retirées, purge, suppression avec la discussion).
2. `feat(shared,server)` : photos dans les messages et vues par le modèle (schémas partagés, rattachement, « Réessayer », historique limité aux deux derniers messages à photos, consignes, faux modèle, « regarde ta photo… »).
3. `feat(mobile)` : ajouter des photos à un message (dépendances, ajout, permissions, réduction, vignettes en attente, envoi, échec et réessai).
4. `feat(mobile)` : photos dans la discussion et en plein écran.
5. `test(mobile)` : parcours Maestro des photos.

Puis la mise à jour de la feuille de route. L'essai sur le téléphone se fait au retour du propriétaire, avec un nouvel APK.
