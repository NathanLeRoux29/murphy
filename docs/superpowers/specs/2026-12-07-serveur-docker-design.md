# Serveur de tous les jours dans Docker : design

Issue #255. Discuté et validé avec le propriétaire le 2026-12-07.

## But

Le serveur de Murphy se lance quand le PC démarre, revient seul après un plantage et se met à jour seul après chaque fusion sur `dev`. Le téléphone ne voit aucune différence : même adresse, même port 3000, en Wi-Fi comme par Tailscale.

## Décisions du propriétaire (2026-12-07)

- **Docker**, avec l'image du dépôt (`apps/server/Dockerfile`, déjà documentée dans le README du serveur).
- **Mise à jour automatique depuis `dev`** : le PC regarde toutes les 5 minutes si `dev` a bougé ; si oui, il reconstruit l'image et relance le conteneur.
- **Données dans un dossier du PC**, `~/murphy/data` (base SQLite et dossier des photos), plutôt qu'un volume Docker : facile à voir, à copier et à sauvegarder.
- **Murphy et SearXNG regroupés** dans un seul fichier `docker compose`.
- **Plusieurs utilisateurs, plus tard.** Ce sera une étape à part : soit un conteneur par personne, chacun avec son sous-dossier de `~/murphy/data`, soit de vrais comptes dans un même serveur. Rien n'est codé maintenant ; l'idée est notée dans la feuille de route.

## Ce qui va dans le dépôt (`deploy/`)

- **`compose.yaml`**
  - **Service `murphy`** :
    - construit depuis `apps/server/Dockerfile` ;
    - `restart: unless-stopped`, arrêt en 20 s ;
    - port `3000:3000` ;
    - fichier d'environnement `${MURPHY_HOME:-~/murphy}/murphy.env` ;
    - dossier `${MURPHY_HOME}/data` monté sur `/data` ;
    - `TZ=Europe/Paris` ;
    - `SEARXNG_URL=http://searxng:8080`.
  - **Service `searxng`** :
    - même image épinglée et même `settings.yml` que la configuration actuelle (`apps/server/searxng/`) ;
    - secret dans `${MURPHY_HOME}/searxng.env` ;
    - port `127.0.0.1:8080`, gardé pour le serveur de développement et les essais.
  - Aucun chemin absolu ni secret dans le fichier : tout passe par `MURPHY_HOME` et les fichiers d'environnement hors du dépôt.
- **`murphy-update`**, script de mise à jour, lancé par un minuteur. Il travaille dans **un clone à part** (`${MURPHY_HOME}/src`), jamais dans le dossier de développement.
  1. `git fetch`. Si `origin/dev` n'a pas bougé depuis la dernière mise à jour réussie, il ne fait rien.
  2. Il construit l'image, étiquetée avec l'empreinte du commit. Si la construction échoue, le serveur en place continue et l'échec est journalisé.
  3. Il fait une sauvegarde de `data/` : conteneur arrêté quelques secondes, copie dans `${MURPHY_HOME}/backups/<date>-<commit>/`. Les 5 dernières sont gardées.
  4. Il relance `murphy` avec la nouvelle image et attend `healthy`, deux minutes au plus.
  5. Si le serveur ne devient pas `healthy`, il revient à l'image précédente avec la sauvegarde de `data/` (une migration a pu passer), et journalise.
  6. Il écrit l'état (dernier commit en place, date, résultat) dans `${MURPHY_HOME}/update.log`, sans aucun secret.
  - Un seul `murphy-update` à la fois : un verrou empêche deux mises à jour simultanées.
- **Unités systemd utilisateur** : `murphy-update.service` et `murphy-update.timer`, toutes les 5 minutes et au démarrage. La session reste active sans connexion (« linger », déjà activé sur le PC). Le démarrage au boot des conteneurs eux-mêmes repose sur Docker (`unless-stopped`).
- **README** (section Docker du serveur) : installation, journaux (`docker compose logs -f murphy`), état (`update.log`, `docker compose ps`), connexion Google dans le conteneur, retour arrière à la main.

## Bascule sur le PC (faite par l'agent, une fois)

1. Créer `~/murphy/murphy.env` à partir de la configuration actuelle, **sans afficher aucun secret**.
   - Retirer `DB_PATH`, `HOST` et `PORT`, que l'image fixe.
   - Ajouter `TZ` et `SEARXNG_URL`.
   - Créer `~/murphy/searxng.env` avec le secret actuel de SearXNG.
   - Droits `600` sur les deux fichiers.
2. Copier la base actuelle et le dossier des photos dans `~/murphy/data`, serveur de développement arrêté.
   - La connexion Google et toute la mémoire suivent avec la base.
3. Arrêter et retirer l'ancien conteneur SearXNG ; ses volumes sont gardés.
4. Arrêter le serveur de développement.
5. Faire la première mise à jour.
6. Vérifier :
   - `/health` répond ;
   - une discussion depuis le téléphone, en Wi-Fi et par Tailscale ;
   - une recherche web ;
   - l'agenda est connecté ;
   - les photos s'affichent.
7. Activer le minuteur.

Ensuite, le serveur de développement ne sert plus qu'aux essais, sur un autre port. La base de développement (`apps/server/data/`) n'est **ni supprimée ni modifiée**.

## Sécurité

- Les secrets restent dans `~/murphy/*.env` (droits `600`), hors du dépôt et hors de l'image.
- Le script n'affiche ni ne journalise aucune variable d'environnement.
- Le clone de déploiement ne suit que `origin/dev` du dépôt public. Il n'exécute rien d'autre que la construction Docker et le lancement.
- SearXNG reste joignable seulement depuis la machine (`127.0.0.1`) et par le réseau interne de compose.

## Tests

- Le script de mise à jour est testé avec des faux `git` et `docker` dans le `PATH` :
  - rien à faire quand `dev` n'a pas bougé ;
  - construction ratée ;
  - mise à jour réussie ;
  - serveur qui ne devient pas `healthy` : retour arrière ;
  - verrou ;
  - rotation des sauvegardes ;
  - aucun secret dans le journal.
- `compose.yaml` est validé par `docker compose config` dans le CI, si l'outil est disponible, sinon par un test de structure.

## Hors périmètre

- Plusieurs utilisateurs : étape future.
- Sauvegardes ailleurs que sur le PC.
- Mise à jour de l'appli : l'APK reste construit et copié à la main.
