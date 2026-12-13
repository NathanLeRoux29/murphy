# Catalogue d'exercices : source, licence et traduction

Ce dossier contient quatre fichiers suivis par Git : `exercises.fr.json` et `everkinetic.lock.json`, lus par la commande `exercises:import` du serveur (voir le README du serveur, section « Catalogue d'exercices »), ce `README.md` et `LICENSE`. Le reste du dossier (la base locale, les dessins importés) n'est jamais suivi.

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
- aucun nom de personne : les attributions retirées des étapes, et les exercices qui portent le nom d'une personne (et la machine guidée) renommés de façon descriptive, leur slug d'Everkinetic gardé ;
- deux paires d'exercices identiques chez Everkinetic portent un nom français suivi de « (variante) ».

Un exercice absent de `exercises.fr.json` garde son texte anglais d'Everkinetic, marqué « non traduit » (`translated: false`).

## Les deux dessins : départ et fin

Everkinetic dessine chaque exercice deux fois : `relaxation` (le muscle travaillé relâché, étiré) et `tension` (le muscle contracté). Ce ne sont pas toujours le départ et la fin : un curl, un tirage ou des fentes partent de `relaxation`, mais un squat, un développé couché ou certaines pompes partent bras ou jambes tendus, de `tension`, et descendent d'abord.

Le champ `startDrawing` d'un exercice dit quel dessin montre sa **position de départ**, d'après ses étapes et ses dessins, vérifiés un à un ; sans ce champ, c'est `relaxation`. L'autre dessin est la fin. L'import les copie sous `exercises/<slug>-start.svg` et `exercises/<slug>-end.svg`.
