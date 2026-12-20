# Règles de confidentialité de Murphy

Murphy est un assistant personnel open source. Chaque installation sert une seule personne : celle qui l'installe sur son propre serveur. Il n'y a ni compte, ni service hébergé, ni publicité.

## Données traitées

- **Discussions et mémoire** : rangées dans la base SQLite du serveur de la personne qui a installé Murphy.
- **Photos** : rangées en fichiers dans un dossier à côté de cette base, sur le même serveur. Une photo qui n'est rattachée à aucun message est effacée au bout d'une heure environ ; supprimer une discussion supprime ses photos.
- **Agenda Google** (si la personne le connecte) : Murphy demande l'accès `https://www.googleapis.com/auth/calendar` (lecture et écriture des agendas). Il s'en sert uniquement pour répondre aux questions de la personne sur son agenda, et pour créer, modifier ou supprimer un événement après sa confirmation explicite dans l'appli. Le jeton d'accès de Google est rangé dans la base du serveur ; ce jeton n'est jamais envoyé à l'appli ni écrit dans les journaux. Les événements ne sont pas copiés dans une base à part : seuls restent les messages de la discussion où Murphy en a parlé, et ce que la personne lui demande de retenir.
- **Gmail** (si la personne l'autorise, avec la même connexion Google) : Murphy demande l'accès `https://www.googleapis.com/auth/gmail.modify` (lire, chercher, écrire des brouillons, envoyer et ranger les mails). Cet accès ne permet pas de supprimer un mail pour de bon. Murphy lit les mails pour répondre aux demandes de la personne ; toute écriture (brouillon, envoi, rangement) attend sa confirmation explicite dans l'appli. Les mails ne vont qu'au modèle de langage configuré sur son serveur, et ne sont jamais écrits dans les journaux.
- **Modèle de langage** : le contenu d'une discussion, dont les événements d'agenda utiles à la réponse, est envoyé au modèle de langage que la personne a configuré sur son serveur.
- **Recherche web et signalements** : quand Murphy cherche sur Internet ou prépare un signalement que la personne valide, la recherche passe par le moteur SearXNG configuré, et le signalement est publié sur GitHub.

## Partage et utilisation limitée

Aucune donnée n'est vendue, ni partagée avec des tiers, ni utilisée pour de la publicité. Personne d'autre que la personne qui a installé Murphy ne lit ses données d'agenda, et elles ne servent pas à entraîner un modèle d'intelligence artificielle. L'utilisation des données reçues des API Google respecte les [règles relatives aux données utilisateur des services d'API Google](https://developers.google.com/terms/api-services-user-data-policy), y compris les exigences d'utilisation limitée.

## Révoquer l'accès et effacer les données

L'accès à l'agenda se retire à tout moment depuis la page [Applications tierces ayant accès à votre compte](https://myaccount.google.com/connections) du compte Google. Supprimer le dossier de données du serveur (la base et le dossier des photos) efface toutes les données de Murphy.

## Contact

Pour toute question : une issue sur le [dépôt du projet](https://github.com/NathanLeRoux29/murphy/issues). Les issues sont publiques : n'y mettez aucune donnée personnelle.
