# Entraînement hors connexion — design (#463)

Maquette validée par le propriétaire le 2026-12-25 : `maquettes/2026-12-25-hors-connexion.html`.

## Ce que le propriétaire a choisi

- **Périmètre** : la séance du jour marche sans réseau. On peut voir la semaine et la séance prévue, cocher les séries, utiliser le minuteur et noter le ressenti et les douleurs. L'Historique et les Progrès restent en ligne.
- **Avance** : l'appli garde sur le téléphone la semaine en cours, avec ses séances, leurs exercices et leurs dessins. Cette copie est rafraîchie à chaque ouverture avec réseau.
- **Signal** : un bandeau discret en haut de l'écran. Il affiche « Hors connexion », complété selon l'écran (« semaine gardée mer. 24 à 18:02 », « 3 séries en attente »), puis « Envoi… », et disparaît quand tout est parti.
- **Discussion** : un message écrit à Murphy sans réseau reste en attente. Il part tout seul au retour du réseau, et Murphy répond à ce moment-là.

## Ce qui existe déjà

- La file hors connexion de #311 (`apps/mobile/src/reminders/queue.ts`) garde les séries (`training-set`), la course (`training-run`) et la note du lendemain matin (`training-morning`). Elle est stockée dans le stockage chiffré des réglages et rejouée régulièrement tant que l'écran de séance est ouvert. Une série cochée hors réseau affiche déjà « en attente d'envoi ».
- Le serveur écrase une série renvoyée : il fait un upsert sur `(sessionExerciseId, setNumber)`, avec l'heure `at` envoyée. Le ressenti renvoyé remplace aussi le précédent, douleurs comprises. Dans les deux cas, il n'y a pas de doublon.
- Le minuteur de séance ne demande rien au serveur.
- La discussion connaît déjà le statut `unsent` avec « Réessayer ». Ce statut n'existe qu'en mémoire : il est perdu si l'appli est fermée.

## Règles

| Sujet | Règle |
|---|---|
| Hors connexion | Une requête qui n'atteint pas le serveur (une erreur réseau, pas une réponse d'erreur). L'état est partagé par toute l'appli : il passe à « hors connexion » au premier échec réseau, et redevient « en ligne » à la première réponse reçue. |
| Copie gardée | La semaine en cours : la réponse de l'onglet Semaine, et le détail de chaque séance avec les séries déjà faites. Les fiches et les dessins de ses exercices sont aussi gardés. Chaque lecture réussie remplace la copie. La semaine suivante n'est pas gardée. La copie est un fichier JSON dans le dossier de l'appli (`expo-file-system`), lu et validé par les schémas zod partagés : un fichier illisible équivaut à aucune copie. |
| Ce qui attend | Les séries, la course, le ressenti avec ses douleurs, la note du lendemain matin et les messages à Murphy. Ils partent dans l'ordre où ils ont été faits, chacun avec son heure réelle. |
| Doublons | Une série ou un ressenti renvoyé remplace ce que le serveur a déjà. Un message en attente n'est pas renvoyé si le serveur l'a déjà : l'appli relit la conversation avant l'envoi, ou le message porte un identifiant client que le serveur dédoublonne, au choix de l'implémentation. |
| Refus du serveur | Une chose que le serveur refuse pour de bon (par exemple une séance supprimée entre-temps) est retirée de la file, et l'appli le dit, comme elle le fait aujourd'hui pour une série. |
| Grisé sans réseau | Déplacer, reporter ou sauter une séance, ainsi que l'Historique et les Progrès, qui affichent « … s'affichera avec le réseau ». « Remplacer un exercice » écrit à Murphy : la demande attend comme un message. |
| Rejeu | La file est rejouée à l'ouverture de l'appli, au retour au premier plan, puis régulièrement tant que quelque chose attend. Ce n'est plus seulement le cas quand l'écran de séance est ouvert. |

## Écrans

1. **Onglet Semaine** : sans réseau, il s'affiche depuis la copie, avec le bandeau « Hors connexion · semaine gardée <jour> à <heure> ».
2. **Séance** : elle s'affiche depuis la copie, avec le bandeau « Hors connexion · N séries en attente ». Une séance absente de la copie affiche « Cette séance n'est pas sur le téléphone. Elle s'ouvrira avec le réseau. »
3. **Terminer** : le ressenti est mis dans la file, et la séance passe à « Séance faite. » sur le téléphone. Le bandeau affiche alors « séance et ressenti en attente ». La note du lendemain matin et le tour de Murphy « séance faite » sont lancés au retour du réseau, une fois le ressenti accepté (aujourd'hui, ils suivent la réponse 200).
4. **Menu de la séance** : Déplacer, Reporter et Sauter sont grisés, avec la mention « Avec le réseau ». « Remplacer un exercice » porte la mention « Ta demande partira au retour du réseau ».
5. **Discussion** : un message en attente porte « En attente · partira au retour du réseau » et est gardé sur le téléphone. On peut en écrire d'autres : ils partent dans l'ordre. Toucher un message en attente propose « Annuler l'envoi ».
6. **Retour du réseau** : le bandeau affiche « Envoi de N séries… », puis disparaît. Les messages partent, et Murphy répond.

## Découpage en issues

Les quatre issues sont côté appli. L'issue C peut demander une petite retouche serveur : un champ `at` optionnel pour le ressenti.

- **A. État hors connexion, copie de la semaine et des séances, bandeau.** Elle comprend l'état partagé, la copie JSON, l'onglet Semaine et la séance lus depuis la copie, le bandeau, la séance absente de la copie, et l'Historique et les Progrès « s'affichera avec le réseau ».
- **B. Fiches et dessins hors connexion.** La copie garde les fiches et les dessins (SVG et photos) des exercices de la semaine. La fiche d'un exercice les lit depuis la copie quand le réseau manque. Elle dépend de A.
- **C. Ressenti en file, séance faite sur le téléphone, menu grisé, rejeu global.** Elle comprend l'action `training-feedback` dans la file, avec l'heure réelle et l'enchaînement de la note du lendemain et du tour de Murphy au retour. Elle ajoute aussi le compteur du bandeau, « Envoi… », le rejeu à l'ouverture et au premier plan, et le menu grisé. Elle dépend de A.
- **D. Messages en attente.** Elle comprend le statut en attente gardé sur le téléphone, l'envoi automatique dans l'ordre au retour du réseau, « Annuler l'envoi », l'absence de doublon, et la demande « Remplacer un exercice » qui attend. Elle touche au cœur de la discussion, donc un passage e2e est prévu.

L'ordre est A, puis B et C, puis D.

## Tests

- Des tests unitaires pour la copie : lecture, validation, fichier abîmé, remplacement.
- Des tests pour l'état hors connexion, la file (nouvelle action, ordre, refus) et le statut en attente des messages.
- Des tests d'écran pour le bandeau, la séance lue depuis la copie et le menu grisé.
- e2e : le CI ne peut pas couper le réseau de l'émulateur de façon fiable. Les tests unitaires et d'écran couvrent donc ces cas. Un passage e2e des parcours existants est prévu pour D, qui touche à la discussion.
