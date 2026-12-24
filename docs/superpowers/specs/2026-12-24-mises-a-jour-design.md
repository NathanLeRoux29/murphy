# Mises à jour automatiques de l'appli — design

Issue #502. Discutée avec le propriétaire le 2026-12-24, puis validée avec sa [maquette](maquettes/2026-12-24-mises-a-jour.html) (« Ok c'est bon vas y »).

## Contexte

- Aujourd'hui, une nouvelle version de l'appli suit un parcours manuel : quelqu'un construit l'APK sur le PC (`apk-dev`), le copie sur le téléphone par câble, et le propriétaire l'installe à la main.
- Le serveur, lui, se met déjà à jour tout seul depuis dev (`deploy/murphy-update`, toutes les 5 minutes).
- L'APK est signé avec la **clé de débogage publique** de React Native (`debug.keystore` du gabarit d'Expo). N'importe qui peut signer un APK qu'Android acceptera par-dessus Murphy. Ce n'est pas tolérable dès que le téléphone installe ce qu'il télécharge.
- Android n'installe jamais une appli en silence (hors appareil géré). Il faut une autorisation « Installer des applis inconnues » donnée une fois, puis un appui sur « Mettre à jour » à chaque version.

## Décisions du propriétaire (2026-12-24)

1. **Le PC construit l'APK tout seul** quand un commit de dev touche l'appli.
2. **Le téléphone télécharge tout seul**, puis une **notification** propose l'installation ; un bandeau à l'ouverture de l'appli et la section « Application » de Réglages la proposent aussi.
3. **Sur n'importe quel réseau** : pas de limite au Wi-Fi.
4. La maquette est retenue telle quelle, ses « pas dans cette étape » compris.

## Ce qui change

### 1. Une clé de signature à soi

- Une clé de publication propre à Murphy, créée une fois sur le PC, **hors du dépôt** : `~/murphy/keys/murphy-release.jks`, son mot de passe dans `~/murphy/keys/murphy-release.env` (droits `600`).
- Un plugin de configuration Expo (`apps/mobile/plugins/`) branche une configuration de signature `release` qui lit le chemin et les mots de passe dans des propriétés Gradle (`MURPHY_RELEASE_STORE_FILE`, `…_STORE_PASSWORD`, `…_KEY_ALIAS`, `…_KEY_PASSWORD`). Sans elles, la construction `release` garde la clé de débogage (le CI, les essais) : rien ne casse là où la clé n'existe pas.
- **Une seule fois**, le propriétaire désinstalle l'appli signée par la clé de débogage et installe la première signée par la nouvelle clé (Android refuse un changement de clé par-dessus). Il ressaisit l'adresse du serveur et le code d'accès ; ses données sont sur le serveur.
- Si la clé est perdue, les mises à jour par-dessus deviennent impossibles : une désinstallation de plus. Le README dit de la sauvegarder avec le reste de `~/murphy`.

### 2. La construction sur le PC

