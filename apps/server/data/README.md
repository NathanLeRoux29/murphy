# Catalogue d'exercices : source, licence et traduction

Ce dossier contient six fichiers suivis par Git : `exercises.fr.json`, `everkinetic.lock.json`, `free-exercise-db.fr.json` et `free-exercise-db.lock.json`, lus par la commande `exercises:import` du serveur (voir le README du serveur, section « Catalogue d'exercices »), ce `README.md` et `LICENSE`. Le reste du dossier (la base locale, les dessins et les photos importés) n'est jamais suivi.

## Source

Les exercices et leurs dessins viennent d'**Everkinetic** ([everkinetic/data](https://github.com/everkinetic/data)), publiés sous licence [Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)](https://creativecommons.org/licenses/by-sa/4.0/).

- `everkinetic.lock.json` épingle la version importée : le commit `446bb9a3d0c3beb6b84f7c9d77dfc8af707a2ab6` et la somme SHA-256 de chaque fichier téléchargé (`dist/exercises.json` et les dessins `dist/svg/*.svg`). Un fichier sans somme, ou dont la somme diffère, n'est jamais importé.
- Les dessins ne sont pas dans ce dépôt : la commande les télécharge et les copie dans le dossier des données du serveur.

## Traduction : `exercises.fr.json`

`exercises.fr.json` est une **adaptation** d'Everkinetic : la traduction française des noms et des étapes, les noms français des muscles et du matériel, et des erreurs à éviter. Comme l'œuvre d'origine, elle est publiée sous **CC BY-SA 4.0**. Toute réutilisation doit citer Everkinetic et Murphy, indiquer les modifications et garder la même licence.

Les modifications par rapport à l'original :

- les noms, les étapes et les conseils traduits en français, au tutoiement ; les pouces et les pieds convertis en centimètres et en mètres ; les fautes évidentes de l'anglais corrigées ; les restes de balises HTML (`<h3>`, `&nbsp;`) retirés ;
- les `tips` d'Everkinetic qui mettent en garde contre un défaut d'exécution sont devenus des **erreurs à éviter** ; les autres sont devenus une dernière étape « Conseil : … » ;
- pour une quarantaine d'exercices très courants (squats, soulevés de terre, développés, pompes, tractions, tirages, rowings, curls, fentes, dips, extensions des triceps à la poulie, crunch, élévations latérales, presse à cuisses), des erreurs à éviter classiques ont été **ajoutées pour Murphy** : Everkinetic n'en donne pas. Les autres exercices n'ont que celles tirées des `tips`, ou aucune ;
- aucun nom de personne : les attributions retirées des étapes, et les exercices qui portent le nom d'une personne (et la barre guidée) renommés de façon descriptive, leur slug d'Everkinetic gardé ;
- deux paires d'exercices identiques chez Everkinetic portent un nom français suivi de « (variante) ».

Un exercice absent de `exercises.fr.json` garde son texte anglais d'Everkinetic, marqué « non traduit » (`translated: false`).

## Les deux dessins : départ et fin

Everkinetic dessine chaque exercice deux fois : `relaxation` (le muscle travaillé relâché, étiré) et `tension` (le muscle contracté). Ce ne sont pas toujours le départ et la fin : un curl, un tirage ou des fentes partent de `relaxation`, mais un squat, un développé couché ou certaines pompes partent bras ou jambes tendus, de `tension`, et descendent d'abord.

Le champ `startDrawing` d'un exercice dit quel dessin montre sa **position de départ**, d'après ses étapes et ses dessins, vérifiés un à un ; sans ce champ, c'est `relaxation`. L'autre dessin est la fin. L'import les copie sous `exercises/<slug>-start.svg` et `exercises/<slug>-end.svg`.

## Les étirements : free-exercise-db

Everkinetic n'a aucun étirement. Les étirements du catalogue et leurs photos viennent de **free-exercise-db** ([yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db)), placé dans le **domaine public** par sa licence [Unlicense](https://unlicense.org/). Seuls les 123 exercices de la catégorie `stretching` sont importés.

- `free-exercise-db.lock.json` épingle la version importée : le commit `55d96380dc984af875228fb4ba576855584e67d9` et la somme SHA-256 de chaque fichier téléchargé (`dist/exercises.json` et les deux photos `exercises/<id>/0.jpg` et `1.jpg` de chaque étirement). Comme pour Everkinetic, un fichier sans somme, ou dont la somme diffère, n'est jamais importé.
- Les photos ne sont pas dans ce dépôt : la commande les télécharge, vérifie que ce sont des JPEG valides, retire leurs métadonnées et les copie à côté des dessins, sous `exercises/<slug>-start.jpg` (la photo `0`, le départ) et `exercises/<slug>-end.jpg` (la photo `1`, la fin).

`free-exercise-db.fr.json` est une **adaptation** de free-exercise-db : la traduction française des noms et des étapes, les noms français des muscles et du matériel. Comme l'original, elle est placée dans le **domaine public** (Unlicense). Les modifications par rapport à l'original :

- les noms et les étapes traduits en français, au tutoiement, les étapes fidèles à l'original, une à une ; les pouces et les pieds convertis en centimètres et en mètres ; les fautes évidentes de l'anglais corrigées, les remarques hors sujet retirées (« tu dois ressembler à Superman en vol ») ;
- les « Tip: » de l'anglais devenus « Conseil : » ;
- les noms rendus descriptifs (« Étirement des ischio-jambiers à la sangle »), pour que Murphy les trouve en cherchant « étirement » ou un muscle, et distincts de ceux d'Everkinetic ;
- le matériel : free-exercise-db dit souvent seulement `other` (« autre ») ; le champ `equipment` d'un étirement donne alors ce qu'il faut vraiment (une sangle, une chaise, un bâton, un mur, un banc…), et les étirements qui se font à deux portent `partenaire`. Sans ce champ, le matériel de l'original est traduit, et `other` laissé de côté ;
- le niveau `expert` de l'original devient `advanced` (avancé).

Un étirement absent de `free-exercise-db.fr.json` garderait son texte anglais, marqué « non traduit » (`translated: false`) ; tous les 123 sont traduits.
