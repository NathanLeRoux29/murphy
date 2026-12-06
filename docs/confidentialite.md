# Règles de confidentialité de Murphy

Murphy est un assistant personnel open source. Chaque installation sert une seule personne : celle qui l'installe sur son propre serveur. Il n'y a ni compte, ni service hébergé, ni publicité.

## Données traitées

- **Discussions, mémoire et photos** : rangées dans la base SQLite du serveur de la personne qui l'a installé. Les photos sont effacées au bout d'une heure si elles ne sont pas rattachées à un message.
- **Agenda Google** (si la personne le connecte) : Murphy lit les événements de ses agendas pour répondre à ses questions, et ne crée, modifie ou supprime un événement qu'après sa confirmation explicite dans l'appli. Le jeton d'accès de Google reste sur son serveur ; il n'est jamais envoyé à l'appli ni écrit dans les journaux.
- **Modèle de langage** : le contenu d'une discussion, dont les événements d'agenda utiles à la réponse, est envoyé au modèle de langage que la personne a configuré sur son serveur, et à lui seul.

## Partage

Aucune donnée n'est vendue, ni partagée avec des tiers, ni utilisée pour de la publicité. L'utilisation des données reçues des API Google respecte les [règles relatives aux données utilisateur des services d'API Google](https://developers.google.com/terms/api-services-user-data-policy), y compris les exigences d'utilisation limitée.

## Révoquer l'accès

L'accès à l'agenda se retire à tout moment depuis la page [Applications tierces ayant accès à votre compte](https://myaccount.google.com/connections) du compte Google. Effacer la base du serveur efface toutes les données de Murphy.

## Contact

Pour toute question : une issue sur le [dépôt du projet](https://github.com/NathanLeRoux29/murphy/issues).
