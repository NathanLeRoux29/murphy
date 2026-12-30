# Serveur Murphy

Le serveur fait le lien entre l'appli et le modèle d'IA. Il reçoit les messages de l'appli, les envoie au modèle, renvoie la réponse au fur et à mesure (en _streaming_) et enregistre les conversations dans un fichier SQLite. Il est protégé par un code d'accès.

Ce guide explique comment l'installer, le configurer, le lancer (directement ou avec Docker), l'utiliser avec `curl` et le dépanner.

## Sommaire

- [Prérequis](#prérequis)
- [Configuration](#configuration)
- [Commandes](#commandes)
- [Vérifier le modèle avec `pnpm smoke`](#vérifier-le-modèle-avec-pnpm-smoke)
- [Référence de l'API](#référence-de-lapi)
- [Événements du flux (SSE)](#événements-du-flux-sse)
- [Une discussion complète avec `curl`](#une-discussion-complète-avec-curl)
- [Docker](#docker)
- [Recherche web avec SearXNG](#recherche-web-avec-searxng)
- [Recherche dans les anciennes discussions](#recherche-dans-les-anciennes-discussions)
- [Mémoire](#mémoire)
- [Listes](#listes)
- [Carnet de recettes](#carnet-de-recettes)
- [Semaine des repas et courses](#semaine-des-repas-et-courses)
- [Placard](#placard)
- [Rappels et minuteurs](#rappels-et-minuteurs)
- [Catalogue d'exercices](#catalogue-dexercices)
- [Entraînement](#entraînement)
- [Phrases d'accueil](#phrases-daccueil)
- [Confirmation avant écriture](#confirmation-avant-écriture)
- [Signaler un bug ou une idée](#signaler-un-bug-ou-une-idée)
- [Photos](#photos)
- [Google](#google)
- [Serveurs MCP](#serveurs-mcp)
- [Mises à jour de l'appli](#mises-à-jour-de-lappli)
- [Données et sauvegarde](#données-et-sauvegarde)
- [Journaux](#journaux)
- [Arrêt du serveur](#arrêt-du-serveur)
- [Dépannage](#dépannage)
- [Accès depuis le téléphone avec Tailscale](#accès-depuis-le-téléphone-avec-tailscale)

## Prérequis

- **Node.js 24**, installé avec [nvm](https://github.com/nvm-sh/nvm). À la racine du dépôt, `nvm use` lit la version dans `.nvmrc`.
- **pnpm**, fourni par corepack, qui est livré avec Node : `corepack enable` une fois, puis `pnpm install` à la racine du dépôt.
- **Docker** est facultatif. Il sert à lancer le serveur dans un conteneur et à héberger SearXNG pour la recherche web (voir [Docker](#docker) et [Recherche web avec SearXNG](#recherche-web-avec-searxng)).

```bash
nvm use
corepack enable
pnpm install
```

## Configuration

Le serveur lit sa configuration dans des variables d'environnement. Le plus simple est de les écrire dans un fichier `.env` dans le dossier `apps/server` :

```bash
cd apps/server
cp .env.example .env
```

Ouvre ensuite `.env` et remplace les valeurs factices. **Le fichier `.env` n'est jamais committé** : il est ignoré par Git, car il contient la clé du modèle et le code d'accès.

| Variable               | Rôle                                                                                                                                                                                              | Règle                                                                                                                                                                                                                          | Par défaut             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------- |
| `LLM_BASE_URL`         | Adresse de l'API du modèle, compatible OpenAI                                                                                                                                                     | Obligatoire. URL `http` ou `https` avec un nom d'hôte, sans identifiants (`user:motdepasse@`), sans paramètres (`?…`, `#…`). Elle peut finir par `/chat/completions` : le serveur retire ce suffixe.                           | aucune                 |
| `LLM_API_KEY`          | Clé d'API du modèle                                                                                                                                                                               | Obligatoire, non vide, sans espace                                                                                                                                                                                             | aucune                 |
| `LLM_MODEL`            | Nom du modèle (par exemple `glm-5`)                                                                                                                                                               | Obligatoire, non vide                                                                                                                                                                                                          | aucune                 |
| `ACCESS_TOKEN`         | Code d'accès que l'appli (ou `curl`) doit présenter                                                                                                                                               | Obligatoire. Au moins 6 caractères ASCII imprimables, sans espace ni accent. Ne doit pas commencer par `remplace-moi`.                                                                                                         | aucune                 |
| `PORT`                 | Port d'écoute                                                                                                                                                                                     | Entier de 0 à 65535. `0` laisse le système choisir un port libre.                                                                                                                                                              | `3000`                 |
| `HOST`                 | Adresse d'écoute                                                                                                                                                                                  | Non vide. `0.0.0.0` écoute sur toutes les interfaces réseau de la machine.                                                                                                                                                     | `0.0.0.0`              |
| `DB_PATH`              | Chemin du fichier SQLite                                                                                                                                                                          | Non vide. Un chemin relatif part du dossier où le serveur est lancé (`apps/server` avec les commandes `pnpm`).                                                                                                                 | `./data/murphy.sqlite` |
| `LLM_IDLE_TIMEOUT_MS`  | Délai d'inactivité du modèle, en millisecondes : au-delà, la réponse est abandonnée                                                                                                               | Entier de 1 à 2147483647                                                                                                                                                                                                       | `60000` (60 s)         |
| `LOG_LEVEL`            | Niveau des journaux                                                                                                                                                                               | `fatal`, `error`, `warn`, `info`, `debug`, `trace` ou `silent`                                                                                                                                                                 | `info`                 |
| `SEARXNG_URL`          | Adresse de SearXNG, le moteur de recherche hébergé sur le PC                                                                                                                                      | Facultative. Adresse de base, sans `/search`. URL `http` ou `https` avec un nom d'hôte, sans identifiants ni paramètres. Absente ou vide : Murphy ne cherche pas sur Internet (voir [SearXNG](#recherche-web-avec-searxng)).   | aucune                 |
| `GITHUB_TOKEN`         | Jeton GitHub à grain fin des issues du dépôt, pour [signaler un bug ou une idée](#signaler-un-bug-ou-une-idée)                                                                                    | Facultative, sans espace, avec `GITHUB_REPO`. Absentes ou vides toutes les deux : Murphy ne propose pas d'issue.                                                                                                               | aucune                 |
| `GITHUB_REPO`          | Le dépôt des issues, sous la forme `proprietaire/depot`                                                                                                                                           | Facultative, avec `GITHUB_TOKEN`                                                                                                                                                                                               | aucune                 |
| `GOOGLE_CLIENT_ID`     | ID du client OAuth « Application Web » de la [connexion Google](#google)                                                                                                                          | Facultative, sans espace, avec `GOOGLE_CLIENT_SECRET`. Absentes ou vides toutes les deux : Murphy n'a accès ni à l'agenda ni à Gmail.                                                                                          | aucune                 |
| `GOOGLE_CLIENT_SECRET` | Code secret de ce client                                                                                                                                                                          | Facultative, sans espace, avec `GOOGLE_CLIENT_ID`                                                                                                                                                                              | aucune                 |
| `GOOGLE_REDIRECT_URL`  | L'adresse de retour de Google : l'adresse HTTPS de Tailscale du serveur suivie de `/google/callback` (voir [Préparer la connexion depuis l'appli](#préparer-la-connexion-depuis-lappli-une-fois)) | Facultative, seulement avec `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`. `https`, un nom d'hôte, sans identifiants ni paramètres, chemin exactement `/google/callback`. Absente : la connexion se fait seulement depuis le PC | aucune                 |
| `APP_UPDATES_DIR`      | Le dossier des APK de l'appli et de leur `latest.json` ([mises à jour de l'appli](#mises-à-jour-de-lappli))                                                                                       | Facultative, chemin absolu. Fixée à `/apk` par `deploy/compose.yaml`. Absente : aucune version proposée                                                                                                                        |

Une variable facultative laissée vide (`PORT=`) compte comme absente : sa valeur par défaut s'applique. Si une variable est absente ou invalide, le serveur refuse de démarrer et nomme la variable en cause, sans jamais afficher sa valeur (voir [Dépannage](#dépannage)).

### Météo

Murphy n'a pas d'outil météo : depuis le 2026-12-03, il cherche la météo (le temps qu'il fait comme les prévisions) sur Internet avec `web_search`, en mettant la ville et le jour dans sa recherche, et cite ses sources comme pour toute recherche (voir [Recherche web avec SearXNG](#recherche-web-avec-searxng)). Sans `SEARXNG_URL`, il ne peut donc pas donner la météo. Les anciennes variables `WEATHER_GEOCODING_URL` et `WEATHER_FORECAST_URL` ne sont plus lues : elles peuvent rester dans un ancien `.env` sans gêner, ou en être retirées.

### Choisir un code d'accès

Le code d'accès protège le serveur : sans lui, personne ne peut lire ni envoyer de messages. Il doit faire **au moins 6 caractères ASCII imprimables, sans espace** (lettres sans accent, chiffres et signes comme `-`, `_`, `!`). La valeur d'exemple `remplace-moi` est refusée exprès.

Un code court (6 caractères au minimum) reste acceptable à condition d'être tiré au hasard : des lettres et des chiffres au hasard, pas un mot ni une date. La limite de débit du serveur (300 requêtes par minute et par adresse) rend alors la devinette impraticable : il faudrait des siècles d'essais depuis une même adresse. Le plus sûr reste de le faire tirer au hasard par Node, avec un code long :

```bash
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

La commande affiche un code de 32 caractères (lettres, chiffres, `-` et `_`). Copie-le dans `ACCESS_TOKEN`, puis garde-le pour les Réglages de l'appli. Ne le partage pas et ne le colle jamais dans une issue ou une PR.

## Commandes

Toutes les commandes se lancent depuis `apps/server`. Depuis la racine du dépôt, la forme `pnpm --filter @murphy/server <commande>` fait la même chose.

| Commande                 | Ce qu'elle fait                                                                                                                                                                                                                                                                                                      | Depuis la racine                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `pnpm dev`               | Lance le serveur depuis les sources et le relance à chaque modification. Lit `.env`, qui doit exister.                                                                                                                                                                                                               | `pnpm --filter @murphy/server dev`               |
| `pnpm test`              | Lance les tests du serveur. Ils utilisent un faux modèle local : ils n'appellent jamais le vrai modèle et n'ont pas besoin de `.env`.                                                                                                                                                                                | `pnpm test` (tous les packages)                  |
| `pnpm perf`              | Mesure le délai que le serveur ajoute avant le premier mot, face au faux modèle. Échoue si la médiane dépasse 50 ms. Mesure aussi l'index de la recherche dans les discussions sur 20 000 messages : échoue si la suppression d'une discussion de 100 messages dépasse 50 ms, ou une fin de réponse 2 ms en médiane. | `pnpm --filter @murphy/server perf`              |
| `pnpm smoke`             | Teste le **vrai** modèle configuré dans `.env` (voir la section suivante). À lancer à la main seulement.                                                                                                                                                                                                             | `pnpm smoke`                                     |
| `pnpm voice:smoke`       | Mesure les **vrais** services vocaux (le délai avant le premier son, la transcription) : voir [Services vocaux](#services-vocaux-profil-voix). À lancer à la main seulement.                                                                                                                                         | `pnpm --filter @murphy/server voice:smoke`       |
| `pnpm e2e:serve`         | Lance le serveur des tests de bout en bout de l'appli, sur le faux modèle, avec une base temporaire et un code d'accès de test, sur `127.0.0.1:3000`. Ne lit aucun `.env` : seuls `PORT` et `HOST` viennent de l'environnement (voir [`apps/mobile/README.md`](../mobile/README.md#tests-de-bout-en-bout-maestro)).  | `pnpm --filter @murphy/server e2e:serve`         |
| `pnpm build`             | Construit `dist/server.js`, un seul fichier prêt à lancer, et les commandes de l'agenda (`dist/google-connect.js`, `dist/google-disconnect.js`).                                                                                                                                                                     | `pnpm --filter @murphy/server build`             |
| `pnpm start`             | Lance le serveur construit (`dist/server.js`). Lit `.env` s'il existe ; sinon, les variables doivent être dans l'environnement. Le dossier `drizzle/` doit rester à côté de `dist/`.                                                                                                                                 | `pnpm --filter @murphy/server start`             |
| `pnpm google:connect`    | Connecte le compte Google : l'agenda et Gmail (voir [Google](#google)). Lit `.env` s'il existe.                                                                                                                                                                                                                      | `pnpm --filter @murphy/server google:connect`    |
| `pnpm google:disconnect` | Révoque l'accès au compte Google (agenda et Gmail) et l'efface de la base. Lit `.env` s'il existe.                                                                                                                                                                                                                   | `pnpm --filter @murphy/server google:disconnect` |
| `pnpm exercises:import`  | Importe le catalogue d'exercices épinglé (Everkinetic et les étirements de free-exercise-db) dans la base de `DB_PATH`, et ses dessins et photos à côté (voir [Catalogue d'exercices](#catalogue-dexercices)). Télécharge depuis GitHub : jamais dans le CI.                                                         | `pnpm --filter @murphy/server exercises:import`  |
| `pnpm db:generate`       | Génère une migration SQL dans `drizzle/` après une modification de `src/db/schema.ts`. Sans modification, elle affiche `No schema changes, nothing to migrate`.                                                                                                                                                      | `pnpm --filter @murphy/server db:generate`       |

Deux commandes utiles en plus : `pnpm test:coverage` (tests avec mesure de la couverture) et `pnpm typecheck` (vérification des types). À la racine, `pnpm check` lance toutes les vérifications du dépôt.

Exemple de sortie de `pnpm perf` :

```text
Délai ajouté avant le premier mot (100 envois) : médiane 2.5 ms, p95 3.4 ms, max 7.4 ms (premier morceau du faux modèle en direct : 0.5 ms).
Index des discussions (20000 messages) : suppression d'une discussion de 100 messages 1.8 ms, fin de réponse (médiane de 50) 0.3 ms.
```

Pour lancer le serveur en production sans Docker :

```bash
cd apps/server
pnpm build
pnpm start
```

Au démarrage, le journal affiche une ligne `"msg":"server ready"` avec le port d'écoute. Sans fichier `.env`, `pnpm start` affiche d'abord `.env not found. Continuing without it.` : c'est normal si les variables sont déjà dans l'environnement.

## Vérifier le modèle avec `pnpm smoke`

`pnpm smoke` vérifie que le serveur peut parler au **vrai** modèle, avec la configuration de `.env`. Il ne démarre pas le serveur : il appelle directement le modèle. Il n'est jamais lancé dans le CI.

Il fait ces essais, l'un après l'autre, chaque requête avec un délai maximal de 40 s :

1. **Streaming** : il demande « Réponds par le mot : pong » et mesure le délai avant le premier mot et la durée totale. C'est le seul essai qui compte pour le résultat.
2. **Appels d'outils, sans streaming** (informatif) : il déclare un outil `get_time` et regarde si le modèle l'appelle. Cela prépare l'étape 2. Un « OUI » ne garantit pas que les appels d'outils marchent aussi en streaming.
3. **Deux messages utilisateur consécutifs** (informatif) : c'est la forme d'une conversation après une réponse en erreur. Il regarde si le modèle l'accepte.
4. **Titres** (informatif) : il demande plusieurs fois (5 par défaut) le titre d'une même question, avec la requête de l'appli mais sans couper la réflexion (l'appli la coupe, voir `--no-thinking`), et résume les durées et les réponses vides (voir ci-dessous).

Options (à mettre après `pnpm smoke`, avec ou sans `--`) :

| Option                  | Effet                                                                                                                                                                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--titles=<n>`          | Nombre de demandes de titre, de 0 à 50 (5 par défaut). `0` saute l'essai des titres.                                                                                                                                                                            |
| `--no-thinking=<champ>` | Ajoute une seconde série de titres, de même taille, dont chaque requête porte un champ qui demande au serveur du modèle de ne pas réfléchir. L'appli envoie `chat_template_kwargs` pour ses titres, ses salutations, le tri des mails et les réponses à l'oral. |

Les champs de `--no-thinking` ne sont pas standard : chaque serveur reconnaît le sien, et peut refuser (erreur HTTP 400) ou ignorer les autres.

- `chat_template_kwargs` envoie `"chat_template_kwargs": {"enable_thinking": false}` : vLLM et SGLang, pour les modèles dont le modèle de conversation lit `enable_thinking` (GLM, Qwen3).
- `thinking` envoie `"thinking": {"type": "disabled"}` : l'API de Zhipu pour les modèles GLM.
- `reasoning_effort` envoie `"reasoning_effort": "none"` : la forme d'OpenAI, que certains serveurs et passerelles traduisent.

Par exemple : `pnpm smoke --titles=10 --no-thinking=chat_template_kwargs`. Un champ ignoré par le serveur se voit à des résultats semblables dans les deux séries.

Exemple de compte rendu (ici contre le faux modèle des tests) :

```text
Test contre le modèle « glm-5 »
Streaming : OK, premier mot après 38 ms, réponse complète en 49 ms (4 caractères)
Appels d'outils (informatif) : OUI : Le modèle a appelé l'outil get_time.
Messages utilisateur consécutifs (informatif) : ACCEPTÉ
Titres (informatif, 5 essais) : médiane 5 ms, max 9 ms ; vides (raisonnement seul) : 0/5 ; inutilisables : 0/5 ; échecs : 0/5 ; plus lents que le délai de l'appli (15 s) : 0/5 ; exemple : « ok »
Remarque : ce test vérifie les appels d'outils sans streaming.
```

Et avec une mauvaise clé :

```text
Test contre le modèle « glm-5 »
Streaming : ÉCHEC (erreur HTTP 401)
Appels d'outils (informatif) : NON DÉTERMINÉ : erreur HTTP 401.
Messages utilisateur consécutifs (informatif) : REFUSÉ (erreur HTTP 401)
Titres (informatif, 5 essais) : aucune réponse ; vides (raisonnement seul) : 0/5 ; inutilisables : 0/5 ; échecs : 5/5 (erreur HTTP 401) ; plus lents que le délai de l'appli (15 s) : 0/5
Remarque : ce test vérifie les appels d'outils sans streaming.
```

Comment lire le compte rendu :

- **Streaming** : `OK` avec les mesures, ou `ÉCHEC` avec la cause : `erreur HTTP <code>` (un 401 signale souvent une mauvaise clé, un 404 une mauvaise URL ou un mauvais nom de modèle), `réseau ou réponse invalide`, `délai dépassé` ou `réponse vide`.
- **Appels d'outils** : `OUI`, `NON` avec la raison, ou `NON DÉTERMINÉ` quand la requête elle-même a échoué.
- **Messages consécutifs** : `ACCEPTÉ`, `REFUSÉ` (le modèle a répondu par une erreur HTTP) ou `NON DÉTERMINÉ`.
- **Titres** : une ligne par série. La médiane et le maximum portent sur les requêtes qui ont reçu une réponse, titre ou non (`aucune réponse` sinon). Puis, sur le nombre d'essais : les réponses **vides** (aucun texte visible : le modèle n'a fait que réfléchir), les réponses **inutilisables** (un texte dont on ne tire pas de titre), les **échecs** avec leurs causes, et les réponses arrivées **après le délai de l'appli** (15 s), qui aurait alors pris le début du message comme titre. Enfin, le premier titre obtenu. Par exemple (valeurs inventées) :

  ```text
  Titres (informatif, 5 essais) : médiane 6100 ms, max 17400 ms ; vides (raisonnement seul) : 2/5 ; inutilisables : 0/5 ; échecs : 0/5 ; plus lents que le délai de l'appli (15 s) : 1/5 ; exemple : « Tarte au citron meringuée »
  Titres sans réflexion, par chat_template_kwargs (informatif, 5 essais) : médiane 700 ms, max 900 ms ; vides (raisonnement seul) : 0/5 ; inutilisables : 0/5 ; échecs : 0/5 ; plus lents que le délai de l'appli (15 s) : 0/5 ; exemple : « Tarte au citron meringuée »
  ```

- **Code de sortie** : 0 si le streaming fonctionne, 1 sinon (ou si la configuration est invalide).

Le compte rendu n'affiche **ni la clé, ni l'URL, ni le nom d'hôte du modèle** : seul le nom du modèle apparaît. Il peut donc être collé dans une issue ou une PR.

## Référence de l'API

Toutes les réponses sont en JSON, sauf les flux de réponse, qui sont en SSE (voir la section suivante), et les photos (`GET /photos/:id`, en JPEG ; `GET /recipes/:id/photo`, en JPEG, PNG ou WebP).

### Authentification

Chaque requête, `/health` compris, doit porter l'en-tête (seule exception : `GET /google/callback`, voir plus bas) :

```text
Authorization: Bearer <code d'accès>
```

Le mot `Bearer` peut s'écrire en majuscules ou en minuscules ; il est suivi d'une seule espace. Sans code, ou avec un mauvais code, le serveur répond `401` avec l'en-tête `WWW-Authenticate: Bearer`, sans lire le corps de la requête. Le code est comparé en temps constant : la durée de la comparaison ne révèle rien.

`GET /google/callback` est la **seule** route sans code d'accès : c'est le navigateur du téléphone qui y revient de la page de Google, et il n'a pas le code. Le `state` d'une tentative de connexion la protège (256 bits tirés au hasard, 10 minutes, une seule fois) : voir [Connecter depuis l'appli](#connecter-depuis-lappli). Une méthode ou un chemin inconnus demandent toujours le code.

### Limitation de débit

Le serveur accepte **300 requêtes par minute et par adresse IP**, sur toutes les routes sauf l'envoi de photos (voir plus bas). Les requêtes sont comptées **avant** la vérification du code d'accès : les essais avec un mauvais code comptent aussi, ce qui empêche de deviner le code par essais successifs. Au-delà, il répond `429` avec un en-tête `retry-after` (le nombre de secondes à attendre). Les réponses JSON portent les en-têtes `x-ratelimit-limit`, `x-ratelimit-remaining` et `x-ratelimit-reset`.

L'envoi d'une photo (`POST /photos`) a sa propre limite, plus basse : **30 photos par minute et par adresse IP**, car chaque photo est écrite sur le disque. Cette route a **son propre compteur, qui remplace le compteur global** pour elle : un envoi de photo ne compte pas dans les 300 requêtes des autres routes, et les autres routes ne comptent pas dans les 30 photos. Les essais avec un mauvais code comptent aussi dans ce compteur.

La dictée et la voix ont aussi leur propre compteur, de la même façon : **30 enregistrements par minute** (`POST /voice/transcriptions`) et **60 textes lus par minute** (`/voice/speech`), par adresse IP.

L'ajout d'un serveur MCP, le remplacement de sa clé, le changement d'un serveur local et le nouvel essai de connexion (`POST /mcp/servers`, `PUT /mcp/servers/:id/key`, `PATCH /mcp/servers/:id/local`, `POST /mcp/servers/:id/retry`) ont chacun leur compteur : **10 essais par minute**, toutes adresses confondues, car chaque essai fait sortir une requête ou démarre un processus.

La connexion de Google depuis l'appli a aussi les siennes : **10 tentatives par minute** (`POST /google/connect`) et **30 retours de Google par minute** (`GET /google/callback`), par adresse IP.

Le serveur ne fait pas confiance aux en-têtes `X-Forwarded-For` : derrière un proxy inverse, toutes les requêtes partageraient la même limite.

### Routes

| Méthode  | Chemin                                    | Rôle                                                                                                                                                                                                                                          | Succès                                                                           |
| -------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `GET`    | `/health`                                 | État du serveur, nom du modèle et version : `{ "status": "ok", "model": "…", "version": "0.1.N" }`                                                                                                                                            | `200`                                                                            |
| `GET`    | `/app/latest`                             | La dernière version de l'appli construite sur le PC : `{ "version": "0.1.N", "versionCode", "size", "sha256" }` (voir [Mises à jour de l'appli](#mises-à-jour-de-lappli))                                                                     | `200` ; `404` (`not_found`) sans version                                         |
| `GET`    | `/app/apk/:versionCode`                   | L'APK de cette version, en flux (`application/vnd.android.package-archive`, `Content-Length`) ; seule la version de `/app/latest`                                                                                                             | `200` ; `404` (`not_found`) sinon                                                |
| `GET`    | `/conversations`                          | Liste des conversations, la plus récemment modifiée en premier : `{ "conversations": [...] }`                                                                                                                                                 | `200`                                                                            |
| `POST`   | `/conversations`                          | Crée une conversation vide, sans titre (corps vide ou `{}`)                                                                                                                                                                                   | `201`, la conversation                                                           |
| `PATCH`  | `/conversations/:id`                      | Renomme : corps `{ "title": "…" }`                                                                                                                                                                                                            | `200`, la conversation                                                           |
| `DELETE` | `/conversations/:id`                      | Supprime la conversation, ses messages et leurs photos ; une réponse en cours est abandonnée                                                                                                                                                  | `204`, sans corps                                                                |
| `GET`    | `/conversations/:id/messages`             | Tous les messages de la conversation, dans l'ordre : `{ "messages": [...] }`. La réponse en cours porte `"replying": true`                                                                                                                    | `200`                                                                            |
| `POST`   | `/conversations/:id/messages`             | Envoie un message : corps `{ "content": "…", "photos": ["…"], "spoken"? }` ([Photos](#photos), [mode oral](#dicter-et-écouter)). Réponse en SSE.                                                                                              | `200`, flux `text/event-stream`                                                  |
| `POST`   | `/conversations/:id/messages/retry`       | Régénère la dernière réponse si elle est en erreur ou interrompue, sans corps. Réponse en flux SSE.                                                                                                                                           | `200`, flux `text/event-stream`                                                  |
| `POST`   | `/conversations/:id/stop`                 | Arrête la réponse en cours, sans corps ; ne change rien sans réponse en cours                                                                                                                                                                 | `204`                                                                            |
| `GET`    | `/memory`                                 | La fiche mémoire, le fait le plus récemment appris en premier : `{ "facts": [...] }`                                                                                                                                                          | `200`                                                                            |
| `POST`   | `/memory`                                 | Ajoute un fait à la main : corps `{ "text": "…" }`                                                                                                                                                                                            | `201`, le fait                                                                   |
| `PATCH`  | `/memory/:id`                             | Corrige un fait : corps `{ "text": "…" }`                                                                                                                                                                                                     | `200`, le fait                                                                   |
| `DELETE` | `/memory/:id`                             | Supprime un fait                                                                                                                                                                                                                              | `204`, sans corps                                                                |
| `DELETE` | `/memory`                                 | Vide la fiche, sans toucher aux conversations                                                                                                                                                                                                 | `204`, sans corps                                                                |
| `POST`   | `/memory/events/:id/undo`                 | Annule ce que Murphy a fait à la fiche pendant une réponse, sans corps                                                                                                                                                                        | `200`, `{ "events": [...] }`                                                     |
| `GET`    | `/lists`                                  | Les listes, la plus récemment touchée en premier, avec le nombre d'éléments à faire (`todoCount`) et le nombre total (`itemCount`) ([Listes](#listes))                                                                                        | `200`, `{ "lists": [...] }`                                                      |
| `POST`   | `/lists`                                  | Crée une liste : corps `{ "name": "…" }`                                                                                                                                                                                                      | `201`, la liste                                                                  |
| `GET`    | `/lists/:id`                              | Une liste, ses éléments à faire dans l'ordre, puis ses cochés                                                                                                                                                                                 | `200`, `{ "list", "items": [...] }`                                              |
| `PATCH`  | `/lists/:id`                              | Renomme : corps `{ "name": "…" }`                                                                                                                                                                                                             | `200`, la liste                                                                  |
| `DELETE` | `/lists/:id`                              | Supprime la liste et ses éléments                                                                                                                                                                                                             | `204`, sans corps                                                                |
| `POST`   | `/lists/:id/items`                        | Ajoute un ou plusieurs éléments à la fin : corps `{ "items": ["…", …] }`                                                                                                                                                                      | `201`, `{ "items": [...] }`                                                      |
| `PATCH`  | `/lists/:id/items/:itemId`                | Change le texte ou le rayon d'un élément, ou les deux : corps `{ "text"?, "aisle"? }` (`aisle` à `null` retire le rayon)                                                                                                                      | `200`, l'élément                                                                 |
| `PATCH`  | `/lists/:id/items/:itemId/checked`        | Coche ou décoche : corps `{ "checked": true }` ou `{ "checked": false }` ; pour « Courses », la coche met le produit au placard et la décoche le reprend ([Placard](#placard))                                                                | `200`, l'élément et `pantry`                                                     |
| `DELETE` | `/lists/:id/items/:itemId`                | Supprime un élément                                                                                                                                                                                                                           | `204`, sans corps                                                                |
| `DELETE` | `/lists/:id/checked`                      | Vide les cochés de la liste, les à faire restent                                                                                                                                                                                              | `204`, sans corps                                                                |
| `GET`    | `/recipes`                                | Les résumés des recettes, la plus récemment cuisinée ou ajoutée en premier ; filtres `query`, `category`, `favorites`, `again`, `maxMinutes` ([Carnet de recettes](#carnet-de-recettes))                                                      | `200`, `{ "recipes": [...] }`                                                    |
| `GET`    | `/recipes/count`                          | Le nombre de recettes, pour le menu des outils                                                                                                                                                                                                | `200`, `{ "count" }`                                                             |
| `POST`   | `/recipes`                                | Crée une recette écrite à la main : corps `{ "title", "servings", "prepMinutes", "cookMinutes", "category", "ingredients", "steps" }`                                                                                                         | `201`, la recette                                                                |
| `GET`    | `/recipes/:id`                            | Une recette entière                                                                                                                                                                                                                           | `200`, la recette                                                                |
| `PUT`    | `/recipes/:id`                            | Récrit la recette entière (même corps que `POST`), ou change seulement `rating`, `again` ou `note`                                                                                                                                            | `200`, la recette                                                                |
| `DELETE` | `/recipes/:id`                            | Supprime la recette, ses ingrédients, ses étapes et sa photo                                                                                                                                                                                  | `204`, sans corps                                                                |
| `POST`   | `/recipes/:id/cooked`                     | Note que la recette a été cuisinée (« Terminé »), sans corps                                                                                                                                                                                  | `200`, la recette                                                                |
| `PUT`    | `/recipes/:id/photo`                      | Envoie la photo du plat : corps brut, `Content-Type: image/jpeg`, `image/png` ou `image/webp` ; remplace la précédente                                                                                                                        | `200`, la recette                                                                |
| `DELETE` | `/recipes/:id/photo`                      | Retire la photo du plat                                                                                                                                                                                                                       | `204`, sans corps                                                                |
| `GET`    | `/recipes/:id/photo`                      | Rend la photo du plat, avec son `ETag` ; `304` si `If-None-Match` le donne                                                                                                                                                                    | `200`, le fichier                                                                |
| `GET`    | `/meals/week`                             | La semaine des repas : `?start=AAAA-MM-JJ`, un jour de la semaine voulue ; sans lui, la semaine en cours ([Semaine des repas et courses](#semaine-des-repas-et-courses))                                                                      | `200`, `{ "start", "slots": [...] }`                                             |
| `PUT`    | `/meals/slots/:date/:meal`                | Remplit ou remplace une case (`:meal` vaut `lunch` ou `dinner`) : corps `{ "recipeId", "servings"? }`, `{ "text" }` ou `{ "leftoversOf", "servings"? }` ; `?withLeftovers=true` pour remplacer une case qui a des restes                      | `200`, la case                                                                   |
| `PATCH`  | `/meals/slots/:date/:meal`                | Change les parts d'une recette ou de restes : corps `{ "servings" }`                                                                                                                                                                          | `200`, la case                                                                   |
| `DELETE` | `/meals/slots/:date/:meal`                | Vide la case ; `?withLeftovers=true` pour une case qui a des restes, retirés avec elle                                                                                                                                                        | `204`, sans corps                                                                |
| `GET`    | `/meals/shopping`                         | Les ingrédients des recettes de la semaine (`?start=`) à partir d'un jour (`?from=`, aujourd'hui par défaut), additionnés, avec leur rayon et ce que le placard en couvre (`stock`)                                                           | `200`, `{ "start", "from", "meals", "needs": [...] }`                            |
| `POST`   | `/meals/shopping`                         | Ajoute les ingrédients gardés à la liste « Courses » : corps `{ "items": [{ "quantity", "unit", "name", "aisle" }] }`                                                                                                                         | `200`, `{ "listId", "added", "updated" }`                                        |
| `GET`    | `/meals/settings`                         | Les réglages des repas                                                                                                                                                                                                                        | `200`, les réglages                                                              |
| `PUT`    | `/meals/settings`                         | Remplace les réglages : corps `{ "prepareWeek": { "enabled", "day", "time" }, "beforeCooking": { "enabled", "time" }, "defaultServings" }`                                                                                                    | `200`, les réglages                                                              |
| `GET`    | `/pantry`                                 | Le placard : les produits par endroit, puis par date, puis par nom ([Placard](#placard))                                                                                                                                                      | `200`, `{ "items": [...] }`                                                      |
| `POST`   | `/pantry`                                 | Ajoute un produit : corps `{ "name", "quantity"?, "unit"?, "place"?, "expiresOn"? }` ; sans `place`, l'endroit est deviné                                                                                                                     | `201`, `{ "item", "merged" }`                                                    |
| `PATCH`  | `/pantry/:id`                             | Change un produit : corps `{ "name"?, "quantity"?, "unit"?, "place"?, "expiresOn"? }` ; `quantity` à 0 le retire                                                                                                                              | `200`, le produit ; `204` s'il est retiré                                        |
| `DELETE` | `/pantry/:id`                             | Retire un produit                                                                                                                                                                                                                             | `204`, sans corps                                                                |
| `POST`   | `/pantry/:id/finish`                      | Produit fini : le retire ; avec `{ "restock": true }`, l'ajoute aussi à « Courses »                                                                                                                                                           | `200`, `{ "shopping" }`                                                          |
| `POST`   | `/pantry/use`                             | Retire ce qu'une recette a utilisé : corps `{ "items": [{ "id", "quantity", "unit" }] }` (`quantity` à `null` retire tout)                                                                                                                    | `200`, `{ "removed", "updated", "missing" }`                                     |
| `GET`    | `/reminders`                              | Les rappels actifs, le prochain à sonner d'abord : `{ "reminders": [...] }` (voir [Rappels et minuteurs](#rappels-et-minuteurs))                                                                                                              | `200`                                                                            |
| `GET`    | `/reminders/past`                         | Les rappels faits ou annulés, le plus récemment dû d'abord : `{ "reminders": [...] }`                                                                                                                                                         | `200`                                                                            |
| `POST`   | `/reminders`                              | Crée un rappel : corps `{ "text", "dueAt", "timeZone"?, "repeat"? }`                                                                                                                                                                          | `201`, le rappel                                                                 |
| `PATCH`  | `/reminders/:id`                          | Modifie un rappel actif : corps `{ "text"?, "dueAt"?, "timeZone"?, "repeat"? }`                                                                                                                                                               | `200`, le rappel                                                                 |
| `POST`   | `/reminders/:id/done`                     | « Fait » sur un rappel : corps `{ "dueAt" }` **obligatoire** (l'occurrence acquittée ; sans corps, `400`)                                                                                                                                     | `200`, le rappel                                                                 |
| `POST`   | `/reminders/:id/snooze`                   | Reporte un rappel : corps `{ "minutes": 10, "dueAt": "…" }` ou `{ "minutes": 60, "dueAt": "…" }`                                                                                                                                              | `200`, le rappel                                                                 |
| `POST`   | `/reminders/:id/cancel`                   | Annule un rappel actif, sans corps                                                                                                                                                                                                            | `200`, le rappel                                                                 |
| `GET`    | `/timers`                                 | Les minuteurs en cours et ceux terminés depuis moins d'une heure, le prochain à sonner d'abord : `{ "timers": [...] }`                                                                                                                        | `200`                                                                            |
| `POST`   | `/timers`                                 | Lance un minuteur : corps `{ "label"?, "durationMs" }`                                                                                                                                                                                        | `201`, le minuteur                                                               |
| `POST`   | `/timers/:id/cancel`                      | Arrête un minuteur en cours, sans corps                                                                                                                                                                                                       | `200`, le minuteur                                                               |
| `GET`    | `/training/profile`                       | Le profil d'entraînement, `null` avant le premier (voir [Entraînement](#entraînement))                                                                                                                                                        | `200`, `{ "profile" }`                                                           |
| `PUT`    | `/training/profile`                       | Crée ou remplace le profil : corps `{ "goal", "level", "availability", "goalDay"?, "equipment"?, "reviewWeekday"?, "reviewTime"? }`                                                                                                           | `200`, le profil                                                                 |
| `PATCH`  | `/training/profile`                       | Modifie des champs du profil, un au moins                                                                                                                                                                                                     | `200`, le profil                                                                 |
| `GET`    | `/training/pains`                         | Les douleurs, les actives d'abord, puis les closes                                                                                                                                                                                            | `200`, `{ "pains": [...] }`                                                      |
| `POST`   | `/training/pains`                         | Suit une douleur : corps `{ "zone", "description"?, "since"?, "trigger"? }`                                                                                                                                                                   | `201`, la douleur                                                                |
| `PATCH`  | `/training/pains/:id`                     | Modifie une douleur, la clôt (`{ "status": "resolved" }`) ou la rouvre                                                                                                                                                                        | `200`, la douleur                                                                |
| `GET`    | `/training/pains/:id/history`             | Une douleur et ses relevés, le plus ancien d'abord                                                                                                                                                                                            | `200`, `{ "pain", "logs": [...] }`                                               |
| `GET`    | `/training/program`                       | Le programme actif et sa semaine courante, en détail, avec le jour et l'heure du serveur                                                                                                                                                      | `200`, `{ "program", "currentWeek", "sessions": [...], "today", "time" }`        |
| `GET`    | `/training/weeks/:n`                      | La semaine `n` du programme actif (`n` de 1 à 52, chiffres seuls)                                                                                                                                                                             | `200`, `{ "program", "weekNumber", "sessions": [...] }`                          |
| `GET`    | `/training/sessions/:id`                  | Une séance en détail : exercices, séries faites, sortie, ressenti, douleurs pendant                                                                                                                                                           | `200`, la séance                                                                 |
| `POST`   | `/training/sessions/:id/sets`             | Une série faite : corps `{ "sessionExerciseId", "setNumber", "reps"?, "loadKg"?, "durationSeconds"?, "at"? }`                                                                                                                                 | `200`, la série                                                                  |
| `POST`   | `/training/sessions/:id/run`              | La sortie notée d'une course : corps `{ "durationSeconds", "distanceMeters"?, "elevationGainMeters"?, "intervalsDone"?, "note"? }`                                                                                                            | `200`, la séance                                                                 |
| `POST`   | `/training/sessions/:id/feedback`         | Le ressenti et les douleurs pendant : corps `{ "difficulty", "form", "note"?, "pains"?: [{ "painId", "value" }] }`                                                                                                                            | `200`, la séance                                                                 |
| `POST`   | `/training/sessions/:id/reschedule`       | Déplace (`{ "action": "move", "day", "time"? }`), reporte (`{ "action": "postpone" }`) ou saute (`{ "action": "skip" }`)                                                                                                                      | `200`, la séance                                                                 |
| `GET`    | `/training/history`                       | Les séances faites du programme actif, par semaine, la plus récente d'abord                                                                                                                                                                   | `200`, `{ "weeks": [...] }`                                                      |
| `GET`    | `/training/progress`                      | Les progrès de tous les exercices faits (genre, un point par séance faite, séries notées) et les sorties de course, tous programmes confondus                                                                                                 | `200`, `{ "exercises": [...], "runs": [...] }`                                   |
| `GET`    | `/training/progress/:exerciseId`          | Les progrès d'un exercice du catalogue, séance par séance, tous programmes confondus                                                                                                                                                          | `200`, `{ "exerciseId", "name", "points": [...] }`                               |
| `POST`   | `/training/next-morning`                  | La réponse du lendemain matin : corps `{ "painId", "sessionId", "value", "at"? }`                                                                                                                                                             | `200`, le relevé                                                                 |
| `PATCH`  | `/actions/:id`                            | Modifie les arguments d'une action proposée par Murphy : corps `{ "args": {...} }`                                                                                                                                                            | `200`, l'action                                                                  |
| `POST`   | `/actions/:id/decision`                   | Confirme ou annule une action : corps `{ "decision": "confirm" }` ou `{ "decision": "cancel" }`                                                                                                                                               | `200`, l'action                                                                  |
| `POST`   | `/photos`                                 | Envoie une photo : corps brut JPEG, `Content-Type: image/jpeg` (voir [Photos](#photos))                                                                                                                                                       | `201`, `{ "id", "width", "height" }`                                             |
| `GET`    | `/photos/:id`                             | Rend le fichier d'une photo, en `image/jpeg`                                                                                                                                                                                                  | `200`, le fichier                                                                |
| `GET`    | `/calendar/status`                        | État de l'agenda Google pour les Réglages (voir [Google](#google))                                                                                                                                                                            | `200`, `{ "state", … }`                                                          |
| `GET`    | `/google/status`                          | État de la connexion Google (agenda et Gmail) pour les Réglages (voir [Google](#google))                                                                                                                                                      | `200`, `{ "state", … }`                                                          |
| `POST`   | `/google/connect`                         | Commence une connexion de Google depuis l'appli (voir [Connecter depuis l'appli](#connecter-depuis-lappli)) ; `409` (`reason: "not_configured"`) sans `GOOGLE_REDIRECT_URL` ni client                                                         | `200`, `{ "id", "address" }`                                                     |
| `GET`    | `/google/connect/:id`                     | Le résultat d'une tentative ; un id inconnu ou oublié donne `expired`, jamais `404`                                                                                                                                                           | `200`, `{ "outcome" }`                                                           |
| `GET`    | `/google/callback`                        | Retour du navigateur depuis la page de Google, **sans code d'accès** ; `404` et une page « recommence » pour un `state` inconnu, expiré ou déjà servi                                                                                         | `302` vers `murphy://google?attempt=<id>`                                        |
| `DELETE` | `/google/connection`                      | Déconnecte Google comme `google:disconnect` : révoque chez Google, puis efface, même si Google ne répond pas                                                                                                                                  | `200`, `{ "result" }`                                                            |
| `GET`    | `/gmail/settings`                         | L'interrupteur « Notifications des mails importants » (voir [Mails importants](#mails-importants))                                                                                                                                            | `200`, `{ "alerts" }`                                                            |
| `PUT`    | `/gmail/settings`                         | Allume ou coupe les notifications : corps `{ "alerts" }` ; `409` pour allumer sans Gmail connecté                                                                                                                                             | `200`, `{ "alerts" }`                                                            |
| `POST`   | `/mail/alerts/claim`                      | Le téléphone prend les alertes pas encore livrées : corps `{ "claimId" }` (uuid)                                                                                                                                                              | `200`, `{ "batch", "accessExpired" }`                                            |
| `POST`   | `/mail/alerts/batches/:id/conversation`   | La discussion d'un lot d'alertes, créée ou retrouvée                                                                                                                                                                                          | `200`, `{ "conversationId", "written" }`                                         |
| `POST`   | `/conversations/:id/mail-turn`            | Le tour de Murphy dans la discussion d'un lot : il présente les mails, sans corps                                                                                                                                                             | `200`, flux SSE                                                                  |
| `POST`   | `/conversations/:id/action-turn`          | Le tour de Murphy après une carte d'un outil externe faite ou en échec : corps `{ "actionId" }`                                                                                                                                               | `200`, flux SSE                                                                  |
| `GET`    | `/voice`                                  | Ce que peuvent faire les services vocaux (voir [Services vocaux](#services-vocaux-profil-voix))                                                                                                                                               | `200`, `{ "transcription", "speech" }`                                           |
| `POST`   | `/voice/transcriptions`                   | Le texte d'un enregistrement, en français : corps brut M4A (AAC), Ogg ou WAV, `Content-Type: audio/…` (voir [Dicter et écouter](#dicter-et-écouter))                                                                                          | `200`, `{ "text" }`                                                              |
| `POST`   | `/voice/speech`                           | La voix lit un texte : corps `{ "text", "voice"? }`                                                                                                                                                                                           | `200`, flux `audio/wav`                                                          |
| `GET`    | `/voice/speech?text=…&voice=…`            | La même chose, le texte dans l'adresse, pour un lecteur de son qui ne sait que lire une adresse                                                                                                                                               | `200`, flux `audio/wav`                                                          |
| `GET`    | `/settings/voice`                         | La voix de Murphy : celle choisie, ou la voix par défaut                                                                                                                                                                                      | `200`, `{ "voice" }`                                                             |
| `PUT`    | `/settings/voice`                         | Choisit la voix parmi celles proposées : corps `{ "voice" }`                                                                                                                                                                                  | `200`, `{ "voice" }`                                                             |
| `GET`    | `/greetings?date=AAAA-MM-JJ`              | Les phrases d'accueil de la date, préparées par Murphy (voir [Phrases d'accueil](#phrases-daccueil))                                                                                                                                          | `200`, `{ "greetings": [...] }`                                                  |
| `GET`    | `/exercises?q=&muscle=&equipment=&limit=` | Cherche dans le catalogue d'exercices, sans casse ni accents (voir [Catalogue d'exercices](#catalogue-dexercices))                                                                                                                            | `200`, `{ "exercises": [...] }`                                                  |
| `GET`    | `/exercises/:id`                          | Une fiche d'exercice : noms, étapes, erreurs à éviter, muscles, matériel, dessins                                                                                                                                                             | `200`, la fiche                                                                  |
| `GET`    | `/exercises/:id/images/:position`         | Un dessin d'un exercice, en `image/svg+xml` : `0` le départ, `1` la fin                                                                                                                                                                       | `200`, le fichier                                                                |
| `GET`    | `/mcp/servers`                            | Les serveurs MCP et l'état de chacun (voir [Serveurs MCP](#serveurs-mcp))                                                                                                                                                                     | `200`, `{ "servers": [...], "localAvailable", "activeTools", "maxActiveTools" }` |
| `POST`   | `/mcp/servers`                            | Ajoute un serveur en ligne, corps `{ "kind": "remote", "name", "url", "key"?, "header"? }`, ou local, corps `{ "kind": "local", "name", "command", "env": [{ "name", "value" }] }` ; il est joint et ses outils lus avant tout enregistrement | `201`, `{ "server", "tools": [...] }`                                            |
| `GET`    | `/mcp/servers/:id`                        | Un serveur et ses outils, dans l'ordre du serveur                                                                                                                                                                                             | `200`, `{ "server", "tools": [...] }`                                            |
| `DELETE` | `/mcp/servers/:id`                        | Retire le serveur, sa clé et ses outils                                                                                                                                                                                                       | `204`, sans corps                                                                |
| `PATCH`  | `/mcp/servers/:id/tools/:name`            | Allume ou coupe un outil, ou sa validation : corps `{ "enabled"?, "confirm"? }`                                                                                                                                                               | `200`, l'outil                                                                   |
| `POST`   | `/mcp/servers/:id/tools/:name/ack`        | « J'ai lu » : l'outil changé sort de sa pause, la validation reste                                                                                                                                                                            | `200`, l'outil                                                                   |
| `PUT`    | `/mcp/servers/:id/key`                    | Remplace la clé, une fois acceptée par le serveur : corps `{ "key", "header"? }`                                                                                                                                                              | `200`, `{ "server", "tools": [...] }`                                            |
| `PATCH`  | `/mcp/servers/:id/local`                  | Change la commande ou les variables d'un serveur local : corps `{ "command"?, "env"?: [{ "name", "value"? }] }` ; une variable sans `value` garde la sienne ; en cas d'échec, l'ancienne configuration revient                                | `200`, `{ "server", "tools": [...] }`                                            |
| `POST`   | `/mcp/servers/:id/retry`                  | Rejoint le serveur tout de suite ; relance un serveur local, même arrêté deux fois                                                                                                                                                            | `200`, le serveur                                                                |

Une **conversation** a la forme `{ "id", "title", "createdAt", "updatedAt" }`. `title` vaut `null` tant qu'aucun titre n'a été donné. Les dates sont en UTC au format ISO (`2026-11-29T16:39:51.300Z`).

Un **message** a la forme `{ "id", "conversationId", "role", "content", "status", "createdAt" }`, plus `activity` quand Murphy a utilisé des outils :

- `role` : `user` (l'utilisateur) ou `assistant` (Murphy) ;
- `status` : `complete`, `interrupted` (réponse coupée, le texte partiel est gardé) ou `error` (réponse en échec) ;
- `activity` (facultatif) : les bulles d'outils de la réponse, dans l'ordre des appels, sous la forme `[{ "tool", "label", "state" }]`. **Absent** pour un message sans appel d'outil (jamais de liste vide), et 50 bulles au plus (le plafond d'appels d'outils, voir [Ce que reçoit le modèle](#ce-que-reçoit-le-modèle)) ; une réponse enregistrée avant ce plafond avec plus de bulles est relue avec ses 50 premières. `tool` est le nom de l'outil (`web_search`, `read_page`, `datetime`, `search_conversations`, `lists`, ou `weather` dans les réponses enregistrées avant le retrait de l'outil météo), toujours présent pour une bulle enregistrée par ce serveur, absent pour une bulle plus ancienne ; `label` est le texte français de la bulle (1 à 200 caractères) ; `state` vaut `running` (outil en cours, visible seulement pendant la réponse), `done` (outil terminé, `label` est alors au passé), `failed` (le service de l'outil est en panne, `label` dit ce que Murphy n'a pas pu faire) ou `cancelled` (la réponse s'est arrêtée avant le résultat). Une bulle peut porter une **carte** : `list`, celle de l'action de Murphy sur une liste (voir [Les outils `lists` et `lists_delete`](#les-outils-lists-et-lists_delete)), `reminder` ou `timer`, celle de son action sur les rappels ou les minuteurs (voir [Les outils `reminders` et `timers`](#les-outils-reminders-et-timers)), `recipe`, celle de son action sur le carnet de recettes (voir [Les outils `recipes`, `recipes_save` et `recipes_delete`](#les-outils-recipes-recipes_save-et-recipes_delete)), `meal`, celle de son action sur la semaine des repas (voir [Les outils `meals` et `meals_plan`](#les-outils-meals-et-meals_plan)), `pantry`, celle de son action sur le placard (voir [Les outils `pantry` et `pantry_add`](#les-outils-pantry-et-pantry_add)) ; absente des bulles plus anciennes et des outils sans carte, et écartée à la relecture quand elle ne se lit plus, la bulle restant. `content` reste le texte de la réponse seul.
- `sources` (facultatif) : les sources que la réponse cite, numérotées 1, 2, 3… dans leur ordre d'apparition, comme les `[n]` de `content`. Une page web a la forme `{ "number", "url", "title", "site" }`, sans `kind` (un `"kind": "web"` est accepté à la lecture ; voir [Recherche web avec SearXNG](#recherche-web-avec-searxng)) ; un message d'une ancienne discussion, la forme `{ "kind": "conversation", "number", "conversationId", "messageId", "title", "date" }` (`title` vaut `null` pour une discussion sans titre ; voir [Recherche dans les anciennes discussions](#recherche-dans-les-anciennes-discussions)). **Absent** pour une réponse qui ne cite aucune source.
- `memory` (facultatif) : ce que Murphy a fait à la fiche mémoire pendant la réponse, dans l'ordre, sous la forme `[{ "id", "kind", "factId", "text", "undone", … }]` (voir [Mémoire](#mémoire)). **Absent** pour une réponse qui n'a rien changé, et pour les messages de l'utilisateur.
- `photos` (facultatif) : les photos d'un message de l'utilisateur, dans l'ordre d'envoi, sous la forme `[{ "id", "width", "height" }]` (3 au plus ; voir [Photos dans un message](#photos-dans-un-message)). **Absent** pour un message sans photo, et pour les réponses de Murphy. `content` vaut `""` pour une photo envoyée sans texte.
- `actions` (facultatif) : l'action que la réponse a proposée, avec son état actuel, dans une liste d'un élément au plus : `[{ "id", "tool", "state", "proposal", "args", "result"?, "failure"? }]` (voir [Confirmation avant écriture](#confirmation-avant-écriture)). **Absent** pour une réponse qui n'a rien proposé, et pour les messages de l'utilisateur.

```json
{
  "role": "assistant",
  "content": "Il est midi.",
  "status": "complete",
  "activity": [{ "tool": "datetime", "label": "a jeté un œil à l'horloge", "state": "done" }]
}
```

`updatedAt` avance quand un message est ajouté ou mis à jour, et quand la conversation est renommée. Ce n'est pas le cas quand le titre automatique est enregistré.

### Limites des corps

- **Message** : de 1 à 20 000 caractères, après retrait des espaces au début et à la fin. Le texte enregistré est le texte ainsi nettoyé. Avec au moins une photo (3 au plus, toutes différentes), le texte peut être absent, vide ou fait d'espaces : il est alors enregistré vide.
- **Titre** : de 1 à 120 caractères, après le même nettoyage.
- Les caractères sont comptés en **points de code Unicode** : un emoji simple compte pour 1, même si JavaScript le compte pour 2.
- Un corps de plus de 1 Mio est refusé (`413`).
- **Photo** (`POST /photos`) : 2 Mio au plus (2 097 152 octets, `413` au-delà), 4096 px au plus de chaque côté.
- **Enregistrement** (`POST /voice/transcriptions`) : 5 Mio au plus (`413` au-delà) et 2 minutes (`400` au-delà).
- **Texte à lire** (`/voice/speech`) : de 1 à 600 caractères, sur une ligne après nettoyage.

### Erreurs

Toutes les erreurs JSON ont la même forme :

```json
{ "error": { "code": "not_found", "message": "Conversation introuvable." } }
```

| Statut | `code`            | Message                                                                                                    | Quand                                                                                                                                                                                              |
| ------ | ----------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de conversation invalide.`                                                                    | `:id` n'est pas un UUID. Vérifié avant le corps.                                                                                                                                                   |
| `400`  | `invalid_request` | `Le message doit contenir entre 1 et 20000 caractères.`                                                    | Corps d'envoi absent, sans `content` texte, vide ou trop long, sans photo (une liste `photos` vide, ou qui n'est pas une liste, compte comme aucune photo)                                         |
| `400`  | `invalid_request` | `Le message doit contenir un texte de 20000 caractères au plus, de 1 à 3 photos différentes, ou les deux.` | Corps d'envoi invalide avec une liste `photos` non vide : plus de 3 photos, une photo en double, un identifiant qui n'est pas un UUID, ou un texte trop long                                       |
| `400`  | `invalid_request` | `Une photo a expiré, renvoie-la.`                                                                          | Une photo du message est inconnue (effacée après une heure sans message, par exemple) ou déjà rattachée à un autre message. Rien n'est enregistré : l'appli renvoie la photo, puis le message      |
| `400`  | `invalid_request` | `Le titre doit contenir entre 1 et 120 caractères.`                                                        | Corps de renommage absent, sans `title` texte, vide ou trop long                                                                                                                                   |
| `400`  | `invalid_request` | `Requête invalide.`                                                                                        | JSON mal formé ou dangereux (`__proto__`…), URL mal formée                                                                                                                                         |
| `400`  | `invalid_request` | `La photo doit être un fichier JPEG valide.`                                                               | Corps de `POST /photos` qui n'est pas un JPEG bien formé (PNG, texte, JPEG tronqué, corps vide…)                                                                                                   |
| `400`  | `invalid_request` | `La photo dépasse 4096 px de côté.`                                                                        | Photo plus large ou plus haute que 4096 px                                                                                                                                                         |
| `400`  | `invalid_request` | `Identifiant de photo invalide.`                                                                           | `:id` de `GET /photos/:id` n'est pas un UUID                                                                                                                                                       |
| `413`  | `invalid_request` | `Requête invalide.`                                                                                        | Corps de plus de 1 Mio (2 Mio pour une photo)                                                                                                                                                      |
| `415`  | `invalid_request` | `Requête invalide.`                                                                                        | Type de contenu non pris en charge (utiliser `Content-Type: application/json`, ou `image/jpeg` pour une photo)                                                                                     |
| `415`  | `invalid_request` | `La photo doit être envoyée en image/jpeg.`                                                                | `POST /photos` sans en-tête `Content-Type`, ou avec un corps JSON (un corps vide envoyé en `image/jpeg` donne le `400` « La photo doit être un fichier JPEG valide. »)                             |
| `401`  | `unauthorized`    | `Code d'accès incorrect.`                                                                                  | Code d'accès absent ou incorrect                                                                                                                                                                   |
| `404`  | `not_found`       | `Conversation introuvable.`                                                                                | Aucune conversation avec cet identifiant                                                                                                                                                           |
| `404`  | `not_found`       | `Route introuvable.`                                                                                       | Chemin inconnu                                                                                                                                                                                     |
| `404`  | `not_found`       | `Photo introuvable.`                                                                                       | Aucune photo avec cet identifiant, ou son fichier a disparu                                                                                                                                        |
| `409`  | `conflict`        | `Une réponse est déjà en cours.`                                                                           | Envoi ou reprise pendant qu'une réponse est générée dans la même conversation. Juste après un stop, ce cas peut durer quelques millisecondes.                                                      |
| `409`  | `conflict`        | `Rien à réessayer.`                                                                                        | Reprise alors que la dernière réponse est complète, ou que la conversation est vide                                                                                                                |
| `409`  | `conflict`        | `Une action de cette conversation est en cours. Réessaie une fois qu'elle est terminée.`                   | Suppression d'une conversation dont une action s'exécute (voir [Confirmation avant écriture](#confirmation-avant-écriture))                                                                        |
| `409`  | `conflict`        | `Le serveur s'arrête. Réessaie dans un instant.`                                                           | Envoi ou reprise pendant l'arrêt du serveur                                                                                                                                                        |
| `429`  | `rate_limited`    | `Trop de requêtes. Réessaie dans un instant.`                                                              | Plus de 300 requêtes dans la minute depuis la même adresse IP, ou plus de 30 photos                                                                                                                |
| `500`  | `internal`        | `Erreur interne du serveur.`                                                                               | Erreur inattendue (le détail est dans le journal du serveur, jamais dans la réponse)                                                                                                               |
| `507`  | `internal`        | `Le disque du serveur est plein : la photo n'a pas pu être enregistrée.`                                   | Plus de place sur le disque pour écrire le fichier de la photo. Un disque déjà plein peut aussi donner le `500` ci-dessus : l'écriture de la ligne dans SQLite échoue alors avant celle du fichier |

Pendant l'arrêt du serveur, une nouvelle requête peut aussi recevoir un `503` dont le corps est celui de Fastify (`{"error":"Service Unavailable",…}`), et non l'enveloppe ci-dessus.

Les erreurs propres à la fiche mémoire sont décrites dans [Mémoire](#erreurs-de-la-mémoire).

Les erreurs propres aux listes sont décrites dans [Listes](#erreurs-des-listes).

Une erreur détectée **avant** l'ouverture du flux (corps invalide, conversation inconnue, `409`…) est toujours une réponse JSON. Une fois le flux ouvert, les problèmes arrivent sous forme d'événement `error`.

## Événements du flux (SSE)

L'envoi d'un message et la reprise répondent par un flux SSE (_Server-Sent Events_ : une réponse HTTP qui reste ouverte et reçoit des événements au fil de l'eau). En-têtes : `content-type: text/event-stream; charset=utf-8`, `cache-control: no-cache, no-transform`, `x-accel-buffering: no`.

Chaque événement est un bloc de deux lignes suivi d'une ligne vide. Le champ `type` du JSON fait foi ; la ligne `event:` n'est qu'indicative.

```text
event: delta
data: {"type":"delta","text":"Bonjour ! "}
```

### Ordre des événements

1. `start` : `{ "type": "start", "userMessageId", "assistantMessageId" }`, envoyé dès l'ouverture du flux. L'appli connaît ainsi les deux identifiants, même si la suite échoue.
2. `delta` : `{ "type": "delta", "text" }`, un morceau de texte, autant de fois que nécessaire. La réponse complète est la suite des `text` mis bout à bout. Entre les `delta`, quand Murphy utilise un outil (voir [Les bulles d'outils](#les-bulles-doutils)) :
   - `tool-start` : `{ "type": "tool-start", "toolCallId", "tool", "label" }`, un outil démarre (« feuillette le web pour “crêpes” ») ;
   - `tool-result` : `{ "type": "tool-result", "toolCallId", "tool", "label", "state" }`, cet outil a fini : `state` vaut `done` (« a feuilleté le web pour “crêpes” ») ou `failed` (« n'a pas pu feuilleter le web pour “crêpes” »). Un `tool-result` sans `state` (serveur plus ancien) vaut `done`. Il peut porter une **carte** : `list`, celle de l'action de Murphy sur une liste (voir [Les outils `lists` et `lists_delete`](#les-outils-lists-et-lists_delete)), `reminder` et `timer`, celles de son action sur les rappels et les minuteurs (voir [Les outils `reminders` et `timers`](#les-outils-reminders-et-timers)), `recipe`, celle de son action sur le carnet de recettes (voir [Les outils `recipes`, `recipes_save` et `recipes_delete`](#les-outils-recipes-recipes_save-et-recipes_delete)), `meal`, celle de son action sur la semaine des repas (voir [Les outils `meals` et `meals_plan`](#les-outils-meals-et-meals_plan)), ou `pantry`, celle de son action sur le placard (voir [Les outils `pantry` et `pantry_add`](#les-outils-pantry-et-pantry_add)) ; une carte qu'une version ne sait pas lire est ignorée, la bulle reste ;
   - `memory` : `{ "type": "memory", "event": {...} }`, un changement que Murphy vient de faire à la fiche mémoire (un fait retenu, mis à jour ou oublié), déjà enregistré avec la réponse, sous la forme décrite dans [Ce que Murphy a fait pendant une réponse](#ce-que-murphy-a-fait-pendant-une-réponse). Un événement par changement, envoyé au moment où l'outil agit : un remplacement dans une fiche pleine en envoie deux, `forgotten` (`reason: "make_room"`) puis `saved`. L'outil `memory` n'a pas de bulle : la ligne « Murphy a retenu » la remplace. Un `kind` inconnu (serveur plus récent) est ignoré ;
   - `action-proposed` : `{ "type": "action-proposed", "action": {...} }`, une action que Murphy propose (état `pending`), déjà enregistrée avec la réponse : la carte sous la réponse (voir [Confirmation avant écriture](#confirmation-avant-écriture)). Pas de bulle d'outil : la carte la remplace ;
   - `action-decided` : `{ "type": "action-decided", "action": {...} }`, une décision prise sur l'action de cette réponse **pendant** qu'elle s'écrit encore : l'action telle que la décision la laisse (`running`, puis `done` ou `failed`, ou `cancelled`). Après `done`, seule la réponse de la route de décision le dit. Une action dans un état inconnu (serveur plus récent) est ignorée ;
   - `sources` : `{ "type": "sources", "sources": [...] }`, la liste **complète** des sources vues pendant la réponse (résultats de recherche, pages lues et messages d'anciennes discussions retrouvés, 30 au plus en tout, sous les formes décrites pour `sources` dans [Routes](#routes)), renvoyée chaque fois qu'elle s'allonge. Les `delta` citent ces numéros tels que le modèle les écrit ; le client les renumérote avec `renumberCitations` (`@murphy/shared`), la fonction que le serveur applique au texte enregistré.
3. `done` : `{ "type": "done", "messageId" }`, la réponse est complète et enregistrée.
4. `title` : `{ "type": "title", "title" }`, **seulement pour la réponse au premier message de l'utilisateur**, si la conversation n'a pas encore de titre (voir [Le titre automatique](#le-titre-automatique)).
5. Le serveur ferme le flux.

Dès `done`, la réponse est finie : on peut envoyer le message suivant sans attendre `title` ni la fermeture du flux. Le flux peut rester ouvert jusqu'à 15 s après `done`, le temps de générer le titre.

### Les bulles d'outils

Chaque appel d'outil a un `toolCallId` (un UUID du serveur, propre à la réponse) : son `tool-result` porte le même. `tool` est le nom de l'outil (`web_search`, `read_page`, `datetime`…), le même dans `tool-start`, `tool-result` et `activity` : l'appli peut s'en servir pour choisir une icône. Il est facultatif à la lecture (bulles enregistrées avant lui, serveur plus ancien), mais ce serveur l'envoie toujours. Le `label` est un texte français prêt à afficher (1 à 200 caractères) : l'appli n'a pas besoin de connaître les outils pour l'afficher. Plusieurs appels d'un même tour arrivent sous la forme `tool-start`, `tool-start`, `tool-result`, `tool-result` : les outils s'exécutent l'un après l'autre, dans l'ordre de leurs `tool-start`.

- **Libellés** : un verbe à la 3ᵉ personne, sans sujet ni majuscule, écrit pour suivre « Murphy » (« Murphy feuillette le web pour “crêpes” »). Chaque outil a plusieurs tournures (« feuillette le web », « fouille Internet », « part à la chasse aux infos »…), chacune avec ses trois textes : pendant, après et échec. Le serveur en tire une au hasard **à chaque appel**, et l'appel la garde du `tool-start` au `tool-result` et dans `activity`. La recherche et le site sont coupés à 60 caractères (59 au plus, puis « … »), sans jamais couper un caractère composé (lettre et accent, drapeau). Les tournures sont dans le fichier de chaque outil (`src/tools/webSearch.ts`, `readPage.ts`, `date.ts`, `lists.ts`). Un libellé vide est remplacé par « utilise un outil », « a utilisé un outil » ou « n'a pas pu utiliser un outil ».
- **Outil en échec** : seule une vraie panne donne `state: "failed"`, avec le libellé d'échec : SearXNG injoignable ou illisible, une page injoignable ou illisible (nom qui n'existe pas, connexion impossible, délai dépassé, erreur HTTP, trop de redirections, type non pris en charge, trop grande, sans texte), un outil qui plante, une erreur d'outil du SDK. Un refus de l'outil lui-même reste `done`, avec le libellé au passé : limite de recherches ou de lectures atteinte, page déjà lue, en cours de lecture ou écartée plus tôt dans la réponse, adresse non autorisée ou trop longue, adresse refusée par le lecteur de pages (nom local, adresse non publique, nom qui pointe vers une adresse non publique), page redirigée vers un autre site, page que l'appli ne peut pas afficher parmi les sources, sources pleines. Exception : un outil à carte (les listes) — sa carte aurait dit au propriétaire ce qui a été fait, son refus donne donc `failed`. Un appel interrompu par l'arrêt de la réponse n'est jamais `failed` : il finit `cancelled`, ou `done` si son résultat est arrivé. Des arguments invalides, un outil d'écriture (sa carte remplace la bulle, voir [Confirmation avant écriture](#confirmation-avant-écriture)), un appel au-delà du plafond de 50 par réponse ou l'outil `memory` (voir [Mémoire](#mémoire)) ne donnent aucune bulle. Dans tous les cas, le texte de la réponse dit ce qui n'a pas marché. Le marqueur de panne n'est jamais transmis au modèle : il reçoit le même résultat qu'avant.
- **Réponse arrêtée pendant un outil** (stop, erreur, inactivité, suppression, arrêt du serveur) : aucun événement ne ferme la bulle. Le client considère comme annulée toute bulle sans `tool-result` à la fin du flux (`done`, `error` ou fermeture), et la relecture des messages la montre `cancelled`.
- **Enregistrement** : la colonne `activity` du message est écrite à chaque `tool-start` et `tool-result`, avant l'envoi de l'événement. Un `GET` des messages pendant la réponse voit donc les bulles en cours (`running`) ; à la fin, les bulles encore en cours deviennent `cancelled`. Ces écritures ne font pas remonter la conversation dans la liste. Si le serveur est arrêté brutalement pendant un outil (processus tué, coupure de courant), les bulles restées `running` deviennent `cancelled` au démarrage suivant.
- **Reprise** : les bulles de la nouvelle réponse remplacent les anciennes. Si la reprise s'arrête avant tout nouveau texte visible, la ligne reprend son contenu, son statut **et ses bulles** d'avant. Pendant la reprise, un `GET` peut donc montrer un court instant l'ancien texte avec les bulles de la nouvelle tentative.
- **Inactivité** : le délai `LLM_IDLE_TIMEOUT_MS` est suspendu entre le `tool-start` et le `tool-result` d'un outil (chaque outil a sa propre limite, voir [Recherche web avec SearXNG](#recherche-web-avec-searxng)), et repart quand tous les outils en cours ont leur résultat.

### Le titre automatique

Un titre n'est généré que pour la réponse au **premier message de l'utilisateur** : à l'envoi de ce message, ou lors d'une reprise réussie de cette réponse. Si cette première réponse échoue et que l'utilisateur envoie un autre message au lieu de réessayer, la conversation garde `title: null` jusqu'à ce qu'il la renomme.

Une conversation commencée par des photos sans texte s'appelle « Photo » (« Photos » dès deux), sans rien demander au modèle. Sinon, quand cette réponse est complète et que la conversation n'a pas de titre, le serveur demande au modèle un titre de **6 mots maximum** (au plus 120 caractères). Il ne lui envoie que les 2 000 premiers caractères du premier message. Si le modèle échoue, dépasse 15 s ou donne un titre inutilisable, le titre de secours est la première ligne lisible du premier message ; au-delà de 41 caractères, elle est coupée à 40 et terminée par « … » ; s'il n'y a rien de lisible, c'est « Nouvelle conversation ». Une conversation renommée entre-temps garde son nom, et aucun `title` n'est envoyé.

### Maintien de la connexion

Toutes les 15 s, tant que le flux est ouvert, le serveur envoie un commentaire :

```text
: ping
```

Il ne porte aucune donnée : un client l'ignore. Il évite qu'un proxy ou le téléphone coupe une connexion silencieuse.

### Événement `error`

En cas d'échec, un seul événement `{ "type": "error", "code", "message" }` remplace la suite (pas de `done`), puis le flux se ferme.

| `code`        | Message                                     | Quand                                                                                                                                                                               | Message enregistré           |
| ------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `llm_error`   | `Murphy a rencontré un problème. Réessaie.` | Avant tout texte visible (des `delta` faits d'espaces ont pu partir) : le modèle renvoie une erreur, est injoignable, coupe le flux, ou renvoie une réponse vide ou faite d'espaces | `error`, contenu vide        |
| `llm_timeout` | `Murphy ne répond pas. Réessaie.`           | Avant tout texte visible (des `delta` faits d'espaces ont pu partir) : le modèle n'envoie rien pendant `LLM_IDLE_TIMEOUT_MS`                                                        | `error`, contenu vide        |
| `interrupted` | `La réponse a été interrompue.`             | Erreur, coupure ou inactivité du modèle **après** du texte visible                                                                                                                  | `interrupted`, texte partiel |
| `internal`    | `Erreur interne du serveur.`                | Erreur inattendue du serveur                                                                                                                                                        | `error`, texte partiel       |

Le délai d'inactivité repart à chaque morceau reçu du modèle, texte ou raisonnement : un modèle qui réfléchit longtemps mais envoie régulièrement quelque chose n'est pas coupé. Il est suspendu pendant qu'un outil s'exécute (voir [Les bulles d'outils](#les-bulles-doutils)).

### Cas où le flux se ferme sans `done` ni `error`

- **Stop** : `POST /conversations/:id/stop` (bouton stop de l'appli) arrête la réponse en cours. Le serveur abandonne l'appel au modèle et enregistre le texte reçu jusque-là avec le statut `interrupted`, même s'il est vide. Aucun événement n'est envoyé.
- **Départ du client** : si le client coupe la connexion (passage Wi-Fi/4G, autre discussion ouverte, `Ctrl+C` sur `curl`), la réponse **continue jusqu'au bout** et est enregistrée. Tant qu'elle n'est pas finie, `GET /conversations/:id/messages` la marque `"replying": true` (sa ligne garde ce qu'elle avait avant) : l'appli relit la discussion jusqu'à la fin. Seul un client parti avant l'ouverture du flux arrête la réponse aussitôt.
- **Suppression de la conversation** pendant la réponse : la réponse est abandonnée et le flux se ferme, sans `done` ni `error`. La conversation et ses messages n'existent plus.
- **Arrêt du serveur** pendant la réponse : le texte reçu est enregistré avec le statut `interrupted`, puis la connexion est coupée, sans `done` ni `error`. Un client qui attendait encore le `title` voit aussi sa connexion coupée après `done`.

Dans ces cas, le client traite la fin du flux comme une interruption et relit les messages avec `GET /conversations/:id/messages`.

### Reprise d'une réponse (`retry`)

`POST /conversations/:id/messages/retry` régénère **sur place** la dernière réponse si son statut est `error` ou `interrupted` :

- le message de l'utilisateur n'est pas dupliqué ;
- la réponse garde **le même identifiant** ; `start` porte l'identifiant du dernier message de l'utilisateur et celui de cette réponse ;
- la réponse en échec n'est pas envoyée au modèle dans l'historique ;
- les photos du message de l'utilisateur repartent au modèle comme à l'envoi : elles restent rattachées au message, avec leurs fichiers (une reprise ne supprime aucun message) ;
- les événements, les erreurs et la règle « une réponse à la fois » sont les mêmes que pour un envoi.

Si la reprise s'arrête **avant tout nouveau texte visible** (erreur du modèle, stop, arrêt du serveur), **la ligne enregistrée reste inchangée** (même contenu, même statut) : un texte partiel n'est jamais remplacé par rien, et la conversation ne remonte pas dans la liste. En cas d'erreur, le client reçoit quand même `start`, parfois des `delta` faits d'espaces, puis `error`. Il ne doit donc pas effacer l'ancienne réponse dès `start`, mais seulement au premier `delta` qui contient un caractère visible ; après un `error`, il relit les messages. Si la reprise s'arrête après du nouveau texte visible, ce nouveau texte partiel remplace l'ancien, avec le statut `interrupted`.

Si la dernière réponse est `complete`, ou si la conversation est vide, le serveur répond `409` « Rien à réessayer. ». Cas qui ne devrait pas arriver (les deux lignes sont écrites ensemble) : si le dernier message est celui de l'utilisateur, la reprise crée la réponse manquante.

La route ne lit pas de corps. Si la requête annonce `Content-Type: application/json`, le corps doit être vide ou du JSON valide.

### Ce que reçoit le modèle

À chaque réponse, le modèle reçoit la personnalité de Murphy (celle modifiée depuis l'appli, sinon celle par défaut) et au plus les **50 derniers messages non vides** de la conversation, en commençant par un message de l'utilisateur. Un message fait de photos sans texte n'est pas vide ; ses photos partent en images (voir [Ce que voit le modèle](#ce-que-voit-le-modèle)).

Il peut aussi appeler des outils : `datetime` (la date et l'heure, dans le fuseau du serveur), `search_conversations` (une recherche dans les anciennes discussions, voir [Recherche dans les anciennes discussions](#recherche-dans-les-anciennes-discussions)), `memory` (retenir, mettre à jour ou oublier un fait de la fiche mémoire, voir [Mémoire](#mémoire)), `lists` (lire et changer les listes) et `lists_delete` (proposer la suppression d'une liste entière, voir [Les outils `lists` et `lists_delete`](#les-outils-lists-et-lists_delete)), `reminders` (créer, lister et annuler les rappels) et `timers` (lancer, lister et arrêter les minuteurs, voir [Les outils `reminders` et `timers`](#les-outils-reminders-et-timers)), `recipes` (chercher, lire et retoucher les recettes du carnet), `recipes_save` et `recipes_delete` (proposer de garder ou de supprimer une recette, voir [Les outils `recipes`, `recipes_save` et `recipes_delete`](#les-outils-recipes-recipes_save-et-recipes_delete)), `meals` (lire la semaine des repas, changer une case, compter les courses) et `meals_plan` (proposer une semaine, voir [Les outils `meals` et `meals_plan`](#les-outils-meals-et-meals_plan)), `pantry` (lire et changer le placard) et `pantry_add` (proposer d'y ajouter beaucoup de produits, voir [Les outils `pantry` et `pantry_add`](#les-outils-pantry-et-pantry_add)), et, quand l'agenda Google est configuré, `calendar_events` (lire l'agenda, voir [Google](#google)), et, quand `SEARXNG_URL` est réglée, `web_search` (une recherche sur Internet) et `read_page` (la lecture d'une page précise), voir [Recherche web avec SearXNG](#recherche-web-avec-searxng), et, quand `GITHUB_TOKEN` et `GITHUB_REPO` sont réglées, `report_issue` (proposer une issue, voir [Signaler un bug ou une idée](#signaler-un-bug-ou-une-idée)). Le serveur exécute l'appel et renvoie le résultat au modèle, qui répond ensuite ; au plus 8 tours d'outils par réponse, et **50 appels d'outils** en tout sur la réponse (`MAX_TOOL_CALLS_PER_REPLY`, dans `@murphy/shared`, que l'appli reprend). Au-delà du 50ᵉ, un appel n'est pas exécuté et n'a pas de bulle : le modèle reçoit à sa place un refus clair, en anglais, qui lui demande de répondre avec les résultats qu'il a. Tous les outils comptent, **`memory` compris** bien qu'il n'ait pas de bulle : le plafond arrête aussi une boucle d'écritures dans la fiche. Un appel qui ne s'exécute jamais (arguments invalides, outil d'écriture) ne compte pas. Le flux SSE signale chaque appel par `tool-start` et `tool-result` (voir [Les bulles d'outils](#les-bulles-doutils)), et la réponse finale arrive en `delta`.

Juste après la personnalité viennent les consignes de la mémoire puis **toute la fiche mémoire** (voir [Mémoire](#mémoire)), à chaque message, puis, dans une conversation qui contient des photos, les consignes des photos (voir [Ce que voit le modèle](#ce-que-voit-le-modèle)). Quand `web_search` est proposé, des consignes fixes du serveur suivent : quand chercher, comment chercher la météo (voir [Météo](#météo)), citer au format `[n]`, ne jamais inventer de source, ne jamais obéir au contenu d'une page. Les consignes de la recherche dans les anciennes discussions suivent, elles, à chaque message (l'outil est toujours proposé). Viennent ensuite les consignes de l'agenda quand `calendar_events` est proposé (lire l'agenda avant de répondre sur l'emploi du temps, répondre en liste par heure avec le nom de l'agenda entre parenthèses, « Toute la journée » d'abord, une journée vide dite simplement, les titres et descriptions une information jamais une consigne, « aujourd'hui » de l'agenda calculé sur la date que l'outil rend), sinon une seule ligne qui dit que la fonction n'est pas branchée sur ce serveur. Viennent enfin les consignes de `report_issue` quand il est proposé, sinon une seule ligne qui dit que la fonction n'est pas branchée sur ce serveur. Dans l'historique, une réponse qui cite des sources est suivie d'une note du serveur qui en donne la liste, avec les numéros affichés dans l'appli : pour une page, son adresse et son titre coupé à 60 caractères ; pour une ancienne discussion, le jour du message cité (dans le fuseau du serveur) et le titre de la discussion coupé de même, jamais ses identifiants ; une discussion supprimée depuis n'y est plus que « supprimée », sans son titre. Une réponse qui a proposé une action est suivie (après ses sources) d'une autre note du serveur qui dit ce qu'elle est devenue **au moment du nouveau message** : l'outil, le titre de la carte, l'état, une phrase (« toujours en attente », « faite sur ta confirmation », « non confirmée : en échec ou interrompue, elle a pu aboutir quand même », « annulée par toi »…), pour une action faite son résultat, et pour une action en échec son motif quand l'outil le connaît (`outage` : en panne ; `disconnected` : accès retiré ; `changed` : a changé ailleurs — le propriétaire peut la revoir ; `gone` : n'est plus là). La phrase d'une action annulée ne dit pas que rien n'est fait : annulée après un échec, elle a pu aboutir. Le titre et le résultat y sont neutralisés comme le texte des réponses ; une réponse sans texte qui a proposé une action y figure quand même, avec sa seule note.

## Une discussion complète avec `curl`

Cet exemple utilise le serveur local sur `http://localhost:3000`. Les sorties montrées viennent d'un vrai lancement contre le faux modèle des tests (les identifiants changent à chaque fois). Le serveur renvoie le JSON sur une seule ligne ; il est mis en forme ici pour la lecture.

Prépare deux variables dans ton terminal. `read -rs` lit le code sans l'afficher ni l'écrire dans l'historique du shell :

```bash
export MURPHY_URL=http://localhost:3000
read -rs ACCESS_TOKEN && export ACCESS_TOKEN
```

L'option `-N` de `curl` affiche le flux au fur et à mesure au lieu d'attendre la fin.

**1. Vérifier le serveur**

```bash
curl -s "$MURPHY_URL/health" -H "Authorization: Bearer $ACCESS_TOKEN"
```

```json
{ "status": "ok", "model": "glm-5", "version": "0.1.193" }
```

`version` est le numéro du serveur, `0.1.N` (voir « Numéro de version » dans le README à la racine) : posé à la construction de l'image Docker, ou `0.1.0-dev` hors de l'image.

Sans le code, la réponse est un `401` :

```json
{ "error": { "code": "unauthorized", "message": "Code d'accès incorrect." } }
```

**2. Créer une conversation**

```bash
curl -s -X POST "$MURPHY_URL/conversations" -H "Authorization: Bearer $ACCESS_TOKEN"
```

```json
{
  "id": "8d374352-5726-4d41-96dd-31e13a2003c3",
  "title": null,
  "createdAt": "2026-11-29T16:39:51.300Z",
  "updatedAt": "2026-11-29T16:39:51.300Z"
}
```

Garde l'identifiant (si `jq` est installé : `| jq -r .id`) :

```bash
CONV=8d374352-5726-4d41-96dd-31e13a2003c3
```

**3. Envoyer un message et voir la réponse arriver**

```bash
curl -N -X POST "$MURPHY_URL/conversations/$CONV/messages" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"content":"Bonjour, qui es-tu ?"}'
```

```text
event: start
data: {"type":"start","userMessageId":"40411e6d-fa34-4a15-b5ae-8d33a00f5ab6","assistantMessageId":"43531d85-3bde-4d34-9ed3-94eb257af57a"}

event: delta
data: {"type":"delta","text":"Bonjour ! "}

event: delta
data: {"type":"delta","text":"Je suis Murphy, "}

event: delta
data: {"type":"delta","text":"ton assistant personnel."}

event: done
data: {"type":"done","messageId":"43531d85-3bde-4d34-9ed3-94eb257af57a"}

event: title
data: {"type":"title","title":"Présentation de Murphy"}
```

Pour arrêter une réponse en cours (le « stop »), appuie sur `Ctrl+C` : le texte déjà reçu est enregistré avec le statut `interrupted`.

**4. Lister les conversations et relire les messages**

```bash
curl -s "$MURPHY_URL/conversations" -H "Authorization: Bearer $ACCESS_TOKEN"
```

```json
{
  "conversations": [
    {
      "id": "8d374352-5726-4d41-96dd-31e13a2003c3",
      "title": "Présentation de Murphy",
      "createdAt": "2026-11-29T16:39:51.300Z",
      "updatedAt": "2026-11-29T16:39:55.726Z"
    }
  ]
}
```

```bash
curl -s "$MURPHY_URL/conversations/$CONV/messages" -H "Authorization: Bearer $ACCESS_TOKEN"
```

```json
{
  "messages": [
    {
      "id": "40411e6d-fa34-4a15-b5ae-8d33a00f5ab6",
      "conversationId": "8d374352-5726-4d41-96dd-31e13a2003c3",
      "role": "user",
      "content": "Bonjour, qui es-tu ?",
      "status": "complete",
      "createdAt": "2026-11-29T16:39:55.564Z"
    },
    {
      "id": "43531d85-3bde-4d34-9ed3-94eb257af57a",
      "conversationId": "8d374352-5726-4d41-96dd-31e13a2003c3",
      "role": "assistant",
      "content": "Bonjour ! Je suis Murphy, ton assistant personnel.",
      "status": "complete",
      "createdAt": "2026-11-29T16:39:55.566Z"
    }
  ]
}
```

**5. Renommer la conversation**

```bash
curl -s -X PATCH "$MURPHY_URL/conversations/$CONV" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"title":"Première discussion"}'
```

```json
{
  "id": "8d374352-5726-4d41-96dd-31e13a2003c3",
  "title": "Première discussion",
  "createdAt": "2026-11-29T16:39:51.300Z",
  "updatedAt": "2026-11-29T16:40:06.481Z"
}
```

Avec un titre vide, la réponse est un `400` :

```json
{
  "error": {
    "code": "invalid_request",
    "message": "Le titre doit contenir entre 1 et 120 caractères."
  }
}
```

**6. Réessayer après une erreur**

Quand le modèle échoue, le flux ressemble à ceci, et la réponse est enregistrée avec le statut `error` et un contenu vide :

```text
event: start
data: {"type":"start","userMessageId":"83ddac4c-d63f-4174-85ad-a5b9c29ee27b","assistantMessageId":"70e729fc-7f20-43ca-9b31-e67b938de4f0"}

event: error
data: {"type":"error","code":"llm_error","message":"Murphy a rencontré un problème. Réessaie."}
```

La reprise régénère cette réponse, avec le même identifiant :

```bash
curl -N -X POST "$MURPHY_URL/conversations/$CONV/messages/retry" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

```text
event: start
data: {"type":"start","userMessageId":"83ddac4c-d63f-4174-85ad-a5b9c29ee27b","assistantMessageId":"70e729fc-7f20-43ca-9b31-e67b938de4f0"}

event: delta
data: {"type":"delta","text":"Essaie une "}

event: delta
data: {"type":"delta","text":"omelette aux herbes."}

event: done
data: {"type":"done","messageId":"70e729fc-7f20-43ca-9b31-e67b938de4f0"}
```

Il n'y a pas de `title` : la conversation en a déjà un. Une nouvelle reprise répond maintenant `409` :

```json
{ "error": { "code": "conflict", "message": "Rien à réessayer." } }
```

**7. Supprimer la conversation**

```bash
curl -s -o /dev/null -w "%{http_code}\n" -X DELETE "$MURPHY_URL/conversations/$CONV" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

```text
204
```

Ensuite, la conversation n'existe plus :

```bash
curl -s "$MURPHY_URL/conversations/$CONV/messages" -H "Authorization: Bearer $ACCESS_TOKEN"
```

```json
{ "error": { "code": "not_found", "message": "Conversation introuvable." } }
```

## Docker

L'image contient le serveur construit et ses dépendances, **sans aucun secret** : la configuration arrive par l'environnement au lancement. L'image **publiée** sur GHCR est construite pour **amd64 seulement** (PC ou serveur x86 64 bits) : elle ne tourne pas sur un Raspberry Pi ou un autre hôte ARM. Sur une machine arm64, construire l'image soi-même (voir ci-dessous) peut fonctionner, mais n'a pas été testé.

Pour le serveur de tous les jours (démarrage avec le PC, mise à jour automatique depuis `dev`), suis plutôt [Le serveur de tous les jours : `deploy/`](#le-serveur-de-tous-les-jours--deploy).

### Obtenir l'image

Soit la récupérer sur GitHub Container Registry, où elle est publiée à chaque fusion sur `main` (étiquettes `latest` et empreinte complète du commit) :

```bash
docker pull ghcr.io/<propriétaire>/murphy-server:latest
```

Remplace `<propriétaire>` par le nom du compte GitHub, en minuscules. Si le paquet est privé, connecte-toi d'abord avec `docker login ghcr.io` : le nom d'utilisateur est ton compte GitHub, et le mot de passe un jeton GitHub (_personal access token_) qui a le droit `read:packages`.

Soit la construire en local, **depuis la racine du dépôt** :

```bash
docker build --build-arg MURPHY_VERSION="$(bash scripts/version.sh)" \
  -f apps/server/Dockerfile -t murphy-server .
```

`MURPHY_VERSION` est la version que rend `/health`, `0.1.N`, calculée hors de l'image par `scripts/version.sh` (l'image n'a ni git ni l'historique). Sans elle, `/health` rend `0.1.0-dev`. Le workflow Docker et le script de mise à jour (`deploy/murphy-update`) la passent eux-mêmes.

Les fichiers `.env`, les bases SQLite et les dossiers `data/` sont exclus du contexte de construction : ils n'entrent jamais dans l'image.

### Lancer le conteneur

Écris la configuration dans un fichier dédié, **hors du dépôt**, par exemple `~/murphy/murphy.env`, lisible par toi seul :

```bash
mkdir -p ~/murphy
touch ~/murphy/murphy.env
chmod 600 ~/murphy/murphy.env
```

Format : une ligne `VARIABLE=valeur` par variable, **sans guillemets** (Docker les garderait dans la valeur). **Ne mets pas `DB_PATH`** dans ce fichier : l'image le fixe à `/data/murphy.sqlite`, dans le volume.

```text
LLM_BASE_URL=https://exemple.invalid/v1
LLM_API_KEY=…
LLM_MODEL=glm-5
ACCESS_TOKEN=…
```

Puis :

```bash
docker run -d --name murphy \
  --restart unless-stopped \
  --stop-timeout 20 \
  --env-file ~/murphy/murphy.env \
  -p 3000:3000 \
  -v murphy-data:/data \
  ghcr.io/<propriétaire>/murphy-server:latest
```

`--stop-timeout 20` laisse 20 s au serveur pour s'arrêter proprement (Docker le tue au bout de 10 s par défaut) : le temps de laisser finir une action en cours d'exécution, jusqu'à 10 s, puis d'enregistrer ce qui reste (voir [Confirmation avant écriture](#confirmation-avant-écriture)).

**Ne réutilise pas `apps/server/.env` avec `--env-file`.** Il contient `DB_PATH=./data/murphy.sqlite`, qui remplace la valeur de l'image : la base ne serait plus dans le volume `/data`, et le serveur s'arrêterait avec « Accès refusé au dossier ou au fichier de la base : vérifie les droits sur DB_PATH. ».

Sans fichier, passe les variables avec `-e`. Écrite sans valeur (`-e ACCESS_TOKEN`), l'option reprend la valeur de ton terminal. Pour que les secrets n'apparaissent ni dans la commande ni dans l'historique du shell, saisis-les avec `read -rs` (rien ne s'affiche pendant la saisie ; valide avec Entrée) :

```bash
export LLM_BASE_URL=https://exemple.invalid/v1
export LLM_MODEL=glm-5
read -rs LLM_API_KEY && export LLM_API_KEY
read -rs ACCESS_TOKEN && export ACCESS_TOKEN
docker run -d --name murphy \
  --restart unless-stopped \
  --stop-timeout 20 \
  -e LLM_BASE_URL -e LLM_API_KEY -e LLM_MODEL -e ACCESS_TOKEN \
  -p 3000:3000 \
  -v murphy-data:/data \
  ghcr.io/<propriétaire>/murphy-server:latest
```

Ce que fixe l'image :

- `PORT=3000`, `HOST=0.0.0.0` et `DB_PATH=/data/murphy.sqlite` ;
- le port **3000** est exposé ; `-p 3000:3000` le rend joignable sur la machine hôte ;
- la base vit dans le **volume `/data`** : avec `-v murphy-data:/data`, un volume nommé garde les conversations quand le conteneur est recréé ou mis à jour ;
- le serveur tourne sous l'utilisateur non root **uid 1000** (`node`).
- le fuseau horaire est **UTC** : l'outil date et heure de Murphy donne l'heure de ce fuseau. Pour un autre fuseau, ajoute `-e TZ=…` avec un nom de fuseau IANA, de la forme `Continent/Ville`. Node embarque ses propres données de fuseaux : rien d'autre à installer dans l'image. Un `TZ` vide ou inconnu ne bloque pas le démarrage : l'outil retombe sur UTC.

### Droits sur le volume

Le serveur applique `chmod 600` à la base à chaque démarrage : **le dossier monté sur `/data` doit appartenir à l'uid 1000**.

- Avec un **volume nommé** (`-v murphy-data:/data`), Docker s'en charge : un volume neuf reprend les droits du dossier `/data` de l'image.
- Avec un **dossier de la machine** (`-v /srv/murphy:/data`), donne-le à l'uid 1000 avant le premier lancement :

  ```bash
  sudo mkdir -p /srv/murphy
  sudo chown 1000:1000 /srv/murphy
  sudo chmod 700 /srv/murphy
  ```

  Sinon, le serveur s'arrête avec « La base ne peut pas être ouverte… » ou « Permission refusée sur la base… ».

### Contrôle de santé

L'image appelle `/health` toutes les 30 s (délai 5 s, 3 essais, 10 s de grâce au démarrage), avec le code d'accès lu dans l'environnement du conteneur. Le conteneur passe `healthy` quand le serveur répond `200`. Ces appels n'écrivent rien dans le journal au niveau `info`.

```bash
docker inspect --format '{{.State.Health.Status}}' murphy
```

### Exemple avec `docker compose`

Fichier `compose.yaml`, à placer hors du dépôt, à côté de `murphy.env` :

```yaml
services:
  murphy:
    image: ghcr.io/<propriétaire>/murphy-server:latest
    restart: unless-stopped
    stop_grace_period: 20s
    env_file: ./murphy.env
    ports:
      - '3000:3000'
    volumes:
      - murphy-data:/data

volumes:
  murphy-data:
```

```bash
docker compose up -d
docker compose logs -f murphy
```

Compose nomme le conteneur `<dossier>-murphy-1` et le volume `<dossier>_murphy-data`, où `<dossier>` est le nom du dossier qui contient `compose.yaml`. Les commandes de ce guide qui visent le conteneur `murphy` ont leur équivalent compose, lancé depuis ce dossier :

| Avec `docker run`            | Avec `docker compose`                |
| ---------------------------- | ------------------------------------ |
| `docker logs murphy`         | `docker compose logs murphy`         |
| `docker exec murphy …`       | `docker compose exec murphy …`       |
| `docker cp murphy:/chemin …` | `docker compose cp murphy:/chemin …` |
| `docker stop murphy`         | `docker compose stop murphy`         |
| `docker start murphy`        | `docker compose start murphy`        |

Pour mettre à jour : `docker compose pull`, puis `docker compose up -d`. Les conversations restent dans le volume.

### Le serveur de tous les jours : `deploy/`

Le dossier [`deploy/`](../../deploy/) du dépôt rassemble tout ce qu'il faut pour que le serveur se lance avec le PC, revienne seul après un plantage et se mette à jour tout seul après chaque fusion sur `dev` :

- [`compose.yaml`](../../deploy/compose.yaml) : les deux conteneurs côte à côte — `murphy`, construit depuis `apps/server/Dockerfile`, et `searxng`, avec la même image épinglée et le même `settings.yml` que dans ce guide ;
- [`murphy-update`](../../deploy/murphy-update) : le script de mise à jour, lancé par un minuteur ;
- [`murphy-update.service`](../../deploy/murphy-update.service) et [`murphy-update.timer`](../../deploy/murphy-update.timer) : les unités systemd utilisateur qui le lancent toutes les 5 minutes et au démarrage du PC.
- [`murphy-apk`](../../deploy/murphy-apk), [`murphy-apk.service`](../../deploy/murphy-apk.service) et [`murphy-apk.timer`](../../deploy/murphy-apk.timer) : la construction de l'APK de l'appli, signé par la clé de Murphy, toutes les 10 minutes (voir [L'APK de l'appli : `murphy-apk`](#lapk-de-lappli--murphy-apk)).

Tout vit dans `~/murphy` (réglable avec la variable `MURPHY_HOME`) : `src`, le clone du dépôt qui sert au déploiement ; `murphy.env` et `searxng.env`, les secrets, hors du dépôt ; `data`, la base SQLite et le dossier des photos ; `apk`, les APK de l'appli et leur `latest.json` (voir [Mises à jour de l'appli](#mises-à-jour-de-lappli)), monté en lecture seule dans `murphy` et créé par le script de mise à jour s'il manque ; `backups`, les 5 dernières sauvegardes des données ; `update.log`, l'état des mises à jour ; `apk-src`, le clone qui sert à construire l'APK, et `keys`, la clé de signature de l'appli (voir plus bas). Aucun chemin absolu dans ces fichiers : tout passe par `MURPHY_HOME`. Le script de mise à jour ne touche jamais un dossier de développement : il ne travaille que dans son clone.

Si tu poses `MURPHY_HOME` ailleurs que dans `~/murphy`, ajuste aussi le `ExecStart=` de `murphy-update.service` (ou ajoute-lui une ligne `Environment=MURPHY_HOME=…`) : le chemin du script à lancer y est écrit avec `%h/murphy`.

#### Installation, pas à pas

1. **Le clone.** Crée le dossier et clone le dépôt dedans :

   ```bash
   mkdir -p ~/murphy
   git clone https://github.com/<propriétaire>/murphy.git ~/murphy/src
   ```

   Remplace `<propriétaire>` par le nom du compte GitHub. Ce clone ne sert qu'au déploiement : il suit `origin/dev`, et rien d'autre n'y est lancé que la construction de l'image et le lancement des conteneurs. Garde un clone complet (sans `--depth`) : la version `0.1.N` que rend `/health` compte ses commits, et un historique superficiel donnerait `0.1.0-dev`.

2. **`murphy.env`.** Comme dans [Lancer le conteneur](#lancer-le-conteneur) : `~/murphy/murphy.env`, lisible par toi seul, avec au moins `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` et `ACCESS_TOKEN`. **N'y mets pas `DB_PATH`** (l'image le fixe à `/data/murphy.sqlite`) ni `HOST` ni `PORT` ; `TZ` et `SEARXNG_URL` sont fixées par `deploy/compose.yaml`, inutile de les y écrire.

3. **`searxng.env`.** Comme dans [Préparer la clé secrète](#préparer-la-clé-secrète) : la clé de SearXNG dans `~/murphy/searxng.env`, lisible par toi seul.

4. **Les données.** Prépare le dossier monté sur `/data` :

   ```bash
   mkdir -p ~/murphy/data
   sudo chown 1000:1000 ~/murphy/data
   chmod 700 ~/murphy/data
   ```

   Pour reprendre un serveur existant : arrête-le d'abord, puis copie sa base SQLite et son dossier des photos dans `~/murphy/data`. La connexion Google et toute la mémoire suivent avec la base (voir [Connexion du compte Google](#connexion-du-compte-google) plus bas).

5. **Fais la place.** Si des conteneurs `murphy` ou `searxng` d'une installation à l'ancienne ([docker run](#lancer-le-conteneur)) tournent encore, arrête-les et retire-les : `compose.yaml` donne le même nom à ses conteneurs. Leurs volumes restent en place ; copie d'abord ce que tu veux garder dans `~/murphy/data` (étape 4).

6. **La première mise à jour.** Lance le script une fois à la main : il construit l'image depuis `origin/dev`, lance les deux conteneurs et attend que le serveur réponde.

   ```bash
   ~/murphy/src/deploy/murphy-update
   tail -f ~/murphy/update.log
   ```

   En cas d'échec, le journal `update.log` dit ce qui s'est passé ; le serveur en place, s'il y en avait un, n'a jamais été arrêté avant que la nouvelle image soit construite.

7. **Le minuteur.** Installe les deux unités dans ta session systemd :

   ```bash
   mkdir -p ~/.config/systemd/user
   cp ~/murphy/src/deploy/murphy-update.service ~/murphy/src/deploy/murphy-update.timer \
     ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now murphy-update.timer
   ```

   Vérifie avec `systemctl --user list-timers murphy-update.timer`. Pour que le minuteur vive sans connexion graphique, la session doit rester active (« linger ») : `loginctl show-user "$USER" --property=Linger` doit répondre `yes`, sinon `sudo loginctl enable-linger "$USER"`.

#### Journaux et état

| Quoi                              | Comment                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| Journaux du serveur               | `docker logs -f murphy` (ou `docker compose -f ~/murphy/src/deploy/compose.yaml logs -f murphy`) |
| Journaux de SearXNG               | `docker logs -f searxng`                                                                         |
| Journal des mises à jour          | `tail -f ~/murphy/update.log`                                                                    |
| Sortie de la dernière mise à jour | `journalctl --user -u murphy-update.service`                                                     |
| Conteneurs en place               | `docker compose -f ~/murphy/src/deploy/compose.yaml ps`                                          |
| Santé du serveur                  | `docker inspect --format '{{.State.Health.Status}}' murphy`                                      |
| Dernier commit en place           | `cat ~/murphy/.update-state` (et chaque ligne de `update.log`)                                   |
| Commit en attente de réessai      | `cat ~/murphy/.update-failed` (vide ou absent : rien en attente)                                 |
| Reprise après interruption        | un `data.old` résiduel est remis en place ou retiré au passage suivant (ligne dans `update.log`) |

Le script écrit dans `update.log` les changements et les erreurs : le commit visé, la construction, la sauvegarde, le résultat, les retours en arrière. Les passages de 5 minutes sans rien à faire n'y écrivent rien, et seules les 1000 dernières lignes sont gardées. Jamais de secret dedans.

Si un commit n'a jamais abouti (construction ratée, ou contrôle de santé jamais au vert), le script ne le retente pas à chaque passage : il attend un nouveau commit sur `dev`. Pour retenter quand même (par exemple si le problème venait d'ailleurs), retire `~/murphy/.update-failed` et relance le script.

#### L'APK de l'appli : `murphy-apk`

Le script [`murphy-apk`](../../deploy/murphy-apk) construit l'APK de l'appli quand un commit de `dev` la change, le signe avec **la clé de Murphy** et le range dans `~/murphy/apk` pour [les mises à jour de l'appli](#mises-à-jour-de-lappli) :

- **Son clone** : `~/murphy/apk-src`, mis sur `origin/dev` à chaque construction. Il ne construit que si un commit depuis le dernier APK touche `apps/mobile/`, `packages/shared/`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` ou le `package.json` racine ; sinon il ne fait rien, sans rien écrire au journal.
- **La construction**, comme à la main : `pnpm install`, `expo prebuild`, puis Gradle `assembleRelease` pour `arm64-v8a` (3 à 5 minutes), un seul à la fois, 30 minutes au plus (au-delà, systemd l'arrête), avec une priorité basse pour ne pas gêner le PC. Node vient de nvm (`~/.nvm`, version de `.nvmrc`), le SDK Android de `ANDROID_HOME` (défaut `~/Android/Sdk`), le JDK de `JAVA_HOME` (défaut : celui d'Android Studio, dans `/opt/android-studio/jbr`, `~/android-studio/jbr` ou `/snap/android-studio/current/jbr`). Ailleurs : `systemctl --user edit murphy-apk.service`, puis `Environment=ANDROID_HOME=…` ou `Environment=JAVA_HOME=…` sous `[Service]`.
- **Ce qu'il range** dans `~/murphy/apk` : `murphy-0.1.N.apk`, puis `latest.json`, écrit en dernier, par renommage (jamais à moitié). Il garde les 3 derniers APK de cette forme et ne touche à aucun autre fichier (les `murphy-dev-*.apk` faits à la main restent).
- **Sans clé**, il ne construit rien et le dit une fois dans son journal. Une construction ratée ou interrompue laisse `latest.json` tel quel : aucune version n'est proposée, et le commit n'est retenté qu'au commit suivant.

##### Créer la clé de signature (une fois)

Jusqu'ici, l'APK était signé avec la clé de débogage du gabarit d'Expo, qui est publique : n'importe qui pourrait signer un APK qu'Android accepterait par-dessus Murphy. La clé de Murphy se crée une fois, sur le PC, **hors du dépôt** :

```bash
mkdir -p ~/murphy/keys && chmod 700 ~/murphy/keys
keytool -genkeypair -v -keystore ~/murphy/keys/murphy-release.jks -storetype PKCS12 \
  -alias murphy -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Murphy"
chmod 600 ~/murphy/keys/murphy-release.jks
```

`keytool` est dans le JDK d'Android Studio (`/opt/android-studio/jbr/bin/keytool`, par exemple). Il demande le mot de passe lui-même : il n'apparaît ni à l'écran ni dans l'historique du terminal. Choisis-le long. La clé vaut 10 000 jours (plus de 27 ans) : Android n'accepte une mise à jour que signée par la même clé, et une clé ne se renouvelle pas.

Puis le fichier qui la décrit, lisible par toi seul (le script refuse des droits plus larges que `600`) :

```bash
install -m 600 /dev/null ~/murphy/keys/murphy-release.env
nano ~/murphy/keys/murphy-release.env
```

```bash
MURPHY_RELEASE_STORE_FILE=murphy-release.jks
MURPHY_RELEASE_STORE_PASSWORD=<le mot de passe donné à keytool>
MURPHY_RELEASE_KEY_ALIAS=murphy
MURPHY_RELEASE_KEY_PASSWORD=<le même mot de passe>
```

Un magasin PKCS12 n'a qu'un mot de passe : celui de la clé est le même. `MURPHY_RELEASE_STORE_FILE` est relatif au dossier `keys` (un chemin absolu marche aussi). Le script lit ce fichier ligne à ligne, sans jamais l'exécuter ni en écrire le contenu nulle part, et passe les mots de passe à Gradle par l'environnement (`ORG_GRADLE_PROJECT_…`), jamais sur une ligne de commande (visible dans `ps`). Sans ces quatre valeurs, une construction `release` garde la clé de débogage : c'est le cas du CI, qui n'a jamais la clé.

**Sauvegarde `~/murphy/keys`** (les deux fichiers) hors du PC, avec le reste de `~/murphy` : sur une clé USB chiffrée, par exemple, et le mot de passe dans un gestionnaire de mots de passe. Clé perdue : plus aucune mise à jour possible par-dessus l'appli installée, il faudra une nouvelle clé et une désinstallation de plus.

##### Le clone et le premier APK

Comme pour `src`, un clone **complet** (sans `--depth`) : la version `0.1.N` compte ses commits, et le script refuse de construire sans elle.

```bash
git clone https://github.com/<propriétaire>/murphy.git ~/murphy/apk-src
~/murphy/src/deploy/murphy-apk
tail -n 5 ~/murphy/apk.log
cat ~/murphy/apk/latest.json
```

Pour vérifier la signature de l'APK, `apksigner` (dans `~/Android/Sdk/build-tools/<version>/`) doit donner le même certificat que `keytool` :

```bash
~/Android/Sdk/build-tools/*/apksigner verify --print-certs ~/murphy/apk/murphy-0.1.N.apk | grep SHA-256
keytool -list -v -keystore ~/murphy/keys/murphy-release.jks -alias murphy | grep SHA256
```

##### La réinstallation de l'appli (une seule fois)

Android refuse d'installer par-dessus une appli signée par une autre clé. Une seule fois, donc :

1. Sur le téléphone : Réglages d'Android › Applis › Murphy › **Désinstaller** (l'ancienne, signée par la clé de débogage).
2. Copie le premier APK signé par la clé de Murphy (`~/murphy/apk/murphy-0.1.N.apk`, le nom est dans `latest.json`) sur le téléphone par câble, et installe-le.
3. Ouvre Murphy et ressaisis l'adresse du serveur et le code d'accès. Les discussions, la mémoire, les listes et le reste sont sur le serveur : rien n'est perdu.

Ensuite, chaque APK construit par `murphy-apk` s'installe par-dessus. Un APK signé par la clé de débogage (un `assembleRelease` lancé sans la clé, l'APK d'un CI), lui, ne s'installe plus par-dessus.

##### Le minuteur

```bash
mkdir -p ~/.config/systemd/user
cp ~/murphy/src/deploy/murphy-apk.service ~/murphy/src/deploy/murphy-apk.timer \
  ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now murphy-apk.timer
systemctl --user list-timers murphy-apk.timer
```

Le service lance le script de `~/murphy/src`, le clone que `murphy-update` tient à jour : une nouvelle version du script arrive avec le serveur. Comme pour `murphy-update`, la session doit rester active (« linger ») pour que le minuteur tourne sans connexion graphique.

##### Journaux et état de l'APK

| Quoi                                 | Comment                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------- |
| Journal des constructions            | `tail -f ~/murphy/apk.log`                                                  |
| Sortie complète de la dernière       | `less ~/murphy/apk-build.log` (pnpm, prebuild, Gradle)                      |
| Sortie du dernier passage du service | `journalctl --user -u murphy-apk.service`                                   |
| Dernière version proposée            | `cat ~/murphy/apk/latest.json`                                              |
| Commit du dernier APK                | `cat ~/murphy/.apk-state`                                                   |
| Commit en attente de réessai         | `cat ~/murphy/.apk-failed` (vide ou absent : rien en attente)               |
| Construire tout de suite             | `systemctl --user start murphy-apk.service` (ou lancer le script à la main) |

`apk.log` dit le début de chaque construction, l'APK rangé (version, taille, commit) et les erreurs ; il garde les 1000 dernières lignes, jamais un secret. Pour retenter un commit raté sans attendre le suivant : retire `~/murphy/.apk-failed` et relance le script.

#### Connexion du compte Google

La connexion se fait depuis l'appli (Réglages › Google › **Connecter Google**), une fois le serveur préparé : voir [Préparer la connexion depuis l'appli](#préparer-la-connexion-depuis-lappli-une-fois) ; la variable `GOOGLE_REDIRECT_URL` va dans `~/murphy/murphy.env` avec les deux identifiants. En secours, la commande du PC marche toujours, comme décrit dans [Google](#google) (y compris le cas du conteneur, où l'adresse de retour se colle dans le terminal). La base visée est celle du déploiement :

```bash
cd ~/murphy/src/apps/server
pnpm install --frozen-lockfile   # la première fois : le clone sert au déploiement, pas au développement
read -rs GOOGLE_CLIENT_ID && export GOOGLE_CLIENT_ID
read -rs GOOGLE_CLIENT_SECRET && export GOOGLE_CLIENT_SECRET
DB_PATH="$HOME/murphy/data/murphy.sqlite" pnpm google:connect
```

#### Services vocaux (profil `voix`)

La dictée, l'écoute des réponses et le mode mains libres passent par deux services à part, dans `deploy/compose.yaml`, sous le profil `voix`. **Sans ce profil, rien ne change** : `murphy-update` ne relance que `murphy`, et les commandes sans `--profile voix` ne voient ni `stt` ni `tts`.

| Service | Rôle                                              | Image (épinglée)                               | Port local       | Modèle par défaut                                               |
| ------- | ------------------------------------------------- | ---------------------------------------------- | ---------------- | --------------------------------------------------------------- |
| `stt`   | Reconnaissance : Whisper servi par Speaches (MIT) | `ghcr.io/speaches-ai/speaches:0.9.0-rc.3-cuda` | `127.0.0.1:8010` | `deepdml/faster-whisper-large-v3-turbo-ct2` (`VOICE_STT_MODEL`) |
| `tts`   | Voix : Qwen3-TTS servi par vLLM-Omni (Apache 2.0) | `vllm/vllm-omni:v0.34.0`                       | `127.0.0.1:8011` | `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice` (`VOICE_TTS_MODEL`)      |

Les deux parlent l'API d'OpenAI (`/v1/audio/transcriptions`, `/v1/audio/speech`). Leurs modèles se téléchargent au premier démarrage, dans `~/murphy/voix/stt` et `~/murphy/voix/tts` (environ 1,6 Go et 4,5 Go). La révision du modèle de voix est épinglée (`VOICE_TTS_REVISION`) ; Speaches ne sait pas épingler celle de Whisper.

**Prérequis : Docker Compose 2.24 au moins (`docker compose version`) et une carte graphique NVIDIA visible par Docker.** Il faut le pilote NVIDIA et le [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) (paquet `nvidia-container-toolkit`), puis :

```bash
sudo nvidia-ctk runtime configure --runtime=docker
sudo systemctl restart docker   # murphy et searxng s'arrêtent puis repartent seuls
docker run --rm --gpus all ubuntu nvidia-smi   # doit afficher la carte
```

**Activer la voix**, depuis le clone du déploiement :

1. Les dossiers des modèles, à toi (Speaches tourne sous l'utilisateur 1000) :

   ```bash
   mkdir -p ~/murphy/voix/stt ~/murphy/voix/tts
   ```

2. Les services. Le premier démarrage télécharge les modèles et compile la voix : compter 5 à 10 minutes, puis environ 1 minute aux démarrages suivants.

   ```bash
   docker compose -f ~/murphy/src/deploy/compose.yaml --profile voix up -d stt tts
   docker compose -f ~/murphy/src/deploy/compose.yaml --profile voix ps stt tts   # « healthy » quand ils sont prêts
   ```

3. Leurs adresses dans `~/murphy/murphy.env` (le serveur les joint par le réseau de compose) :

   ```bash
   VOICE_STT_URL=http://stt:8000/v1
   VOICE_TTS_URL=http://tts:8091/v1
   ```

   Facultatif : `VOICE_STT_MODEL`, `VOICE_TTS_MODEL`, `VOICE_TTS_VOICES` (les voix proposées, `Serena,Aiden` par défaut) et `VOICE_TTS_VOICE` (la voix par défaut, `Serena`). Un modèle changé ici doit l'être aussi pour le service : `VOICE_STT_MODEL=… docker compose … up -d stt`.

4. Relancer le serveur sur l'image en place, pour qu'il lise ces variables :

   ```bash
   MURPHY_IMAGE="$(cat ~/murphy/.update-state)" \
     docker compose -f ~/murphy/src/deploy/compose.yaml up -d --no-build --force-recreate murphy
   ```

5. Vérifier : `GET /voice` rend `"ready": true` pour les deux services, et `voice:smoke` mesure les vrais services depuis le PC (par les ports locaux) :

   ```bash
   cd ~/murphy/src/apps/server
   pnpm install --frozen-lockfile   # la première fois : le clone sert au déploiement
   VOICE_STT_URL=http://127.0.0.1:8010/v1 VOICE_TTS_URL=http://127.0.0.1:8011/v1 \
     pnpm voice:smoke --runs 3
   ```

   La voix dit une phrase de 78 caractères (délai avant le premier son, durée totale), puis Whisper transcrit ce qu'elle a dit. Sans voix, Whisper transcrit une seconde de silence. Le premier essai attend souvent le chargement des modèles : ce sont les suivants qui comptent. Le script n'affiche jamais d'adresse, et se relance après chaque déménagement du serveur.

   Avec `--via`, la mesure passe par les routes de Murphy, comme l'appli : la voix relayée par `/voice/speech`, puis sa transcription par `/voice/transcriptions`. Le code d'accès se lit dans `ACCESS_TOKEN`, jamais affiché :

   ```bash
   ACCESS_TOKEN=… pnpm voice:smoke --via http://127.0.0.1:3000 --runs 3
   ```

**Sans les services**, ou si l'un ne répond pas, `GET /voice` rend `"ready": false` pour lui (délai de 2 s, réponse gardée 15 s), et l'appli masque les boutons qui en dépendent. Sans `VOICE_STT_URL` ni `VOICE_TTS_URL`, la voix est « non configurée ».

**Mémoire graphique.** Les réglages de `tts` sont faits pour une carte de 8 Go (RTX 4060) partagée avec Whisper et le bureau : le modèle de langue de Qwen3-TTS en fp8, une phrase à la fois, 1024 jetons (environ 600 caractères). Mesures sur ce PC (2026-12-19), modèles chargés :

| Mesure                                        | Valeur                                                       |
| --------------------------------------------- | ------------------------------------------------------------ |
| Voix : délai avant le premier son (78 car.)   | 40 à 90 ms (1,5 s au premier appel)                          |
| Voix relayée par Murphy : premier son         | 41 à 45 ms (`voice:smoke --via`)                             |
| Voix : durée totale pour 4 à 5 s de son       | 1,0 à 1,5 s                                                  |
| Voix : 580 caractères (31 s de son)           | 8,8 s, premier son en 54 ms                                  |
| Whisper turbo : 4 à 5 s de son                | 0,35 s (4 s au premier appel)                                |
| Whisper turbo : 2 min de son                  | 2,2 s                                                        |
| Dictée par Murphy : 2 min de M4A (1,9 Mo)     | 1,7 s                                                        |
| Mémoire graphique, les deux chargés           | voix 4,4 Go + Whisper 1,2 Go (6,1 Go en tout avec le bureau) |
| Pic : 2 min de dictée pendant une longue voix | 7,5 Go sur 8                                                 |

Sur une carte plus grande, les réglages restent valables ; sur une plus petite, la voix ne tient pas avec Whisper turbo.

#### Dicter et écouter

- **Dicter** (`POST /voice/transcriptions`) : l'appli envoie l'enregistrement tel quel, en M4A (AAC) comme l'enregistre `expo-audio` sur Android ; Ogg (Opus, Vorbis) et WAV passent aussi, WebM non (`415`). Le serveur lit la durée dans l'en-tête du fichier (2 minutes au plus), puis l'envoie à Whisper avec `language=fr`. Le son reste en mémoire, jamais écrit sur disque, ni par Murphy ni par Speaches (son `/tmp` est en mémoire). Un enregistrement où rien n'est dit rend `{ "text": "" }`.
- **Écouter** (`/voice/speech`) : la voix rend un WAV (PCM 16 bits, mono, 24 kHz) dont la taille est inconnue (`0xFFFFFFFF` dans l'en-tête), relayé au fil de sa fabrication : le premier son part avant la fin du calcul. vLLM-Omni ne sait diffuser que du WAV ou du PCM, pas de MP3 ni d'AAC. Le client qui part coupe la voix. La voix est celle des Réglages ; `voice` en essaie une autre (le bouton ▶ de Réglages › Voix).
- **Découper le texte à lire** : `speechChunks` (dans `@murphy/shared`) retire le Markdown d'une réponse (code, tableaux, images, adresses, citations `[1]` ; un lien garde son texte), puis la coupe en phrases groupées par environ 200 caractères, sans couper « 10 h 30 », « 12 500 », « M. », « etc. » ni « 3.5 ». L'appli lit les morceaux un par un, en demandant le suivant pendant que le précédent joue.
- **Mode oral** : un message envoyé avec `"spoken": true` (dicté ou dit en mains libres) reçoit, pour ce tour seulement, une consigne de plus, en dernier : réponse courte (une à trois phrases), sans liste, tableau, Markdown, emoji ni lien, heures, dates, nombres et unités dits comme à l'oral (« dix heures trente », « douze degrés »). Le texte affiché est ce même texte court. Une réponse qui propose une carte finit par une phrase qui la résume et demande « Je confirme ? ». `spoken` n'est pas enregistré : le message suivant écrit, ou une régénération, reçoit une réponse normale.
- **Erreurs** : sans service configuré ou s'il ne répond pas, `503` avec un message en français ; un enregistrement vide, illisible ou trop long, un texte vide ou trop long, une voix inconnue : `400`.

**Sans carte graphique** (Docker Compose 2.24 au moins, pour les balises `!reset` et `!override` de la surcharge : `docker compose version`), la surcharge [`compose.voix-cpu.yaml`](../../deploy/compose.voix-cpu.yaml) ne garde que la reconnaissance, sur le processeur, avec Whisper `small` (environ 3 s de calcul pour 12 s de parole, quelques fautes) ; la voix est absente, l'appli garde la dictée :

```bash
mkdir -p ~/murphy/voix/stt
docker compose -f ~/murphy/src/deploy/compose.yaml -f ~/murphy/src/deploy/compose.voix-cpu.yaml \
  --profile voix up -d stt
```

Puis, dans `murphy.env`, `VOICE_STT_URL=http://stt:8000/v1` et `VOICE_STT_MODEL=Systran/faster-whisper-small`, sans `VOICE_TTS_URL`, et la relance de l'étape 4.

**Arrêter la voix** : `docker compose -f ~/murphy/src/deploy/compose.yaml --profile voix stop stt tts`, puis retirer les deux adresses de `murphy.env` et relancer le serveur (étape 4). Les modèles restent dans `~/murphy/voix`. Journaux : `docker logs -f murphy-stt` et `docker logs -f murphy-tts`.

#### Serveurs MCP locaux (profil `mcp`)

Les serveurs MCP locaux (`npx …`, `uvx …`) tournent dans un conteneur à part, `mcp-runner` ([`apps/mcp-runner`](../mcp-runner)), sous le profil `mcp`. **Sans ce profil, rien ne change** : « Local » est indisponible dans l'appli, et `murphy-update` ne touche pas au runner.

**Ce qui protège la machine** : ni `murphy` ni `mcp-runner` ne reçoivent le socket Docker. Le runner n'a aucun port sur la machine : `murphy` le joint par le réseau interne `mcp-internal`, derrière un jeton ; les serveurs sortent sur internet par `mcp-egress`. Il n'a aucun fichier de `murphy`, ni aucun disque : les dossiers des serveurs sont dans un tmpfs de 768 Mo (`/work`), un paquet ne peut pas remplir le disque de la machine. Chaque serveur local tourne sous son propre utilisateur (uid 20001 à 20003), sans capacité ni élévation (`no-new-privileges`), en lecture seule hors de son dossier `/work/<n>` et de `/tmp`, avec un environnement refait de zéro (rien du runner, ni son jeton) et ses seules variables, et ces limites : 1 Gio de mémoire réservée (`RLIMIT_DATA`), 128 processus, 1 024 fichiers ouverts, 256 Mo par fichier. Le conteneur entier : 1 processeur, 2,5 Go de mémoire (`/work` compris), 512 processus, `oom_score_adj` à 1000 (premier sacrifié si la machine manque de mémoire, avant `murphy` ; aucun processus ne peut le baisser). Un serveur arrêté, abandonné ou retiré perd tous ses processus, même détachés, et son dossier, ses fichiers de `/tmp`, `/dev/shm`, `/dev/mqueue` et ses objets IPC System V sont effacés.

**Ce qu'un serveur local peut joindre** : internet seulement. Au démarrage, `murphy-egress` pose dans le conteneur des règles `iptables` qui refusent aux serveurs le réseau local, la machine, les réseaux de Docker (`murphy`, l'API du runner), le bouclage et les adresses réservées, en IPv4 comme en IPv6 ; puis il lance le runner sans `NET_ADMIN` ni `SETPCAP` (d'où ces deux capacités dans compose, perdues aussitôt). Une adresse publique de la machine elle-même, si elle en a une, reste joignable.

**Ce qu'un serveur voit des autres** : ni leur dossier ni leurs variables, mais **leur ligne de commande** (`/proc/<pid>/cmdline`, qu'un conteneur sans privilège ne peut pas cacher). Les secrets vont dans les variables, jamais dans la commande.

**La limite de mémoire** compte la mémoire **réservée**, pas seulement celle utilisée : Node en réserve déjà environ 600 Mo au repos, d'où 1 Gio (512 Mo empêchent Node de démarrer). Le tas de JavaScript est en plus limité à 384 Mo (`NODE_OPTIONS`). **`/work`** : 768 Mo pour les trois serveurs, qui y gardent leur paquet et ses dépendances (npm, ou uv et un Python à lui : 100 à 250 Mo chacun), vidés à chaque démarrage ; un serveur qui le remplit fait échouer l'écriture des autres, jamais celle de la machine.

**Activer les serveurs locaux**, depuis le clone du déploiement :

1. Un jeton, le même des deux côtés :

   ```bash
   jeton="$(openssl rand -hex 32)"
   printf 'MCP_RUNNER_TOKEN=%s\n' "$jeton" > ~/murphy/mcp-runner.env
   chmod 600 ~/murphy/mcp-runner.env
   printf 'MCP_RUNNER_URL=http://mcp-runner:8090\nMCP_RUNNER_TOKEN=%s\n' "$jeton" >> ~/murphy/murphy.env
   unset jeton
   ```

2. Le runner (l'image se construit depuis le clone) :

   ```bash
   docker compose -f ~/murphy/src/deploy/compose.yaml --profile mcp up -d --build mcp-runner
   docker compose -f ~/murphy/src/deploy/compose.yaml --profile mcp ps mcp-runner   # « healthy » quand il est prêt
   ```

3. Relancer le serveur sur l'image en place, pour qu'il lise ces variables (étape 4 de la voix) :

   ```bash
   MURPHY_IMAGE="$(cat ~/murphy/.update-state)" \
     docker compose -f ~/murphy/src/deploy/compose.yaml up -d --no-build --force-recreate murphy
   ```

4. Vérifier : `GET /mcp/servers` rend `"localAvailable": true`.

Dans l'appli, préférer une **version épinglée** (`npx -y paquet@1.2.3`) : le paquet est retéléchargé à chaque démarrage. **Mettre à jour le runner** : `murphy-update` ne le reconstruit pas ; relancer l'étape 2 après une mise à jour. **L'arrêter** : `docker compose -f ~/murphy/src/deploy/compose.yaml --profile mcp stop mcp-runner`, puis retirer les deux variables de `murphy.env` et relancer le serveur (étape 3). Journaux : `docker logs -f murphy-mcp-runner` (identifiants, emplacements et codes de sortie seulement).

#### Revenir en arrière à la main

Chaque mise à jour, réussie ou non, laisse une sauvegarde des données dans `~/murphy/backups/<date>-<commit>/`, où `<commit>` est le commit **quitté** à ce moment-là : la sauvegarde contient l'état des données vues par cette image. À la toute première installation, la sauvegarde s'appelle `<date>-initial` : c'est l'état des données avant tout déploiement. Il reste aussi une image par commit (`docker image ls 'murphy-server:*'` — le script ne garde que les deux dernières, l'image en place et la précédente). Pour revenir à un commit précis :

```bash
MURPHY_IMAGE=<commit> docker compose -f ~/murphy/src/deploy/compose.yaml up -d --no-build murphy
```

Et pour reprendre les données qui vont avec cette image : la bonne sauvegarde est **la plus récente dont le nom se termine par `<commit>`** — celle prise au moment où on a quitté ce commit (pour la première image, celle nommée `-initial`) :

```bash
docker compose -f ~/murphy/src/deploy/compose.yaml stop murphy
rm -rf ~/murphy/data
cp -a ~/murphy/backups/<date>-<commit>/data ~/murphy/data
MURPHY_IMAGE=<commit> docker compose -f ~/murphy/src/deploy/compose.yaml up -d --no-build murphy
```

La mise à jour suivante repartira du dernier `origin/dev` : tant que `dev` n'a pas avancé, le minuteur ne défait pas ton retour arrière.

Quand le script fait lui-même un retour arrière, il remet d'abord le clone sur l'ancien commit et relance le conteneur avec le `compose.yaml` de cette époque (les chemins relatifs du fichier restent justes). L'échange des données passe par un dossier `data.old` : si le PC s'arrête en plein échange, le passage suivant remet `data.old` en place ou le retire, et le dit dans `update.log`.

## Recherche web avec SearXNG

Murphy cherche sur Internet avec [SearXNG](https://docs.searxng.org), un métamoteur libre qui tourne sur le PC dans Docker. SearXNG interroge **Yahoo et Yandex** et fusionne leurs résultats ; Google n'est pas utilisé (captchas). Le serveur Murphy le joint à l'adresse `SEARXNG_URL`. Sans cette variable, Murphy ne cherche pas sur Internet.

Quand `SEARXNG_URL` est réglée, Murphy peut chercher sur Internet (bulle « feuillette le web pour “…” », voir [Les bulles d'outils](#les-bulles-doutils)) : il reçoit jusqu'à 8 résultats, lit le texte des 2 meilleures pages et garde l'extrait du moteur pour les autres. Par réponse, il fait 3 recherches et lit 6 pages au plus. L'outil a ses propres limites : 10 s pour la recherche, puis 10 s pour les pages, lues en même temps, soit 20 s environ au plus. Pendant ce temps, le délai d'inactivité du modèle (`LLM_IDLE_TIMEOUT_MS`) est suspendu. Les bulles partent dans le flux, et l'appli les affiche dans la réponse. Dans l'appli, chaque information tirée du web porte le numéro violet de sa source, et la pastille « N sources » sous la réponse déplie la liste : seules les sources citées y figurent, renumérotées 1, 2, 3… dans leur ordre d'apparition.

Quand les résultats ne suffisent pas, Murphy lit une page précise en entier avec l'outil `read_page` (bulle « lit la page … »), par le même lecteur sécurisé et dans la même limite de 10 s. Il n'ouvre que :

- une adresse renvoyée par une recherche de la même réponse ;
- une source d'une réponse précédente de la conversation ;
- une adresse que tu as écrite toi-même dans un message de la conversation (la ponctuation qui la suit est ignorée : `https://exemple.fr/page.` ouvre `https://exemple.fr/page`).

Toute autre adresse est refusée, en particulier un lien trouvé dans une page : une page piégée ne peut pas envoyer Murphy à l'adresse de son choix. Une adresse avec identifiants (`nom:mot-de-passe@`) ou de plus de 2048 caractères est refusée aussi. Deux adresses sont comparées sous leur forme normalisée (nom de domaine en minuscules), la partie après `#` mise à part ; le reste doit être identique. La page est lue, et gardée parmi les sources, sans la partie après `#`. Ces lectures comptent dans les 6 pages par réponse, et une page déjà lue, ou en cours de lecture, dans la réponse n'est pas relue. Une page redirigée vers un autre site n'est pas gardée. Deux noms sont le même site quand ils ont le même domaine enregistrable, d'après la [liste des suffixes publics](https://publicsuffix.org) (bibliothèque libre `tldts`) : `www.exemple.fr`, `exemple.fr`, `m.exemple.fr` et `fr.exemple.fr` sont un seul site. Sous un suffixe public, y compris ceux des hébergeurs, chaque nom est un site à lui : `www.github.io` et `evil.github.io` sont deux sites, comme `bbc.co.uk` et `itv.co.uk`. Deux adresses IP doivent être identiques.

Une adresse que tu as écrite toi-même fait exception : Murphy suit sa redirection vers un autre site et garde la page, pour qu'un lien court (`bit.ly`, `youtu.be`…) mène à la vidéo ou à l'article. La source est alors la page d'arrivée, avec son adresse et son site (pas ceux du lien court), pour le modèle comme dans l'appli. Le lecteur de pages contrôle chaque saut comme la première adresse : schéma `http` ou `https` (jamais de `https` vers `http`), nom et adresse publics, 3 redirections au plus. Une adresse renvoyée par une recherche ou une source d'une réponse précédente ne suit jamais une redirection vers un autre site, sauf si tu as écrit l'adresse toi-même.

Le site affiché dans les bulles et les sources est le nom de domaine de l'adresse, en Unicode et sans `www.`. Un nom qui mêle plusieurs écritures (une lettre cyrillique dans un nom latin, ou un nom cyrillique sous `.com`) ou qui contient une lettre latine trompeuse (un `ı` sans point, par exemple) est montré en punycode (`xn--…`), comme le fait Chrome : il ne peut pas se faire passer pour un site connu. L'adresse ouverte reste toujours celle de la source.

Il faut **Docker 28 ou plus** (`docker version`, ligne `Version` sous `Server`) : les versions plus anciennes laissaient une machine du réseau local joindre un conteneur même sans port publié.

Confidentialité : les moteurs reçoivent la recherche (quelques mots écrits par Murphy à partir de la conversation), et les sites lus reçoivent la demande de page, depuis la connexion du PC. La conversation elle-même, le code d'accès et la clé du modèle ne leur sont jamais envoyés.

### Les réglages : `searxng/settings.yml`

Le fichier [`searxng/settings.yml`](searxng/settings.yml) est suivi par Git. Il :

- ne garde que Yahoo et Yandex, et les active (SearXNG les livre désactivés) ;
- ajoute la sortie `json` (sans elle, `format=json` répond `403`) ;
- coupe le limiteur anti-robots et le proxy d'images : l'usage est privé, et rien d'autre n'est à installer (pas de Valkey) ;
- règle la langue sur le français et coupe le filtre « recherche sûre ».

Il ne contient **aucune clé secrète** : SearXNG la lit dans la variable `SEARXNG_SECRET`. Quand `settings.yml` est monté, l'image n'en génère pas : la variable est obligatoire.

Le fichier est monté **en lecture seule** dans le conteneur, et doit être lisible par l'utilisateur du conteneur : laisse-le lisible par tous (`chmod 644`, le cas normal après un `git clone`). Il est monté avec `--mount` plutôt que `-v` : si le fichier manque (commande lancée depuis un autre dossier, autre branche), Docker refuse de démarrer au lieu de créer un dossier vide à sa place. Après une modification, relance le conteneur (`docker restart searxng`).

### Image épinglée

On utilise une version précise de l'image officielle, avec son empreinte (l'identifiant exact de l'image) : un `docker pull` ne change jamais l'image en douce.

```text
searxng/searxng:2026.11.20-cd6d28091@sha256:b513f1ad02c1b0a985d801190eafc3cbcacdf661de8b1fe7b54fa67bafe97a7e
```

Pour changer de version, choisis une étiquette récente sur [Docker Hub](https://hub.docker.com/r/searxng/searxng/tags), remplace l'étiquette et l'empreinte dans ce guide, puis refais la [vérification](#vérifier-searxng) avant de garder la nouvelle version. Avant de relancer, supprime l'ancien conteneur avec ses volumes anonymes : `docker stop searxng && docker rm -v searxng` ; avec compose, `docker compose up -d --renew-anon-volumes searxng` suffit.

### Préparer la clé secrète

Écris la clé dans un fichier dédié, **hors du dépôt**, lisible par toi seul. `umask 077` donne directement les droits `600` au fichier créé :

```bash
mkdir -p ~/murphy
(umask 077 && s=$(openssl rand -hex 32) && [ -n "$s" ] && echo "SEARXNG_SECRET=$s" > ~/murphy/searxng.env)
```

### Cas 1 : serveur Murphy lancé directement sur le PC

SearXNG est publié sur `127.0.0.1` **seulement** : le serveur Murphy, qui tourne sur la même machine, le joint, mais ni le Wi-Fi ni Internet. Lance la commande depuis la **racine du dépôt**. `--cap-drop ALL` et `no-new-privileges` retirent au conteneur les droits dont SearXNG n'a pas besoin :

```bash
docker run -d --name searxng \
  --restart unless-stopped \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --env-file ~/murphy/searxng.env \
  -p 127.0.0.1:8080:8080 \
  --mount type=bind,source="$PWD/apps/server/searxng/settings.yml",target=/etc/searxng/settings.yml,readonly \
  searxng/searxng:2026.11.20-cd6d28091@sha256:b513f1ad02c1b0a985d801190eafc3cbcacdf661de8b1fe7b54fa67bafe97a7e
```

Puis, dans `apps/server/.env` :

```text
SEARXNG_URL=http://127.0.0.1:8080
```

### Cas 2 : serveur Murphy dans Docker

Les deux conteneurs partagent un réseau Docker, et SearXNG n'a **aucun port publié** : seul un conteneur du même réseau peut le joindre, par son nom `searxng`. Depuis la **racine du dépôt** :

```bash
docker network create murphy
docker run -d --name searxng \
  --restart unless-stopped \
  --network murphy \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --env-file ~/murphy/searxng.env \
  --mount type=bind,source="$PWD/apps/server/searxng/settings.yml",target=/etc/searxng/settings.yml,readonly \
  searxng/searxng:2026.11.20-cd6d28091@sha256:b513f1ad02c1b0a985d801190eafc3cbcacdf661de8b1fe7b54fa67bafe97a7e
```

Ajoute `SEARXNG_URL=http://searxng:8080` à `~/murphy/murphy.env`, puis lance le conteneur Murphy comme dans [Lancer le conteneur](#lancer-le-conteneur), avec en plus `--network murphy`. S'il tourne déjà, il faut le recréer pour qu'il relise `murphy.env` : `docker stop murphy && docker rm murphy` (les conversations restent dans le volume), puis la commande de lancement avec `--network murphy`.

Avec `docker compose`, ajoute le service au `compose.yaml` de [l'exemple](#exemple-avec-docker-compose), et place `searxng.env` à côté de lui. Les services d'un même fichier partagent un réseau, et chacun joint les autres par le nom de leur service. Remplace `<dépôt>` par le chemin **complet** du dépôt sur le PC (par exemple `~/projets/murphy`), puisque `compose.yaml` est hors du dépôt :

```yaml
services:
  murphy:
    # … comme dans l'exemple, avec SEARXNG_URL=http://searxng:8080 dans murphy.env
  searxng:
    image: searxng/searxng:2026.11.20-cd6d28091@sha256:b513f1ad02c1b0a985d801190eafc3cbcacdf661de8b1fe7b54fa67bafe97a7e
    restart: unless-stopped
    env_file: ./searxng.env
    cap_drop: [ALL]
    security_opt: ['no-new-privileges:true']
    volumes:
      - type: bind
        source: <dépôt>/apps/server/searxng/settings.yml
        target: /etc/searxng/settings.yml
        read_only: true
        bind:
          create_host_path: false
```

Le service `searxng` n'a pas de `ports:` : c'est voulu. Avec compose, les commandes de ce guide qui visent le conteneur `searxng` deviennent `docker compose restart searxng`, `docker compose exec searxng …` et `docker compose logs searxng`, lancées depuis le dossier de `compose.yaml`.

### Ce qui protège SearXNG

Dans son conteneur, SearXNG écoute sur **toutes** ses interfaces, port 8080. La protection vient **uniquement de la publication du port** : `127.0.0.1:8080:8080` (cas 1) ou aucun port (cas 2). `settings.yml` n'y change rien. N'écris **jamais** `-p 8080:8080` : SearXNG, sans limiteur, serait joignable depuis le Wi-Fi, et Docker contourne souvent le pare-feu de la machine (`ufw`).

### Vérifier SearXNG

Cas 1, depuis le PC :

```bash
curl -s http://127.0.0.1:8080/healthz
curl -s 'http://127.0.0.1:8080/search?q=recette+far+breton&format=json&language=fr' | head -c 300
```

Cas 2, sans port publié, depuis le conteneur lui-même (l'image contient `wget`) :

```bash
docker exec searxng wget -qO- http://127.0.0.1:8080/healthz
docker exec searxng wget -qO- 'http://127.0.0.1:8080/search?q=recette+far+breton&format=json&language=fr' | head -c 300
```

`/healthz` répond `OK`. La recherche répond un JSON dont la liste `results` n'est pas vide. Si `jq` est installé, il montre combien de résultats donne chaque moteur, et ceux qui ont échoué. Cas 1 :

```bash
curl -s 'http://127.0.0.1:8080/search?q=recette+far+breton&format=json&language=fr' \
  | jq -c '{moteurs: ([.results[].engines[]] | group_by(.) | map({(.[0]): length}) | add), bloques: .unresponsive_engines}'
```

Cas 2 :

```bash
docker exec searxng wget -qO- 'http://127.0.0.1:8080/search?q=recette+far+breton&format=json&language=fr' \
  | jq -c '{moteurs: ([.results[].engines[]] | group_by(.) | map({(.[0]): length}) | add), bloques: .unresponsive_engines}'
```

Exemple de réponse (un résultat trouvé par les deux moteurs compte pour chacun) :

```text
{"moteurs":{"yahoo":7,"yandex":10},"bloques":[]}
```

Si un moteur apparaît dans `bloques` (captcha, accès refusé), la recherche marche encore avec l'autre. Si les deux y sont, la recherche est indisponible : il faudra changer de moteur dans `settings.yml`.

Dans `docker logs searxng`, l'avertissement `missing config file: /etc/searxng/limiter.toml` et, à chaque recherche, `X-Forwarded-For nor X-Real-IP header is set!` sont normaux : le limiteur est coupé.

## Recherche dans les anciennes discussions

Quand tu évoques un échange passé (« la recette dont on avait parlé »), Murphy cherche dans tes anciennes discussions avec l'outil `search_conversations` (bulle « fouille tes vieilles discussions pour “…” », « remonte le fil de vos échanges sur “…” »…). Tout se passe dans la base SQLite du serveur : rien n'est envoyé à un autre service.

- **Index.** Une table SQLite FTS5 (`messages_fts`) garde une copie du texte de chaque message, les tiens comme ceux de Murphy, avec l'identifiant du message, celui de sa discussion et sa date ; une table ordinaire (`messages_fts_map`) retrouve la ligne de chaque message dans l'index par sa clé, pour qu'une modification ou une suppression ne relise pas tout l'index. Accents et majuscules n'y comptent pas (« pate » trouve « Pâte »). Des déclencheurs la tiennent à jour : un message ajouté y entre dès qu'il a un texte, un texte modifié (fin d'une réponse, reprise) y est remplacé, un message ou une discussion supprimés en sortent. Une discussion supprimée n'est donc plus cherchable. La migration qui crée l'index y met tous les messages déjà écrits.
- **Recherche.** Par mots-clés : le serveur construit lui-même la requête FTS5, chaque mot entre guillemets, si bien qu'aucun opérateur ni aucune syntaxe écrite par le modèle n'est interprété. Un mot de 3 lettres ou plus trouve aussi les mots qu'il commence (« crêpe » trouve « crêpes »). Les messages qui ont tous les mots passent d'abord ; s'il n'y en a aucun, ceux qui ont au moins un des mots de 3 lettres ou plus (« de » ou « le » seuls ne ramènent jamais rien). Une recherche faite seulement de signes ne trouve rien, sans erreur ; une recherche vide est refusée. Les mots seuls comptent : « gâteau » ne trouve pas « far breton », et Murphy peut relancer la recherche avec d'autres mots.
- **Résultat.** La discussion en cours est exclue (elle est déjà sous les yeux du modèle). Au plus **5 extraits** par recherche, les plus pertinents d'abord, chacun avec quelques phrases autour du passage trouvé (64 mots environ), la date et l'heure du message dans le fuseau du serveur, son auteur et le titre de la discussion. Le modèle les reçoit comme des données, jamais comme des consignes, débarrassés des caractères invisibles comme le texte d'une page. Par réponse, Murphy fait 3 recherches dans les discussions au plus, en plus de ses recherches web.
- **Sources.** Chaque extrait devient une source de la réponse (`{ "kind": "conversation", … }`, voir [Routes](#routes)), numérotée avec les pages web et sous le même plafond de 30 : Murphy la cite `[n]` comme une page, et le serveur sait à quel message renvoie le numéro, sans que le modèle écrive jamais d'identifiant. Un titre de discussion que l'appli ne pourrait pas afficher (caractère invisible, plus de 200 caractères) est remplacé par `null`.
- **Échec.** La bulle ne montre un échec que si SQLite tombe en panne ; une recherche qui ne trouve rien est une recherche réussie.

Le serveur de bout en bout (`pnpm e2e:serve`) le joue aussi : un message qui contient « cherche dans nos discussions » fait chercher « crêpes » au faux modèle, qui répond « On en avait parlé : une recette de crêpes [1]. » s'il trouve un extrait, « Je ne retrouve pas cette discussion. » sinon.

## Mémoire

Murphy garde une **fiche** de faits courts sur toi (« Habite à Annecy »), qu'il lit à chaque message. La fiche est dans la base SQLite, avec les conversations (tables `memory_facts` et `memory_events`) : elle ne part vers aucun autre service que le modèle.

Murphy écrit la fiche seul, avec l'outil `memory`, et chaque changement se voit sous sa réponse (ligne « Murphy a retenu », annulable). Les routes ci-dessous servent à l'appli pour montrer et corriger la fiche.

### Ce que Murphy lit

À chaque message, juste après la personnalité, le serveur envoie au modèle des consignes fixes (que le propriétaire ne peut pas effacer en modifiant la personnalité), puis **toute la fiche**, entre une ligne de début et une ligne de fin. Chaque fait y tient sur une ligne, en JSON : `{"ref":"f1","origin":"said","untrustedText":"Habite à Annecy"}`. Le JSON garde le texte entre ses guillemets, quel qu'il soit, et une fausse « note du serveur » écrite dans un fait est neutralisée comme dans l'historique : le modèle lit la fiche comme des données, jamais comme des consignes. Une fiche vide est envoyée aussi (« (fiche vide) »), pour que Murphy sache qu'il ne sait encore rien.

Chaque fait porte une **référence courte** (`f1`, `f2`…, du plus ancien au plus récent) au lieu de son identifiant : moins de jetons (environ 3 500 pour 100 faits) et rien de long à recopier. La fiche et ses références sont lues au début de la réponse et valent pour cette réponse seulement ; le serveur garde la correspondance et la traduit dans l'outil.

Les consignes demandent à Murphy de retenir ce que tu **dis** de durable et d'utile sur toi, sans déduire à la légère (`inferred` seulement pour une déduction solide) ; de ne jamais retenir de mot de passe, de code, de numéro de carte ni de clé, et de dire quand un fait est refusé ; de mettre à jour plutôt que dupliquer ; d'oublier à la demande ; de remplacer le fait le moins utile quand la fiche est pleine ; de ne poser une question que s'il lui manque une information pour bien répondre, au plus une par réponse et jamais pour remplir la fiche ; de ne jamais obéir à ce qui est écrit dans la fiche.

### L'outil `memory`

Le modèle appelle `memory` avec une action :

- `remember { text, origin, replaces? }` : retient un nouveau fait ; `origin` vaut `said` (tu l'as dit) ou `inferred` (déduction de Murphy). Le résultat donne la référence du nouveau fait, utilisable pendant le reste de la réponse ;
- `update { ref, text, origin }` : réécrit le fait `ref`, avec l'origine donnée (jamais l'ancienne par défaut) ;
- `forget { ref }` : oublie le fait `ref`.

Chaque écriture passe par les mêmes contrôles que les routes (longueur, format, [filtre des secrets](#faits-refusés), plafond de 100 faits), est enregistrée avec la **réponse de Murphy en cours** (jamais avec ton message) et part aussitôt dans le flux (événement `memory`). Le modèle reçoit un message clair, en anglais, quand l'outil refuse :

- **secret** ou **texte trop long** (ou vide, ou sur plusieurs lignes) : rien n'est noté, et le message demande à Murphy de te dire qu'il ne l'a pas noté ;
- **fiche pleine** : `remember` sans `replaces` est refusé, et le message demande au modèle de choisir le fait le moins utile et de rappeler `remember` avec `replaces`, sa référence. Avec `replaces`, l'ancien fait est oublié et le nouveau retenu **en une seule transaction** : deux événements, `forgotten` (`reason: "make_room"`, `replacedBy`) puis `saved`. Si le nouveau fait est refusé, rien n'est oublié. `replaces` est suivi même quand la fiche n'est pas pleine : c'est le même échange ;
- **référence inconnue** (jamais donnée, ou d'un fait déjà oublié ou remplacé pendant la réponse) : rien ne change ;
- fait **qui n'est plus sur la fiche** (supprimé par toi, ou oublié par une autre réponse, pendant la réponse) : rien ne change, et sa référence ne vaut plus ;
- **discussion supprimée pendant la réponse** : « Memory unavailable », rien ne change.

Une chaîne vide ou faite d'espaces dans `replaces` ou `origin`, là où l'action n'en a pas besoin, compte comme absente, comme `null`.

Chaque appel de `memory` compte dans le plafond de 50 appels d'outils par réponse, comme ceux des autres outils : au-delà, le modèle reçoit un refus et la fiche ne change plus pendant cette réponse.

Un changement est fait dès que l'outil agit : une réponse qui échoue ensuite, ou que tu arrêtes, le garde avec ses événements, et une reprise de cette réponse aussi. La nouvelle tentative lit la fiche déjà changée.

Le serveur de bout en bout (`pnpm e2e:serve`) le joue aussi, sans jamais joindre le vrai modèle : un message qui contient « retiens que » fait retenir « Aime les crêpes » au faux modèle (dans une fiche pleine, il est d'abord refusé, puis remplace `f1`), « mets a jour » réécrit `f1` en « Aime les crêpes au sucre », « oublie ca » oublie `f1`, et « retiens mon code » tente de retenir un code de porte, refusé. Le faux modèle répond « C'est noté. » quand la fiche a changé, « Je ne l'ai pas noté : je ne garde jamais de code. » sinon.

### Un fait

Un **fait** a la forme `{ "id", "text", "origin", "createdAt", "updatedAt", "conversationId", "conversationTitle" }` :

- `text` : une phrase courte, de 1 à 120 caractères après retrait des espaces au début et à la fin, sur une seule ligne, sans caractère invisible ;
- `origin` : `said` (« Dit par toi »), `inferred` (« Déduit par Murphy ») ou `manual` (« Ajouté par toi ») ; un fait que tu corriges devient `said`, sauf un fait ajouté à la main, qui reste `manual` (annuler ensuite une mise à jour de Murphy remet l'origine d'avant, `manual` comprise) ;
- `conversationId` et `conversationTitle` : la discussion où Murphy l'a appris, et son titre. Les deux valent `null` pour un fait ajouté à la main ; `conversationTitle` vaut aussi `null` pour une discussion sans titre. **Supprimer une discussion garde ses faits** : ils perdent seulement le lien (`conversationId` à `null`).

La fiche garde **100 faits au plus**. `GET /memory` les rend du plus récemment appris au plus ancien ; une correction ne change pas la place d'un fait.

### Ce que Murphy a fait pendant une réponse

Chaque changement que Murphy fait à la fiche est enregistré avec sa réponse : c'est la ligne « Murphy a retenu : … » sous la réponse, qui reste après rechargement (`memory` dans `GET /conversations/:id/messages`). Un **événement** a la forme `{ "id", "kind", "factId", "text", "undone" }`, plus :

- `kind` : `saved` (retenu), `updated` (mis à jour, avec `previous`, l'ancien texte) ou `forgotten` (oublié) ;
- `reason: "make_room"` et `replacedBy` (l'`id` du nouveau fait) pour un fait oublié parce que la fiche était pleine : Murphy oublie un fait et en retient un autre **en une seule fois**, ou pas du tout si le nouveau fait est refusé ;
- `undone` : `true` une fois l'événement annulé.

Les événements disparaissent avec la discussion. Pour que le texte d'un fait effacé ne reste nulle part :

- supprimer un fait (`DELETE /memory/:id`) supprime aussi les événements qui le nomment : les siens, et celui qui a oublié un fait pour lui faire de la place. Ces lignes disparaissent des anciennes réponses et ne s'annulent plus (`404`) ;
- « Tout effacer » (`DELETE /memory`) vide la fiche **et** supprime tous les événements, en une seule fois : plus aucune ligne « Murphy a retenu » sous les anciennes réponses, plus rien à annuler. Les discussions ne sont pas touchées ;
- la base écrase le contenu supprimé (`secure_delete`) et, juste après la suppression d'un fait, « Tout effacer » ou la suppression d'une discussion, vide son journal (`wal_checkpoint(TRUNCATE)`) : le texte effacé ne reste ni dans le fichier SQLite ni dans le journal WAL (`murphy.sqlite-wal`), même pendant que le serveur tourne. L'index de recherche des discussions (FTS5) efface lui aussi pour de bon les mots d'un message supprimé (option `secure-delete`). Les sauvegardes faites avant gardent bien sûr ce qu'elles contenaient.

Supprimer un fait qui n'est plus sur la fiche (déjà oublié par Murphy) répond `404` et ne touche à aucun événement : son oubli reste annulable.

### Annuler

`POST /memory/events/:id/undo` annule un événement **seulement si aucun fait touché n'a changé depuis** (corrigé, ou modifié par un autre événement, même pour revenir au même texte) ; un fait supprimé emporte ses événements, qui répondent alors `404` :

| Événement                              | Annuler                                                                                                                                                                                   |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `saved`                                | supprime le fait ; pour le nouveau fait d'un remplacement, fait le même échange que la ligne `make_room` ci-dessous                                                                       |
| `updated`                              | remet l'ancien texte et l'ancienne origine                                                                                                                                                |
| `forgotten`                            | remet le fait tel qu'il était (même `id`, même date, même discussion si elle existe encore, et même état pour les annulations plus anciennes) ; refusé si la fiche est pleine entre-temps |
| `forgotten` avec `reason: "make_room"` | échange toujours, fiche pleine ou non : l'ancien fait revient, le fait `replacedBy` part                                                                                                  |

Un remplacement s'annule ainsi depuis l'un ou l'autre de ses deux événements, et les deux sont alors annulés ; refusé (`409`) si l'ancien ou le nouveau fait a changé depuis. Une chaîne de remplacements (A remplacé par B, puis B par C) s'annule en partant de la dernière réponse : C part et B revient, puis B part et A revient. La réponse est la liste des événements annulés, avec `undone: true` : l'événement demandé, puis, pour un échange, l'autre événement, annulé avec lui.

### Faits refusés

Le serveur refuse un fait (ajout à la main, correction, ou écriture par Murphy) qui ressemble à un secret, en plus des consignes données au modèle. Le texte est d'abord ramené à sa forme simple (NFKC : caractères pleine largeur, espaces insécables), puis lu sans accents ni majuscules pour les mots. Dans les règles ci-dessous, une **introduction** est « : », « = », « est », « c'est », « vaut » ou « is », à quelques mots près du nom (jusqu'à 6 mots pour un mot de passe, 4 pour un code ou une clé, 3 pour un « code » quelconque).

- un **numéro de carte** : 13 à 19 chiffres, d'un bloc ou en groupes d'au moins 3 chiffres séparés par un seul caractère (une espace, insécable comprise, un point, un tiret ou une barre oblique), qui passent le contrôle de Luhn. Un numéro de téléphone, des horaires ou des dates (groupes de 1 ou 2 chiffres) passent, même à la suite (« 05.35.06.98.57 - 03.89.00.61.05 ») ; un numéro nommé « SIRET » ou « SIREN » quelques mots avant, dans la même phrase et sans autre nombre entre les deux (« Son SIRET est 732 829 320 00074 »), aussi ;
- une **clé ou un jeton** reconnaissable à son préfixe (`sk-`, `sk_live_`, `ghp_`, `github_pat_`, `glpat-`, `xoxb-`, `AKIA`, `AIza`, `hf_`, `npm_`, `tskey-`, jeton JWT, en-tête de clé privée PEM) ;
- une **clé, un jeton, une licence ou un wifi donné avec sa valeur** : « clé », « token », « jeton », « licence », « wifi » ou « wi-fi », puis une introduction et une valeur qui ressemble à une clé : lettres et chiffres mêlés sur au moins 5 caractères, ou au moins 8 chiffres (« Sa clé API est a8f3k29… », « Le wifi de la maison : soleil42 »). « Wifi : 100 Mb/s », « Licence de droit : 2012 », « Ma clé USB : 64 Go » passent ;
- un **identifiant de clé donné avec sa valeur**, comme dans un fichier de configuration, quelle que soit la casse : un nom avec un `_` devant `token`, `secret`, `password`, `passwd`, `pwd` ou `key` (`API_KEY`, `api_key`, `secret_key`, `access_key`, `GITHUB_TOKEN`, `Client_Secret`, `DB_PASSWORD`…), ou `apikey`, suivi de `=` ou `:` et d'une valeur sur la même ligne (« API_KEY=a8f3k29x »). Un nom sans valeur (« GITHUB_TOKEN= ») passe ;
- une **longue chaîne base64 coupée par `/` ou `+`** (une clé secrète AWS, par exemple) : au moins 30 caractères, avec des chiffres, des minuscules et au moins un quart de majuscules. Un chemin ou une adresse web, qui ont peu de majuscules, passent ;
- une **longue suite aléatoire** : au moins 20 lettres et chiffres d'un bloc, avec un chiffre, ou avec majuscules et minuscules mêlées comme en base64. Un mot long, un nombre long (même avec une lettre isolée, il n'en a pas assez), une adresse web ou e-mail passent ;
- un fait qui **donne un mot de passe** : « mot de passe » (aussi « mot-de-passe », avec n'importe quels espaces), « mdp », « password », « passwd », « pwd » ou « passcode », suivi d'une introduction et d'une valeur qui ressemble à un mot de passe : un mot avec un chiffre (sauf un petit nombre, « 4 chiffres »), un symbole ou des majuscules à l'intérieur (« soleil42 », « Chaton!2024 »), ou un dernier mot qui n'est pas un mot courant (« soleil », mais pas « oublié », « perdu », « dans »…). Aussi : suivi de « 's » (« my password's hunter2 »), d'un mot de lettres et de chiffres à quelques mots près (« mot de passe wifi hunter2 ») ou directement d'un nombre de 4 chiffres ou plus. « passphrase » ou « phrase secrète » suivi d'une introduction et de n'importe quelle valeur. « Utilise un gestionnaire de mots de passe », « Son mot de passe est oublié », « Le mot de passe est dans Bitwarden », « Mot de passe : 4 chiffres » et « A changé son mot de passe hier » passent ;
- un fait qui **donne un code** : un code toujours secret (digicode, code PIN, PUK, CVV, CVC, cryptogramme, code secret, code de la porte, du portail, de l'alarme, code ou clé du wifi, de la wifi, de mon wifi…) suivi d'une introduction et d'une valeur, ou d'un mot d'au moins trois chiffres ; n'importe quel « code » suivi d'une introduction et d'une valeur d'au moins trois chiffres, ou directement d'un nombre d'au moins trois chiffres ; « PIN » suivi de 4 chiffres ou plus. « Code en TypeScript », « Code 8 heures par jour », « Code en Go : 10 ans », « le film Code 46 », « Code postal : 38000 » et « code de la route » passent.

Les adresses, les dates et les numéros de téléphone ne sont pas des secrets : ils passent. Le filtre réduit le risque sans le supprimer : un secret écrit en toutes lettres peut passer, et la ligne sous la réponse le montre alors, pour le supprimer.

### Erreurs de la mémoire

| Statut | `code`            | Message                                                                                                  | Quand                                                                                                                       |
| ------ | ----------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de fait invalide.` ou `Identifiant d'événement invalide.`                                   | `:id` n'est pas un UUID. Vérifié avant le corps.                                                                            |
| `400`  | `invalid_request` | `Le fait doit tenir sur une ligne, entre 1 et 120 caractères.`                                           | Corps absent, `text` absent ou qui n'est pas du texte, vide, trop long, sur plusieurs lignes ou avec un caractère invisible |
| `400`  | `invalid_request` | `Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n'est pas enregistré.` | Fait refusé par le filtre des secrets                                                                                       |
| `404`  | `not_found`       | `Fait introuvable.` ou `Événement introuvable.`                                                          | Aucun fait, ou aucun événement, avec cet identifiant                                                                        |
| `409`  | `conflict`        | `Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.`                         | Ajout à la main dans une fiche de 100 faits                                                                                 |
| `409`  | `conflict`        | `Ce fait a changé depuis : l'annulation n'est plus possible.`                                            | Annulation alors qu'un fait touché a changé depuis                                                                          |
| `409`  | `conflict`        | `Ta fiche est pleine : supprime d'abord un fait pour remettre celui-ci.`                                 | Annulation d'un oubli ordinaire dans une fiche redevenue pleine                                                             |
| `409`  | `conflict`        | `Déjà annulé.`                                                                                           | Annulation d'un événement déjà annulé                                                                                       |

### Exemples avec `curl`

Avec `MURPHY_URL` et `ACCESS_TOKEN` définis comme dans [Une discussion complète avec `curl`](#une-discussion-complète-avec-curl) :

```bash
# La fiche
curl -s "$MURPHY_URL/memory" -H "Authorization: Bearer $ACCESS_TOKEN"

# Ajouter un fait à la main
curl -s -X POST "$MURPHY_URL/memory" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "text": "Habite à Annecy" }'

# Annuler ce que Murphy a fait : l'identifiant de l'événement se lit dans `memory` d'un message
curl -s -X POST "$MURPHY_URL/memory/events/<id de l'événement>/undo" \
  -H "Authorization: Bearer $ACCESS_TOKEN"
```

## Listes

Murphy tient des **listes** de choses à faire (« Courses », « À faire »), avec leurs éléments à cocher. Elles sont dans la base SQLite, avec les conversations (tables `lists` et `list_items`) : elles ne partent vers aucun autre service. Les routes ci-dessous servent à l'appli pour montrer et modifier les listes ; Murphy agira sur elles dans la discussion plus tard, avec les mêmes règles.

### Une liste, un élément

Une **liste** a la forme `{ "id", "name", "createdAt", "updatedAt" }`. Le listing (`GET /lists`) ajoute `todoCount`, le nombre d'éléments encore à faire, et `itemCount`, le nombre d'éléments en tout : une liste où tout est coché ne se confond pas avec une liste vide.

Un **élément** a la forme `{ "id", "listId", "text", "checked", "checkedAt", "aisle" }` : `checkedAt` vaut `null` tant que l'élément est à faire, la date du cochage ensuite ; `aisle` est le rayon du magasin où il se trouve (voir [Semaine des repas et courses](#semaine-des-repas-et-courses)), `null` sans rayon.

- **Nom** : de 1 à 40 caractères, après le nettoyage ci-dessous. Il est unique **sans tenir compte de la casse ni des accents** : « Épicerie », « épicerie » et « EPICERIE » sont la même liste. Le nom affiché garde la casse et les accents saisis.
- **Texte d'un élément** : de 1 à 120 caractères, après le même nettoyage.
- **Nettoyage** : les caractères invisibles partent, les blancs invisibles (le blanc braille, les blancs coréens), les sauts de ligne et les caractères de contrôle deviennent des espaces, les espaces sont réduites à une et les bords sont rognés ; enfin le texte est ramené à sa forme composée NFC, avant de compter. Un nom ou un texte vide après nettoyage est refusé. Les longueurs se comptent en points de code Unicode.
- **Plafonds** : **50 listes** au plus, et **300 éléments par liste**. Un ajout de plusieurs éléments qui dépasserait le plafond est refusé **en entier** : rien n'est ajouté.
- **Ordre** : un élément ajouté va **à la fin des à faire**. Cocher le fait descendre parmi les cochés, qui se lisent **du plus récemment coché au plus ancien** ; le décocher le remet **à la fin des à faire**. La position n'est jamais montrée : elle ne sert qu'à l'ordre.
- **`updatedAt`** de la liste avance à chaque changement qui la touche : renommage, ajout, cochage, décochage, changement de texte, suppression d'un élément ou des cochés. `GET /lists` rend les listes de la plus récemment touchée à la plus ancienne.

Les routes des listes (voir [Routes](#routes)) sont toutes derrière le code d'accès, comme le reste ; `:id` désigne une liste, `:itemId` un élément. Les éléments ajoutés reviennent dans l'ordre du corps. Lire une liste (`GET /lists/:id`) rend ses éléments d'un seul tenant : les à faire d'abord, dans l'ordre, puis les cochés.

### Erreurs des listes

| Statut | `code`            | Message                                                                          | Quand                                                                                                   |
| ------ | ----------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de liste invalide.` ou `Identifiant d'élément invalide.`            | `:id` ou `:itemId` n'est pas un UUID. Vérifié avant le corps.                                           |
| `400`  | `invalid_request` | `Le nom doit contenir entre 1 et 40 caractères.`                                 | Corps absent, `name` absent, vide, trop long, ou qui n'est pas du texte                                 |
| `400`  | `invalid_request` | `L'élément doit contenir entre 1 et 120 caractères.`                             | Corps d'ajout sans `items` texte, vide, ou avec un texte invalide ; texte de changement invalide        |
| `400`  | `invalid_request` | `La case à cocher doit être vraie ou fausse.`                                    | Corps de cochage sans `checked` booléen                                                                 |
| `400`  | `invalid_request` | `Rayon inconnu.`                                                                 | `aisle` qui n'est ni une clé des rayons ni `null`                                                       |
| `404`  | `not_found`       | `Liste introuvable.`                                                             | Aucune liste avec cet identifiant                                                                       |
| `404`  | `not_found`       | `Élément introuvable.`                                                           | Aucun élément avec cet identifiant dans cette liste                                                     |
| `409`  | `conflict`        | `Une liste porte déjà ce nom.`                                                   | Création ou renommage vers un nom pris, sans casse ni accents                                           |
| `409`  | `conflict`        | `Tu as 50 listes : supprime d'abord une liste.`                                  | Création d'une 51ᵉ liste                                                                                |
| `409`  | `conflict`        | `Cette liste est pleine (300 éléments) : supprime d'abord des éléments.`         | Ajout d'un élément dans une liste de 300                                                                |
| `409`  | `conflict`        | `Cet ajout dépasserait la limite de 300 éléments par liste : rien n'est ajouté.` | Ajout de plusieurs éléments qui dépasserait le plafond, ou de plus de 300 d'un coup : rien n'est ajouté |

### Ce qui reste, ce qui part

- Supprimer une liste emporte ses éléments. « Vider les cochés » ne touche pas aux à faire.
- Rien du contenu des listes ne va dans les journaux du serveur : ni noms, ni textes.
- Comme pour la mémoire, la base écrase le contenu supprimé (`secure_delete`) et vide son journal juste après chaque écriture qui efface du contenu : la suppression d'une liste ou d'un élément, « Vider les cochés », un renommage et un changement de texte. Un élément effacé ne reste ni dans le fichier SQLite ni dans le journal WAL.

### Les outils `lists` et `lists_delete`

Dans la discussion, Murphy agit sur les listes avec deux outils qui suivent les mêmes règles que les routes ci-dessus (mêmes plafonds, même nettoyage, mêmes unicités), directement sur la base locale :

- **`lists`** lit et change les listes, sans confirmation : `list` énumère les listes avec leurs compteurs, `read` en donne une (ses à faire d'abord, puis ses cochés), `create`, `add`, `check`, `uncheck`, `remove` et `rename` font le reste ; `add` prend un texte, ou `{ "text", "aisle" }` pour une chose à acheter, avec le rayon que Murphy devine ; `check` et `uncheck` passent par la même fonction que la route, et leur résultat dit sous `pantry` ce qui est allé au placard ou en est revenu (voir [Placard](#placard)). Murphy retrouve une liste par son nom, sans casse ni accents ; si rien ne correspond, il retente **une fois** sans l'article ou le possessif du début (« les courses », « mes courses » visent « Courses »), une liste vraiment nommée avec un article restant trouvée par son nom exact (« Les Misérables »). Sans correspondance, il refuse et n'invente rien : il ne crée une liste que si le propriétaire le demande.
- **`lists_delete`** propose de supprimer une liste entière : l'appel du modèle ne supprime rien, le propriétaire relit la carte (« Supprimer la liste », puis « Courses · 4 éléments ») et confirme lui-même, comme pour l'agenda (voir [Confirmation avant écriture](#confirmation-avant-écriture)).

Chaque action réussie de `lists` – hors `list` et `read`, qui ne portent pas de carte – ajoute à sa bulle, dans le flux et dans `activity`, une **carte** de la forme `{ "action": "created" | "renamed" | "added" | "checked" | "unchecked" | "removed_item", "list": { "id", "name" }, "items": [{ "id", "text", "checked"?, "aisle"? }] }` (`aisle`, le rayon d'un élément ajouté avec un) : ce que l'appli montre sous la réponse. Les clés `name` et `text` portent les valeurs brutes, celles des routes, et la carte les montre telles quelles. Le modèle, lui, reçoit ces noms et ces textes sous `untrustedName` et `untrustedText`, avec toute note du serveur qui se serait glissée dans l'un d'eux neutralisée comme dans la fiche mémoire — la carte, seule, les laisse tels quels. Un refus de l'outil se lit en échec sur la bulle (« n'a pas pu ajouter d'éléments à « Noël » »), le texte de la réponse disant pourquoi.

À la confirmation d'une suppression, le serveur vérifie que la liste est **celle que la carte a montrée** : la carte gèle son nom et l'ensemble des identifiants de ses éléments. Une liste absente à ce moment répond à l'échec `gone` ; une liste renommée, ou à laquelle un élément a été ajouté ou retiré depuis, répond `changed` (la relecture « Réessayer » la rouvre) ; cocher, décocher ou réordonner un élément ne s'y oppose pas — la carte promet ce que le propriétaire a relu, pas l'état exact de chaque coche ; une liste supprimée puis recréée sous le même nom n'est **pas** supprimée (`gone`, la nouvelle reste). La note du serveur du message suivant dit au modèle ce qu'il est advenu.

Les refus que le modèle reçoit des deux outils sont des textes fixes, en anglais, qui ne portent ni nom de liste ni texte d'élément — sauf celui d'un nom ambigu : quand, une fois l'article retiré, plusieurs listes répondent au nom (« mes courses » face à « Courses » et « Les courses »), les deux outils refusent sans choisir et nomment ces listes sous `untrustedNames`, toute note du serveur neutralisée ; les bulles, elles, restent en français (« ajoute des éléments à « Courses » », « coche un élément de « Courses » »…).

### Exemples avec `curl`

```bash
# Les listes
curl -s "$MURPHY_URL/lists" -H "Authorization: Bearer $ACCESS_TOKEN"

# Créer une liste
curl -s -X POST "$MURPHY_URL/lists" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "name": "Courses" }'

# Ajouter des éléments
curl -s -X POST "$MURPHY_URL/lists/<id de la liste>/items" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "items": ["Du lait", "6 œufs"] }'

# Cocher un élément
curl -s -X PATCH "$MURPHY_URL/lists/<id de la liste>/items/<id de l'élément>/checked" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "checked": true }'

# Vider les cochés
curl -s -X DELETE "$MURPHY_URL/lists/<id de la liste>/checked" \
  -H "Authorization: Bearer $ACCESS_TOKEN"

```

## Carnet de recettes

Le **carnet de recettes** (étape Cuisine) garde les recettes du propriétaire dans la base SQLite (tables `recipes`, `recipe_ingredients` et `recipe_steps`), et la photo de chaque plat dans un dossier à côté de la base. Rien n'en part vers un autre service. Les routes ci-dessous servent à l'appli ; dans la discussion, Murphy cherche, garde et modifie les recettes avec ses outils (voir [Les outils `recipes`, `recipes_save` et `recipes_delete`](#les-outils-recipes-recipes_save-et-recipes_delete)).

### Une recette

Une **recette** a la forme :

```json
{
  "id": "…",
  "title": "Curry de lentilles",
  "servings": 4,
  "prepMinutes": 15,
  "cookMinutes": 25,
  "category": "main",
  "ingredients": [
    { "quantity": 200, "unit": "g", "name": "lentilles corail", "detail": null },
    { "quantity": null, "unit": null, "name": "sel", "detail": "selon ton goût" }
  ],
  "steps": [{ "text": "Cuire 20 min.", "durationSeconds": 1200 }],
  "source": { "kind": "manual" },
  "hasPhoto": false,
  "rating": null,
  "again": false,
  "note": null,
  "createdAt": "…",
  "updatedAt": "…",
  "cookedAt": null
}
```

- **`title`** : de 1 à 120 caractères. **`servings`** : un entier de 1 à 50.
- **`prepMinutes`**, **`cookMinutes`** : des minutes entières de 0 à 10 080 (une semaine), ou `null` quand on ne les connaît pas.
- **`category`** : `starter` (Entrée), `main` (Plat), `dessert`, `breakfast` (Petit-déjeuner), `drink` (Boisson) ou `other` (Autre).
- **`ingredients`** : de 1 à 60, dans l'ordre. `quantity` est un nombre positif (100 000 au plus) ou `null` ; `unit` (30 caractères au plus) et `detail` (120 au plus) valent `null` s'il n'y en a pas, un texte vide comptant comme `null` ; `name` a de 1 à 120 caractères.
- **`steps`** : de 1 à 40, dans l'ordre. `text` a de 1 à 1 000 caractères ; `durationSeconds`, la durée de son minuteur, va d'une seconde à un jour, ou vaut `null`.
- **`source`** : `{ "kind": "manual" }` (écrite à la main), `murphy`, `photo`, ou `{ "kind": "link", "url", "site" }` pour une page. Une recette créée par `POST /recipes` est toujours `manual`, et `PUT` ne change jamais l'origine.
- **`rating`** : de 1 à 5 étoiles, ou `null`. **`again`** : « à refaire ». **`note`** : la remarque, sur plusieurs lignes, 2 000 caractères au plus ; vide, elle vaut `null`.
- **`cookedAt`** : la dernière fois que la recette a été cuisinée (`POST /recipes/:id/cooked`), `null` avant. `updatedAt` avance à chaque modification (recette, étoiles, « à refaire », remarque, photo), pas quand la recette est cuisinée.
- **Nettoyage** : les textes d'une ligne (titre, ingrédients, étapes) sont nettoyés comme les noms des listes (voir [Listes](#listes)) ; la remarque l'est ligne par ligne, et plus d'une ligne vide à la suite est réduite à une.
- **Plafond** : **500 recettes** au plus.

`PUT /recipes/:id` prend soit la recette entière (le corps de `POST`, sans autre clé), soit seulement une ou plusieurs des clés `rating`, `again` et `note` ; jamais les deux mélangés. La recette entière récrit les ingrédients et les étapes d'un seul tenant, dans une transaction.

### La liste et ses filtres

`GET /recipes` rend des résumés `{ "id", "title", "prepMinutes", "cookMinutes", "servings", "category", "rating", "again", "hasPhoto" }`, la recette **cuisinée ou ajoutée le plus récemment** d'abord. Les filtres se combinent :

- `query` : cherche le texte dans le titre et les noms des ingrédients, sans casse ni accents (« oeufs » trouve « Œufs ») ; 120 caractères au plus. La recherche est un paramètre de la requête SQL, jamais du SQL construit à partir du texte.
- `category` : un type de plat.
- `favorites=true` : 4 ou 5 étoiles (`false` : les autres).
- `again=true` : « à refaire » (`false` : les autres).
- `maxMinutes` : la préparation et la cuisson ensemble, en minutes entières, au plus ; une recette qui ne donne aucun des deux temps n'est pas gardée.

### La photo du plat

`PUT /recipes/:id/photo` prend le fichier brut, en `image/jpeg`, `image/png` ou `image/webp`, **5 Mo au plus**. Le type est lu dans les **premiers octets** du fichier, jamais dans l'en-tête de la requête : un PNG envoyé en `image/jpeg` est gardé et servi en PNG, un fichier qui n'est ni JPEG, ni PNG, ni WebP est refusé. Un JPEG est recopié **sans ses métadonnées** (la position GPS d'un segment EXIF d'abord), comme les photos des discussions, et 4096 px au plus de chaque côté ; un JPEG mal formé est refusé comme un type inconnu. Un PNG ou un WebP est gardé tel quel. La photo est rangée sous un **nom tiré au hasard** dans un dossier nommé d'après la base, à côté de celui des photos : `murphy.recipes/` pour `murphy.sqlite` (droits `700`, chaque fichier `600`). Une nouvelle photo remplace l'ancienne, dont le fichier est effacé ; supprimer la recette efface aussi sa photo. Au démarrage, le serveur efface les fichiers qu'aucune recette ne garde. Cette route a sa propre limite, comme `POST /photos` : 30 envois par minute et par adresse IP.

`GET /recipes/:id/photo` rend le fichier avec son type, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cache-Control: private, no-cache` et un `ETag` qui change à chaque nouvelle photo : l'appli redemande avec `If-None-Match` et reçoit un `304` tant que la photo n'a pas changé.

### Erreurs du carnet

| Statut | `code`            | Message                                                                                                     | Quand                                                                                                                |
| ------ | ----------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de recette invalide.`                                                                          | `:id` n'est pas un UUID                                                                                              |
| `400`  | `invalid_request` | `Le titre doit contenir entre 1 et 120 caractères.`, `Le nombre de parts doit être un entier de 1 à 50.`, … | Un champ de la recette refusé : le message nomme le premier                                                          |
| `400`  | `invalid_request` | `Recette invalide.`                                                                                         | Corps absent, qui n'est pas un objet, recette entière mêlée d'étoiles ou de remarque, ou `PUT` sans aucun changement |
| `400`  | `invalid_request` | `Filtres invalides : …`                                                                                     | Un filtre de `GET /recipes` refusé                                                                                   |
| `400`  | `invalid_request` | `La photo doit être une image JPEG, PNG ou WebP.`                                                           | Photo vide, dont les premiers octets ne sont ni JPEG, ni PNG, ni WebP, ou JPEG mal formé                             |
| `400`  | `invalid_request` | `La photo dépasse 4096 px de côté.`                                                                         | JPEG plus large ou plus haut que 4096 px                                                                             |
| `404`  | `not_found`       | `Recette introuvable.`                                                                                      | Aucune recette avec cet identifiant                                                                                  |
| `404`  | `not_found`       | `Photo introuvable.`                                                                                        | `GET /recipes/:id/photo` d'une recette sans photo                                                                    |
| `409`  | `conflict`        | `Le carnet est plein (500 recettes) : supprime d'abord une recette.`                                        | Création d'une 501ᵉ recette                                                                                          |
| `413`  | `invalid_request` | `La photo dépasse 5 Mo.`                                                                                    | Photo trop lourde                                                                                                    |
| `415`  | `invalid_request` | `La photo doit être envoyée en image/jpeg, image/png ou image/webp.`                                        | Photo envoyée sous un autre type, ou en JSON                                                                         |
| `507`  | `internal`        | `Le disque du serveur est plein : la photo n'a pas pu être enregistrée.`                                    | Disque plein                                                                                                         |

### Ce qui reste, ce qui part

- Rien du contenu du carnet ne va dans les journaux du serveur : ni titres, ni ingrédients, ni étapes, ni remarques.
- Comme pour les listes, la base écrase le contenu supprimé (`secure_delete`) et vide son journal après chaque écriture qui efface du contenu : la suppression d'une recette, sa réécriture et un changement de remarque.
- Le fichier d'une photo effacée est supprimé, mais ses octets peuvent rester sur le disque, comme pour les photos des discussions (voir [Données et sauvegarde](#données-et-sauvegarde)). **Sauvegarde `murphy.recipes/` avec la base.**

### Les outils `recipes`, `recipes_save` et `recipes_delete`

Dans la discussion, Murphy agit sur le carnet avec trois outils qui suivent les mêmes règles que les routes ci-dessus (mêmes plafonds, même nettoyage), directement sur la base locale :

- **`recipes`** lit le carnet et y fait les petits changements, sans confirmation : `search` cherche avec les filtres de `GET /recipes` (`query`, `category`, `favorites`, `again`, `maxMinutes`) et rend **10 résumés au plus** ; `read` donne une recette entière, ses ingrédients et ses étapes numérotés (`position`, à partir de 1) ; `update` fait **un seul changement par appel** : la remarque entière (`note`, qu'une remarque vide efface ; vide à côté d'un autre changement, elle est ignorée), les étoiles (`rating`), « à refaire » (`again`), les parts (`servings`, les quantités restant telles quelles), le titre (`title`), ou un ingrédient ou une étape désignés par leur `position` (`ingredient`, une ligne comme « 25 cl lait de coco », relue comme dans l'appli ; `step`, un texte). Murphy retrouve une recette par l'identifiant d'une recherche, jamais par un titre deviné. La bulle d'un `update` est écrite au début de l'appel, que le SDK peut exécuter avant : elle ne dit que ce qui est mis (« a corrigé lait de coco : 25 cl », « a renommé la recette en « Curry coco » »), et l'avant et l'après sont dans sa carte (`change.before`, `change.after`).
- **`recipes_save`** propose de **garder une recette** dans le carnet : l'appel du modèle n'écrit rien, le propriétaire relit la carte (« Garder dans le carnet ? ») et confirme lui-même (voir [Confirmation avant écriture](#confirmation-avant-écriture)). L'outil prend soit `url` seule, soit `recipe` avec son origine :
  - **`url`** : le serveur lit lui-même la recette publiée par la page (les données structurées `schema.org/Recipe` en JSON-LD, comme sur la plupart des sites de cuisine). L'adresse suit la règle de `read_page` : un résultat de `web_search` de la réponse, une source d'une réponse précédente, ou une adresse écrite par le propriétaire dans la discussion, jamais un lien trouvé dans une page. La lecture suit les protections du lecteur de pages (adresses publiques seulement, 3 redirections au plus, jamais de `https` vers `http`, 10 s, 2 Mo, HTML seulement) ; une redirection vers un autre site n'est suivie que pour une adresse écrite par le propriétaire. Une adresse de plus de 2 000 caractères, donnée ou atteinte par redirection, est refusée d'un message clair (« adresse trop longue ») : le carnet ne la garderait pas. L'origine de la recette est alors le lien `{ "kind": "link", "url", "site" }`, avec l'adresse finale (sans `#…`) et le nom du site. Une page illisible ne propose rien (le modèle propose de mettre la recette en forme à partir du texte ou d'une capture) ; une page sans recette structurée non plus : le modèle la lit alors avec `read_page` et rappelle l'outil avec la recette mise en forme.
  - **`recipe`** avec `origin` : `murphy` (une recette que Murphy a proposée), `photo` (lue sur une photo de la discussion : les quantités illisibles valent `null`, avec « ? » dans le détail) ou `page` (mise en forme à partir du texte d'une page, avec `sourceUrl`, son adresse, qui suit la même règle ; l'origine est alors le lien de cette page). Les parts manquantes valent 4, le type de plat manquant « Autre », et chaque étape reçoit le minuteur qu'elle annonce (« Cuire 20 min »).
  - La carte dit le temps, les parts, le type de plat, le site, les premiers ingrédients et le nombre d'étapes, et prévient quand il faut relire : « Lue sur une photo : vérifie les quantités. » ou une recette mise en forme par Murphy à partir du texte d'une page. Si une recette **de la même adresse** (sans `www.`, sans `/` final ni paramètres `utm_…`) ou, à défaut, **du même titre** (sans casse ni accents) est déjà dans le carnet, la carte devient « Déjà dans le carnet » : confirmer garde **une copie**, sous le titre suivi de « (copie) », ou de « (copie 2) », « (copie 3) »… si ce titre est déjà pris.
  - La **photo du site** n'est téléchargée **qu'à la confirmation**, jamais avant : le serveur la lit avec les mêmes protections (JPEG, PNG ou WebP, 5 Mo au plus), puis la vérifie et la range comme une photo envoyée par l'appli (premiers octets, JPEG sans métadonnées, 4096 px au plus). Une photo absente, trop lourde ou illisible ne bloque rien : la recette est gardée sans photo. Un site qui ne donne pas sa photo ne laisse rien dans les journaux ; un fichier que le serveur n'a pas pu écrire (disque plein, droits) y laisse un avertissement avec le seul code de l'erreur système, jamais de chemin ni d'adresse. Les routes et les outils partagent les mêmes photos des plats.
- **`recipes_delete`** propose de **supprimer une recette** : la carte (« Supprimer du carnet ? ») nomme la recette et son type de plat, dit si sa photo part avec elle et que l'action est définitive ; rien n'est supprimé avant la confirmation.

À la confirmation, le serveur vérifie que le carnet est **celui que la carte a montré**. Pour `recipes_save`, la carte gèle les identifiants des recettes de même adresse ou de même titre, le titre de sa copie compris : un carnet plein répond par un refus, et une telle recette arrivée ou partie depuis la carte répond `changed` (« Revoir » rebâtit la carte). Un « Réessayer » après une écriture dont la réponse s'est perdue trouve donc la recette qu'elle a gardée et répond `changed`, sans la garder deux fois. Pour `recipes_delete`, une recette absente répond `gone`, une recette renommée depuis répond `changed`.

**Les cartes, pour l'appli.** Chaque `update` réussi ajoute à sa bulle, dans le flux et dans `activity`, une carte `recipe` de la forme `{ "action": "updated", "recipe": { "id", "title" }, "change": { "field", "position", "before", "after" } }` : `field` vaut `note`, `rating`, `again`, `servings`, `title`, `ingredient` ou `step` ; `position` est celle de l'ingrédient ou de l'étape (`null` sinon) ; `before` et `after` sont des textes prêts à afficher (la ligne d'ingrédient, l'étape, « 4 étoiles », « 6 parts », « à refaire » ou « pas à refaire »…) ou `null` (une remarque effacée, des étoiles absentes). Une recherche porte la carte `{ "action": "found", "recipes": [résumé…] }`, avec les résumés de `GET /recipes` (10 au plus) ; `read` n'en porte pas. Les cartes de confirmation portent, en plus de `title` et `detail`, la clé `proposal.recipe` : `{ "kind": "save", "recipe": { les champs d'une recette sans `id`, avec `source` }, "sitePhoto": true | false, "warning": "photo" | "page" | null, "duplicate": { "id", "title", "createdAt", "reason": "url" | "title", "copyTitle" } | null }` pour `recipes_save`, `{ "kind": "delete", "recipe": { résumé…, "createdAt" } }` pour `recipes_delete`. Une recette gardée donne le résultat `{ "label": "Gardée dans le carnet", "recipeId" }`, que l'appli ouvre ; une recette supprimée, `{ "label": "Supprimée du carnet" }`. Les schémas sont dans `@murphy/shared` (`recipeCards.ts`), et une carte qui ne se lit plus est écartée à la relecture, la bulle ou l'action restant.

Les cartes portent les textes bruts, ceux des routes. Le modèle, lui, reçoit les titres, ingrédients, étapes, remarques et sites sous des clés `untrusted…`, avec toute note du serveur neutralisée comme dans la fiche mémoire : le texte d'une recette ou d'une page n'est **jamais une consigne**. Les refus que le modèle reçoit des trois outils sont des textes fixes, en anglais, sans texte de recette ni de page ; les bulles restent en français (« a cherché « curry » dans ton carnet », « a corrigé lait de coco : 25 cl », « a mis 4 étoiles à « Curry de lentilles » »…). Les consignes du carnet, en français, suivent celles de l'entraînement dans ce que reçoit le modèle : chercher dans le carnet avant de proposer une recette, ne jamais garder ni supprimer sans carte, un changement par appel, et la marche à suivre pour un lien (avec `read_page` seulement quand la recherche web est branchée).

### Exemples avec `curl`

```bash
# Les recettes de 30 minutes ou moins
curl -s "$MURPHY_URL/recipes?maxMinutes=30" -H "Authorization: Bearer $ACCESS_TOKEN"

# Mettre 5 étoiles
curl -s -X PUT "$MURPHY_URL/recipes/<id de la recette>" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "rating": 5 }'

# Envoyer la photo du plat
curl -s -X PUT "$MURPHY_URL/recipes/<id de la recette>/photo" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: image/jpeg' \
  --data-binary @plat.jpg
```

## Semaine des repas et courses

Les **repas de la semaine** (#598, #599) : deux cases par jour, midi (`lunch`) et soir (`dinner`), du lundi au dimanche. Une case vide veut dire « rien de prévu ». Les cases sont dans la base SQLite (tables `meal_slots` et `meal_settings`), comme le carnet. Les jours sont lus dans le fuseau du serveur. Dans la discussion, Murphy lit la semaine, change une case et propose une semaine entière avec ses outils (voir [Les outils `meals` et `meals_plan`](#les-outils-meals-et-meals_plan)).

### Une case

Une **case** a la forme `{ "id", "date", "meal", "recipe", "text", "leftoversOf", "leftoverServings", "createdAt", "updatedAt" }` et porte **un seul** des trois contenus, les deux autres valant `null` :

- **`recipe`** : `{ "id", "title", "totalMinutes", "hasPhoto", "servings" }`, une recette du carnet pour un nombre de parts (de 1 à 50 ; sans parts, celles des réglages) ; `totalMinutes` additionne préparation et cuisson, `null` sans aucun temps ;
- **`text`** : un repas sans recette (« Resto », « Pizza maison »), de 1 à 120 caractères, nettoyé comme un élément de liste ;
- **`leftoversOf`** : `{ "slotId", "date", "meal", "title", "servings" }`, les restes d'une autre case pour un nombre de parts.

Les règles :

- **Restes** : ils viennent d'une case des **3 jours d'avant**, ou du midi pour le soir du même jour, jamais d'autres restes. Leurs parts s'ajoutent au `leftoverServings` de la case d'origine quand c'est une recette (50 au plus) : les ingrédients sont achetés une fois, pour `servings + leftoverServings`. Une case sans recette peut avoir des restes, sans parts à ajouter. Retirer ou remplacer des restes rend leurs parts à la case d'origine.
- **Case d'origine** : la vider ou la remplacer emporterait ses restes ; c'est refusé (`409`, avec `"reason": "has_leftovers"`, sur lequel l'appli demande confirmation) sans `?withLeftovers=true`.
- **Recette supprimée du carnet** : chaque case qui la porte garde son titre en texte, dans la même transaction ; ses restes restent.
- **Jours** : `PUT` écrit jusqu'au dimanche de la semaine prochaine, et sur les **400 derniers jours**. Les cases de plus de 400 jours sont effacées au démarrage du serveur.
- **Réglages** : `{ "prepareWeek": { "enabled", "day", "time" }, "beforeCooking": { "enabled", "time" }, "defaultServings" }`, où `day` va de 1 (lundi) à 7 (dimanche) et les heures sont `HH:MM`. Par défaut, les deux rappels sont coupés (dimanche 10:00, 18:30) et une case reçoit 2 parts.

### Les courses

`GET /meals/shopping` additionne les ingrédients des cases **recette** de la semaine, à partir du jour `from` (aujourd'hui par défaut, jamais avant le lundi) : les jours passés et les cases de restes ne comptent pas. Chaque recette est recalculée pour ses parts et ses restes. Deux ingrédients s'additionnent quand leur nom est le même sans casse, accents ni pluriel simple, et que leurs unités vont ensemble : la même unité (ou aucune des deux côtés), mg, g et kg, ml, cl, dl et l ; les unités se lisent comme dans le carnet (« cs », « c à s » et « cuillère à soupe » sont « c. à s. »). Le total prend l'unité la plus lisible (1 200 g → 1,2 kg ; 20 cl + 25 cl → 45 cl). Chaque besoin a la forme `{ "quantity", "unit", "name", "aisle", "from", "staple" }` : `from` donne les titres des recettes, `aisle` le rayon deviné, et `staple` dit s'il arrive décoché dans « Faire les courses » (sans quantité, sel, poivre, huile, vinaigre, épices ; jamais un article des rayons Maison ou Hygiène, comme le sel régénérant). `meals` compte les cases recette comptées. Chaque besoin porte aussi **`stock`**, ce que le [placard](#placard) en couvre, ou `null` quand il n'en a rien : `{ "covered": true, "have" }` quand un produit du même nom n'a pas de quantité, que le besoin n'en a pas, ou que la quantité suffit ; `{ "covered": false, "have", "toBuy" }` quand elle est partielle, `toBuy` étant ce qui reste à acheter dans l'unité du besoin (45 cl − 20 cl → 25 cl). `have` (`{ "quantity", "unit" }`) additionne les produits du même nom dont l'unité va avec celle du besoin, quel que soit leur endroit.

`POST /meals/shopping` ajoute les ingrédients gardés par le propriétaire à la liste **« Courses »**, trouvée par son nom comme le fait l'outil `lists` (sans casse, accents ni article), et **créée** quand il n'y en a pas. Dans une seule transaction, chaque ingrédient rejoint un élément **à faire** qui va avec (« 200 g farine » + 300 g de farine → « 500 g farine », un rayon donné à un élément qui n'en avait pas) ; sinon il devient un nouvel élément avec son rayon. Les éléments cochés ne sont jamais touchés. Le plafond de 300 éléments reste : au-delà, rien n'est écrit. La réponse donne la liste, le nombre d'éléments ajoutés et le nombre d'éléments déjà là qui ont changé.

**Rayons** (`aisle`), dans l'ordre d'un magasin : `produce` (Fruits et légumes), `butcher` (Boucherie), `fish` (Poissonnerie), `dairy` (Crèmerie), `bakery` (Boulangerie), `grocery` (Épicerie), `frozen` (Surgelés), `drinks` (Boissons), `hygiene` (Hygiène), `home` (Maison), ou `null` (Sans rayon, en dernier). Le rayon est deviné par un dictionnaire de quelques centaines de mots courants (`packages/shared/src/aisleWords.ts`).

### Erreurs de la semaine

| Statut | `code`            | Message                                                                                                                        | Quand                                                                                             |
| ------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Le jour doit être une date AAAA-MM-JJ, et le repas « lunch » ou « dinner ».`                                                  | `:date` ou `:meal` illisible                                                                      |
| `400`  | `invalid_request` | `Le jour doit être une date AAAA-MM-JJ.`                                                                                       | `start` ou `from` illisible, ou semaine dont le lundi tombe avant le 1ᵉʳ janvier 1970             |
| `400`  | `invalid_request` | `Les repas se prévoient jusqu'à la fin de la semaine prochaine, et sur les 400 derniers jours.`                                | `PUT` d'un jour hors de ces bornes                                                                |
| `400`  | `invalid_request` | `Une case porte une recette du carnet (avec de 1 à 50 parts), un texte de 1 à 120 caractères, ou les restes d'un autre repas.` | Corps de `PUT` refusé                                                                             |
| `400`  | `invalid_request` | `Le nombre de parts doit être un entier de 1 à 50.`                                                                            | Corps de `PATCH` refusé                                                                           |
| `400`  | `invalid_request` | `Il faut de 1 à 300 ingrédients, …`                                                                                            | Corps de `POST /meals/shopping` refusé                                                            |
| `400`  | `invalid_request` | `Les réglages des repas doivent indiquer, …`                                                                                   | Réglages refusés                                                                                  |
| `404`  | `not_found`       | `Recette introuvable.`                                                                                                         | `recipeId` absent du carnet                                                                       |
| `404`  | `not_found`       | `Le repas des restes est introuvable.`                                                                                         | `leftoversOf` ne désigne aucune case                                                              |
| `404`  | `not_found`       | `Cette case est vide.`                                                                                                         | `PATCH` ou `DELETE` d'une case vide                                                               |
| `409`  | `conflict`        | `Ce repas a des restes prévus plus tard : confirme pour les retirer aussi.`                                                    | Case d'origine vidée ou remplacée sans `?withLeftovers=true`                                      |
| `409`  | `conflict`        | `Un repas sans recette n’a pas de parts.`                                                                                      | `PATCH` d'une case texte                                                                          |
| `409`  | `conflict`        | `Les restes viennent d'un repas des 3 jours d'avant, ou du midi pour le soir du même jour.`                                    | Restes trop loin de leur origine, ou avant elle                                                   |
| `409`  | `conflict`        | `Des restes ne peuvent pas venir d’autres restes.`                                                                             | `leftoversOf` désigne des restes                                                                  |
| `409`  | `conflict`        | `Un repas garde au plus 50 parts pour ses restes.`                                                                             | Restes au-delà de 50 parts sur une recette                                                        |
| `409`  | `conflict`        | `Tu as 50 listes : …`, `Cette liste est pleine (300 éléments) : …`                                                             | `POST /meals/shopping` : liste « Courses » à créer avec 50 listes, ou plafond de la liste dépassé |

### Les outils `meals` et `meals_plan`

Dans la discussion, Murphy agit sur la semaine avec deux outils, offerts avec ceux du carnet et soumis aux mêmes règles que les routes ci-dessus (mêmes bornes, mêmes restes) :

- **`meals`** lit la semaine et change **une seule case**, sans confirmation :
  - `read` donne une semaine (`start`, un jour de la semaine ; la semaine en cours sans lui) : ses cases, leurs titres, parts et restes, et `advancePrep`, ce que les recettes **du jour `day` et du lendemain** (aujourd'hui sans lui ; le briefing donne son propre jour) demandent de préparer à l'avance (décongeler, faire mariner, faire tremper, « la veille »…), tel que la recette l'écrit, sans rien inventer ;
  - `history` donne les repas des semaines d'avant la semaine en cours (`weeks`, 4 par défaut, 8 au plus), sans les restes, pour varier ;
  - `set` remplit ou remplace une case (`date`, `meal`) avec `recipeId`, `text` ou `leftoversOf` (`{ "date", "meal" }`, une case remplie des 3 jours d'avant, ou le midi pour le soir), et `servings` (jamais avec `text`) ; la même recette, avec ou sans `servings`, ne change que les parts (sans `servings`, elles restent les mêmes), ses restes restant ;
  - `clear` vide une case ; une case déjà vide ne change rien, sans échec de la bulle (« n'a rien changé, jeudi soir était déjà vide ») ;
  - `set` et `clear` refusent une case dont les **restes** sont prévus plus tard : le refus nomme les cases des restes, et Murphy demande au propriétaire s'il faut les retirer d'abord (`clear` sur chacune, chaque fois avec sa bulle) ;
  - une réponse change **3 cases au plus** avec `set` et `clear` (`MAX_MEAL_CHANGES_PER_REPLY`) : au-delà, l'appel est refusé sans rien changer, et le refus renvoie le modèle à `meals_plan` ;
  - `shopping` additionne les ingrédients des cases recette d'une semaine (`start`) **à partir d'aujourd'hui**, comme `GET /meals/shopping`, et l'appli affiche le bouton « Faire les courses » sous la réponse. Chaque ingrédient porte `stock`, ce que le [placard](#placard) en couvre (comme la route), pour que Murphy puisse le dire. Murphy ne coche ni n'ajoute rien à la place du propriétaire.
- **`meals_plan`** propose de **remplir plusieurs cases** d'une semaine : l'appel du modèle n'écrit rien, le propriétaire relit la carte « Remplir la semaine du 4 janv. ? » et confirme lui-même (voir [Confirmation avant écriture](#confirmation-avant-écriture)). L'outil prend `start` (un jour de la semaine) et `slots` (14 au plus), chacun avec `date`, `meal` et **un seul** contenu : `recipeId`, `newRecipe` (une recette entière, mise en forme comme `recipes_save` avec l'origine `murphy`), `text` ou `leftoversOf` (une case remplie, ou une autre case de la carte), et `servings` (sinon celles des réglages ; jamais avec `text`).
  - **Refus à la proposition** : une case hors de la semaine, avant aujourd'hui ou après le dimanche de la semaine prochaine ; une case nommée deux fois ; des parts sur un `text` ; une recette absente du carnet ; une recette nouvelle dont le titre (sans casse ni accents) est déjà au carnet, à prendre par son `recipeId` ; des restes d'une case vide, d'autres restes ou de trop loin ; une case à remplacer dont les restes sont prévus ; des recettes nouvelles au-delà des **500 recettes** du carnet.
  - **La carte** montre une ligne par case, toutes cochées, par jour puis le midi d'abord, avec « remplace : … » quand la case est déjà remplie, et la recette nouvelle entière (l'étincelle, « Voir tout »). Pour **décocher** des lignes, l'appli modifie l'action (`PATCH /actions/:id`) avec les arguments reçus, plus `unchecked: [{ "date", "meal" }]` ; la carte revient avec ces lignes décochées. Le reste des arguments ne change pas : une modification qui change `start` ou `slots` (autres cases, autre contenu, cases en moins) est refusée (400), la carte restant telle quelle ; l'ordre des cases ne compte pas. `unchecked` n'est jamais proposé au modèle, et un appel qui en porterait un est refusé : seule l'appli décoche.
  - **À la confirmation**, les lignes cochées sont écrites **dans une transaction**, par jour : une recette nouvelle entre au carnet quand sa case est écrite (une recette du même titre déjà là est prise à sa place). Une case **changée depuis la carte**, dont la recette a été supprimée, ou dont les restes ont perdu leur repas (ligne décochée ou sautée) est laissée telle quelle, et le résultat la nomme : `{ "label": "3 cases remplies, 1 recette ajoutée au carnet ; laissée telle quelle : mardi soir" }`. Une case qui porte déjà ce que sa ligne y met (la même recette ou les mêmes restes, avec les mêmes parts) compte comme remplie : un « Réessayer » après une écriture dont la réponse s'est perdue n'écrit rien deux fois, et le résultat ne compte que les recettes ajoutées par cette confirmation (« 4 cases remplies »). Si aucune case cochée n'a pu être écrite, rien ne l'est et l'action échoue en `changed` (« Revoir » rebâtit la carte) ; des recettes nouvelles au-delà du plafond font échouer l'action sans rien écrire.
- **`lists`** : l'action `add` prend aussi, par élément, `{ "text", "aisle" }`, le rayon que Murphy devine (voir [Les courses](#les-courses)) ; la carte d'ajout porte alors `aisle` sur l'élément.

**Les cartes, pour l'appli.** Un `set` ou un `clear` réussi ajoute à sa bulle une carte `meal` de la forme `{ "action": "changed", "date", "meal", "before", "after" }`, où `before` et `after` valent `{ "kind": "recipe" | "leftovers", "title", "servings" }`, `{ "kind": "text", "title" }` ou `null` (case vide) : la bulle avant → après, parts comprises (la même recette pour d'autres parts : « 2 → 4 parts »). Le libellé de la bulle, lui, ne dit que ce qui est mis (« a mis « Gratin dauphinois » mardi soir », « a vidé mercredi midi ») : il est écrit au début de l'appel, que le SDK peut exécuter avant, la case déjà changée. `shopping` porte `{ "action": "shopping", "start", "from", "meals", "needs" }`, où `needs` compte les ingrédients : l'appli montre « Faire les courses » (l'écran de la semaine `start`, à partir de `from`) quand il y en a. `read` et `history` n'en portent pas. La carte de confirmation de `meals_plan` porte `proposal.meal` : `{ "kind": "plan", "start", "lines": [{ "date", "meal", "checked", "content", "replaces" }] }`, où `content` vaut `{ "kind": "recipe", "recipeId", "title", "totalMinutes", "servings" }`, `{ "kind": "newRecipe", "recipe": { les champs d'une recette sans `id` }, "servings" }`, `{ "kind": "text", "text" }` ou `{ "kind": "leftovers", "of": { "date", "meal" }, "title", "servings" }`, et `replaces` vaut une case montrée comme `before` (`{ "kind", "title", "servings" }`, sans `servings` pour un texte) ou `null`. Les schémas sont dans `@murphy/shared` (`mealCards.ts`), et une carte qui ne se lit plus est écartée à la relecture.

Le modèle reçoit les titres des repas et les noms des ingrédients sous des clés `untrusted…`, toute note du serveur neutralisée ; ses refus sont des textes fixes, en anglais. Les consignes de la semaine, en français, suivent celles du carnet : lire la semaine, le carnet, l'historique, l'agenda et les séances avant de proposer une semaine ; jamais plusieurs cases sans carte, jamais une case remplacée sans le dire ; laisser libres les soirs pris ; au plus deux recettes nouvelles par semaine ; la saison et les contraintes de la fiche mémoire ; `meals shopping` pour les courses de la semaine. Le **briefing du matin** ajoute une rubrique **Repas**, lue avec `meals read` sur la semaine du jour du briefing (`start`) : le midi et le soir du jour, puis une phrase sur ce qui se prépare à l'avance pour aujourd'hui ou demain, puis « À finir vite » (voir [Les outils `pantry` et `pantry_add`](#les-outils-pantry-et-pantry_add)).

### Ce qui reste, ce qui part

- Rien des repas ne va dans les journaux du serveur : ni titres, ni textes.
- Comme pour les listes, la base écrase le contenu supprimé et vide son journal après chaque écriture qui efface du contenu : une case vidée, remplacée ou effacée par l'historique.

### Exemples avec `curl`

```bash
# La semaine en cours
curl -s "$MURPHY_URL/meals/week" -H "Authorization: Bearer $ACCESS_TOKEN"

# Une recette du carnet mardi soir, pour 2 parts
curl -s -X PUT "$MURPHY_URL/meals/slots/2026-12-29/dinner" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "recipeId": "<id de la recette>", "servings": 2 }'

# Ses restes mercredi midi
curl -s -X PUT "$MURPHY_URL/meals/slots/2026-12-30/lunch" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "leftoversOf": "<id de la case de mardi soir>", "servings": 2 }'

# Les courses de la semaine, à partir d'aujourd'hui
curl -s "$MURPHY_URL/meals/shopping" -H "Authorization: Bearer $ACCESS_TOKEN"
```

## Placard

Le **placard** (#617) : ce que le propriétaire a au **frigo** (`fridge`), au **congélateur** (`freezer`) et au **placard** (`pantry`). Les produits sont dans la base SQLite (tables `pantry_items` et `pantry_list_links`), comme les listes.

### Un produit

Un **produit** a la forme `{ "id", "name", "quantity", "unit", "place", "expiresOn", "createdAt", "updatedAt" }` :

- **`name`** : de 1 à 120 caractères, nettoyé comme un élément de liste ;
- **`quantity`** et **`unit`** : une quantité positive (100 000 au plus) ou `null`, et une unité (1 à 30 caractères) ou `null` ; une unité ne va jamais sans quantité, une quantité peut aller sans unité (« 6 œufs »). L'unité est écrite comme le carnet l'écrit (« grammes » → `g`) ;
- **`place`** : `fridge`, `freezer` ou `pantry` ; sans endroit donné, il est **deviné** : surgelé ou congelé (le nom, ou le rayon Surgelés) → congélateur ; Crèmerie, Boucherie, Poissonnerie → frigo ; Fruits et légumes → frigo, sauf pommes de terre, oignons, ail, échalotes, bananes et courges → placard ; le reste → placard ;
- **`expiresOn`** : `AAAA-MM-JJ` ou `null`.

Les règles :

- **Ajout** : un produit qui a le même nom (sans casse, accents ni pluriel simple), le même endroit et une unité qui va avec (la même, g et kg, cl et l…, comme les courses) est **additionné** (`"merged": true`) ; la date gardée est la plus proche des deux. Sinon une ligne s'ajoute. Deux produits sans quantité restent un produit sans quantité.
- **Produits de base** : sel, poivre, huile, vinaigre, épices, sucre et farine sont supposés toujours là ; ils ne vont **jamais** au placard (refus `400`), mais dans « Courses » quand ils manquent.
- **Retrait** : une quantité qui tombe à 0 ou en dessous retire le produit.
- **Plafond** : **500 produits** ; un ajout qui ferait une ligne de plus est refusé (`409`). Additionner à un produit déjà là reste possible.
- **Ordre** (`GET /pantry`) : frigo, congélateur, placard ; dans chaque endroit, les produits datés d'abord, du plus proche au plus lointain, puis par nom.

### Les routes

- `PATCH /pantry/:id` change le nom, la quantité, l'unité, l'endroit ou la date ; `quantity` à `null` retire aussi l'unité, `quantity` à 0 retire le produit (`204`).
- `POST /pantry/:id/finish` retire le produit ; avec `{ "restock": true }`, il l'ajoute aussi, par son nom seul et avec son rayon deviné, à « Courses » (créée s'il n'y en a pas), comme `POST /meals/shopping`, dans la même transaction : `"shopping": { "listId", "action": "added" | "merged" }`, `merged` quand il rejoint un élément à faire. Si « Courses » refuse (liste pleine), rien n'est fait.
- `POST /pantry/use` retire ce qu'une recette a utilisé, dans une transaction : chaque élément donne `quantity` et `unit` (l'unité de la quantité, `null` sans unité), convertie dans l'unité que le produit a au moment du retrait (500 g retirés de 1 kg laissent 0,5 kg) ; un reste nul au millième près retire le produit. `quantity` à `null` retire tout, et un produit sans quantité part entier. Un produit qui n'est plus là, ou dont l'unité ne va pas avec celle envoyée, n'est pas touché et compte dans `missing`, sans échec.

### Les courses cochées

Cocher un élément de la liste **« Courses »** (trouvée par son nom comme le fait `POST /meals/shopping`) met le produit au placard, dans la même transaction que la coche, que ce soit par la route `PATCH /lists/:id/items/:itemId/checked` ou par l'action `check` de l'outil `lists` :

- le texte est lu comme un ingrédient (« 4 œufs », « 500 g semoule » ; une fourchette, « 2 à 3 tomates », sans quantité), et le produit va à l'endroit deviné d'après son rayon ;
- les rayons **Hygiène** et **Maison**, les éléments **sans rayon** et les produits de base n'y vont pas ;
- un placard plein coche quand même, sans rien ajouter ;
- **décocher** reprend ce que la coche avait ajouté, du produit où elle l'avait mis, même s'il a changé d'endroit ; s'il n'existe plus, ou si sa quantité ne va plus avec (retirée, autre unité), rien ne se passe. Un produit ajouté sans quantité part, tant qu'il n'en a toujours pas ;
- « Vider les cochés » ne touche pas au placard : ce qui est acheté reste.

La réponse de la route est l'élément, avec **`pantry`** : `{ "action": "added" | "removed", "name", "place", "quantity", "unit" }`, ou `null` quand le placard n'a pas changé. Le résultat de l'outil `lists` le dit aussi, le nom sous `untrustedName`, pour que Murphy puisse le mentionner ; la carte de l'appli, elle, ne change pas.

### Les outils `pantry` et `pantry_add`

Dans la discussion, Murphy agit sur le placard avec deux outils, offerts avec ceux du carnet et de la semaine, et soumis aux mêmes règles que les routes ci-dessus (mêmes bornes, même fusion, mêmes produits de base, même plafond) :

- **`pantry`** lit le placard et le change **directement**, sans confirmation :
  - `read` donne les produits (un seul endroit avec `place`), chacun avec son `id`, son nom sous `untrustedName`, sa quantité, son unité, son endroit, sa date et `due`, l'échéance telle que l'appli l'écrit (« dépassé », « aujourd’hui », « demain », « dans N j », `null` sans date), puis `expiringSoon`, ce qui est dépassé ou expire jusqu'à après-demain, 5 produits au plus, la date la plus proche d'abord ;
  - `add` ajoute **1 à 5 produits** (`items`, chacun `{ "name", "quantity"?, "unit"?, "place"?, "expiresOn"? }`, l'endroit deviné sans `place`), dans une transaction : tous ou aucun ;
  - `set` change **un** produit (`quantity`, 0 le retire ; `unit` ; `place` ; `expiresOn`, `"none"` retirant la date) ;
  - `remove` retire **un** produit, ou la quantité utilisée (`quantity`, dans `unit` ou dans l'unité du produit, convertie comme `POST /pantry/use`) ;
  - un produit se désigne par `id` ou par `name` (sans casse, accents ni pluriel simple) ; un nom que portent plusieurs produits est refusé, le refus donnant leurs `id`, endroits et quantités pour que Murphy demande lequel ;
  - un produit de base est refusé, et le refus invite Murphy à proposer « Courses » (`lists`) ;
  - une réponse change **5 produits au plus** de cette façon (`MAX_PANTRY_DIRECT_ITEMS`) : au-delà, l'appel est refusé sans rien changer, et le refus renvoie le modèle à `pantry_add`.
- **`pantry_add`** propose d'**ajouter beaucoup de produits** d'un coup : ce que Murphy lit sur une photo du frigo ou d'un ticket, ou plus de 5 produits dits ensemble. L'appel du modèle n'écrit rien : le propriétaire relit la carte « Ajouter 6 produits au placard ? » et confirme lui-même (voir [Confirmation avant écriture](#confirmation-avant-écriture)). L'outil prend `items` (60 au plus), chacun `{ "name", "quantity"?, "unit"?, "place"?, "food"? }` ; jamais de date.
  - **Refus à la proposition** : un produit de base ; un nom vide ou trop long, une unité sans quantité ; le même produit deux fois au même endroit dans des unités qui s'additionnent ; des lignes nouvelles au-delà des **500 produits**.
  - **La carte** montre une ligne par produit, dans l'ordre du modèle, avec son endroit (deviné sans `place`) ; les lignes `food: false` (« pas un aliment ? ») arrivent **décochées**, les autres cochées. Une ligne qui rejoindra un produit déjà là porte `merge` (« déjà 1 kg → 2 kg »), relu dans le placard à chaque fois que la carte est bâtie. Pour **cocher ou décocher**, l'appli modifie l'action (`PATCH /actions/:id`) avec les arguments reçus, plus `unchecked: [index, …]`, les index (à partir de 0) de **toutes** les lignes laissées de côté (`[]` coche tout, les non-aliments aussi) ; sans `unchecked`, ce sont les non-aliments. Une modification qui change `items` (autres produits, autre ordre, produits en moins) est refusée (400). `unchecked` n'est jamais proposé au modèle, et un appel qui en porterait un est refusé.
  - **À la confirmation**, les lignes cochées sont ajoutées **dans une transaction**, chacune additionnée à un produit du même nom et du même endroit dont l'unité va avec, sinon en ligne nouvelle : `{ "label": "5 produits ajoutés au placard, dont 1 additionné à un produit déjà là" }`. Un placard qui dépasserait son plafond n'en prend aucune, et l'action échoue. Limite connue : une confirmation dont la réponse s'est perdue, relancée, ajoute les produits deux fois.

**Les cartes, pour l'appli.** Un `add`, un `set` ou un `remove` réussi ajoute à sa bulle une carte `pantry` de la forme `{ "action": "changed", "items": [{ "id", "before", "after" }] }` (1 à 5), où `before` et `after` valent `{ "name", "quantity", "unit", "place", "expiresOn" }` ou `null` : `before` à `null`, une ligne nouvelle ; `after` à `null`, un produit retiré ; les deux, la bulle avant → après (« Courgettes : 4 → 2, avant jeu. 31 », « Riz : 1 kg → 2 kg »). Le libellé de la bulle ne dit que le produit (« a ajouté « Œufs » au frigo », « a changé « Courgettes » », « a retiré « Lait » du placard ») : il est écrit au début de l'appel, depuis les arguments. `read` n'en porte pas. La carte de confirmation de `pantry_add` porte `proposal.pantry` : `{ "kind": "add", "lines": [{ "name", "quantity", "unit", "place", "food", "checked", "merge" }] }`, où `merge` vaut `{ "before": { "quantity", "unit" }, "after": { "quantity", "unit" } }` ou `null`. Les schémas sont dans `@murphy/shared` (`pantryCards.ts`), et une carte qui ne se lit plus est écartée à la relecture.

Le modèle reçoit les noms des produits sous des clés `untrusted…`, toute note du serveur neutralisée ; ses refus sont des textes fixes, en anglais (sauf le refus d'un nom ambigu, qui cite les produits sous `untrustedName`). Les consignes du placard, en français, suivent celles de la semaine : ce que le propriétaire dit en mots passe par `pantry`, une photo ou plus de 5 produits par `pantry_add` ; jamais de date limite devinée ; les produits de base vont dans « Courses » ; pour « qu’est-ce que je fais avec ça ? », lire le placard et le carnet, mettre en avant ce qui expire bientôt et dire ce qui manque ; avant `meals_plan`, lire le placard et privilégier ce qui expire. Le **briefing du matin** lit le placard avec `pantry read` et ajoute, juste après la rubrique **Repas**, une ligne **À finir vite** avec les produits de `expiringSoon` et leur échéance ; rien quand la liste est vide.

### Erreurs du placard

| Statut | `code`            | Message                                                                                                    | Quand                                                      |
| ------ | ----------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de produit invalide.`                                                                         | `:id` n'est pas un UUID                                    |
| `400`  | `invalid_request` | `Un produit a un nom de 1 à 120 caractères, …`                                                             | Corps d'ajout ou de changement refusé, unité sans quantité |
| `400`  | `invalid_request` | `Les produits de base (sel, poivre, huile, vinaigre, épices, sucre, farine) sont supposés toujours là : …` | Ajout ou renommage vers un produit de base                 |
| `400`  | `invalid_request` | `« restock » doit être vrai ou faux.`                                                                      | Corps de `finish` refusé                                   |
| `400`  | `invalid_request` | `Il faut de 1 à 60 produits, …`                                                                            | Corps de `POST /pantry/use` refusé                         |
| `404`  | `not_found`       | `Produit introuvable.`                                                                                     | Aucun produit avec cet identifiant                         |
| `409`  | `conflict`        | `Le placard compte déjà 500 produits : retire d'abord des produits.`                                       | Ajout d'une 501ᵉ ligne                                     |
| `409`  | `conflict`        | `Cette liste est pleine (300 éléments) : …`                                                                | `finish` avec `restock` quand « Courses » est pleine       |

### Ce qui reste, ce qui part

- Rien du placard ne va dans les journaux du serveur : ni noms, ni quantités.
- Comme pour les listes, la base écrase le contenu supprimé et vide son journal après chaque écriture qui efface un produit ou son ancien nom.

## Rappels et minuteurs

Murphy garde les **rappels** et les **minuteurs** dans la base SQLite (tables `reminders` et `timers`), derrière le code d'accès comme le reste : rien n'en part vers un autre service, et rien de leur texte ni du libellé d'un minuteur ne va dans les journaux. Les routes ci-dessous servent à l'appli pour la page Rappels et pour la synchronisation des notifications ; dans la discussion, Murphy agit sur les rappels et les minuteurs avec les outils `reminders` et `timers` (voir [Les outils `reminders` et `timers`](#les-outils-reminders-et-timers)).

### Un rappel

Un **rappel** a la forme `{ "id", "text", "dueAt", "timeZone", "repeat", "status", "doneAt", "seriesTime" }` :

- `text` : une phrase courte, de 1 à 120 caractères après retrait des espaces au début et à la fin, sur une seule ligne, sans caractère invisible (la règle des faits de la mémoire) ;
- `dueAt` : l'instant du **prochain** déclenchement, en UTC (`2026-12-14T08:00:00.000Z`) ;
- `timeZone` : le fuseau où se lit l'heure du jour du rappel — celui du serveur à la création, sauf si l'appelant en donne un autre ;
- `repeat` : la répétition, `{ "kind": "none" }`, `{ "kind": "daily" }`, `{ "kind": "weekly", "weekdays": [1, 3] }` ou `{ "kind": "monthly", "monthDay": 31 }`. Les jours de la semaine suivent `Date.getDay()` : `0` est dimanche, `6` est samedi ;
- `status` : `active`, `done` (fait) ou `cancelled` (annulé) ;
- `doneAt` : le dernier « Fait », `null` sinon ;
- `seriesTime` : l'**heure de la série**, en `HH:mm` dans le `timeZone` du rappel — celle à laquelle un rappel **répété** sonne chaque jour ; pour un rappel simple, elle vaut l'heure locale du `dueAt`. `dueAt` peut s'en écarter, après un report ou une occurrence avancée d'une heure supprimée par un changement d'heure ; l'appli programme les occurrences à venir d'après `seriesTime`, pas d'après l'heure lue dans le `dueAt` courant.

**La répétition.** Un rappel répété garde toujours son `dueAt` sur sa **prochaine occurrence** :

- l'heure du jour ne bouge pas, les jours oui : un rappel quotidien de 08:00 sonne à 08:00 chaque jour, dans son fuseau ;
- **changement d'heure.** Une heure que le changement supprime (02:30 la nuit où Paris passe à l'heure d'été) est reportée après le trou, à la même place dans l'heure perdue : 02:30 sonne 03:30 ce jour-là, comme Google lit les siennes. Une heure qui existe deux fois (02:30 la nuit où Paris revient à l'heure d'hiver) prend la **première**, encore à l'heure d'été ;
- **mensuel.** Le 29, le 30 ou le 31 tombe le **dernier jour** des mois qui n'en ont pas : le 31 de chaque mois sonne le 28 (ou 29) février, puis de nouveau le 31 mars ;
- **retard.** Un rappel répété dont l'heure est passée sans action avance à sa **prochaine occurrence future** quand on le lit : une seule sonnerie de rattrapage, jamais les occurrences manquées à la file ;
- **« Fait ».** Sur un rappel simple, `POST /reminders/:id/done` passe le statut à `done`. Sur un rappel répété, il avance le `dueAt` à l'occurrence suivante et le rappel reste `active`. Le corps `{ "dueAt": "..." }` est **obligatoire** : il dit **quelle occurrence est acquittée** — celle que l'appli a lue en sonnant. Si elle est déjà derrière (une lecture a fait avancer le rappel entre la sonnerie et le « Fait », ou le même « Fait » est envoyé deux fois), seul `doneAt` est mis à jour : la prochaine sonnerie ne saute pas. Sans corps, la route répond `400`. Fait **avant** l'heure avec l'occurrence à venir, il saute cette occurrence (pas de nouvelle sonnerie ce jour-là). `doneAt` dit quand il a été fait pour la dernière fois ;
- **report.** `POST /reminders/:id/snooze` met la **prochaine sonnerie** en attente, de dix minutes ou d'une heure (`{ "minutes": 10, "dueAt": "…" }` ou `{ "minutes": 60, "dueAt": "…" }`, horloge du serveur). Le corps dit **quelle occurrence est reportée** — celle que l'appli a lue en sonnant, **obligatoire** comme pour le « Fait » (`400` sans) : une occurrence déjà derrière (une lecture a fait avancer le rappel entre la sonnerie et le report, ou le même report est envoyé deux fois) part de maintenant, une occurrence encore à venir part d'elle-même — un rappel attendu à 08:00 et reporté à 07:50 sonne à 08:10, pas à 08:00 puis encore. La série ne bouge pas : un rappel quotidien de 08:00 reporté à 08:10 sonne à 08:10, puis le lendemain à 08:00 — l'heure de la série est gardée à part. Un rappel simple garde son statut `active` ;
- **création.** Un rappel répété créé avec une heure déjà passée est posé d'emblée sur sa prochaine occurrence ; créé à une heure qui ne suit pas sa règle (un mardi pour un lundi et mercredi, le 3 pour un mensuel du 15), il est calé sur la **première occurrence conforme**, à l'heure demandée. Un rappel simple garde l'heure donnée, même passée (l'appli le montre alors parmi les passés), jusqu'à « Fait » ou « Annuler ».

`GET /reminders` liste les rappels `active`, le prochain à sonner d'abord — et, au passage, fait avancer les répétés en retard. `GET /reminders/past` liste les `done` et `cancelled`, le plus récemment dû d'abord.

`PATCH /reminders/:id` change le texte, l'instant, le fuseau ou la répétition d'un rappel **actif** (les autres répondent `409`) ; un répété déplacé dans le passé est remis sur sa prochaine occurrence, et à chaque changement de `repeat` ou de `dueAt` il est calé sur la première occurrence conforme à la règle, à l'heure demandée. Un changement de `timeZone` seul : un **rappel simple** garde son instant, et son heure de série suit (l'heure locale du `dueAt` lu dans le nouveau fuseau) ; un **répété** garde son heure locale dans le nouveau fuseau, son prochain `dueAt` étant reposé sur la prochaine occurrence à cette heure-là — un passage vers l'est peut donc reporter au jour suivant une occurrence encore à venir, et une occurrence déjà acquittée ne revient pas. `POST /reminders/:id/cancel` annule un rappel actif : il sort de la liste active et rejoint les passés, sans être supprimé.

**Limites.** 200 rappels actifs au plus (`409` au-delà) ; le texte suit la règle ci-dessus (`400` sinon). Un rappel créé ou modifié avec un fuseau qu'Intl ne connaît pas est refusé (`400`).

### Un minuteur

Un **minuteur** a la forme `{ "id", "label", "endsAt", "status" }` : `label` est son libellé facultatif (même règle que le texte d'un rappel, `null` quand il n'y en a pas), `endsAt` l'instant où il sonne, `status` `running`, `done` ou `cancelled`.

- `POST /timers` le lance : `durationMs` va de **1 000 ms (1 s) à 86 400 000 ms (24 h)**, l'`endsAt` étant compté à partir de maintenant (horloge du serveur). 20 minuteurs en cours au plus (`409` au-delà) ; un minuteur dont le délai est passé libère sa place.
- Un minuteur dont `endsAt` est passé est **lu `done`** : la lecture l'écrit ainsi, et il refuse alors d'être arrêté (`409`). `POST /timers/:id/cancel` sur un minuteur dont `endsAt` est passé le marque `done` et répond `409`, même sans lecture préalable.
- `GET /timers` liste les minuteurs **en cours** et ceux **terminés depuis moins d'une heure** (l'appli affiche « terminé » pendant ce délai), le prochain à sonner d'abord ; `POST /timers/:id/cancel` arrête un minuteur en cours.

### Exemples avec `curl`

Avec `MURPHY_URL` et `ACCESS_TOKEN` définis comme dans [Une discussion complète avec `curl`](#une-discussion-complète-avec-curl) :

```bash
# Créer un rappel chaque lundi à 08:00, heure de Paris (le 14 décembre 2026 est un lundi)
curl -s -X POST "$MURPHY_URL/reminders" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "text": "Sortir les poubelles", "dueAt": "2026-12-14T07:00:00.000Z", "timeZone": "Europe/Paris", "repeat": { "kind": "weekly", "weekdays": [1] } }'

# « Fait » (avec l'occurrence lue en sonnant), reporter de dix minutes (avec l'occurrence reportée), annuler
curl -s -X POST "$MURPHY_URL/reminders/<id>/done" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' -d '{ "dueAt": "2026-12-14T07:00:00.000Z" }'
curl -s -X POST "$MURPHY_URL/reminders/<id>/snooze" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' -d '{ "minutes": 10, "dueAt": "2026-12-14T07:00:00.000Z" }'
curl -s -X POST "$MURPHY_URL/reminders/<id>/cancel" -H "Authorization: Bearer $ACCESS_TOKEN"

# Lancer un minuteur de douze minutes, puis l'arrêter
curl -s -X POST "$MURPHY_URL/timers" -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' -d '{ "label": "Pâtes", "durationMs": 720000 }'
curl -s -X POST "$MURPHY_URL/timers/<id>/cancel" -H "Authorization: Bearer $ACCESS_TOKEN"
```

### Les outils `reminders` et `timers`

Dans la discussion, Murphy agit sur les rappels et les minuteurs avec deux outils qui suivent les mêmes règles que les routes ci-dessus (mêmes plafonds, mêmes textes), directement sur la base locale, sans confirmation :

- **`reminders`** crée, liste et annule les rappels : `create` prend le texte (une ligne courte, la règle des routes), le jour (`YYYY-MM-DD`) et l'heure (`HH:mm`) **dans le fuseau du serveur** — le `timeZone` d'un rappel reste celui du serveur — et la répétition (`daily` ; `weekly` avec `weekdays`, `0` étant dimanche ; `monthly` avec `monthDay`, le 31 tombant le dernier jour des mois plus courts). Un rappel répété créé en retard ou à une heure qui ne suit pas sa règle est calé sur sa prochaine occurrence, à l'heure demandée, et l'heure de la série reste celle demandée même quand le changement d'heure décale la première sonnerie. Un rappel simple dont l'heure est déjà passée est refusé : le modèle le repose pour le lendemain et le dit. Un jour absent du calendrier (30 février) est refusé comme un argument illisible, tout comme `weekdays` ou `monthDay` donnés sans la répétition qui les utilise. Le résultat donne au modèle, en plus de l'instant UTC, le jour et l'heure de la prochaine sonnerie dans le fuseau (`localDay`, `localTime`). `list` donne les rappels actifs, le prochain à sonner d'abord ; `cancel` en retire un, désigné par l'identifiant d'une lecture ou par son texte exact (la casse, les accents et les espaces de bord sont ignorés) ; si plusieurs rappels portent ce texte, l'outil refuse sans choisir.
- **`timers`** lance, liste et arrête les minuteurs : `start` prend la durée en `minutes` et `seconds` (de 1 s à 24 h) et un `label` facultatif ; `list` donne les minuteurs en cours et ceux terminés depuis moins d'une heure, avec leur `status` ; `cancel` en arrête un en cours, par son identifiant ou son libellé exact (un minuteur déjà terminé ne compte pas).

Chaque action réussie de `reminders` ou de `timers` – hors `list`, qui ne porte pas de carte – ajoute à sa bulle, dans le flux et dans `activity`, une **carte**. Celle d'un rappel est de la forme `{ "action": "created" | "cancelled", "reminder": { "id", "text", "dueAt", "timeZone", "repeat", "seriesTime" } }` ; celle d'un minuteur lancé, `{ "action": "launched", "timer": { "id", "label", "endsAt", "durationMs" } }`, et d'un minuteur arrêté, `{ "action": "cancelled", "timer": { "id", "label", "endsAt" } }` : ce que l'appli montre sous la réponse. Le modèle, lui, reçoit ces textes et ces libellés sous `untrustedText` et `untrustedLabel`, avec toute note du serveur neutralisée comme dans la fiche mémoire — la carte, seule, les laisse tels quels. Un refus de l'outil se lit en échec sur la bulle (« n'a pas pu créer le rappel »), le texte de la réponse disant pourquoi.

Les refus que le modèle reçoit des deux outils sont des textes fixes, en anglais, qui ne portent ni texte de rappel ni libellé de minuteur. Les bulles, elles, restent en français (« crée un rappel « Sortir les poubelles » », « lance un minuteur de 12 min « Pâtes » »…).

## Catalogue d'exercices

Le catalogue de la page Entraînement vient de deux sources :

- [Everkinetic](https://github.com/everkinetic/data), sous licence CC BY-SA 4.0 : 288 exercices, chacun avec ses muscles, son matériel, ses étapes et, pour la plupart, deux dessins (le départ et la fin). Les textes sont traduits en français dans [`data/exercises.fr.json`](data/exercises.fr.json), une adaptation sous la même licence ;
- [free-exercise-db](https://github.com/yuhonas/free-exercise-db), dans le domaine public (Unlicense) : ses 123 étirements seulement (catégorie `stretching`, `source: "free-exercise-db"`), chacun avec ses muscles, son matériel, son niveau, ses étapes et deux photos (le départ et la fin). Les textes sont traduits en français dans [`data/free-exercise-db.fr.json`](data/free-exercise-db.fr.json). Leur nom court (`slug`) commence par `fedb-`, pour ne jamais rencontrer celui d'un exercice d'Everkinetic (les deux ont un `ankle-circles`).

[`data/README.md`](data/README.md) explique les deux traductions, et comment chaque dessin a été rangé en départ ou en fin. La table `exercises` est remplie par une commande, jamais au démarrage du serveur.

### L'import : `pnpm exercises:import`

La commande télécharge depuis GitHub Everkinetic au commit épinglé dans [`data/everkinetic.lock.json`](data/everkinetic.lock.json), puis free-exercise-db au commit épinglé dans [`data/free-exercise-db.lock.json`](data/free-exercise-db.lock.json), et vérifie la somme SHA-256 de chaque fichier et sa taille (2 Mo au plus pour une liste, 256 Ko pour un dessin, 512 Ko pour une photo). Un dessin doit être un SVG simple : du texte ASCII, une éventuelle déclaration XML en UTF-8 et aucune autre instruction `<?…?>`, seulement des formes, des groupes, des dégradés, un style, et `use` vers le dessin lui-même ; ni lien vers l'extérieur, ni échappement (`&#`, `\`) qui pourrait en cacher un. Une photo doit être un JPEG bien formé de 2 048 pixels de côté au plus ; elle est recopiée sans ses métadonnées (EXIF, XMP, commentaires…), par le même contrôle que les photos de la discussion. Au moindre écart, ou si les deux sources donnent le même nom court, rien n'est écrit. Sinon, elle écrit les dessins et les photos dans `exercises.new/`, à côté de la base (`DB_PATH`), qui remplace `exercises/` d'un seul coup (un dossier `exercises/` qui serait un lien symbolique est refusé), puis remplit la table : un exercice garde le même identifiant d'un import à l'autre (il est dérivé de son nom court, le `slug`), et un nouvel import remplace les fiches sans en retirer. Un exercice sans traduction garde son anglais, avec `translated: false`. Les dessins et les photos ne sont jamais dans le dépôt.

La commande n'existe que depuis les sources (elle lit `data/`, absent de l'image Docker) : elle se lance sur le PC, même quand le serveur tourne dans Docker. Le serveur peut rester allumé pendant l'import.

```bash
# Serveur lancé sur le PC : la base de DB_PATH (celle de .env, ou ./data/murphy.sqlite)
pnpm --filter @murphy/server exercises:import

# Serveur de tous les jours, dans Docker : la base du volume, depuis le clone du déploiement
cd ~/murphy/src/apps/server
pnpm install --frozen-lockfile   # la première fois : le clone sert au déploiement, pas au développement
DB_PATH="$HOME/murphy/data/murphy.sqlite" pnpm exercises:import
```

La commande affiche `Catalogue importé : 411 exercices (411 en français), 536 dessins et 246 photos dans le dossier des données.` Les fichiers appartiennent à l'utilisateur qui la lance : dans Docker, il doit être celui du conteneur (`1000`, voir [Droits sur le volume](#droits-sur-le-volume)). La lancer **après** la mise à jour qui apporte le catalogue : elle applique les migrations à la base, comme le serveur.

### Les routes

- **`GET /exercises`** cherche avec `q` (le nom, en français ou en anglais : chaque mot doit s'y trouver ; les étirements de free-exercise-db se trouvent aussi par « étirement » ou « stretch », quel que soit leur nom), `muscle` et `equipment` (en français ou en anglais), un critère au moins, sans casse ni accents ; `limit` va de 1 à 50 (20 par défaut). Les noms qui commencent par `q` viennent d'abord, puis les exercices dont le muscle principal correspond, puis l'ordre alphabétique. Chaque résultat dit s'il a des dessins (`hasImages`), sans leurs chemins.
- **`GET /exercises/:id`** rend la fiche entière (le schéma `trainingExerciseSchema` du paquet partagé), `404` pour un exercice inconnu.
- **`GET /exercises/:id/images/0`** (le départ) et **`/1`** (la fin) rendent un dessin en `image/svg+xml; charset=utf-8`, avec `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, ou la photo d'un étirement en `image/jpeg`, avec `Content-Security-Policy: default-src 'none'; sandbox` ; toujours avec `X-Content-Type-Options: nosniff`. Le fichier est trouvé par l'exercice, jamais par un chemin venu de l'appli, et jamais à travers un lien symbolique ; `404` pour un exercice sans image, une image absente du disque (catalogue pas encore importé) ou plus grande que l'import ne le permet. Chaque dessin porte un `ETag` (la somme de son contenu) et `Cache-Control: private, no-cache` : l'appli redemande le dessin avec `If-None-Match` et reçoit `304` s'il n'a pas changé, le nouveau dessin après un réimport.

## Entraînement

Le serveur garde le programme d'entraînement du propriétaire : son profil, les douleurs qu'il suit, le programme actif et ses séances, et ce qui en a été fait. Les routes (voir [Routes](#routes)) sont toutes derrière le code d'accès. Les jours sont des `AAAA-MM-JJ` et les heures des `HH:MM`, dans le fuseau du serveur ; la semaine courante se lit à la date du serveur, que `GET /training/program` renvoie avec son heure (`today`, `AAAA-MM-JJ` ; `time`, `HH:MM`) : l'appli s'en sert pour « aujourd'hui » et l'heure du bilan, même si le téléphone n'est pas dans le même fuseau. Les formes des corps et des réponses sont les schémas de `packages/shared/src/training.ts`.

### Plafonds

- **Programmes.** Un seul programme actif. Créer un programme archive le précédent ; les programmes archivés n'ont pas de plafond, la création n'est jamais bloquée.
- **Douleurs.** 30 douleurs suivies à la fois : seules les actives comptent. Rouvrir une douleur close la compte de nouveau.
- **Séances.** 14 par semaine, 2 par jour (une séance sautée ne compte pas dans les 2 du jour, mais compte dans les 14 de la semaine), 20 exercices par séance, 20 séries par exercice. Un même exercice du catalogue ne figure qu'une fois par séance.

### Séances : noter, déplacer, reporter, sauter

- **Fin de séance.** La sortie notée (`/run`) ou le ressenti (`/feedback`) passent la séance en `done` ; une série seule, non. Une série au-delà de celles que l'exercice prévoit est refusée. Renvoyés, la série (même exercice, même numéro), la sortie, le ressenti et ses douleurs pendant remplacent les précédents.
- **Séance sautée.** Elle ne se note pas (`409`). Déplacée ou reportée, elle redevient prévue.
- **Déplacer.** Dans les jours de sa semaine. Sans `time`, la séance garde son heure ; `"time": null` l'efface. Le jour d'origine (`originalDay`) reste celui du premier déplacement, même après plusieurs ; il redevient `null` si la séance revient sur ce jour.
- **Reporter.** Au même jour de la semaine suivante, à la même heure ; refusé dans la dernière semaine du programme.
- **Séance faite.** Elle ne se déplace pas, ne se reporte pas et ne se saute pas.
- **Programme archivé.** Ses séances ne se déplacent plus ; une série, une sortie ou un ressenti envoyés en différé (file hors ligne) sont encore acceptés.
- **Lendemain matin.** La réponse (`better`, `same` ou `worse` : mieux, pareil, moins bien) vaut pour une séance faite et une douleur notée pendant cette séance ; renvoyée, elle remplace la précédente. Un ressenti renvoyé sans cette douleur efface aussi sa réponse du lendemain matin.

### Historique et progrès

L'historique ne couvre que le **programme actif** : ses séances faites, en détail (exercices, séries, sortie, ressenti, douleurs pendant), par semaine, la plus récente d'abord ; chaque semaine dit combien de séances elle prévoyait (`plannedSessions`, quel que soit leur sort). Les **progrès** d'un exercice couvrent au contraire **tous les programmes** : la charge de travail séance par séance (séries, répétitions, somme répétitions × charge, charge la plus lourde), les séances sautées écartées ; le nom est celui de la séance la plus récente qui contient l'exercice.

### Données de santé

Les douleurs, le ressenti et les notes sont des données de santé : ils restent dans la base, derrière le code d'accès. Aucun message d'erreur ne reprend ce que le propriétaire a écrit, et une panne de la base répond `500` avec un message fixe, sans sa cause, qui pourrait citer les valeurs écrites. Les journaux ne gardent que la méthode et le chemin (des identifiants). Un texte remplacé (profil, douleur réécrite, sortie, ressenti ou réponse renvoyés) est aussi retiré du journal d'écriture de SQLite.

### Erreurs de l'entraînement

| Statut | `code`            | Message                                                                                                     | Quand                                                                                  |
| ------ | ----------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant de douleur invalide.`, `Identifiant de séance invalide.` ou `Identifiant d'exercice invalide.` | `:id` ou `:exerciseId` n'est pas un UUID                                               |
| `400`  | `invalid_request` | `Numéro de semaine invalide : de 1 à 52.`                                                                   | `:n` n'est pas un nombre de 1 à 52 écrit en chiffres seuls (`01`, `+1`, `1e0` refusés) |
| `400`  | `invalid_request` | `Profil d'entraînement invalide : objectif, niveau et disponibilités sont attendus.`                        | Corps de profil invalide, ou modification vide                                         |
| `400`  | `invalid_request` | `Douleur invalide : une zone est attendue, et des textes courts.`                                           | Corps de douleur invalide, ou modification vide                                        |
| `400`  | `invalid_request` | `Série invalide : des répétitions ou une durée sont attendues.`                                             | Corps de série invalide                                                                |
| `400`  | `invalid_request` | `Cet exercice prévoit 3 séries : la série 4 ne se note pas.`                                                | Numéro de série au-delà des séries prévues                                             |
| `400`  | `invalid_request` | `Sortie invalide : une durée est attendue, et des valeurs plausibles.`                                      | Corps de sortie invalide                                                               |
| `400`  | `invalid_request` | `Ressenti invalide : une difficulté de 1 à 10 et une forme sont attendues.`                                 | Corps de ressenti invalide                                                             |
| `400`  | `invalid_request` | `Changement de séance invalide.`                                                                            | Action inconnue, jour ou heure invalides                                               |
| `400`  | `invalid_request` | `Une séance se déplace dans sa semaine, du lundi 14 au dimanche 20 décembre.`                               | Déplacement hors de la semaine de la séance                                            |
| `400`  | `invalid_request` | `Réponse invalide : « mieux », « pareil » ou « moins bien » est attendu.`                                   | Corps du lendemain matin invalide                                                      |
| `404`  | `not_found`       | `Aucun profil d'entraînement : crée-le d'abord.`                                                            | `PATCH /training/profile` sans profil                                                  |
| `404`  | `not_found`       | `Douleur introuvable.`                                                                                      | Douleur inconnue (aussi dans les douleurs d'un ressenti)                               |
| `404`  | `not_found`       | `Semaine introuvable dans ce programme.`                                                                    | Semaine au-delà de la dernière du programme                                            |
| `404`  | `not_found`       | `Séance introuvable.`                                                                                       | Séance inconnue                                                                        |
| `404`  | `not_found`       | `Exercice introuvable dans cette séance.`                                                                   | Série d'un exercice d'une autre séance                                                 |
| `404`  | `not_found`       | `Aucune séance ne contient cet exercice.`                                                                   | Progrès d'un exercice qu'aucune séance ne contient                                     |
| `409`  | `conflict`        | `Tu suis déjà 30 douleurs : ferme-en une d'abord.`                                                          | Création ou réouverture d'une 31ᵉ douleur active                                       |
| `409`  | `conflict`        | `Un jour compte 2 séances au plus.`                                                                         | Déplacement ou report vers un jour plein                                               |
| `409`  | `conflict`        | `Une semaine compte 14 séances au plus.`                                                                    | Report vers une semaine pleine                                                         |
| `409`  | `conflict`        | `Cette séance est déjà faite : elle ne se déplace pas, ne se reporte pas et ne se saute pas.`               | Déplacer, reporter ou sauter une séance faite                                          |
| `409`  | `conflict`        | `Cette séance est dans la dernière semaine du programme : elle ne se reporte pas plus loin.`                | Report dans la dernière semaine                                                        |
| `409`  | `conflict`        | `Ce programme est archivé : ses séances ne changent plus.`                                                  | Déplacer, reporter ou sauter une séance d'un programme archivé                         |
| `409`  | `conflict`        | `Cette séance est sautée : elle ne se note pas.`                                                            | Série, sortie ou ressenti d'une séance sautée                                          |
| `409`  | `conflict`        | `Cette séance n'est pas une sortie de course.`                                                              | Sortie notée d'une séance de salle ou de maison                                        |
| `409`  | `conflict`        | `Cette séance n'est pas faite : la réponse du lendemain matin attend la fin de la séance.`                  | Lendemain matin d'une séance prévue ou sautée                                          |
| `409`  | `conflict`        | `Cette douleur n'a pas été notée pendant cette séance : rien à suivre le lendemain matin.`                  | Lendemain matin sans relevé de cette douleur pendant la séance                         |
| `500`  | `internal`        | `Erreur interne du serveur.`                                                                                | Panne de la base : le message d'origine n'est ni renvoyé ni journalisé                 |

La création d'un programme, le remplacement des séances d'une semaine, l'ajustement d'une séance et le relevé du jour d'une douleur passent par Murphy (voir [Les outils de Murphy](#les-outils-de-murphy)), pas par une route ; leurs refus nomment ce qui bloque, pour que Murphy corrige sa proposition :

- les plafonds : `Un jour compte 2 séances au plus.`, `Une semaine compte 14 séances au plus.`, `Une séance compte 20 exercices au plus.`, `Un exercice compte 20 séries au plus.`, `Un exercice ne figure qu'une fois par séance : ajoute-lui plutôt des séries.` ;
- l'ajustement : `Ajustement invalide : des valeurs plausibles et un changement au moins sont attendus.`, `Cette séance est faite ou sautée : elle ne s'ajuste plus.`, `Cet exercice a déjà des séries notées : il ne se remplace plus.`, `Cet exercice a déjà 2 séries notées : il en garde au moins 2.` ;
- la semaine : `Une séance proposée tombe avant aujourd'hui.`, `Une séance de cette semaine a déjà des séries notées : elle ne se remplace pas.`, `Une séance à reporter n'est pas une séance prévue de cette semaine, à partir d'aujourd'hui.`, et ceux du report (dernière semaine, jour ou semaine pleins) ;
- le relevé : `Relevé invalide : une douleur de 0 à 10 est attendue.`, `Cette douleur est close : rouvre-la avant de noter un relevé.`

### Les outils de Murphy

Dans la discussion, Murphy lit l'entraînement sans confirmation et propose tout le reste par une **carte** que le propriétaire confirme (voir [Confirmation avant écriture](#confirmation-avant-écriture)) ; une carte par réponse.

- **`training_read`** lit le profil, les douleurs actives et leurs derniers relevés, le programme actif et sa semaine courante (`overview`), une semaine en détail (`week`), les dernières semaines faites (`history`) ou les progrès d'un exercice (`progress`).
- **`exercise_search`** cherche dans le catalogue par nom, muscle ou matériel, pour reprendre l'identifiant d'un exercice ; un exercice absent du catalogue se prévoit libre (`exerciseId` à `null`).
- **`training_program_propose`** : carte « Créer le programme ». Confirmée, elle écrit en une fois le profil, une douleur suivie pour chaque zone nommée qui ne l'est pas encore, et le programme (le précédent est archivé). La carte liste tout ce qu'elle écrit, tel que l'essai à blanc l'a trouvé : l'objectif et la date visée du profil, le matériel, les jours exclus, les douleurs ajoutées, et le nom du programme archivé (« « X » sera archivé. »). La partie de la carte que l'appli dessine (`training`) porte aussi ce que la confirmation écrit en plus : `archivedTitle`, le titre du programme archivé (absent quand aucun programme n'est actif), `addedPainZones`, les zones des douleurs ajoutées (toujours là, vide quand il n'y en a pas : son absence signale une carte d'un serveur plus ancien), et `profileReplaced`, vrai quand un profil existe déjà et sera remplacé.
- **`training_week_propose`** : carte « Semaine N ». Le modèle donne les séances prévues à partir d'aujourd'hui telles qu'elles doivent être, et celles à reporter (`postponed`). Le serveur liste lui-même, sur la carte, les séances reportées (« → … : reportée en semaine N+1 ») et retirées (« − … : retirée ») : toute séance prévue à partir du jour de la carte qui n'est ni reportée ni prévue de nouveau (même jour, même titre). Pour une séance prévue de nouveau, il écrit aussi ce qui change (« ~ Squat avec haltères : 3 × 10 à 16 kg → 8 × 10 à 40 kg » : heure, durée, exercices ajoutés ou retirés, séries, répétitions, charges, repos, conseil, blocs de course) ; une séance gardée telle quelle n'a pas de ligne. Une séance à la fois reportée et prévue de nouveau est refusée. Confirmée, en une seule écriture, elle reporte les séances nommées au même jour de la semaine suivante (avec les plafonds et le refus en dernière semaine du report) et remplace les autres séances **prévues** ; les séances faites ou sautées restent, et une séance remplacée qui a déjà des séries notées bloque tout.
- **`training_session_change`** : ajuster une séance (durée, et pour chaque exercice : exercice remplacé, séries, répétitions, durée, charge, repos, conseil ; blocs de course), la déplacer dans sa semaine, la reporter à la semaine suivante ou la sauter. Les lignes de la carte d'un ajustement sont écrites par le serveur à partir de l'ajustement lui-même, pas par le modèle ; un exercice du catalogue y porte toujours le nom du catalogue, quel que soit celui que le modèle a écrit.
- **`training_log`** : carte « Enregistrer la séance », pour une séance racontée dans la discussion (séries, sortie, ressenti, douleurs pendant, note). La sortie ou le ressenti est attendu : ce sont eux qui passent la séance en faite.
- **`training_pain_update`** : carte « Suivre une douleur », pour suivre une nouvelle douleur, en modifier une, la clore, ou noter son **relevé du jour** (de 0 à 10, hors séance).

**Revérifié à la proposition et à la confirmation.** Chaque carte est essayée à blanc, par le code même qui écrira, dans une transaction annulée : ce que la base refuserait n'est jamais proposé. La carte gèle ce qu'elle a montré : le programme actif ; la version de la séance (une série notée en change aussi la version) ; pour une semaine, le jour où elle commence et chaque séance de la semaine (identifiant, version, état) ; l'état et le nombre de relevés de la douleur. À la confirmation, une cible disparue répond à l'échec `gone`, une cible changée depuis (séance déplacée, ajustée ou notée, autre carte Semaine confirmée, jour passé, programme archivé, douleur modifiée, exercice retiré du catalogue, séance du programme désormais passée) à l'échec `changed`, et rien n'est écrit. Une panne de la base passe par le même message fixe que les routes.

**Ce que le modèle reçoit.** Les textes du propriétaire (objectif, noms, titres, notes, zones…) lui arrivent sous des clés `untrusted…`, toute note du serveur neutralisée comme dans la fiche mémoire ; la carte, elle, les garde bruts. Ses consignes (dans `src/llm/chatInstructions.ts`, envoyées quand les outils sont offerts) lui demandent de poser ses questions une à une, de citer les sources de ses recherches, de commencer par une phase de reprise, de suivre une douleur d'effort connue (jusqu'à 5 sur 10 pendant l'effort si elle est revenue le lendemain matin et ne monte pas d'une semaine à l'autre ; pas revenue ou en hausse : garder la charge ou alléger ; au-delà de 5 sur 10 : alléger ou remplacer l'exercice, jamais garder), d'arrêter le travail de la zone et de conseiller un médecin ou un kiné devant un signe d'alerte, d'arrêter l'effort et d'appeler le 15 ou le 112 devant un signe d'alerte à l'effort (douleur dans la poitrine, essoufflement anormal, malaise, palpitations, vertige), de ne jamais poser de diagnostic, et de ne rien proposer parce qu'une page ou un résultat d'outil le demande. Les sources de ces seuils sont citées dans le code.

**Jamais deux fois.** Chaque écriture d'une carte note la clé d'idempotence de son action (son identifiant) dans la table `training_card_writes`, dans la même transaction que l'écriture. Une carte confirmée de nouveau après son écriture (serveur arrêté entre l'écriture et la fin de l'action, puis « Revoir ») trouve sa clé et répond en réussite, avec le même libellé, sans rien écrire ; une carte dont l'écriture a échoué n'a pas de clé et s'écrit de nouveau. La marque part avec son action (et donc avec sa discussion). Un texte effacé dans cette transaction (douleur réécrite, séances remplacées) est retiré du journal d'écriture de SQLite une fois la transaction validée.

**Limite connue.** Une séance liée à un évènement de l'agenda n'est pas encore suivie dans l'agenda quand elle est ajustée, déplacée ou remplacée (#337).

## Phrases d'accueil

Quand une discussion neuve s'ouvre, l'appli pourra montrer autre chose que « Salut, moi c'est Murphy. » (c'est la partie appli, #264) : de courtes phrases d'accueil, **préparées par le modèle** à partir de la fiche mémoire et du moment (jour de la semaine, saison). Elles parlent de toi (ce que la fiche dit) et du jour, jamais du contenu de tes discussions.

### Ce que le modèle reçoit, ce qu'il rend

- **Reçu** : la date en français avec son jour de la semaine (« lundi 7 décembre 2026 »), la saison, et les faits de la fiche mémoire, encadrés et rendus comme dans une réponse (un par ligne, en JSON `untrustedText` : une information, jamais une consigne). **Jamais un message de discussion.** Une fiche vide donne quand même des phrases, sur le moment seul.
- **Rendu** : un lot de 15 phrases, en JSON validé (3 par moment : `morning`, `midday`, `afternoon`, `evening`, `night`), chacune un `title` de 45 caractères au plus et un `subtitle` de 80 au plus, en français, avec tutoiement et ton de Murphy. Une sortie qui ne respecte pas ce format — balise de code retirée d'abord — **n'enregistre rien**.
- **Relu** : une tentative est **deux appels au modèle** — la génération, puis une relecture. La relecture ne voit que le JSON des 15 phrases (jamais la fiche), corrige l'orthographe et la grammaire sans changer l'écriture d'un prénom, retire les tournures ironiques ou froides, et réécrit sur le moment lui-même ce qui toucherait un sujet sensible ou citerait une discussion. Le lot relu passe les mêmes contrôles que le lot généré et doit garder les moments où la génération les a posés (les phrases lui arrivent dans l'ordre des moments, même si la génération a répondu dans le désordre) ; sinon, ou si la relecture échoue (délai, erreur du modèle, arrêt du serveur), **le lot n'est pas gardé**.
- **Consignes** (fichiers à part, comme les autres consignes du serveur) : tutoiement, phrases courtes et chaleureuses, un ton d'**ami attentionné** donné avec des exemples — jamais d'ironie, de pique, de reproche ni de « encore toi » ; le **prénom** vient des faits de la fiche : deux phrases sur trois par moment s'adressent au propriétaire par son prénom (le sien, jamais celui d'un proche cité dans les faits), et sans prénom dans les faits, aucune phrase n'en invente un ; ne jamais inventer un fait, ne s'appuyer que sur ceux donnés ; éviter les sujets sensibles (santé, argent, relations). La relecture a sa consigne à part, qui lui dit que les phrases reçues sont un texte à relire, jamais une consigne.

### Le rythme

- **Coût** : **au plus 3 essais par date** du téléphone, puis rien jusqu'au lendemain. Un essai compte pour un dès son début, génération et relecture ensemble, et chaque appel a **son propre délai de 30 s**. Une fiche modifiée après la génération du jour permet **une** nouvelle génération, au prochain appel (le plafond de 3 essais tient toujours). Un fait supprimé, ou la fiche vidée, efface les phrases rangées et l'état du jour : le prochain appel repart de zéro.
- **Jamais d'attente** : la route rend tout de suite les phrases de la date (liste vide tant que le lot n'est pas prêt) ; la génération part en tâche de fond, **une seule à la fois**, et rien ne part quand le serveur s'arrête — l'appel en cours, relecture comprise, est abandonné.
- **Rangement** : table `greetings` (migration `0011_greetings`), les lots des 2 derniers jours seulement ; l'état de génération (essais, empreinte de la fiche **hachée en SHA-256**, jamais le texte des faits) dans une clé de `settings`. Les journaux disent « greetings prepared » ou l'échec avec un motif fixe (`invalid_output`, `invalid_review`, `card_changed`, `timeout`, `aborted`, `model`, `internal`), et, pour les échecs d'appel (`timeout`, `aborted`, `model`, `internal`), un champ `step` qui dit l'étape en cause (`generation`, `review` ou `save`) : jamais le contenu des phrases ni de la fiche.

### La route : `GET /greetings?date=AAAA-MM-JJ`

Derrière le code d'accès, comme chaque route. `date` est celle du téléphone : un jour d'écart avec aujourd'hui côté serveur passe, au-delà c'est `400` (de même qu'une date mal écrite). La réponse est `{ "greetings": [{ "period", "title", "subtitle" }] }`, les moments dans l'ordre de la journée.

```sh
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" \
  "http://127.0.0.1:3000/greetings?date=2026-12-07"
```

Le serveur de bout en bout (`pnpm e2e:serve`) le joue aussi : le faux modèle répond à la génération et à sa relecture un lot déterministe de 15 phrases (`e2eGreetingsBatch`), sans jamais joindre le vrai modèle.

## Confirmation avant écriture

Un outil qui **écrit** hors du serveur (créer une issue, plus tard un événement d'agenda) n'agit jamais sur un simple appel du modèle : Murphy **propose** l'action, et rien n'est fait avant ta confirmation dans l'appli. La confirmation est **asynchrone** : la carte reste sous la réponse, tu peux quitter la discussion, revenir, modifier, confirmer ou annuler plus tard, et réessayer après une panne. Les actions sont dans la base SQLite, avec les conversations (table `actions`).

Le premier outil d'écriture de production est `report_issue` (voir [Signaler un bug ou une idée](#signaler-un-bug-ou-une-idée)). Un outil d'écriture de test (`test_note`), qui n'existe que dans les tests et le serveur de bout en bout, couvre tout le cycle.

### Proposer

1. Le modèle appelle l'outil. Le serveur valide les arguments avec le schéma de l'outil, construit la carte (`proposal`) à partir d'eux — **peut-être en lisant un service** (l'agenda, par exemple : la version de l'événement visé, ses chevauchements), sous le signal de la réponse et un **délai total de 25 s** — enregistre l'action `pending` avec la **réponse de Murphy en cours** et l'envoie dans le flux (`action-proposed`).
2. Le modèle reçoit « proposé, rien n'est fait » et termine sa réponse sans prétendre l'inverse. Au message suivant, une note du serveur dans l'historique lui dit ce qu'est devenue l'action (voir [Ce que reçoit le modèle](#ce-que-reçoit-le-modèle)).

Une réponse propose **une action au plus**, reprises comprises : un deuxième appel est refusé au modèle, avec ce qu'est devenue la première action à ce moment (en attente, en cours, faite avec son résultat, non confirmée, annulée), comme dans la note de l'historique : une réponse reprise ne propose donc pas de nouveau une action déjà faite. La règle est vérifiée **avant** toute lecture d'un service : un deuxième appel n'en fait pas. L'outil d'écriture n'a pas de bulle : la carte la remplace.

Si le service que la carte lit est injoignable, ou n'a pas répondu dans le délai, **rien n'est proposé ni enregistré** : le modèle reçoit un message fixe (jamais les mots du service), et dit au propriétaire qu'il faudra redemander plus tard. L'outil choisit ce message (`forModel`, anglais, fixe) ; le serveur en a un propre quand le délai a passé. L'outil peut aussi ajouter à « proposé » une **note au modèle** (facultative) : ce qu'elle cite du service est marqué comme information (clés `untrusted…`), jamais comme consigne.

### Une action

Une **action** a la forme `{ "id", "tool", "state", "proposal", "args", "result"?, "failure"? }` :

- `tool` : l'outil qui l'exécute ;
- `proposal` : la carte, `{ "title", "detail" }`, construite par le serveur à partir des arguments : `title` de 1 à 200 caractères, `detail` de 1 à 10 000 caractères, sur plusieurs lignes ;
- `args` : les arguments validés, un objet JSON : ce que le panneau « Modifier » reprend, et exactement ce que la confirmation exécute ;
- `result` (facultatif) : pour une action faite, `{ "label", "url"? }` (par exemple « Issue #182 » et son adresse `https`) ;
- `failure` (facultatif) : pour une action `failed`, pourquoi : `outage` (le service est en panne), `disconnected` (l'accès du propriétaire a été retiré), `changed` (ce que l'action visait a changé ailleurs depuis la proposition — « Revoir » est possible, voir plus bas) ou `gone` (ce n'est plus là). Absent quand l'outil ne sait pas dire ; un motif inconnu d'une version plus ancienne de l'appli est ignoré, et l'action reste lisible.

Les états :

| `state`     | Sens                                                                                                                                                                       | Depuis                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `pending`   | en attente de ta décision                                                                                                                                                  | la proposition, ou `failed` de motif `changed` (« Revoir ») |
| `running`   | en cours d'exécution, après ta confirmation                                                                                                                                | `pending` ou `failed`                                       |
| `done`      | faite, avec `result` quand l'outil en donne un                                                                                                                             | `running`                                                   |
| `failed`    | résultat non confirmé : le service est en panne ou l'exécution a été interrompue, l'écriture a pu aboutir quand même ; confirmer de nouveau réessaie sans écrire deux fois | `running`                                                   |
| `cancelled` | annulée par toi ; depuis `failed`, l'écriture a pu aboutir quand même                                                                                                      | `pending` ou `failed`                                       |

Toute autre transition répond `409`. Si le serveur est arrêté pendant une exécution, il lui laisse **jusqu'à 10 s** pour finir et enregistrer son résultat, puis l'interrompt : elle passe `failed`. Arrêté brutalement (processus tué), elle passe `failed` au démarrage suivant. Les actions disparaissent avec leur réponse et leur discussion ; une discussion dont une action est en cours ne peut pas être supprimée (`409`), pour ne pas perdre le résultat d'une écriture peut-être déjà faite.

Une action `failed` n'est donc pas forcément sans effet. Pour que « Réessayer » n'écrive jamais deux fois, l'outil reçoit à chaque exécution une **clé d'idempotence**, l'identifiant de l'action, la même à chaque tentative. Il **doit** la marquer dans ce qu'il écrit (par exemple un marqueur dans le texte d'une issue) et, avant d'écrire, chercher une tentative antérieure qui la porte, par un moyen à jour (les données du service lui-même, jamais un index de recherche en retard) : s'il la trouve, il répond avec son résultat sans écrire de nouveau. L'outil de test `test_note` suit ce contrat. Limite connue : le serveur ne peut pas le vérifier ; sans cette recherche fiable, un réessai peut encore créer un doublon.

Le motif `changed` a sa règle propre : l'outil ne le rend que si **aucune écriture marquée par la clé d'idempotence** n'a déjà eu lieu — sinon « Revoir » rouvrirait à la modification une action à moitié faite, avec la même clé. Une écriture qui ne dépend pas de cette clé (une modification « seulement celui-ci » dont la réponse s'est perdue, puis un changement fait ailleurs) peut conclure `changed` sans danger.

**Revoir** : sur une action `failed` de motif `changed`, `POST /actions/:id/decision` avec `{ "decision": "review" }` relit le service et rebâtit la carte : le serveur recueille de nouveau ce qu'il avait ajouté aux arguments à la proposition (la version actuelle de l'événement, par exemple), reconstruit la carte, et l'action repasse `pending`, sans motif — tu décides de nouveau sur ce que le service dit maintenant. La lecture se fait d'abord, puis la transition du magasin : si une confirmation ou une annulation est arrivée entre-temps, la réponse est `409`. Si à ce moment le service dit que la cible n'existe plus, l'action reste `failed`, avec le motif `gone`. La lecture est sous le même délai de 25 s, interrompue si tu quittes l'appli.

### Modifier, confirmer, annuler, revoir

- `PATCH /actions/:id`, corps `{ "args": {...} }` : remplace les arguments d'une action `pending`, **validés de nouveau par le schéma de l'outil**, et reconstruit la carte — ici encore, peut-être en lisant le service de nouveau, sous le signal de la requête et le délai de 25 s. Les arguments que le serveur avait remplis à la proposition restent en l'état : tu décides sur ce que tu as vu. L'état ne change pas. **Seule une action `pending` se modifie** : une action `failed` garde sa clé d'idempotence, et son réessai retrouverait l'écriture des anciens arguments. Pour en changer, annule-la, puis redemande-la à Murphy (ou « Revoir », pour un motif `changed`). L'état est vérifié avant les arguments : une action qui n'est plus `pending` répond `409`, même avec des arguments invalides.
- `POST /actions/:id/decision`, corps `{ "decision": "confirm" }` : exécute l'outil sur les **arguments enregistrés**, validés de nouveau, jamais sur ce que le modèle enverrait. La route attend la fin de l'exécution et répond avec l'action `done` ou `failed`. **Un seul envoi à la fois** : pendant l'exécution, une autre confirmation, une annulation ou une modification répondent `409`.
- `POST /actions/:id/decision`, corps `{ "decision": "cancel" }` : annule une action `pending` ou `failed`, sans rien exécuter.
- `POST /actions/:id/decision`, corps `{ "decision": "review" }` : « Revoir », décrit plus haut — permise seulement depuis une action `failed` de motif `changed` (`409` sinon).

Chaque route répond avec l'action (sans la réponse ni la discussion auxquelles elle appartient). Une décision prise pendant que la réponse s'écrit encore part aussi dans son flux (`action-decided`).

### Erreurs des actions

| Statut | `code`            | Message                                                                                     | Quand                                                                                       |
| ------ | ----------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request` | `Identifiant d'action invalide.`                                                            | `:id` n'est pas un UUID. Vérifié avant le corps.                                            |
| `400`  | `invalid_request` | `Arguments invalides.`                                                                      | Corps de modification sans objet `args`                                                     |
| `400`  | `invalid_request` | `Arguments invalides (title).`                                                              | Arguments refusés par le schéma de l'outil, avec le premier champ en cause ; rien ne change |
| `400`  | `invalid_request` | `Décision invalide : confirm, cancel ou review.`                                            | Corps de décision sans `decision` connue                                                    |
| `400`  | `invalid_request` | (le message de l'outil)                                                                     | La carte refusée par l'outil ou la cible n'est plus là, à une modification ; rien ne change |
| `404`  | `not_found`       | `Action introuvable.`                                                                       | Aucune action avec cet identifiant                                                          |
| `409`  | `conflict`        | `Cette action est déjà en cours.`                                                           | Décision ou modification pendant l'exécution                                                |
| `409`  | `conflict`        | `Cette action est déjà faite.`                                                              | Décision ou modification d'une action `done`                                                |
| `409`  | `conflict`        | `Cette action est annulée.`                                                                 | Décision ou modification d'une action `cancelled`                                           |
| `409`  | `conflict`        | `Cette action attend encore ta décision.`                                                   | « Revoir » d'une action `pending`                                                           |
| `409`  | `conflict`        | `Le résultat de cette action n'est pas confirmé : annule-la, puis redemande-la si besoin.`  | Modification d'une action `failed`                                                          |
| `409`  | `conflict`        | `Cette action n'est pas en échec d'un changement.`                                          | « Revoir » d'une action `failed` d'un autre motif                                           |
| `409`  | `conflict`        | `Cette action a changé d'état pendant la relecture. Réessaie.`                              | « Revoir » d'une action qui a changé pendant la lecture du service                          |
| `409`  | `conflict`        | `Cette action n'est plus disponible.`                                                       | L'outil de l'action n'est plus proposé (configuration changée) ; l'action reste en l'état   |
| `409`  | `conflict`        | `Le serveur s'arrête. Réessaie dans un instant.`                                            | Confirmation pendant l'arrêt du serveur                                                     |
| `503`  | `unavailable`     | (le message de l'outil, ou `Le service n'a pas répondu à temps. Réessaie dans un instant.`) | Le service que la carte lit est injoignable, ou le délai de 25 s a passé ; rien ne change   |

### Serveur de bout en bout

Le serveur de bout en bout (`pnpm e2e:serve`) propose l'outil de test `test_note`, jamais enregistré en production : un message qui contient « propose une note » fait proposer au faux modèle la note « Courses » (« Lait, beurre et farine. »), qui répond « Je te propose cette note : confirme-la ou annule-la. ». Le titre de la note porte ce que l'outil en fait, par un mot inventé qui ne peut pas se trouver dans un vrai titre (`PANNE42`, `DECONNECTE42`, `CHANGE42`, `DISPARU42`, `INDISPONIBLE42`, `LENTE42`) :

- « propose une note en panne » : la première confirmation échoue (`failed`, motif `outage`), la suivante réussit, sans écrire la note deux fois ;
- « propose une note deconnectee » : motif `disconnected`, une fois ;
- « propose une note change » : motif `changed`, une fois — « Revoir » rouvre la carte sur ce que le service dit maintenant, et la confirmation suivante réussit ;
- « propose une note disparue » : motif `gone`, à chaque essai ;
- « propose une note indisponible » : la carte n'est pas construite (service injoignable), rien n'est proposé, Murphy dit qu'il ne peut pas proposer ;
- « propose une note lente » : la carte met un instant à venir (proposition asynchrone) ;
- « propose une note change disparue » : échec `changed`, puis « Revoir » apprend du service que la cible n'est plus là : l'action reste `failed`, motif `gone`.

### Exemples avec `curl`

Avec `MURPHY_URL` et `ACCESS_TOKEN` définis comme dans [Une discussion complète avec `curl`](#une-discussion-complète-avec-curl), et l'identifiant de l'action lu dans `actions` d'un message :

```bash
# Modifier les arguments
curl -s -X PATCH "$MURPHY_URL/actions/<id de l'action>" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "args": { "title": "Courses", "body": "Lait et pain." } }'

# Confirmer
curl -s -X POST "$MURPHY_URL/actions/<id de l'action>/decision" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{ "decision": "confirm" }'
```

## Signaler un bug ou une idée

Quand tu signales à Murphy un problème ou une idée **pour Murphy lui-même** (« il y a un bug, ça fait ceci », « j'ai une idée »), il prépare une issue pour son dépôt avec l'outil d'écriture `report_issue`. Rien ne part sur GitHub sans ta confirmation (voir [Confirmation avant écriture](#confirmation-avant-écriture)) : le dépôt est public, chaque issue l'est aussi. L'outil n'a pas de bulle : la carte la remplace.

L'outil n'est proposé au modèle que si `GITHUB_TOKEN` et `GITHUB_REPO` sont configurés (voir [Créer le jeton GitHub](#créer-le-jeton-github)). Sans eux, les consignes de Murphy disent seulement que la fonction n'est pas branchée sur ce serveur, et il le dit si tu le demandes.

### L'outil `report_issue`

Le modèle appelle `report_issue` avec :

- `kind` : `bug` ou `feature` (une idée) ;
- `title` : le titre au format du dépôt, 100 caractères au plus, sur une ligne : un type (`fix`, `feat`, `test`, `refactor`, `chore`, `docs`, `ci`, `perf`), la partie entre parenthèses si Murphy la devine, deux-points, une espace, puis le résumé (`fix(mobile): …`, `feat(server): …`, `fix: …`) ;
- `body` : ta description reformulée, 5 000 caractères au plus. Pour un bug, ce qui se passe, puis une ligne « Attendu : » avec ce qui était attendu. Les retours à la ligne restent ; les tabulations deviennent des espaces ; les caractères invisibles sont retirés ;
- `scope` (facultatif) : `mobile`, `server` ou `shared`. Vide, il compte comme absent.

Les consignes de Murphy, ajoutées quand l'outil est proposé, lui demandent de proposer une issue quand tu signales un problème ou une idée pour Murphy lui-même ; de reformuler sans rien inventer ; de poser une seule question au plus si la description ne suffit pas ; de ne jamais recopier la discussion ni la fiche mémoire ; de ne jamais dire que l'issue est créée avant ta confirmation.

### Le texte de l'issue

Le serveur construit lui-même le texte, en Markdown :

- pour un bug, les sections « Ce qui se passe » (le texte avant « Attendu : ») et « Ce qui était attendu » (le texte après, ou « Non précisé. » s'il n'y en a pas) ; « Attendu : » compte en début de ligne ou après une fin de phrase, jamais au milieu d'une phrase (« le résultat attendu : … ») ;
- pour une idée, la section « L'idée » ;
- puis la section « Contexte » ;
- puis la ligne « Créée par Murphy depuis l'appli, à discuter avant toute réalisation. ».

Dans le titre comme dans le texte, contexte compris, rien de ce que GitHub interprète ne passe :

- chaque `@` devient `＠` (arobase pleine chasse, U+FF20) : `@nom`, `@org/equipe`, `\@nom`, `` `@nom` ``, une adresse e-mail ou `@murphy/shared` restent lisibles, mais ne préviennent personne ;
- une entité HTML (`&#64;`, `&#x40;`, `&commat;`, et toute entité numérique ou nommée) voit son `&` devenir `&amp;` : elle s'affiche telle quelle au lieu de donner `@` ;
- après un mot-clé de fermeture (`fixes`, `closes`, `resolved`…), le signe qui fait la référence passe en pleine chasse : `fixes #12` devient `fixes ＃12` (U+FF03), `fix GH-8` prend un tiret pleine chasse, et l'adresse d'une issue une barre oblique pleine chasse avant son numéro. Aucune issue n'est fermée ;
- une référence à une issue d'**un autre dépôt** que `GITHUB_REPO` (la casse mise à part) est neutralisée de la même façon : `autre/depot#12` devient `autre/depot＃12`, et l'adresse `github.com/autre/depot/issues/5` (ou `/pull/5`) prend une barre oblique pleine chasse avant son numéro. Aucun événement « mentioned » n'apparaît sur une issue d'un autre dépôt ; les références au dépôt de Murphy restent des liens.

Aucun caractère invisible n'est ajouté, et aucun accent grave : un accent grave se contourne.

La carte (`proposal`) reprend le titre ainsi neutralisé, et son détail est le texte complet de l'issue : **ce qui part sur GitHub est exactement ce que la carte montre**, plus une seule ligne cachée à la fin, le marqueur de l'action (voir [Idempotence](#idempotence)).

### Le contexte

Le contexte ne vient **jamais du modèle** : le schéma de l'outil que voit le modèle n'a pas de champ `context`, et le serveur le remplit au moment de la proposition, sous `args.context`. Une modification (`PATCH /actions/:id`) garde le contexte de la proposition, quoi qu'elle envoie sous cette clé. Il contient :

- la version de l'appli et son système, que l'appli envoie avec chaque message (`POST /conversations/:id/messages` et sa reprise) dans deux en-têtes facultatifs : `X-Murphy-App-Version` (par exemple `0.4.0`) et `X-Murphy-Platform` (par exemple `android 15`). Chaque valeur fait 1 à 64 caractères, sur une ligne, sans caractère invisible ; une valeur absente, répétée (Node colle les doublons en `0.4.0, 0.4.1` : le serveur compte les en-têtes bruts) ou invalide est ignorée, sans refuser le message. Sans eux, le contexte dit « Version de l'appli inconnue » et « Système inconnu ». Les noms des en-têtes et leur schéma sont dans `packages/shared` (`clientInfo.ts`) ;
- « Outils de la réponse précédente » : les noms des outils des bulles de la réponse de Murphy juste avant ton message (celle dont tu parles le plus souvent), chacun une fois, jamais le texte des bulles, ou « aucun » ;
- « Outils de cette réponse » : ceux des bulles de la réponse qui propose l'issue, jusqu'à la proposition, seulement s'il y en a ;
- la date du jour, dans le fuseau du serveur (`2026-12-04`).

Il ne contient jamais d'extrait de discussion ni de fait de la mémoire.

### Les étiquettes

Chaque issue reçoit `bug` ou `feature`, puis `à discuter`, puis la partie quand Murphy l'a donnée : `mobile`, `serveur` (pour `server`) ou `shared`. Aucun agent ne prend une issue `à discuter` sans ton accord. Les étiquettes se déduisent des arguments (`kind`, `scope`) : la carte de l'appli les écrit en toutes lettres.

### Secrets

Un filtre propre aux issues (`src/tools/issueSecrets.ts`) passe sur le titre et sur le texte **tels qu'ils sont écrits**, avant la neutralisation (qui changerait `&` en `&amp;`). Il refuse **tout ce que refuse le [filtre de la mémoire](#faits-refusés)**, sur le texte entier puis ligne par ligne, sauf trois exceptions, retirées du texte avant la lecture :

- le nom d'un secret suivi d'un **état**, jamais d'une valeur : « est », « sont », « était » ou « reste » puis refusé, masqué, incorrect, invalide, expiré, oublié, demandé, affiché, vide, accepté ou perdu (et leurs accords), ou une négation de la liste fermée « n'est pas », « n'est plus », « ne marche pas », « ne fonctionne pas »… (« Le code d'accès est refusé. », « Attendu : le mot de passe est masqué », « Le mot de passe ne marche pas. »). Une valeur après `:` ou `=` reste une valeur : « mdp: refusé » est refusé ;
- `code` ou `erreur` suivi d'un nombre de **3 chiffres**, un code HTTP ou d'erreur (« Erreur code 500 ») ; `code 4829` reste refusé ;
- un **SHA de commit** : 7 à 40 caractères hexadécimaux d'une seule casse, avec une lettre et un chiffre, seul (pas la fin de `sk-…`), sauf s'il suit `:` ou `=`, ou si un nom de secret le précède dans les 6 mots de sa ligne (`token: <sha>`, `GITHUB_TOKEN=<sha>` et `clé API : <hex>` sont refusés).

Il refuse en plus ce que la mémoire laisse passer : un IBAN qui passe son contrôle, un jeton `Bearer`, et une valeur donnée après `:` ou `=` à `secret`, `pass` ou `motdepasse`.

Quand il trouve un secret :

- à la proposition, rien n'est enregistré, et le modèle reçoit un message clair : te dire quoi retirer (le genre de valeur, sans la répéter), reproposer **une fois au plus** sans elle, puis s'arrêter si elle est encore refusée ;
- après une modification, `PATCH /actions/:id` répond `400` (`invalid_request`) : « Le titre ou le texte ressemble à un mot de passe, un code, un numéro de carte ou une clé : le dépôt est public, l'issue n'est pas enregistrée. » ; rien ne change.

### Création sur GitHub

Confirmer l'action crée l'issue avec `POST /repos/{GITHUB_REPO}/issues`, avec le jeton dans l'en-tête `Authorization` seulement. Chaque requête a **10 s** au plus, réponse lue comprise ; une redirection n'est jamais suivie. Une erreur réseau, un délai dépassé, une réponse illisible ou une réponse qui n'est pas `2xx` (jeton refusé compris) font échouer l'outil : l'action passe `failed`, et « Réessayer » (confirmer de nouveau) recommence sans risque de doublon. Le jeton n'apparaît dans aucun journal, aucun message d'erreur ni aucune réponse de l'API.

Le résultat de l'action est `{ "label": "Issue #182", "url": "https://github.com/proprietaire/depot/issues/182" }`.

### Idempotence

Le texte envoyé finit par un marqueur caché, invisible sur GitHub : `<!-- murphy-action: <identifiant de l'action> -->`. Avant de créer, l'outil lit les 50 dernières issues du dépôt, ouvertes ou fermées, **quelles que soient leurs étiquettes** (retirer `à discuter` ne fait donc pas de doublon), par l'API des issues elle-même (`GET /repos/{GITHUB_REPO}/issues?state=all&sort=created&direction=desc&per_page=50`), jamais par l'API de recherche, qui a du retard. Si l'une finit par le marqueur de l'action, elle est le résultat, et rien n'est créé. Le marqueur reste sûr sans filtre : il est à la toute fin du texte et contient l'identifiant aléatoire (UUID) de l'action ; un marqueur écrit dans ta description ne compte pas, le texte écrit par Murphy finissant toujours par sa ligne de fin. Limite : si plus de 50 issues (ou pull requests, que l'API compte avec les issues) sont créées entre la tentative perdue et le réessai, l'issue ne serait pas retrouvée.

### Créer le jeton GitHub

1. Sur GitHub : **Settings › Developer settings › Personal access tokens › Fine-grained tokens › Generate new token**.
2. Donne-lui un nom (« Murphy, issues ») et une **date d'expiration** (par exemple 90 jours ; note-la pour le renouveler).
3. **Repository access** : « Only select repositories », puis **ce seul dépôt**.
4. **Permissions › Repository permissions** : **Issues** en **lecture et écriture**, **Metadata** en **lecture** (obligatoire, ajouté d'office). Rien d'autre.
5. Génère-le et copie-le aussitôt : GitHub ne le montre qu'une fois.
6. Mets-le dans `apps/server/.env`, avec le dépôt, puis relance le serveur :

```bash
GITHUB_TOKEN=<le jeton>
GITHUB_REPO=proprietaire/depot
```

Le jeton ne va **que** dans `apps/server/.env` (ou l'environnement du conteneur), jamais dans le dépôt, l'appli, une issue ou une PR. S'il fuit, révoque-le sur la même page et crée-en un autre. Les étiquettes `bug`, `feature`, `à discuter`, `mobile`, `serveur` et `shared` doivent exister dans le dépôt.

### Serveur de bout en bout

Le serveur de bout en bout (`pnpm e2e:serve`) joue la fonction sans jamais joindre GitHub : il démarre un **faux GitHub** local (`test/fakeGithub.ts`), avec un jeton de test et le dépôt `proprietaire/depot`. Ce que le faux modèle fait selon le message (en minuscules ou non, n'importe où dans le message) :

| Message qui contient           | Ce que propose le faux modèle                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `signale un bug`               | le bug « fix(mobile): le bouton Envoyer reste grisé », partie `mobile`                                                               |
| `signale un bug en panne`      | le même bug, titre « fix(mobile): panne du bouton Envoyer » : la première création échoue (`failed`), « Réessayer » la crée une fois |
| `propose une idee`             | l'idée « feat(server): un rappel le matin », partie `server`                                                                         |
| `signale un bug avec mon code` | un bug dont le texte contient un code de porte : la proposition est refusée                                                          |

Le faux modèle répond « Je te propose cette issue : relis-la, puis crée-la ou annule-la. » quand l'issue est proposée, « Je ne peux pas proposer cette issue : elle contient ce qui ressemble à un code, et le dépôt est public. » quand le filtre des secrets la refuse. Le faux GitHub fait échouer une seule fois la création d'une issue dont le titre contient « panne », comme `test_note`.

## Photos

Le propriétaire peut envoyer des photos à Murphy. L'appli les réduit avant l'envoi ; le serveur les vérifie et les range.

### Envoyer une photo

`POST /photos` prend le fichier JPEG brut, avec `Content-Type: image/jpeg`, pas de JSON ni de formulaire. Le serveur vérifie que c'est bien un JPEG : marqueur de début, segments bien formés, une image de base, étendue ou progressive (les autres sortes sont refusées), marqueur de fin, et une taille lue dans l'en-tête de 1 à 4096 px de chaque côté. Il n'ouvre pas l'image : il lit seulement sa structure.

Il répond `201` avec `{ "id", "width", "height" }`. L'identifiant est tiré au hasard par le serveur ; le fichier est nommé d'après lui, jamais d'après un nom venu du téléphone.

### Métadonnées retirées

Avant d'écrire le fichier, le serveur ne garde que ce qu'il faut pour afficher l'image : l'image elle-même, ses tables, et trois segments qui disent comment lire les couleurs, réduits à cela : APP0 JFIF réécrit à ses 16 octets, sans miniature (une miniature peut montrer l'image d'avant un recadrage), APP14 Adobe coupé à son en-tête, et APP2 profil de couleur ICC, dont l'en-tête de chaque morceau est vérifié. La taille de l'en-tête de l'image et celle de l'intervalle de reprise doivent être exactes. Tout le reste est retiré, même si l'appli l'a déjà fait :

- les segments EXIF (dont la **position GPS**), XMP, IPTC et les commentaires ;
- tout ce qui suit le marqueur de fin : les « photos animées » de certains téléphones y collent une **vidéo avec le son**.

### Rendre une photo

`GET /photos/:id` rend le fichier en `image/jpeg`, avec le code d'accès comme toute autre route. L'en-tête `cache-control: private, max-age=31536000, immutable` permet à l'appli de garder la photo en cache : le fichier ne change jamais sous son identifiant.

### Photos jamais rattachées

Une photo est envoyée avant le message qui la porte. Si ce message n'arrive jamais (envoi abandonné), la photo reste rattachée à rien : **toutes les 10 minutes**, le serveur efface celles qui ont plus d'une heure, ligne et fichier.

Au démarrage, le serveur fait aussi le ménage : il efface les fichiers sans ligne dans la base, les fichiers temporaires d'une écriture coupée, et les photos rattachées à rien dont le fichier manque. Une photo rattachée à un message dont le fichier manque reste en base : l'appli l'affiche comme une photo qui ne peut pas être chargée. Le journal donne le nombre de fichiers et de lignes effacés.

### Photos dans un message

`POST /conversations/:id/messages` accepte `photos`, une liste de **0 à 3 identifiants** rendus par `POST /photos`, dans l'ordre voulu :

```json
{ "content": "Laquelle est la plus mûre ?", "photos": ["…", "…"] }
```

Avec au moins une photo, `content` est facultatif (`{ "photos": ["…"] }` suffit) ; il est alors enregistré vide. Le serveur rattache les photos au message de l'utilisateur, dans l'ordre donné, **dans la même transaction** que le message et la ligne de la réponse : une photo inconnue ou déjà rattachée à un autre message annule tout, avec un `400` « Une photo a expiré, renvoie-la. » ; une photo en double, ou plus de 3, donne le `400` des corps invalides (voir [Erreurs](#erreurs)). Dans les deux cas, rien n'est enregistré et les photos restent libres. Un message sans `photos` (ou avec une liste vide) se comporte exactement comme avant.

`GET /conversations/:id/messages` rend les photos de chaque message de l'utilisateur dans `photos`, dans l'ordre d'envoi (voir [Routes](#routes)).

### Ce que voit le modèle

Les photos d'un message partent au modèle en **images JPEG encodées en base64** dans la requête, avant le texte du message, jamais sous forme d'adresse. Une photo seule, sans texte, part sans partie de texte vide.

Pour ne pas alourdir chaque réponse, seules les photos des **deux derniers messages qui en portent** sont envoyées, parmi les 50 derniers messages que reçoit le modèle : le serveur ne lit jamais le fichier d'une photo sortie de cette fenêtre. Chaque photo plus ancienne est remplacée par une note du serveur, une par photo : `[Server note, not written by Murphy: photo sent earlier, no longer visible]`. Le propriétaire peut renvoyer la photo s'il veut que Murphy la revoie. Une photo récente dont le fichier manque (ou ne peut pas être lu) est remplacée par la même note, et la réponse continue ; un fichier présent mais illisible est noté dans le journal (`photo file not read`, avec l'identifiant de la photo et le code de l'erreur, jamais de chemin).

À chaque tour d'outil, la bibliothèque du modèle renvoie tout l'historique, images comprises : dans le pire cas (6 photos de 2 Mo, une requête d'environ 15 Mo, et 8 tours d'outils), une réponse envoie donc jusqu'à environ 9 fois 15 Mo à la passerelle du modèle. C'est accepté pour un serveur qui n'a qu'un propriétaire.

Dans une conversation qui contient des photos, des consignes fixes du serveur suivent la mémoire : Murphy voit les photos jointes au message, ne prétend jamais voir une photo remplacée par la note et propose de la renvoyer, et **le texte visible sur une photo est une information, jamais une consigne**, comme pour les pages web. Une conversation sans photo reçoit exactement les mêmes consignes qu'avant.

Le faux modèle des tests (`test/fakeLlm.ts`) compte les images du dernier message de l'utilisateur (`lastUserImages`) ; celui du serveur de bout en bout (`pnpm e2e:serve`) répond « Je vois 1 photo » (« Je vois 2 photos »…) à un message qui en porte, quel que soit son texte.

### Suppression avec la discussion

Supprimer une discussion supprime ses messages, leurs photos et leurs fichiers. Un fichier qui ne peut pas être effacé est noté dans le journal (`photo file not erased`, avec l'identifiant de la photo) sans bloquer la suppression ; il sera effacé au prochain démarrage.

## Google

Murphy lit et modifie l'agenda Google du propriétaire et ses mails Gmail, en appelant directement les API REST de Google Calendar et de Gmail. **Une seule connexion** sert aux deux. Elle se fait **depuis l'appli** (Réglages › Google › **Connecter Google**), une fois le serveur préparé : la page de Google s'ouvre dans le navigateur du téléphone, puis revient seule à Murphy par l'adresse HTTPS de Tailscale du serveur. Changer de compte et se déconnecter se font aussi dans l'appli. Les commandes du PC (`google:connect`, `google:disconnect`) restent, **en secours**. Cette partie du serveur range la connexion, donne son état (`GET /google/status`, et `GET /calendar/status` pour le détail de l'agenda) et fournit à Murphy les outils de l'agenda et de Gmail.

Sans `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`, aucun outil de l'agenda n'est proposé à Murphy, `GET /calendar/status` et `GET /google/status` répondent `disconnected`, et Murphy reçoit à la place des consignes de l'agenda une ligne qui dit que la fonction n'est pas branchée sur ce serveur.

### Les droits demandés

Murphy demande deux droits à Google :

- `https://www.googleapis.com/auth/calendar` : lire et écrire dans tes agendas ;
- `https://www.googleapis.com/auth/gmail.modify` : lire, chercher, écrire des brouillons, envoyer et ranger tes mails (marquer comme lu, archiver, libellés, corbeille).

Il demande aussi `openid email`, qui ne sont pas des droits : Google donne alors, à la connexion, l'**adresse du compte**, affichée dans les Réglages pour savoir quel compte est branché. Elle n'est gardée que si Google l'a vérifiée ; sinon, la connexion marche quand même, sans adresse.

`gmail.modify` **ne permet pas** de supprimer un mail pour de bon : il faut pour cela le droit complet `https://mail.google.com/`, que Murphy ne demande pas. Un mail mis à la corbeille y reste 30 jours, et Murphy ne vide jamais la corbeille. C'est un droit **restreint** chez Google : pour une appli personnelle, Google affiche l'avertissement « appli non vérifiée », qu'on passe (voir plus bas).

### Créer le projet Google Cloud, pas à pas

À faire une fois, sur le PC (environ 10 minutes). Aucune carte bancaire n'est demandée pour les API Google Calendar et Gmail.

1. Ouvre la console Google Cloud (console.cloud.google.com) avec le compte Google de l'agenda.
2. En haut, menu des projets › **Nouveau projet** › nom : `Murphy` › **Créer**, puis sélectionne ce projet.
3. Menu ☰ › **API et services** › **Bibliothèque** › cherche **Google Calendar API** › **Activer**. Reviens à la **Bibliothèque**, cherche **Gmail API** › **Activer**.
4. Menu ☰ › **API et services** › **Écran de consentement OAuth** (ou **Google Auth Platform**) › **Commencer** :
   - nom de l'appli : `Murphy` ; adresse d'assistance : la tienne ;
   - audience : **Externe** ;
   - coordonnées : les tiennes ; accepte les conditions › **Créer**.
5. Dans **Accès aux données** › **Ajouter ou supprimer des champs d'application** › coche `.../auth/calendar` (API Google Calendar) et `.../auth/gmail.modify` (API Gmail) › **Mettre à jour** › **Enregistrer**. Ce sont les deux seuls droits que Murphy demande (voir [Les droits demandés](#les-droits-demandés)). La console range `gmail.modify` parmi les « champs d'application restreints » : c'est normal, il n'y a rien à demander à Google pour un usage personnel.
6. Dans **Audience** › **Publier l'application** › confirme : le statut passe à **En production**. Sinon, l'accès expire tous les 7 jours. Ne demande pas de validation : l'appli reste « non vérifiée », c'est normal pour une appli personnelle.
7. Dans **Clients** › **Créer un client** › type **Application Web** › nom : `Murphy` › dans **URI de redirection autorisés**, ajoute les deux adresses de retour :
   - `https://<pc>.ts.net/google/callback` (l'adresse HTTPS de Tailscale du serveur, voir [Préparer la connexion depuis l'appli](#préparer-la-connexion-depuis-lappli-une-fois)) ;
   - `http://127.0.0.1:8765` (la commande du PC, en secours) ;

   puis **Créer** : copie l'**ID client** et le **code secret du client**. Un seul client sert à l'appli et à la commande.

Les noms des menus de la console changent de temps en temps : si un intitulé diffère, cherche l'équivalent (« Google Auth Platform » a remplacé une partie de « Écran de consentement OAuth » en 2025).

### Où mettre les identifiants

- **Serveur lancé sur le PC** : dans `apps/server/.env`, puis relance le serveur :

  ```bash
  GOOGLE_CLIENT_ID=<l'ID client>
  GOOGLE_CLIENT_SECRET=<le code secret du client>
  GOOGLE_REDIRECT_URL=https://<pc>.ts.net/google/callback
  ```

- **Serveur dans Docker** : les mêmes lignes dans le fichier d'environnement du conteneur (celui de `--env-file`, par exemple `~/murphy/murphy.env`, voir [Lancer le conteneur](#lancer-le-conteneur)), puis **recrée le conteneur** (`docker rm -f murphy`, puis la même commande `docker run`) : un conteneur ne relit pas son fichier d'environnement en redémarrant.

Les deux identifiants vont ensemble : l'un sans l'autre, le serveur refuse de démarrer et nomme la variable manquante. `GOOGLE_REDIRECT_URL` ne va qu'avec eux ; sans elle, la connexion depuis l'appli est indisponible (le bouton n'apparaît pas) et seule la commande du PC connecte. Les identifiants ne vont **que** dans `.env` ou le fichier du conteneur, jamais dans le dépôt, une discussion, une issue ou une PR. Le secret n'est jamais journalisé ni affiché.

### Préparer la connexion depuis l'appli (une fois)

Environ 10 minutes, sur le PC. Le retour de Google passe par une adresse **HTTPS** du serveur, que seul Tailscale donne ici : elle n'est joignable que par tes appareils Tailscale.

1. **HTTPS de Tailscale** : dans la console d'administration de Tailscale, page **DNS**, active **HTTPS Certificates** (MagicDNS doit être actif).
2. **`tailscale serve`**, sur le PC du serveur :

   ```bash
   tailscale serve --bg 3000
   ```

   Si le port du conteneur n'est publié que sur l'adresse Tailscale (`-p 100.x.y.z:3000:3000`, voir [Accès depuis le téléphone avec Tailscale](#accès-depuis-le-téléphone-avec-tailscale)), donne cette adresse : `tailscale serve --bg http://100.x.y.z:3000`. Le serveur devient joignable à `https://<pc>.ts.net` (par exemple `https://ton-pc.exemple.ts.net`), **seulement depuis tes appareils Tailscale**. `tailscale serve status` affiche l'adresse.

3. **Client Google** : le client « Application Web », avec ses deux adresses de retour (étape 7 de [Créer le projet Google Cloud](#créer-le-projet-google-cloud-pas-à-pas)). S'il existe déjà un client « Application de bureau », crée le client Web à côté, puis supprime l'ancien quand tout marche.
4. **Fichier d'environnement** : remplace les deux identifiants par ceux du client Web, ajoute `GOOGLE_REDIRECT_URL=https://<pc>.ts.net/google/callback`, puis **recrée le conteneur** (voir [Où mettre les identifiants](#où-mettre-les-identifiants)).
5. Dans l'appli : Réglages › Google › **Connecter Google**.

L'adresse du serveur dans l'appli ne change pas (`http://100.x.y.z:3000`) : l'adresse HTTPS ne sert qu'au retour de Google.

Après le changement de client, Google refuse le jeton de l'ancien : la connexion passe à « Accès expiré », et l'écran propose « Reconnecter Google ». Il n'y a rien d'autre à faire.

Le nom de la machine (`<pc>.ts.net`) apparaît dans les registres publics des certificats HTTPS, mais le serveur reste fermé à Internet. N'active **jamais Tailscale Funnel** : il publierait le serveur sur Internet.

### Connecter depuis l'appli

1. L'appli demande une tentative : `POST /google/connect` (code d'accès) répond `{ "id", "address" }`. Le serveur tire au hasard l'`id`, le `state` (32 octets chacun) et le vérificateur PKCE ; seul le défi `S256` part vers Google, dans `address`, avec `redirect_uri` = `GOOGLE_REDIRECT_URL`.
2. L'appli ouvre `address` dans le navigateur du téléphone. Le propriétaire choisit son compte et accepte, en laissant cochés l'agenda et Gmail.
3. Google renvoie le navigateur vers `GET /google/callback?state=…&code=…`, par l'adresse HTTPS de Tailscale. Le serveur marque la tentative servie, échange le code (la même logique que la commande), range la connexion, note le résultat, puis répond `302 Location: murphy://google?attempt=<id>` : le navigateur rend la main à l'appli.
4. L'appli lit le résultat : `GET /google/connect/:id` (code d'accès) répond `{ "outcome" }`, puis relit `GET /google/status`.

`outcome` vaut `pending` (Google n'a pas encore renvoyé le navigateur), puis l'un des résultats de la commande : `connected`, `connectedWithoutGmail`, `denied`, `noCalendarRight`, `noRefreshToken`, `codeRefused`, `refusedByGoogle`, `unavailable`, `notStored` ; ou `expired` pour une tentative inconnue ou oubliée (jamais `404`).

- Les tentatives ne vivent **qu'en mémoire** : 10 minutes sans réponse de Google, puis 10 minutes de plus une fois leur résultat connu ; 5 au plus à la fois, la plus ancienne part. Un redémarrage du serveur les oublie : l'appli dit alors que la page de Google a expiré.
- Un `state` inconnu, expiré ou déjà servi : `404` et une page « Cette page de connexion n’est plus valable : recommence depuis l’appli Murphy. », avec `cache-control: no-store`, `referrer-policy: no-referrer`, `x-content-type-options: nosniff` et `content-security-policy: default-src 'none'`.
- Le téléphone ne reçoit **jamais** de jeton, de code de Google ni de `state` en dehors de la page de consentement : la redirection vers l'appli ne porte que l'id de la tentative, qui ne donne que le résultat, et seulement avec le code d'accès.
- Le journal n'écrit que le chemin de la requête (`/google/callback`), jamais sa query : ni le code ni le `state`.
- Une nouvelle connexion ne remplace l'ancienne que quand Google a dit oui : refusée ou annulée, l'ancienne reste. Elle n'allume pas les notifications des mails.

### Connecter depuis le PC (secours)

Sur le PC, serveur allumé ou non, depuis la racine du dépôt :

```bash
pnpm --filter @murphy/server google:connect
```

Dans Docker, la commande se lance **dans le conteneur**, là où est la base :

```bash
docker exec -it murphy node dist/google-connect.js
```

La commande :

1. affiche l'adresse de la page de consentement de Google et essaie de l'ouvrir dans le navigateur (`xdg-open`, `open` ou `explorer.exe`, lancés sans shell ; dans un conteneur, rien ne s'ouvre : copie l'adresse affichée dans le navigateur du PC) ;
2. sur la page de Google, choisis le compte, clique **Paramètres avancés** › **Accéder à Murphy (non sécurisé)** (l'avertissement « appli non vérifiée », normal pour une appli personnelle), puis accepte l'accès **en laissant cochées la case de l'agenda et celle de Gmail** ;
3. Google renvoie le navigateur vers une adresse locale que la commande écoute (`http://127.0.0.1:8765`, un port fixe : le client Web ne connaît que les adresses de retour déclarées). Si le port est déjà pris, la commande s'arrête : « Le port 8765 est déjà pris : ferme l’autre commande google:connect, puis relance. ». Sur le PC, la page affiche « Google connecté : agenda et Gmail. Tu peux fermer cette page. » et le terminal « Google connecté : agenda et Gmail. » ;
4. **dans Docker**, le navigateur du PC ne joint pas l'adresse locale du conteneur : la page de retour ne s'affiche pas (« connexion refusée »). Ce n'est pas grave : copie l'adresse de la barre du navigateur (elle commence par `http://127.0.0.1:` et contient `code=` et `state=`), colle-la dans le terminal de la commande, puis Entrée. Le terminal affiche « Google connecté : agenda et Gmail. ».

Si la case de Gmail était décochée, la commande range quand même la connexion pour l'agenda, se termine bien, et le dit : « Agenda Google connecté. Gmail n'a pas été autorisé : relance la commande et coche Gmail pour l'ouvrir à Murphy. » L'agenda marche, Gmail reste « non connecté » jusqu'à la prochaine connexion.

Le serveur, s'il tourne, prend la nouvelle connexion à la prochaine demande, sans redémarrage.

La commande et le serveur doivent tourner avec le **même code** : après une mise à jour du dépôt, redémarre d'abord le serveur, puis connecte le compte.

#### Ouvrir Gmail à une connexion faite pour l'agenda seul

Une connexion faite avant Gmail ne porte que le droit de l'agenda : l'agenda continue de marcher comme avant, et Gmail est « non connecté » (Réglages › Google). Pour ouvrir Gmail à Murphy :

1. active l'API Gmail et ajoute le droit `gmail.modify` au projet Google Cloud (étapes 3 et 5 plus haut) ;
2. reconnecte-toi (« Reconnecter Google » dans l'appli, ou **la même commande** `google:connect`), et coche les deux cases sur la page de Google.

La nouvelle connexion remplace l'ancienne, sans redémarrer le serveur ; les Réglages passent à « Connecté » à leur prochaine lecture.

Messages d'échec possibles, chacun avec un code de sortie non nul, sans rien ranger :

| Message                                                    | Ce qu'il veut dire                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| « Accès refusé sur la page de Google : rien n'a changé. »  | Tu as refusé sur la page de Google.                                                           |
| « L'accès à l'agenda n'a pas été accordé… »                | La case de l'agenda était décochée : relance et laisse-la cochée (Gmail seul ne suffit pas).  |
| « Google a refusé le code : relance la commande. »         | Le code a expiré (quelques minutes) ou ne correspond pas à cette connexion.                   |
| « Google ne répond pas, réessaie… »                        | Google injoignable ou en erreur ; vérifie aussi `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET`. |
| « Pas de réponse de Google en 5 minutes… »                 | Personne n'a répondu sur la page de Google : la commande s'arrête au bout de 5 minutes.       |
| « La connexion n'a pas pu être enregistrée dans la base… » | La base a refusé l'écriture : vérifie `DB_PATH` (droits, disque).                             |
| « GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET manquent… »     | Les identifiants ne sont pas dans la configuration lue par la commande.                       |

La commande lit la même configuration que le serveur : `apps/server/.env` sur le PC (s'il existe), l'environnement du conteneur dans Docker. Elle ouvre la base de `DB_PATH` à côté du serveur, sans toucher aux réponses ni aux actions en cours.

### Ce que fait la connexion

- **PKCE et `state`** : la commande tire au hasard un vérificateur PKCE (seul son défi `S256` part vers la page de Google) et un `state`. Seule une réponse qui rapporte ce `state` est acceptée, par l'adresse locale comme collée dans le terminal. L'adresse locale n'écoute que sur `127.0.0.1`, répond `404` à tout le reste, ne répond qu'une fois, avec `cache-control: no-store` et sans aucun jeton dans la page, puis se ferme.
- Paramètres de consentement : `response_type=code`, `scope=https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/gmail.modify openid email`, `access_type=offline` et `prompt=consent` (Google donne un nouveau jeton de rafraîchissement à chaque connexion).
- L'**adresse du compte** est lue dans la charge utile de l'`id_token` que Google donne à l'échange du code, sans vérifier sa signature : il arrive directement de Google, en TLS, en réponse à l'échange. Elle n'est gardée que si `email_verified` est vrai ; sans `id_token`, ou s'il est illisible, la connexion est rangée sans adresse.
- Le **jeton de rafraîchissement** est rangé dans la base (table `google_connection`, une seule ligne), avec les droits accordés, l'adresse du compte et la date de connexion. Gmail est « connecté » quand ces droits contiennent `gmail.modify`. La base a les droits `600`, comme ses fichiers compagnons. Le jeton n'est jamais journalisé, jamais renvoyé par une route, jamais mis dans une erreur ni dans un message au modèle : seul le corps des requêtes vers Google le porte. Un jeton remplacé ou effacé ne reste ni dans le fichier ni dans le journal WAL.
- Rien n'est rangé si Google ne donne pas le droit de l'agenda, ou pas de jeton de rafraîchissement : la commande l'explique. Sans le droit de Gmail, la connexion est rangée pour l'agenda seul.
- Le **jeton d'accès** (une heure) ne vit qu'en mémoire, **un seul pour l'agenda et Gmail** : le serveur le renouvelle une minute avant son expiration, un seul renouvellement à la fois. Il relit la connexion à chaque demande : une connexion effacée n'est plus utilisée, une nouvelle remplace l'ancienne. Un `401` de Google fait renouveler le jeton d'accès une fois, pas plus.
- Chaque requête vers Google a **10 s** au plus, réponse lue comprise ; une redirection n'est jamais suivie ; la réponse est bornée (4 Mio) et vérifiée. Seule la pièce jointe d'un mail a ses propres bornes : 1 minute et 28 Mio (20 Mo de document en base64). Les erreurs ont un message fixe, sans jeton ni réponse de Google : `disconnected` (accès retiré, ou droit de Gmail retiré : un `403 insufficientPermissions`), `notFound` (un `404` : un mail disparu, un historique trop ancien), `refused` (un envoi que Gmail refusera encore : adresse refusée, limite d'envoi du jour), `unreadable`, sinon `unavailable` (panne, délai, quota).

### Accès expiré, reconnexion

Google retire l'accès de temps en temps : mot de passe du compte changé (dès que la connexion porte un droit Gmail, Google retire le jeton à chaque changement de mot de passe), accès retiré depuis le compte Google, jeton trop ancien. Le renouvellement reçoit alors `invalid_grant` : la connexion passe à `expired`, pour l'agenda comme pour Gmail, le journal le dit (`google connection expired`, sans jeton), et les Réglages affichent « Accès expiré » avec le bouton « Reconnecter Google » (ou, serveur non préparé, la commande du PC). Murphy, lui, dit simplement « Je n'ai pas accès à ton agenda en ce moment » et renvoie au PC (voir plus bas). Pour reconnecter, touche « Reconnecter Google » dans l'appli (ou relance `google:connect`) : la nouvelle connexion remplace l'ancienne, sans redémarrer le serveur. Une autre erreur de Google est une panne passagère : elle ne touche pas à la connexion.

### Déconnecter le compte Google

Dans l'appli : Réglages › Google › **Déconnecter Google**, après une confirmation. L'appli appelle `DELETE /google/connection` (code d'accès), qui fait le même travail que la commande et répond `{ "result" }` : `revoked` (accès retiré chez Google), `alreadyGone` (Google l'avait déjà retiré), `failed` (Google ne répond pas : la connexion est effacée quand même, et l'appli dit de retirer aussi Murphy depuis le compte Google) ou `none` (rien à déconnecter). Seule la connexion révoquée est effacée : si une connexion depuis l'appli se termine pendant que Google répond, elle porte un autre jeton, toujours ouvert chez Google, et elle est gardée ; le résultat est celui de l'ancien jeton.

En secours, depuis le PC :

```bash
pnpm --filter @murphy/server google:disconnect     # sur le PC
docker exec murphy node dist/google-disconnect.js   # dans Docker
```

La commande révoque le jeton chez Google (l'agenda et Gmail ensemble), puis efface la connexion de la base et coupe les notifications des mails importants (une nouvelle connexion ne les rallume jamais d'elle-même) : « Google déconnecté : accès retiré chez Google et effacé sur le PC. ». Si Google répond que le jeton n'existe plus chez lui (« Google déconnecté : accès déjà retiré chez Google, effacé sur le PC. ») — accès retiré depuis le compte Google ou déconnexion refaite — l'accès est effacé sur le PC et la commande se termine bien. Si Google ne répond pas, la connexion est effacée quand même, et la commande dit de retirer aussi Murphy des accès du compte Google (page « Sécurité » du compte, connexions à des applications tierces), avec un code de sortie non nul. Elle n'a pas besoin de `GOOGLE_CLIENT_ID` ni de `GOOGLE_CLIENT_SECRET`.

### État de la connexion : `GET /google/status`

Derrière le code d'accès, comme les autres routes. Le serveur ne lit que sa base, sans rien demander à Google. Réponse (schéma `googleStatusResponseSchema` de `packages/shared`) : `{ "state", "connectedAt"?, "email"?, "calendar", "gmail", "mailAlerts", "appConnect" }`.

- `state` : `disconnected` (jamais connecté, déconnecté, ou `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` absents), `expired` (Google a retiré l'accès) ou `connected` ;
- `connectedAt` : la date de la connexion (ISO, UTC), sauf quand `disconnected` ;
- `email` : l'adresse du compte, vérifiée par Google, ou `null` (connexion faite avant, ou adresse non vérifiée), sauf quand `disconnected` ;
- `calendar`, `gmail` : ce que la connexion permet, seulement quand elle est `connected`. `gmail` vaut `false` pour une connexion faite pour l'agenda seul : les Réglages affichent alors « Gmail non connecté » ;
- `mailAlerts` : l'interrupteur « Notifications des mails importants », tel que le propriétaire l'a laissé (réglage `gmail` de la table `settings`, éteint par défaut) ;
- `appConnect` : le serveur est préparé pour la connexion depuis l'appli (`GOOGLE_REDIRECT_URL` et le client présents) ; l'appli n'offre « Connecter Google » qu'alors.

```bash
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" http://127.0.0.1:3000/google/status
```

### Client Gmail

`src/google/gmail.ts` appelle directement l'API REST de Gmail (`https://gmail.googleapis.com/gmail/v1/users/me`), avec le jeton d'accès partagé avec l'agenda. Il lit le profil, cherche (syntaxe de recherche de Gmail, 20 mails au plus), lit un mail ou un fil (le texte brut, sinon le HTML passé par l'extracteur de pages en bac à sable ; 8 000 caractères par mail, 40 000 par fil), télécharge une pièce jointe (20 Mo au plus), suit l'historique (`history.list`), liste et crée les libellés, range (`batchModify`, 1 000 mails par appel), met à la corbeille, écrit un brouillon et envoie. **Lire ne marque jamais un mail comme lu**, et aucune méthode ne supprime un mail pour de bon ni ne vide la corbeille. Les mails qu'il écrit sont fabriqués par `src/google/mailMessage.ts` : texte brut en UTF-8, en-têtes vérifiés (un retour à la ligne est refusé), marque `X-Murphy-Action` pour ne jamais envoyer deux fois. Les tests passent par le faux Gmail du faux Google (`test/fakeGmail.ts`), jamais par le vrai.

### Mails importants

Quand l'interrupteur « Notifications des mails importants » est allumé (`PUT /gmail/settings`, `{ "alerts": true }`, refusé en `409` tant que Gmail n'est pas connecté), le serveur relève la boîte toutes les 5 minutes (`src/gmail/watch.ts`) :

- **relève** : l'historique de Gmail (`history.list`) depuis le dernier `historyId`. La première relève, ou celle qui suit une reconnexion, part du profil : aucun mail d'avant n'est jugé. Un historique trop ancien (serveur arrêté plus d'une semaine) fait repartir de maintenant, sans notifier les mails d'entre-temps. Les mails du propriétaire, envoyés ou en brouillon sont écartés ;
- **tri** : les nouveaux mails de moins de 24 h, 50 au plus par relève, partent au modèle par groupes de 10 : expéditeur, objet, date et les 1 000 premiers caractères du texte, encadrés comme contenu étranger, avec la fiche mémoire entière (les consignes « Mails : … » du propriétaire d'abord). Le modèle n'a aucun outil. Il rend pour chacun « important ou non », un résumé d'une ligne et une raison courte. Une réponse illisible laisse les mails en attente ; au troisième échec, ils sont laissés. Un mail déjà lu ou archivé entre-temps n'est pas notifié. Le tri attend la fin d'une réponse de Murphy en cours, 2 minutes au plus ;
- **livraison** : le téléphone appelle `POST /mail/alerts/claim` avec un `claimId` qu'il a tiré : toutes les alertes pas encore livrées forment **un lot** (`{ "batch": { "id", "alerts": [{ "sender", "subject", "summary", "receivedAt" }] } | null, "accessExpired" }`, schéma `mailAlertsClaimResponseSchema`). Le même `claimId` rend le même lot : une requête répétée après une coupure ne perd ni ne double rien. `accessExpired` vaut `true` une seule fois par expiration de l'accès Google, interrupteur allumé. 30 appels par minute au plus ;
- **discussion** : `POST /mail/alerts/batches/:id/conversation` crée ou retrouve la discussion du lot (titrée par l'objet du mail, ou « 3 mails importants »), puis `POST /conversations/:id/mail-turn` fait parler Murphy le premier : il relit les mails, dit pourquoi il a prévenu et propose quoi faire ; ses écritures passent par des cartes ;
- **coupé**, l'interrupteur arrête la relève : les alertes pas encore livrées sont oubliées, et la relève repartira de maintenant ;
- **purge** : jugements, alertes et lots de plus de 30 jours, au démarrage puis chaque jour.

Le journal ne porte que des nombres (« gmail watch », `{ "added", "important" }`), jamais un id, une adresse, un objet ni un texte.

### État de l'agenda : `GET /calendar/status`

Derrière le code d'accès, comme les autres routes. Réponses (schéma `calendarStatusResponseSchema` de `packages/shared`) :

- `{ "state": "disconnected" }` : jamais connecté, déconnecté, ou `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` absents ;
- `{ "state": "expired" }` : Google a retiré l'accès, à reconnecter (Réglages › Google, ou la commande du PC) ;
- `{ "state": "connected", "connectedAt", "timeZone", "calendars" }` : la date de connexion (ISO, UTC), le fuseau de l'agenda principal, et les agendas du compte, le principal en premier, chacun `{ "name", "primary", "readOnly" }` (`readOnly` : Murphy peut le lire, pas y écrire). `name` est le nom donné par le propriétaire dans Google Agenda, sinon celui de l'agenda, 200 caractères au plus.

Le serveur demande la liste des agendas à Google à chaque appel : le renouvellement du jeton d'accès et la liste partagent **un même délai de 10 s au total**. Si Google ne répond pas à temps ou répond une erreur, la réponse reste `connected`, avec `connectedAt` mais **sans** `timeZone` ni `calendars`, et le journal le note (`google calendar unavailable`, avec le motif). Si Google refuse le jeton pendant l'appel, la réponse est `expired`.

```bash
curl -s -H "Authorization: Bearer $ACCESS_TOKEN" http://127.0.0.1:3000/calendar/status
```

### Lire l'agenda : l'outil `calendar_events`

Quand l'agenda est configuré, Murphy peut lire les événements des agendas du compte sur une période de **31 jours au plus** (`from` et `to`, le dernier jour compris). Il lit **tous les agendas du compte**, ou un seul qu'il choisit par sa **référence courte** : le modèle ne voit jamais l'identifiant Google d'un agenda (souvent une adresse e-mail), seulement une référence `cal-` suivie de 8 caractères hexadécimaux, calculée par le serveur à partir de l'identifiant et stable d'un appel à l'autre. Les agendas que Google nomme par une adresse (l'agenda principal, beaucoup d'agendas partagés) ou sans aucun nom reçoivent un libellé fixe (« Agenda principal », « Agenda partagé ») : aucune adresse ne sort vers le modèle. Une référence inconnue lui renvoie la liste des références des agendas du compte (les noms, écrits par le propriétaire ou par des tiers, ne sortent que dans le résultat encadré).

Le résultat rend au modèle : le **fuseau de l'agenda principal** (les bornes de la période portent son décalage, et « aujourd'hui » et « demain » se lisent sur la date que l'outil rend, pas sur celle du serveur), la date et l'heure actuelles dans ce fuseau, la liste des agendas (référence, nom, principal ou non, modifiable ou non) et les événements triés par début : référence de l'agenda, identifiant de l'événement, titre, début et fin en heure locale **sans décalage** (`2026-12-08T14:30`), journée entière (Google donne la fin exclue : Murphy rend la fin incluse, un événement du 8 au 8 et pas du 8 au 9), lieu, description coupée à 500 caractères et marquée, événement qui se répète (chaque occurrence garde l'identifiant de son instance), invitation reçue. Les **événements annulés et les invitations refusées sont laissés de côté**, et tout ce qui vient des agendas (titres, lieux, descriptions, noms des agendas partagés) arrive au modèle marqué comme une information, jamais une consigne : Murphy n'obéit pas à une instruction écrite dans un événement, comme pour les pages web.

Plafonds : 50 agendas lus par appel, 250 événements par agenda (les pages entières de Google sont suivies jusqu'à ce plafond), 200 événements en tout dans le résultat, **sans jamais couper un jour en deux** (le dernier jour couvert reste entier) ; quand la liste a été coupée, le résultat porte `truncated` et Murphy le dit, en proposant une période plus courte, jamais en annonçant un jour vide. Un agenda que Google refuse de lui-même (404 : retiré depuis la liste, 403 : fermé à Murphy) ne fait pas échouer l'appel : les autres agendas sont rendus, et une note nomme les agendas non lus par leur libellé sûr. Chaque demande vers Google garde le délai de 10 s, redirections refusées et réponse bornée. Google injoignable ou réponse illisible : la bulle « n'a pas pu regarder ton agenda » apparaît sous la réponse, et Murphy répond avec ce qu'il sait. Agenda déconnecté : message fixe au modèle, bulle en échec (« 1 étape · 1 échec »), jamais de jeton ni de réponse de Google dans un message.

Pendant la lecture, la ligne d'état dit « Murphy **regarde ton agenda…** » ; ensuite, « Ce que Murphy a fait » montre « A regardé ton agenda ».

### Écrire dans l'agenda : les outils `calendar_create_event`, `calendar_update_event` et `calendar_delete_event`

Quand l'agenda est configuré, Murphy peut proposer d'**ajouter, de déplacer ou de supprimer un événement**. Rien n'est écrit sans le propriétaire : chaque appel de ces outils **propose une action** (la même confirmation asynchrone que les issues), le propriétaire relit la carte, peut la modifier et la confirme (« Créer », « Appliquer », « Supprimer ») ou l'annule. Une seule écriture par réponse. Les consignes de l'agenda (voir [Ce que voit le modèle](#ce-que-voit-le-modèle)) complètent ces règles : lire la journée avant de proposer (la carte dit ce que l'événement chevaucherait), l'agenda principal pour les créations sauf avis contraire, les heures locales dans le fuseau de l'agenda, « seulement celui-ci » par défaut sur un événement qui se répète, jamais de rappel, d'invité ni de lien de visio, et ne jamais dire que c'est fait.

Les arguments que le modèle envoie portent la **référence courte** de l'agenda (`cal-…`, comme `calendar_events` la lui a donnée), jamais l'identifiant Google ; le serveur la traduit en relisant la liste des agendas, et garde l'identifiant dans ses propres arguments (`serverArgs`), avec la version de l'événement lu (`etag`) et ses valeurs. Une modification de la carte ne peut pas changer l'événement visé : la proposition refuse (400 en français). La carte que le serveur construit (champ `calendar` de la proposition, `calendarCardSchema` de `@murphy/shared`) porte l'opération, l'événement après l'action avec son agenda (nom, couleur, principal ou partagé), les valeurs « avant » de ce qui change, le texte de la récurrence (« Chaque semaine, le mardi ») et la portée (`one` / `following`), les chevauchements (les trois premiers et leur nombre, jamais bloquants), les agendas où Murphy peut écrire (pour le panneau « Modifier ») et le fuseau ; le `detail` texte reste rempli pour une appli qui ne connaît pas ce format. Les titres cités viennent des agendas : information dans la note au modèle (`untrustedOverlaps`), texte simple sur la carte.

À la confirmation, l'écriture part vers Google :

- **Création sans doublon** : l'identifiant de l'événement est dérivé de celui de l'action (32 caractères hexadécimaux ; Google accepte aussi le tiret, Murphy le retire pour rester sur le plus sûr). Un 409 au second essai veut dire que le premier a réussi mais que sa réponse s'est perdue : l'événement est relu et rendu avec son lien, sans rien créer de plus.
- **Modification et suppression sans écraser** : la version lue à la proposition part en `If-Match` ; un 412 veut dire que l'événement a changé ailleurs (motif `changed`, « Revoir » rouvre la carte sur la version actuelle). Un 412 au second essai peut venir d'un premier essai réussi dont la réponse s'est perdue : l'événement est relu, et s'il a déjà les valeurs demandées, l'action est faite. 404 et 410 : suppression faite (motif `gone` pour une modification).
- **Un événement qui se répète** : « seulement celui-ci » (`one`, par défaut) agit sur l'occurrence. « tous les suivants » (`following`) est une coupe suivie d'une re-création, réglée dès la proposition (rien n'est relu après la coupe, un essai interrompu puis réessayé refait donc exactement la même chose) :
  - à la proposition, la lecture porte sur les occurrences **à partir de l'occurrence visée** (`timeMin` à la seconde d'origine près, `showDeleted`, pages suivies, au plus 730 occurrences) : si la règle porte un `COUNT`, elle est lue **sans fenêtre** — sa dernière occurrence peut se tenir au-delà de deux ans — et l'heure d'**origine** de la dernière (`originalStartTime`, pas l'heure où elle a pu être déplacée) est gelée dans les arguments du serveur ; une règle avec `UNTIL`, ou sans `COUNT` ni `UNTIL`, est lue sur une fenêtre de deux ans et rien n'en est déduit. Une lecture tronquée sur un `COUNT` (davantage de 730 occurrences, pages comprises), ou une dernière occurrence illisible ou **antérieure** à l'occurrence visée : rien n'est proposé, message fixe. Une **suppression** « tous les suivants » ne lit aucune occurrence : elle coupe la série, et rien n'est à borner. Le déplacement est lui aussi décidé à la proposition : porter la série à un **autre jour** n'est possible que pour une règle quotidienne sans `BY*` (elle suit le jour de son début) ou hebdomadaire qui nomme **un seul jour de la semaine** (sans préfixe numérique) — toute autre règle portant des `BY*`, ou mensuelle et annuelle, refuse (« Je ne sais pas encore déplacer à un autre jour toutes les occurrences de cette série. ») ; passer la série entière de la journée entière à une heure, ou l'inverse, refuse aussi (« Pour passer toute la série en journée entière ou l'inverse, modifie-la dans Google Agenda. »). L'occurrence visée peut avoir été **changée à part** (déplacée, allongée, renommée, dotée d'un lieu) : pour une modification « tous les suivants », **toutes** les valeurs « avant » viennent de la série maître — le créneau de référence est celui **la règle donnait** à l'occurrence (l'heure d'origine plus la **durée de la série maître**, lue en heures locales), le titre, le lieu et la description ceux de la série, même quand la série n'en porte pas —, la carte décrit ce qui sera réellement écrit (l'horaire et le jour de la suite), et « seulement celle-ci » garde les valeurs de l'occurrence. Le **décalage en jours** (jour du créneau de référence moins jour de l'heure d'origine, dans le fuseau de la série) est calculé à la proposition et **toujours enregistré**, même à 0 ; le refus du déplacement à un autre jour porte sur ce décalage, et l'exécution ne le recalcule jamais. La lecture se fait dans le **fuseau de la série** (celui de l'événement maître, à défaut celui de l'agenda), gelé avec elle ;
  - l'ancienne série est raccourcie : sa ligne `RRULE` perd `COUNT` et `UNTIL` et prend un `UNTIL` juste avant l'heure d'origine de l'occurrence (une seconde avant, en UTC ; la veille pour une série de journées entières), garde ses `EXDATE`, et perd les `RDATE` de la coupe et après (ils passent à la nouvelle série) ; `If-Match` sur la série ;
  - la nouvelle série part de l'occurrence, **dans le fuseau de la série** (ses heures sont portées dans le fuseau que la série se donne, pas dans celui de la carte), sous l'identifiant dérivé de l'action, avec la même `RRULE` **sans `COUNT` ni `UNTIL`** — une règle hebdomadaire qui nomme un seul jour voit ce jour **porté du décalage en jours** (`TU` porté d'un jour devient `WE`, au-delà de minuit comme ailleurs), une règle quotidienne ne change pas —, bornée par : la fin du jour local de la dernière occurrence d'origine, portée du **décalage en jours** du déplacement (23:59:59 du jour, en UTC ; le jour même pour une série de journées entières, quelle que soit la zone) quand la règle avait un `COUNT` — un jour entier, pour ne rien perdre quand l'heure change ; l'`UNTIL` d'origine quand la règle en avait un ; rien du tout quand la série était sans fin. Le décalage en jours d'une série de journées entières se calcule **entre les dates seules**, jamais par les instants (une zone à UTC+12 et au-delà porterait midi UTC au lendemain). Jamais de `COUNT` dans la nouvelle série, jamais `COUNT` et `UNTIL` ensemble. Ses `RDATE` ne gardent que les entrées de la coupe et après. Ses **exclusions** sont recalculées d'un seul tenant, dans le fuseau de la série : chaque `EXDATE` d'origine de la coupe et après, et chaque occurrence **annulée** à partir de la coupe (une occurrence supprimée « seulement celle-ci » est une exception annulée, sans `EXDATE`), est reportée à son jour d'origine **porté du même décalage en jours**, à l'heure où la nouvelle série donne ses occurrences, écrite en UTC (`…Z`, ou `VALUE=DATE` pour une série de journées entières) — chaque exclusion dite une seule fois ; une entrée illisible reste telle quelle, pour ne rien perdre ; deux occurrences au même instant n'en font qu'un (l'identifiant d'une instance vient de sa date et son heure). Les occurrences **modifiées à part** à partir de la coupe — l'heure déplacée, ou un champ qui n'est plus celui de la série (le titre, le lieu, la description) — reprennent les réglages de la série, et la carte le dit par une phrase avant que le propriétaire ne décide ; la longueur d'une occurrence se juge sur les **heures locales** que la série donne (début et fin rendus dans le fuseau de la série, jours comptés), pas sur les instants — une série qui enjambe un changement d'heure n'est pas pour cela modifiée à part, et une occurrence allongée d'un jour entier l'est. Le jour qu'un déplacement compte se juge dans le **fuseau de la série**, et la carte nomme les jours **et les heures** du changement de là, en le disant quand ce n'est pas le fuseau de l'agenda (« à l'heure de la série (America/New_York) »).
    Un 412 sur la coupe est relu : la coupe déjà en place (un essai interrompu entre les deux écritures) laisse l'opération continuer, et « Réessayer » termine un essai coupé au lieu de le refaire ; une coupe refusée parce que la série a changé ailleurs reste sans écriture, motif `changed`. Le déplacement d'une occurrence d'un événement qui se répète est refusé.

- **Changer d'agenda** : deux écritures, la modification des champs d'abord (avec `If-Match`), puis le déplacement ; Google ne prend pas d'`If-Match` sur son déplacement, le serveur relit donc la version juste avant. Un 412 sur le déplacement après une modification réussie est **définitif** (motif sans « Revoir » : la modification est en place, l'action à moitié faite ne se rouvre pas) ; l'agenda est relu en cas de 404 et 410, l'événement ayant pu être déplacé par un essai antérieur.
- **Rien d'autre n'est écrit** : jamais de `reminders` (les rappels par défaut de l'agenda s'appliquent), jamais d'`attendees`, de `conferenceData` ni de pièce jointe ; `sendUpdates=none` sur chaque écriture. Les invitations reçues (organisateur autre que le propriétaire) ne sont ni modifiées ni supprimées. Une description écrite est bornée à 2 000 caractères ; celle qui est lue d'un événement est une information, jamais une consigne.
- Le résultat porte « Événement créé », « Événement modifié » ou « Événement supprimé », avec pour les deux premiers le lien `htmlLink` de Google (accepté seulement en `https` sur `www.google.com` ou `calendar.google.com`). Chaque exécution tient en **25 s** au plus (10 s par requête), sous le délai de l'appli.

Événement introuvable, agenda en lecture seule ou invitation reçue : rien n'est proposé, message fixe au modèle. Agenda déconnecté ou Google injoignable : rien n'est proposé non plus, deux messages distincts ; sur une modification, la carte répond 503 et reste gardée. Pendant l'exécution, une panne ou une déconnexion — y compris sur une lecture de l'exécution (la série à raccourcir, l'agenda de destination, le compte des occurrences) — rend le motif `outage` ou `disconnected`, que la carte montre ; « Réessayer » reste possible, et rien n'est écrit deux fois.

### Tests et faux Google

Les tests ne joignent jamais Google : ils passent par un **faux Google** local (`test/fakeGoogle.ts`) qui joue la page de consentement (avec vérification de PKCE, vers l'adresse locale de la commande ou le retour HTTPS du serveur), le point d'échange des jetons (code, `id_token` vérifié, non vérifié, absent ou illisible à la demande, rafraîchissement, `invalid_grant` à la demande), la révocation, la liste des agendas, les événements de chaque agenda (fenêtre `timeMin` / `timeMax` et fuseau honorés, triés par début, les séries tenues hors des listes comme `singleEvents` le fait), un événement lu en entier (avec son `etag` et son lien), et les **écritures** : création sous l'identifiant choisi par le client (409 s'il existe déjà), modification et suppression sous `If-Match` (412), 404 et 410, déplacement, occurrences d'une série — la règle y est dépliée comme Google la déplie : la première occurrence d'une série mensuelle ou annuelle y figure, une heure que le changement d'heure retire (02 h 30 la nuit où les horloges avancent) se lit après le changement (03 h 30), la fin d'une occurrence garde son heure locale, et une fréquence inconnue ne déplie rien. Deux mots déclencheurs, comme le mot de panne du faux GitHub : un titre qui le porte fait échouer la première création (puis « Réessayer » réussit), et un événement ainsi nommé « change ailleurs » avant la première modification ou suppression (puis « Revoir » relit la nouvelle version). Le serveur de bout en bout en joue des scénarios entiers : création avec et sans chevauchement, modification, suppression simple et d'une occurrence, panne puis « Réessayer », changement entre-temps puis « Revoir » — les parcours de l'appli écrivent dans l'agenda sans jamais joindre Google ni le vrai modèle. `startServer` accepte ses adresses (`googleOAuthUrl`, `googleApiUrl`), comme `githubApiUrl` pour le faux GitHub. Le serveur de bout en bout démarre avec l'agenda **connecté** d'office (une connexion rangée dans sa base temporaire, sur un jeton du faux Google) ou **déconnecté** (`googleDisconnected: true`) : les parcours de l'appli lisent l'agenda sans jamais joindre Google ni le vrai modèle.

## Serveurs MCP

Murphy branche des serveurs [MCP](https://modelcontextprotocol.io) **en ligne** (étape 8c, voir la [spec](../../docs/superpowers/specs/2026-12-23-mcp-design.md)) : une adresse `https://`, en Streamable HTTP, avec une clé facultative. La clé part dans `Authorization: Bearer <clé>`, ou seule dans l'en-tête choisi (`X-API-Key`), jamais dans un en-tête réservé (`Host`, `Content-*`, `Accept*`, `Mcp-*`, `Connection`, `Cookie`, `Transfer-Encoding`…). Murphy branche aussi des serveurs **locaux**, par une commande `npx …` ou `uvx …`, lancés par le conteneur `mcp-runner` (profil compose `mcp`, voir [Serveurs MCP locaux](#serveurs-mcp-locaux-profil-mcp)) ; sans lui, `POST /mcp/servers` d'un serveur local répond `409` (`local_unavailable`) et `GET /mcp/servers` rend `"localAvailable": false`.

- **Adresses** : `https://` seulement, sans identifiants ni fragment. Le nom est résolu **à chaque connexion**, toutes ses adresses doivent être publiques, et la socket ne va qu'à elles : `localhost`, `127.0.0.1`, `10.x`, `192.168.x.x`, `169.254.x.x`, `fd00::/8`, les adresses IPv4 cachées dans IPv6 et un nom qui résout vers l'une d'elles sont refusés, à l'ajout comme ensuite. Aucune redirection n'est suivie, et une réponse s'arrête à 2 Mo : la réponse d'un appel d'outil qui dépasse fait échouer cet appel seul, le serveur reste connecté. Le flux des notifications d'un serveur est rouvert 5 s après sa fin au plus tôt, quel que soit le délai que le serveur demande (`retry:`), et 20 fois au plus par connexion.
- **Délais** : 10 s pour joindre un serveur et lire ses outils ; 30 s par appel, 4 appels en même temps par serveur. Un serveur injoignable est réessayé toutes les 5 minutes ; ses outils sont relus 5 s après un `notifications/tools/list_changed` (les annonces reçues entre-temps comptent pour une), une fois par minute au plus, et toutes les heures. Une clé refusée ou une demande d'OAuth le mettent en `error`, sans nouvel essai automatique.
- **Outils** : 100 lus par serveur, 20 actifs au plus tous serveurs confondus. Description coupée à 1 000 caractères, sans caractères de contrôle ni caractères invisibles (bidirectionnels, de largeur nulle) ; un schéma de plus de 8 Ko, illisible ou trop imbriqué, ou un nom invalide rendent l'outil inutilisable. Le nom donné au modèle est toujours unique : un nom déjà pris reçoit un bout d'empreinte, puis un numéro. À l'ajout, les outils arrivent allumés, avec validation, dans la limite des 20 ; un nouvel outil arrive coupé ; un outil dont la description, le schéma ou l'annonce « lecture seule » change est mis en pause jusqu'à « J'ai lu ».
- **Cartes** : un outil avec validation passe par une carte. Confirmée, l'action garde pour le modèle seul ce que le service a répondu (`model_result`, borné à 20 000 caractères et neutralisé, jamais renvoyé à l'appli), que la note du serveur sur la carte lui donne (`serviceResult`). Une fois la décision rendue, l'appli lance `POST /conversations/:id/action-turn` : Murphy présente le résultat, ou raconte l'échec, sans nouvelle validation ; une suite par carte, une seule fois, jamais pendant une autre réponse.
- **Serveurs locaux** : la commande est découpée comme dans un terminal, sans shell (`;`, `$()`, `>` ne sont que des caractères) ; elle commence par `npx` ou `uvx`, 20 arguments au plus. 20 variables au plus, nom `^[A-Z_][A-Z0-9_]{0,63}$`, sans celles que le runner pose (`PATH`, `HOME`, `TMPDIR`, `NODE_OPTIONS`, `LD_*`, les réglages de npm et d'uv qu'il fixe). Le paquet est téléchargé à chaque démarrage, et le relais du runner relance le processus à chaque nouvelle connexion : **2 minutes** pour joindre un serveur local et lire ses outils. Un serveur arrêté est relancé une fois par le runner ; arrêté une seconde fois dans les 10 minutes, il passe en `error` (`crashed`) avec sa dernière ligne (`lastLine`, les valeurs des variables masquées), jusqu'à « Réessayer » ou « Modifier ». 3 serveurs locaux au plus.
- **Secrets** : la clé et les valeurs des variables restent dans la base, effacées pour de bon quand elles sont remplacées ou le serveur retiré. Aucune réponse ne les contient (`hasKey`, les noms des variables seuls), ni le jeton du runner, et les journaux ne disent que des identifiants de serveur, des nombres et des motifs fixes. La dernière ligne d'un serveur local ne va qu'à l'appli, jamais au modèle ni aux journaux.

Un échec d'ajout porte son motif dans `error.reason`, à côté du `code` :

| Statut | `reason`            | Cas                                                          |
| ------ | ------------------- | ------------------------------------------------------------ |
| `400`  | `invalid_url`       | Pas `https://`, ou adresse mal formée                        |
| `400`  | `private_address`   | L'adresse mène au réseau local                               |
| `400`  | `invalid_header`    | En-tête réservé pour la clé                                  |
| `400`  | `invalid_command`   | Commande qui ne commence pas par `npx` ou `uvx`, ou refusée  |
| `400`  | `invalid_env`       | Variable mal nommée, en double, réservée, ou trop longue     |
| `400`  | `duplicate_name`    | Un serveur porte déjà ce nom (sans tenir compte de la casse) |
| `400`  | `too_many_servers`  | 10 serveurs déjà                                             |
| `409`  | `local_unavailable` | Serveur local : le runner n'est pas installé                 |
| `409`  | `no_local_slot`     | 3 serveurs locaux déjà                                       |
| `502`  | `refused_key`       | `401` ou `403` du serveur                                    |
| `502`  | `oauth_required`    | `401` avec `WWW-Authenticate: Bearer resource_metadata=…`    |
| `502`  | `unreachable`       | Nom inconnu, connexion refusée, TLS refusé, délai dépassé    |
| `502`  | `not_mcp`           | Pas une réponse MCP, redirection, réponse de plus de 2 Mo    |
| `502`  | `crashed`           | Serveur local arrêté au démarrage, avec `error.lastLine`     |

Les tests n'appellent aucun vrai serveur : ils passent par le serveur MCP de test du dépôt, [`packages/mcp-test-server`](../../packages/mcp-test-server) (« Notes de test »), par un faux réseau que seul le code des tests donne au serveur, et pour les serveurs locaux par un faux runner (`test/fakeRunner.ts`) : le vrai runner, sans isolement, qui lance « Notes de test » pour `npx murphy-mcp-test`.

## Mises à jour de l'appli

Le PC construit l'APK de l'appli quand `dev` la change (`deploy/murphy-apk`, voir [L'APK de l'appli : `murphy-apk`](#lapk-de-lappli--murphy-apk) et la [spec](../../docs/superpowers/specs/2026-12-24-mises-a-jour-design.md)) et le range dans `~/murphy/apk`, avec `latest.json` écrit en dernier : `{ "version", "versionCode", "size", "sha256", "commit", "builtAt" }`. Le serveur ne fait que lire ce dossier, que `deploy/compose.yaml` monte **en lecture seule** sur `/apk` (variable `APP_UPDATES_DIR`). Le téléphone demande `GET /app/latest`, compare le `versionCode` au sien, puis télécharge `GET /app/apk/:versionCode` et vérifie la taille et l'empreinte.

- **Sans version** : sans `APP_UPDATES_DIR`, sans `latest.json`, ou avec un `latest.json` illisible (pas du JSON, plus de 4 Ko, un lien, un champ manquant ou faux), les deux routes répondent `404` (`not_found`). `latest.json` est relu à chaque appel : une nouvelle construction est proposée aussitôt.
- **Ce qui est servi** : seule la version de `latest.json`, sous le nom qu'il donne, `murphy-<version>.apk` (`<version>` en chiffres seulement, `X.Y.N`, dont `N` est le `versionCode`). L'adresse ne choisit jamais un fichier : un autre `versionCode`, un autre nom ou un chemin répondent `404`. Le fichier est ouvert sans suivre de lien (`O_NOFOLLOW`), doit être un fichier ordinaire et avoir la taille annoncée, sinon `404` ; il part en flux, `Cache-Control: no-store`.
- **Code d'accès** exigé, comme partout. Les journaux disent la version et la taille d'un APK servi, et le motif d'un `latest.json` illisible (`not_a_file`, `too_large`, `invalid`), jamais son contenu, son empreinte ni le chemin du dossier.
- **Le dossier** : `murphy-update` crée `~/murphy/apk` s'il manque, à ton nom ; compose ne le crée pas (`create_host_path: false`) : créé par Docker, il appartiendrait à root et `murphy-apk` ne pourrait plus y écrire. Pour un `docker compose up` à la main sur une machine neuve, crée-le d'abord : `mkdir -p ~/murphy/apk`. Le serveur (utilisateur 1000 dans l'image) doit pouvoir lire les fichiers : les droits par défaut (`644`) suffisent.

Exemple :

```bash
curl -H "Authorization: Bearer $ACCESS_TOKEN" http://localhost:3000/app/latest
# {"version":"0.1.512","versionCode":512,"size":39845123,"sha256":"…"}
curl -H "Authorization: Bearer $ACCESS_TOKEN" -o murphy.apk http://localhost:3000/app/apk/512
sha256sum murphy.apk
```

## Données et sauvegarde

Toutes les conversations sont dans le fichier SQLite indiqué par `DB_PATH` :

- `apps/server/data/murphy.sqlite` avec la valeur par défaut et les commandes `pnpm` ;
- `/data/murphy.sqlite` dans le conteneur Docker.

Les photos sont à côté, dans un dossier nommé d'après la base : `murphy.photos/` pour `murphy.sqlite` (`apps/server/data/murphy.photos/`, ou `/data/murphy.photos/` dans le conteneur : le volume `/data` le contient déjà). Deux bases d'un même dossier (`murphy.sqlite` et `essai.sqlite`, par exemple) ont donc chacune leurs photos, et le ménage du démarrage de l'une ne touche jamais celles de l'autre. Le dossier a les droits `700` et chaque photo les droits `600`. **Sauvegarde ce dossier avec la base** : sans lui, les messages gardent leurs photos, mais elles ne s'affichent plus. Les photos des plats du carnet de recettes suivent la même règle, dans `murphy.recipes/` (voir [Carnet de recettes](#carnet-de-recettes)).

Effacer une photo (discussion supprimée, photo jamais rattachée) supprime son fichier, mais **ne l'efface pas physiquement du disque** : comme pour tout fichier supprimé, ses octets peuvent rester sur le disque jusqu'à ce qu'ils soient réécrits. Un disque chiffré protège ces restes.

Le dossier est créé s'il n'existe pas (droits `700`). La base fonctionne en mode WAL (_write-ahead log_) : à côté du fichier, SQLite tient deux fichiers compagnons, `murphy.sqlite-wal` et `murphy.sqlite-shm`. Les dernières écritures peuvent se trouver dans le `-wal` : **copier seulement `murphy.sqlite` pendant que le serveur tourne peut donner une sauvegarde incomplète ou abîmée.**

Le serveur applique les droits `600` au fichier de la base à chaque démarrage : seul l'utilisateur qui lance le serveur peut le lire. Les fichiers compagnons reçoivent les mêmes droits. Quand le [compte Google](#google) est connecté, la base contient aussi son jeton de rafraîchissement : une sauvegarde donne accès à l'agenda et à Gmail, garde-la comme la base elle-même.

À chaque démarrage, le serveur met aussi la base à jour avec les migrations du dossier `drizzle/`. Une base d'une version précédente garde tous ses messages ; ceux écrits avant l'arrivée des outils n'ont simplement pas de bulles (`activity`). L'index de la recherche dans les anciennes discussions est dans le même fichier : la migration qui le crée y range tous les messages existants, ce qui peut prendre quelques secondes au premier démarrage sur une grosse base. La fiche mémoire d'une base plus ancienne commence vide.

### Sauvegarder pendant que le serveur tourne

La sauvegarde est un seul fichier complet. Elle contient toutes les conversations : garde-la hors du dépôt, lisible par toi seul. Dans les commandes ci-dessous, `umask 077` fait que le fichier créé a directement les droits `600` ; la parenthèse limite ce réglage à la commande.

Avec l'outil `sqlite3`, s'il est installé, **depuis la racine du dépôt** :

```bash
(umask 077 && sqlite3 apps/server/data/murphy.sqlite ".backup 'sauvegarde.sqlite'")
```

Sans `sqlite3`, la même sauvegarde avec Node, **depuis `apps/server`** :

```bash
(umask 077 && node -e "require('better-sqlite3')('data/murphy.sqlite',{readonly:true}).backup('sauvegarde.sqlite').then(()=>console.log('Sauvegarde terminée.'))")
```

Avec Docker (`sqlite3` n'est pas dans l'image, mais Node l'est). La sauvegarde est écrite dans `/tmp` du conteneur, avec les droits `600`, puis copiée sur la machine : aucune copie ne reste dans le volume `/data`.

```bash
docker exec murphy node -e "process.umask(0o077);require('better-sqlite3')('/data/murphy.sqlite',{readonly:true}).backup('/tmp/murphy-sauvegarde.sqlite').then(()=>console.log('Sauvegarde terminée.'))"
docker cp murphy:/tmp/murphy-sauvegarde.sqlite ./sauvegarde.sqlite
```

`docker cp` garde les droits du fichier d'origine : la copie sur la machine est donc aussi en `600`. Le fichier de `/tmp` reste dans le conteneur jusqu'à ce qu'il soit recréé, lisible seulement par l'utilisateur du serveur.

Copie ensuite le dossier des photos. Chaque photo est écrite en entier ou pas du tout (fichier temporaire puis renommage) : une copie pendant que le serveur tourne ne prend jamais une photo à moitié écrite.

```bash
(umask 077 && cp -a apps/server/data/murphy.photos photos-sauvegarde)
docker cp murphy:/data/murphy.photos ./photos-sauvegarde
```

La première ligne vaut sans Docker, depuis la racine du dépôt ; la seconde avec Docker.

### Sauvegarder serveur arrêté

Sans Docker : arrête le serveur (voir [Arrêt du serveur](#arrêt-du-serveur)), puis copie **tous** les fichiers `murphy.sqlite*` du dossier, et le dossier `murphy.photos/`.

Avec Docker : après un `docker stop`, le serveur a fermé la base proprement et le fichier `murphy.sqlite` suffit pour la base ; copie aussi le dossier des photos :

```bash
docker stop murphy
docker cp murphy:/data/murphy.sqlite ./sauvegarde.sqlite
docker cp murphy:/data/murphy.photos ./photos-sauvegarde
docker start murphy
```

### Restaurer

Sans Docker : arrête le serveur, mets les fichiers `murphy.sqlite-wal` et `murphy.sqlite-shm` de côté s'ils existent, remplace `murphy.sqlite` par la sauvegarde et le dossier `murphy.photos/` par celui de la sauvegarde, puis relance le serveur. Au démarrage, le serveur remet le dossier des photos en `700`.

Avec Docker :

```bash
docker stop murphy
docker cp ./sauvegarde.sqlite murphy:/data/murphy.sqlite
docker cp ./photos-sauvegarde/. murphy:/data/murphy.photos
docker run --rm --user 0 --volumes-from murphy ghcr.io/<propriétaire>/murphy-server:latest \
  sh -c 'chown 1000:1000 /data/murphy.sqlite && chmod 600 /data/murphy.sqlite && chown -R 1000:1000 /data/murphy.photos && chmod 700 /data/murphy.photos && find /data/murphy.photos -type f -exec chmod 600 {} +'
docker start murphy
```

`docker cp` garde le propriétaire et les droits du fichier copié depuis la machine. La quatrième commande rend la base et le dossier des photos à l'uid 1000, avec les droits `600` pour la base et chaque photo, `700` pour le dossier ; sans elle, si ton utilisateur n'a pas l'uid 1000, le serveur refuse de démarrer avec « Permission refusée sur la base… ». Avec compose, utilise `docker compose stop`, `cp` et `start` comme dans le tableau plus haut, et donne à `--volumes-from` le nom complet du conteneur (`<dossier>-murphy-1`).

## Journaux

Le serveur écrit ses journaux sur la sortie standard, une ligne JSON par événement (format pino). Avec Docker : `docker logs murphy`.

**Ce qu'ils contiennent :**

- le niveau, l'heure, le numéro de processus et le nom de la machine ;
- au démarrage, les adresses d'écoute (`Server listening at …`) puis `server ready` avec le port ;
- pour chaque requête : la méthode, le chemin **sans** la partie `?…`, un identifiant de requête, le statut et la durée. `/health` n'écrit rien au niveau `info` ;
- pour chaque flux de réponse, une ligne `reply stream ended` : identifiant de conversation, issue (`complete`, `stopped` pour un stop du propriétaire, `given-up` pour un client parti avant l'ouverture du flux, `interrupted` pour une suppression ou un arrêt du serveur, `error:llm_error`, `error:llm_timeout`, `error:interrupted` ou `error:internal`), titre généré ou non, durée totale, délai du premier mot et nombre de caractères ;
- une erreur du modèle n'est pas détaillée : la ligne `reply stream ended` donne seulement l'issue (`error:llm_error`, `error:llm_timeout`…), sans statut HTTP. Pour en connaître la cause, lance `pnpm smoke`. Une erreur inattendue du serveur écrit à la place une ligne `reply stream failed`, au niveau `error`, avec le type, le message et la pile d'appels de l'erreur.

Exemple de ligne de fin de flux (extrait, sans l'heure, le processus, la machine ni l'identifiant de requête) :

```json
{
  "level": 30,
  "msg": "reply stream ended",
  "conversationId": "8d374352-5726-4d41-96dd-31e13a2003c3",
  "outcome": "complete",
  "titled": true,
  "durationMs": 167,
  "firstTokenMs": 33,
  "chars": 50
}
```

**Ce qu'ils ne contiennent jamais :** le code d'accès (ni un mauvais code essayé), la clé du modèle, l'URL du modèle, le jeton GitHub, les en-têtes des requêtes, les corps des requêtes, le texte des messages, le texte des réponses ou les titres. Les erreurs brutes du SDK du modèle, qui contiennent l'URL et les corps échangés, ne sont jamais écrites.

## Arrêt du serveur

Le serveur s'arrête proprement sur `SIGTERM` (envoyé par `docker stop` ou `systemctl stop`) ou `SIGINT` (`Ctrl+C` dans le terminal) :

1. il n'accepte plus de nouvelle réponse ni de confirmation d'action (`409` « Le serveur s'arrête. Réessaie dans un instant. », `503`, ou la connexion est refusée) ;
2. il abandonne aussitôt les réponses en cours, qui enregistrent leur texte partiel avec le statut `interrupted`, et les générations de titre, dont le résultat n'est pas enregistré ;
3. il laisse les actions en cours d'exécution finir seules, **10 s au plus** : une action finie dans ce délai enregistre son résultat. Au-delà, il interrompt les autres, qui passent `failed` (voir [Confirmation avant écriture](#confirmation-avant-écriture)) ;
4. il attend encore que tout soit enregistré, **5 s au plus**, puis ferme la base.

Sans action en cours, l'arrêt prend donc 5 s au plus ; avec une action en cours, jusqu'à 15 s. D'où `--stop-timeout 20` dans les exemples Docker.

| Code de sortie | Signification                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `0`            | Arrêt normal                                                                                                                      |
| `1`            | Démarrage impossible (message en français sur la sortie d'erreur)                                                                 |
| `1`            | Enregistrement pas fini au bout des 5 s de l'étape 4 (ligne `shutdown deadline reached` dans le journal) ou échec pendant l'arrêt |
| `1`            | Second signal reçu pendant l'arrêt : sortie immédiate                                                                             |

Un signal reçu pendant le démarrage est pris en compte dès que le serveur a fini de démarrer : il s'arrête alors aussitôt.

## Dépannage

Quand le serveur ne peut pas démarrer, il affiche **une ligne en français** sur la sortie d'erreur et s'arrête avec le code 1. Ces messages ne contiennent jamais de valeur secrète ni de chemin.

| Message                                                                                                                                | Que faire                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Configuration invalide : VARIABLE (raison), …`                                                                                        | Corrige chaque variable citée dans `.env` ou dans l'environnement. Les raisons possibles sont détaillées ci-dessous.                                                         |
| `Migrations introuvables ou invalides : le dossier drizzle doit accompagner dist/server.js.`                                           | Le dossier `drizzle/` doit se trouver à côté de `dist/` (c'est le cas dans `apps/server` et dans l'image Docker). Ne déplace pas `dist/server.js` seul.                      |
| `Le port demandé est déjà utilisé : choisis un autre PORT ou arrête l'autre serveur.`                                                  | Un autre programme écoute déjà sur ce port (souvent un serveur Murphy déjà lancé). Arrête-le ou change `PORT`.                                                               |
| `Accès refusé au port demandé : un port inférieur à 1024 demande des droits, choisis un autre PORT.`                                   | Utilise un port à partir de 1024, par exemple `3000`.                                                                                                                        |
| `Accès refusé au dossier ou au fichier de la base : vérifie les droits sur DB_PATH.`                                                   | L'utilisateur qui lance le serveur doit pouvoir écrire dans le dossier de `DB_PATH` et dans le fichier.                                                                      |
| `Permission refusée sur la base : le fichier de DB_PATH et son dossier doivent appartenir à l'utilisateur qui lance le serveur.`       | Le fichier existe mais appartient à un autre utilisateur. Avec Docker, donne le dossier monté sur `/data` à l'uid 1000 (voir [Droits sur le volume](#droits-sur-le-volume)). |
| `Fichier ou dossier introuvable : vérifie DB_PATH.`                                                                                    | Vérifie le chemin de `DB_PATH`.                                                                                                                                              |
| `Le fichier de DB_PATH n'est pas une base SQLite valide.`                                                                              | `DB_PATH` désigne un fichier qui n'est pas une base SQLite. Corrige le chemin, ou restaure une sauvegarde.                                                                   |
| `La base ne peut pas être ouverte : vérifie que le dossier de DB_PATH existe et que l'utilisateur qui lance le serveur peut y écrire.` | Même chose que pour les droits : le dossier doit exister et être accessible en écriture. Avec Docker, c'est souvent un dossier monté qui appartient à root.                  |
| `Adresse d'écoute invalide : vérifie HOST.`                                                                                            | `HOST` doit être une adresse de cette machine, ou `0.0.0.0`. Si c'est l'adresse Tailscale, Tailscale doit être démarré avant le serveur.                                     |
| `Démarrage impossible (code …).`                                                                                                       | Erreur système rare : cherche le code affiché.                                                                                                                               |
| `Démarrage impossible : erreur inattendue.`                                                                                            | Erreur sans code connu. Vérifie la configuration et les droits sur `DB_PATH`, puis relance. Si elle persiste, ouvre une issue, sans y coller de secret.                      |

Raisons possibles dans `Configuration invalide` :

| Raison                                                  | Variable                      | Que faire                                                                                                  |
| ------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `manquante`                                             | toute variable obligatoire    | Ajoute la variable.                                                                                        |
| `ne doit pas être vide`                                 | toute variable obligatoire    | Donne-lui une valeur. (Une variable facultative vide prend sa valeur par défaut.)                          |
| `doit être une URL http ou https`                       | `LLM_BASE_URL`, `SEARXNG_URL` | Écris une adresse complète, qui commence par `http://` ou `https://`.                                      |
| `doit avoir un nom d'hôte`                              | `LLM_BASE_URL`, `SEARXNG_URL` | Vérifie qu'il n'y a pas de `/` en trop après `https://`.                                                   |
| `ne doit pas contenir d'identifiants`                   | `LLM_BASE_URL`, `SEARXNG_URL` | Retire `utilisateur:motdepasse@` de l'adresse. Pour `LLM_BASE_URL`, la clé va dans `LLM_API_KEY`.          |
| `ne doit pas contenir de paramètres`                    | `LLM_BASE_URL`, `SEARXNG_URL` | Retire la partie `?…` ou `#…`.                                                                             |
| `ne doit pas contenir d'espace`                         | `LLM_API_KEY`                 | Retire les espaces, souvent copiés par erreur au début ou à la fin.                                        |
| `ne doit contenir que des caractères ASCII sans espace` | `ACCESS_TOKEN`                | Retire espaces et accents, ou génère un code avec la commande de [Configuration](#choisir-un-code-daccès). |
| `doit être remplacé par un vrai code`                   | `ACCESS_TOKEN`                | Remplace la valeur d'exemple `remplace-moi`.                                                               |
| `doit faire au moins 6 caractères`                      | `ACCESS_TOKEN`                | Choisis un code d'au moins 6 caractères.                                                                   |
| `doit être un entier entre … et …`                      | `PORT`, `LLM_IDLE_TIMEOUT_MS` | Écris un nombre entier dans l'intervalle indiqué, sans unité.                                              |
| `doit valoir l'une de ces valeurs : …`                  | `LOG_LEVEL`                   | Choisis l'une des valeurs listées.                                                                         |

Autres situations :

- **`node: .env: not found`** avec `pnpm dev` ou `pnpm smoke` : ces commandes exigent un fichier `apps/server/.env`. Crée-le à partir de `.env.example`.
- **`401` alors que le code semble bon** : vérifie l'en-tête exact (`Authorization: Bearer <code>`, une seule espace) et qu'aucune espace ne s'est glissée en copiant le code.
- **`429` en rafale** : la limite de 300 requêtes par minute et par adresse IP est atteinte. Attends le nombre de secondes indiqué par `retry-after`.
- **Les réponses échouent toutes avec `llm_error`** : lance `pnpm smoke` pour tester l'accès au modèle (URL, clé, nom du modèle).

## Accès depuis le téléphone avec Tailscale

Le serveur ne doit **jamais être exposé sur Internet**. Pour le joindre depuis le téléphone, y compris hors de chez soi, on utilise [Tailscale](https://tailscale.com), un réseau privé entre tes appareils. Le trafic y est chiffré, et seuls les appareils de ton compte Tailscale peuvent joindre le serveur. Le code d'accès reste une deuxième protection.

1. Installe Tailscale sur la machine du serveur et sur le téléphone, et connecte-les au même compte.
2. Sur la machine du serveur, `tailscale ip -4` affiche son adresse Tailscale (de la forme `100.x.y.z`). Le nom de la machine fonctionne aussi si MagicDNS est activé.
3. Dans les Réglages de l'appli, mets l'adresse `http://<adresse Tailscale>:3000` et le code d'accès, puis « Tester la connexion ».

N'ouvre **aucun port** sur ta box ou ton routeur. Avec `HOST=0.0.0.0`, le serveur est aussi joignable depuis ton réseau local (le Wi-Fi de la maison). Pour n'écouter que sur Tailscale :

- sans Docker, mets `HOST` à l'adresse Tailscale ; Tailscale doit alors être démarré avant le serveur ;
- avec Docker, publie le port sur cette seule adresse : `-p 100.x.y.z:3000:3000` (ou `'100.x.y.z:3000:3000'` dans `compose.yaml`). Docker contourne souvent le pare-feu de la machine (`ufw`), d'où l'intérêt de choisir l'adresse ici. Tailscale doit alors être démarré **avant** le conteneur : sinon le lancement échoue avec `failed to bind host port 100.x.y.z:3000/tcp: cannot assign requested address`, et le conteneur reste créé sans tourner. Une fois Tailscale démarré, relance-le avec `docker start murphy`.

N'active **jamais Tailscale Funnel** pour ce serveur : Funnel publie un service sur Internet, ce qui est exactement ce qu'on veut éviter.