- Un script `deploy/murphy-apk`, lancé par un service et un minuteur systemd **utilisateur** (`murphy-apk.service`, `murphy-apk.timer`, toutes les 10 minutes), à côté de `murphy-update`.
- Il travaille dans son propre clone (`~/murphy/apk-src`), détaché sur `origin/dev`. Il ne construit que si un commit depuis le dernier APK touche `apps/mobile/`, `packages/shared/` ou les fichiers de dépendances (`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `package.json` racine).
- Un seul à la fois (`flock`), 30 minutes au plus, avec la même construction qu'`apk-dev` (prebuild, `assembleRelease`, `arm64-v8a`), signée par la clé du point 1. **Sans clé, il ne construit rien** et le dit dans son journal.
- Il range dans `~/murphy/apk/` :
  - `murphy-<version>.apk` (version `0.1.N` de `scripts/version.sh`) ;
  - `latest.json`, écrit en dernier, par renommage (jamais à moitié) : `{ version, versionCode, size, sha256, commit, builtAt }`.
- Il garde les 3 derniers APK de cette forme et ne touche à aucun autre fichier du dossier (les `murphy-dev-*.apk` faits à la main restent).
- Une construction ratée laisse `latest.json` tel quel : aucune version n'est proposée. Elle est réessayée au commit suivant, ou à la main.

### 3. Le serveur

- Le dossier `~/murphy/apk` est monté **en lecture seule** dans le conteneur `murphy` (`/apk`, variable `APP_UPDATES_DIR`). Sans la variable ou sans `latest.json`, les routes répondent « pas de version ».
- `GET /app/latest` (derrière le code d'accès) : `{ version, versionCode, size, sha256 }` ou `404` avec `code: 'not_found'`. `latest.json` est relu et validé par zod à chaque appel (fichier petit) ; un fichier illisible vaut « pas de version ».
- `GET /app/apk/:versionCode` (derrière le code d'accès) : l'APK de cette version, en flux, `Content-Type: application/vnd.android.package-archive`, `Content-Length`. Seule la version de `latest.json` est servie : le nom de fichier vient de `latest.json`, jamais de la requête, et doit avoir la forme `murphy-0.1.N.apk` dans le dossier. Sinon `404`.
- Journaux : la version et la taille seulement.

### 4. Le téléphone

- **Vérification** : à l'ouverture de l'appli, au retour au premier plan (une fois par heure au plus), et dans une tâche de fond (`expo-background-task`, comme les mails, environ toutes les 15 minutes ; même tâche ou une à côté, au choix du code).
- **Comparaison** : `versionCode` du serveur plus grand que celui de l'appli installée. Sinon rien.
- **Téléchargement** : dans le cache de l'appli (`expo-file-system`), sur n'importe quel réseau, en reprenant de zéro après une coupure. L'empreinte SHA-256 et la taille sont vérifiées ; un fichier qui ne correspond pas est effacé, jamais proposé. Un seul APK gardé : le précédent est effacé.
- **Notification** : une seule par version, « Mise à jour de Murphy prête » / « Version 0.1.N. Appuie pour l'installer. », actions « Installer » et « Plus tard », sur un canal à elle, silencieuse la nuit comme les mails. « Plus tard » ne la renvoie pas pour cette version.
- **Bandeau** sur l'accueil tant qu'une version prête n'est pas installée ; sa croix le cache jusqu'à la version suivante.
- **Réglages › Application** (en bas, avant Crédits ; remplace la ligne « Version … » actuelle) : version installée, puis « À jour · vérifié à 10 h 42 », « Version 0.1.N en téléchargement · 17 Mo sur 38 » avec barre, « Version 0.1.N prête » et « Installer la version 0.1.N », ou l'échec avec « Réessayer ». « Vérifier maintenant » quand elle est à jour.
- **Installation** : l'appli ouvre l'installateur d'Android sur l'APK (`ACTION_VIEW` sur une adresse `content://` du cache, type `application/vnd.android.package-archive`). Elle déclare `REQUEST_INSTALL_PACKAGES`. Si l'autorisation « Installer des applis inconnues » manque, elle montre d'abord l'explication de la maquette, puis ouvre le réglage d'Android pour Murphy (`ACTION_MANAGE_UNKNOWN_APP_SOURCES`) ; au retour, si l'autorisation est donnée, l'installation part. Savoir si l'autorisation est donnée (`canRequestPackageInstalls`) demande un petit module natif ; si c'est trop lourd, l'explication s'affiche au premier « Installer » seulement, et Android montre lui-même son refus ensuite.
- **Après l'installation**, l'appli redémarre ; l'APK du cache est effacé au démarrage suivant si la version installée l'a rattrapé.

## Sécurité

- L'APK ne vient que du serveur du propriétaire, derrière le code d'accès ; le téléphone vérifie la taille et l'empreinte annoncées par ce même serveur ; Android vérifie que la signature est celle de l'appli installée (clé du point 1, jamais publique).
- Le serveur ne sert qu'un fichier nommé par `latest.json`, de forme fixe, dans un dossier monté en lecture seule : pas de traversée de chemin.
- La clé et son mot de passe ne sont jamais dans le dépôt, ni dans une image Docker, ni dans un journal ; le CI ne les a pas.

## Tests

- **Script** (`deploy/murphy-apk`) : testé comme `murphy-update` (bats ou script de test du dépôt, s'il y en a un ; sinon tests de ses fonctions en bash) : choix de construire ou non selon les fichiers touchés, `latest.json` écrit en dernier, 3 APK gardés, rien sans clé. La construction Gradle elle-même est remplacée par une fausse commande.
- **Serveur** (vitest) : `latest.json` absent, illisible, valide ; APK servi, taille, type ; nom de fichier hors forme ou hors dossier refusé ; code d'accès exigé.
- **Appli** (jest) : comparaison des versions, téléchargement vérifié (empreinte fausse → effacé), une notification par version, « Plus tard », bandeau caché par version, états de Réglages, installation appelée avec le bon type.
- **e2e** (Maestro) : la section Application de Réglages contre le serveur de bout en bout, avec un faux `latest.json` (« À jour », puis une version plus grande → « prête »). L'installateur d'Android n'est pas joué.

## Pas dans cette étape

- La liste de ce qui change dans une version (« nouveautés »).
- Revenir à une version précédente depuis l'appli.
- L'iPhone.

## Découpage

1. **Clé de signature et construction sur le PC** : plugin de signature, `deploy/murphy-apk`, service et minuteur, README (création de la clé, sauvegarde, installation des unités systemd).
2. **Routes du serveur** : `GET /app/latest`, `GET /app/apk/:versionCode`, montage en lecture seule dans compose, schémas partagés.
3. **Appli** : vérification, téléchargement, notification, bandeau, Réglages › Application, installation et autorisation, parcours Maestro.

2 dépend de rien ; 3 dépend de 2 ; 1 est indépendante. Mise en service : après 1, création de la clé et réinstallation unique ; après 3, activation des unités systemd.
