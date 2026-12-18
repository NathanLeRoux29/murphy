# Étape 1 — Discussion avec Murphy : design

- **Date** : 2026-11-28
- **Statut** : à relire
- **Maquettes** : artefact claude.ai privé du propriétaire du projet (lien non publié dans le dépôt)

## 1. Contexte

Murphy est une appli personnelle pour téléphone. Elle permet de discuter avec un agent IA (le modèle GLM-5, qu'on joint par une API compatible OpenAI). Le projet est découpé en quatre étapes, et chacune suit son propre cycle : design, plan, implémentation en TDD.

| # | Étape | Contenu |
|---|---|---|
| **1** | **Socle (ce document)** | Appli, écran de discussion, menu de côté, serveur, qualité/CI/CD |
| 2 | Gmail + Agenda | Lecture des mails, écriture dans l'agenda (appels d'outils / tool calling) |
| 3 | Recettes + courses | Plats déjà faits, liste de courses alimentée par Murphy |
| 4 | Entraînement | Programme de sport construit avec Murphy |

Plateformes : Android d'abord, iOS ensuite, avec le même code.

## 2. Périmètre de l'étape 1

**Inclus**
- Discussion avec Murphy, réponses affichées au fur et à mesure (streaming), rendu Markdown.
- Plusieurs conversations : créer, lister, ouvrir, renommer, supprimer (avec confirmation).
- Titre de chaque conversation généré automatiquement.
- Bouton stop pendant une réponse.
- Copier un message (appui long).
- Réglages : adresse du serveur, code d'accès, test de connexion.
- États d'erreur, chacun avec son humeur de la mascotte (voir §5).
- Organisation GitHub, CI/CD, analyse du code, suivi des performances.

**Exclus (étapes suivantes ou plus tard)**
- Outils de l'agent (Gmail, Agenda, recettes, sport).
- Sélecteur de modèle : le modèle est fixé dans la configuration du serveur.
- Mode clair, mode hors ligne avec cache, notifications.
- Build iOS (le code reste compatible, mais on ne publie pas d'appli iOS).
- Choix définitif de l'hébergement du serveur.

## 3. Identité et interface

### 3.1 Murphy
- L'agent s'appelle **Murphy**. Le nom du modèle (« glm-5 ») n'apparaît que dans les Réglages, comme information technique.
- **Mascotte** : une bulle de discussion violette (`#A78BFA`) avec des yeux et des joues roses. Ce choix est provisoire : on retravaillera la mascotte plus tard, donc elle doit rester un composant isolé et facile à remplacer.
- **Humeurs** de la mascotte (un seul composant `<Murphy mood="…">`) :

| Humeur | Quand |
|---|---|
| `content` | Par défaut : avatar des réponses, écran d'accueil, menu |
| `reflechit` | Entre l'envoi d'un message et le premier mot reçu |
| `oups` | Le modèle a renvoyé une erreur ou n'a pas répondu dans le délai |
| `dodo` | Serveur injoignable (bandeau « Murphy fait dodo ») |

### 3.2 Style
- Fond **noir pur**, look moderne et épuré (dans l'esprit d'Open WebUI).
- **Arrondis légers** : 8 px pour les boutons et les champs, 10 px pour les bulles, 12 à 14 px pour la barre de saisie, les cartes, le menu et le panneau du bas.
- Police : **Plus Jakarta Sans**.
- Bouton principal blanc avec texte noir. Seule couleur vive : le violet de la mascotte.
- Couleurs de base, qui seront centralisées dans un fichier de thème :

| Rôle | Valeur |
|---|---|
| Fond | `#000000` |
| Surface (menu, cartes) | `#0A0A0A` |
| Bulle utilisateur | `#1A1A1A` |
| Bordures | `#1A1A1A` / `#262626` |
| Texte | `#EDEDED`, texte fort `#FFFFFF` |
| Texte secondaire | `#A1A1A1` |
| Accent | `#A78BFA` |
| Danger | `#F87171` |
| Succès | `#86EFAC` sur `#052E16` |

- Accessibilité : zones tactiles d'au moins 44 px, contraste du texte d'au moins 4.5:1, libellés sur les boutons qui n'ont qu'une icône.

### 3.3 Écrans
1. **Discussion** : un en-tête (☰ et titre de la conversation), les messages (ceux de l'utilisateur dans des bulles à droite, ceux de Murphy sans bulle, avec l'avatar et le nom au-dessus) et la barre de saisie en bas. Pendant une réponse, le bouton d'envoi devient **stop**.
2. **Menu de côté** : s'ouvre avec ☰ ou en glissant depuis le bord. Il contient l'en-tête Murphy, le bouton « Nouvelle discussion », les conversations groupées par date (Aujourd'hui / Hier / Plus ancien) et Réglages en bas.
3. **Appui long sur une conversation** : un panneau qui monte du bas, avec Renommer et Supprimer. Supprimer demande une confirmation.
4. **Nouvelle discussion** : la mascotte, « Salut, moi c'est Murphy. De quoi veux-tu parler ? » et la barre de saisie.
5. **Réglages** : adresse du serveur, code d'accès (masqué), bouton « Tester la connexion », résultat du test (« Murphy est en ligne · modèle glm-5 ») et version de l'appli.
6. **Serveur injoignable** : un bandeau « Murphy fait dodo » avec un bouton Réessayer. Le message non envoyé reste affiché avec « Non envoyé · Réessayer ».

## 4. Architecture

### 4.1 Dépôt
Un **dépôt GitHub public** organisé en monorepo avec pnpm workspaces. Tout le code est en TypeScript strict.

```
murphy/
├── apps/mobile      → appli Expo (React Native)
├── apps/server      → serveur Node.js
├── packages/shared  → schémas zod et types partagés (API, événements de streaming)
└── docs/            → specs et plans
```

Comme le dépôt est public, **aucune donnée personnelle n'y entre** : ni l'URL du modèle, ni la clé, ni le code d'accès, ni les conversations. Toute la configuration passe par des fichiers `.env` ignorés par Git. Le dépôt ne contient qu'un fichier `.env.example` avec des valeurs factices.

### 4.2 Appli (`apps/mobile`)
- Expo (dernier SDK stable), Expo Router, navigation par menu de côté (drawer).
- Liste des messages avec **FlashList**, rendu Markdown avec **react-native-marked**.
- Adresse du serveur et code d'accès stockés avec **expo-secure-store** (zone chiffrée du téléphone).
- Lecture du flux SSE avec **`expo/fetch`** : le `fetch` standard de React Native ne lit pas une réponse au fur et à mesure. Le décodage des événements réutilise `decodeStreamEvent` de `packages/shared`.
- L'appli ne connaît ni le modèle ni la clé : elle ne parle qu'au serveur.
- Un message envoyé reste en mémoire dans l'appli tant que le serveur n'a pas confirmé l'avoir reçu. C'est ce qui permet l'état « Non envoyé · Réessayer ».

### 4.3 Serveur (`apps/server`)
- Node.js LTS avec **Fastify**.
- Appels au modèle via **Vercel AI SDK** et le fournisseur `@ai-sdk/openai-compatible`. Cette base servira aussi aux outils de l'étape 2.
- Base **SQLite** (better-sqlite3) avec **Drizzle ORM** et des migrations versionnées.
- Validation de toutes les entrées avec **zod**, en réutilisant les schémas de `packages/shared`.
- Journaux structurés avec **pino**. La clé et le code d'accès ne sont jamais écrits dans les journaux.

**Configuration (variables d'environnement)**

| Variable | Rôle |
|---|---|
| `LLM_BASE_URL` | URL de l'API compatible OpenAI |
| `LLM_API_KEY` | Clé du modèle |
| `LLM_MODEL` | Modèle utilisé (`glm-5`) |
| `ACCESS_TOKEN` | Code d'accès attendu de l'appli |
| `PORT` | Port d'écoute (3000 par défaut) |
| `HOST` | Adresse d'écoute (`0.0.0.0` par défaut, pour être joignable depuis le téléphone) |
| `DB_PATH` | Chemin du fichier SQLite |
| `LLM_IDLE_TIMEOUT_MS` | Délai d'inactivité du modèle avant abandon d'une réponse (60 000 ms par défaut) — ajoutée pendant l'implémentation, voir §11 |
| `LOG_LEVEL` | Niveau des journaux (`info` par défaut) — ajoutée pendant l'implémentation, voir §11 |

`LLM_BASE_URL` accepte aussi une URL qui finit par `/chat/completions` : le serveur retire ce suffixe.

Au démarrage, le serveur refuse de se lancer s'il manque une variable obligatoire.

### 4.4 Modèle de données

```
conversations(id uuid PK, title text NULL, created_at, updated_at)
messages(id uuid PK, conversation_id FK → conversations ON DELETE CASCADE,
         role 'user'|'assistant', content text,
         status 'complete'|'interrupted'|'error', created_at,
         seq integer)   -- ajouté pendant l'implémentation, voir §11
```

### 4.5 API
Chaque requête porte l'en-tête `Authorization: Bearer <code d'accès>`. Si le code est absent ou incorrect, le serveur répond `401`. Le code est comparé en temps constant, pour ne rien révéler par la durée de la comparaison.

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/health` | `{ status, model }`, utilisé par « Tester la connexion » |
| GET | `/conversations` | Liste triée par `updated_at` décroissant |
| POST | `/conversations` | Crée une conversation vide |
| PATCH | `/conversations/:id` | Renomme |
| DELETE | `/conversations/:id` | Supprime la conversation et ses messages |
| GET | `/conversations/:id/messages` | Historique |
| POST | `/conversations/:id/messages` | Envoie un message, la réponse arrive en **SSE** |
| POST | `/conversations/:id/messages/retry` | Régénère la dernière réponse (en erreur ou interrompue) sans dupliquer le message de l'utilisateur, en **SSE** |

**Événements SSE**, dans l'ordre :
1. `start` : identifiants du message de l'utilisateur et de la réponse, envoyés dès l'ouverture du flux ;
2. `delta` : un morceau de texte, autant de fois que nécessaire ;
3. `done` : identifiant du message enregistré ;
4. `title` : titre généré, au premier échange seulement.

En cas de problème, un événement `error` (code et message lisible) remplace la suite. Pendant l'attente, le serveur envoie un commentaire `: ping` toutes les 15 s pour garder la connexion ouverte.

La ligne de la réponse est créée en base dès le début (statut `interrupted`, contenu vide), puis mise à jour à la fin. Si le serveur s'arrête brutalement, il reste donc une trace cohérente.

**Autres règles :**
- Une seule réponse à la fois par conversation : un deuxième envoi pendant une réponse reçoit `409`.
- Limitation de débit : 300 requêtes par minute et par adresse IP, comptées **avant** la vérification du code d'accès (précision de l'implémentation, voir §11).
- Murphy reçoit un message système fixe : assistant personnel, réponses en français, claires et concises.

### 4.6 Trajet d'un message
1. L'appli envoie `POST /conversations/:id/messages` avec le texte.
2. Le serveur enregistre le message de l'utilisateur, puis envoie au modèle l'historique (les **50 derniers messages** au maximum).
3. Chaque morceau reçu du modèle est relayé tel quel en `delta`.
4. À la fin, le serveur enregistre la réponse (`complete`) et envoie `done`.
5. Après la **première** réponse d'une conversation, le serveur demande au modèle un titre de 6 mots maximum et l'envoie en `title`. Si ça échoue, le titre est le début du premier message, coupé à 40 caractères.
6. **Stop** : l'appli coupe la requête, le serveur interrompt l'appel au modèle et enregistre le texte reçu jusque-là avec le statut `interrupted`.

## 5. Gestion des erreurs

| Situation | Détection | Comportement |
|---|---|---|
| Serveur injoignable | Erreur réseau ou absence de réponse de `/health` | Bandeau « Murphy fait dodo » (humeur `dodo`) avec Réessayer. Le message est marqué « Non envoyé · Réessayer ». |
| Le modèle renvoie une erreur | Erreur de l'API du modèle | Événement `error`, message enregistré avec le statut `error`, affichage avec l'humeur `oups` et Réessayer. |
| Le modèle n'envoie rien pendant 60 s (`LLM_IDLE_TIMEOUT_MS`, voir §11) | Délai d'inactivité côté serveur, qui repart à chaque morceau reçu | Avant tout texte : même chose qu'une erreur du modèle. Après du texte : la réponse est marquée « interrompue ». |
| Coupure pendant une réponse | Flux interrompu | Le texte partiel est conservé et marqué « interrompue », avec Réessayer. |
| Stop | Requête coupée par l'appli | Le texte partiel est enregistré avec le statut `interrupted`. |
| Code d'accès incorrect | `401` | Redirection vers les Réglages avec un message explicatif. |
| Données reçues invalides | zod | `400` avec un message lisible, rien n'est enregistré. |
| Conversation introuvable | — | `404`, l'appli revient à une nouvelle discussion. |

## 6. Tests (TDD obligatoire)

On écrit **chaque fonctionnalité test d'abord** : le test échoue, on écrit le code qui le fait passer, puis on nettoie.

1. **Tests unitaires** (Vitest pour `shared` et `server`, Jest + React Native Testing Library pour `mobile`) : schémas, découpage des événements SSE, génération du titre, choix des 50 derniers messages, composants (bulle, liste, barre de saisie, mascotte et ses humeurs), groupement des conversations par date.
2. **Tests d'intégration du serveur** : vrai serveur, base SQLite en mémoire et **faux modèle** (un serveur HTTP local qui imite l'API OpenAI). Il simule une réponse en streaming, une erreur 500, une coupure au milieu du flux, un délai de plus de 60 s et un stop. Le CI n'appelle **jamais** le vrai modèle.
3. **Tests de bout en bout** avec **Maestro** sur un émulateur Android dans le CI. Parcours testés : envoyer un message et voir la réponse s'écrire, créer une conversation, la renommer, la supprimer, utiliser les Réglages, voir « Murphy fait dodo » quand le serveur est coupé.
4. **Test manuel contre le vrai modèle** : un script `pnpm smoke`, à lancer à la main avec le `.env` local. Il vérifie aussi si le serveur du modèle accepte les appels d'outils, en préparation de l'étape 2.

Couverture minimale exigée par le CI : **80 %**.

## 7. Organisation GitHub, qualité et CI/CD

### 7.1 Organisation
- Une **issue par tâche**, avec des modèles d'issue (fonctionnalité, bug) et des étiquettes (`mobile`, `serveur`, `shared`, `ci`, `bug`, `perf`).
- Un **jalon par étape** (Étape 1 à 4) et un **tableau GitHub Projects** : À faire → En cours → En revue → Fait.
- La branche **`main` est protégée** : on n'y touche que par PR, avec tous les contrôles du CI au vert.
- **Cycle d'une issue** : une branche, le test écrit d'abord, le code, une PR. Ensuite, **plusieurs agents relisent séparément** (bugs, sécurité, propreté du code). On corrige ce qu'ils trouvent et on relance une relecture. La fusion ferme l'issue.

### 7.2 Contrôles du CI (GitHub Actions, à chaque PR)

| Contrôle | Outil |
|---|---|
| Style et erreurs courantes | ESLint + Prettier |
| Types | `tsc --noEmit` (strict) |
| Tests et couverture (≥ 80 %) | Vitest, Jest |
| Tests de bout en bout | Maestro (quand la PR touche `apps/mobile`) |
| Analyse de sécurité | CodeQL, Semgrep |
| Qualité globale | SonarCloud |
| Dépendances vulnérables | Dependabot (alertes et PR de mise à jour), OSV-Scanner |
| Secrets dans le code | Gitleaks |
| Code et dépendances inutilisés | Knip |
| Performance | voir §8 |

### 7.3 Déploiement (CD)
- **Serveur** : à chaque fusion sur `main`, une image Docker est construite et publiée sur GitHub Container Registry (GHCR). Le déploiement automatique vers une machine sera ajouté quand l'hébergement sera choisi.
- **Appli** : à chaque tag de version, **EAS Build** produit un APK Android. Les mises à jour qui ne touchent que le code JavaScript passent par **EAS Update**, sans réinstaller l'appli.

## 8. Performance

| Objectif | Seuil | Vérification |
|---|---|---|
| Ouverture de l'appli à froid | < 1,5 s sur un Android milieu de gamme | Mesure de démarrage dans les tests de bout en bout |
| Délai ajouté par le serveur avant le premier mot | < 50 ms | Test de performance dans le CI, avec le faux modèle |
| Défilement des longues conversations | 60 images/s | FlashList, test avec 500 messages |
| Régression d'affichage | aucune d'une version à l'autre | Reassure compare chaque PR à `main` |
| Taille du bundle JS | alerte si +10 % | Contrôle de taille dans le CI |

## 9. Hébergement et réseau
- **Pendant le développement**, le serveur tourne sur le PC, et le téléphone le joint s'il est sur le même Wi-Fi.
- **Ensuite**, il ira sur un VPS, un mini-PC à la maison ou une machine chez l'hébergeur du modèle (à décider à la fin de l'étape 1).
- **Tailscale** relie le téléphone et le serveur en réseau privé : le serveur n'est jamais exposé sur Internet. Le code d'accès ajoute une deuxième protection.

## 10. Prérequis pour démarrer
- Un compte GitHub et un dépôt public `murphy` (créé au début de l'implémentation).
- Node.js LTS et pnpm sur le PC.
- Un téléphone Android avec Expo Go pour le développement, puis le build de développement EAS.
- Un compte Expo (gratuit) pour EAS Build et EAS Update.
- Un compte SonarCloud relié au dépôt.
- Le fichier `.env` local avec l'URL du modèle, la clé et un code d'accès choisi.

## 11. Écarts constatés pendant l'implémentation

Le plan 2 (serveur) est terminé. Ce qui suit corrige ou précise ce document d'après le code fusionné, qui fait référence. La documentation d'utilisation est dans `apps/server/README.md`, et les constats des revues dans `docs/superpowers/plans/2026-11-28-plan2-notes-de-revue.md`.

| Sujet | Ce document disait | Ce que fait le serveur |
|---|---|---|
| Variables d'environnement | Sept variables (§4.3) | Neuf : `LLM_IDLE_TIMEOUT_MS` (entier de 1 à 2147483647, 60000 par défaut) et `LOG_LEVEL` (`fatal` à `trace`, ou `silent` ; `info` par défaut) complètent la liste ; `HOST` vaut `0.0.0.0` par défaut. `DB_PATH` vaut `./data/murphy.sqlite` par défaut ; le fichier de la base reçoit les droits `600` à chaque démarrage, et son dossier, s'il est créé, les droits `700`. `PORT` accepte 0 à 65535. `ACCESS_TOKEN` doit faire au moins 16 caractères ASCII imprimables sans espace et ne pas commencer par `remplace-moi` ; `LLM_BASE_URL` doit être une URL `http` ou `https` sans identifiants ni paramètres. Une variable facultative vide compte comme absente. |
| Ordre des messages | `created_at` seul (§4.4) | Une colonne `seq` (entier, unique par conversation) fixe l'ordre des messages : deux messages peuvent avoir le même `created_at`. |
| Événement `start` | — | Premier événement du flux : `{ type: 'start', userMessageId, assistantMessageId }`. Ordre complet : `start`, `delta`…, `done`, puis `title` au premier échange seulement, puis fermeture du flux. |
| Reprise d'une réponse | — | `POST /conversations/:id/messages/retry` régénère sur place la dernière réponse en `error` ou `interrupted` (même identifiant). Si la reprise s'arrête avant tout nouveau texte, la ligne enregistrée reste inchangée (contenu et statut), même si un événement `error` est envoyé. Réponse complète ou conversation vide : `409` « Rien à réessayer. ». |
| Délai du modèle | « 60 s sans premier mot » (§5, §6) | Un délai d'**inactivité** (`LLM_IDLE_TIMEOUT_MS`, 60 s par défaut) qui repart à chaque morceau de texte ou de raisonnement. Expiré avant tout texte visible : `llm_timeout` ; après du texte visible : `interrupted`. |
| Coupure du flux du modèle | « Coupure → interrompue » (§5) | Seulement après du texte visible. Une coupure, une erreur ou une réponse faite d'espaces **avant tout texte visible** donne `llm_error`, et la ligne passe en `error` avec un contenu vide (des `delta` faits d'espaces ont pu partir avant). |
| Historique envoyé au modèle | Les 50 derniers messages (§4.6) | Les 50 derniers messages **non vides** (une réponse en erreur, vide, est sautée), en commençant par un message de l'utilisateur. La réponse en cours de génération n'y figure jamais. |
| Limitation de débit | 300 requêtes par minute et par IP (§4.5) | Inchangé, mais comptée **avant** la vérification du code d'accès, sur toutes les routes, y compris les chemins inconnus. `trustProxy` reste désactivé. Au-delà : `429` « Trop de requêtes. Réessaie dans un instant. ». |
| Titre automatique | 6 mots, secours à 40 caractères (§4.6) | Un titre n'est généré que pour la réponse au **premier message de l'utilisateur** : à l'envoi, ou lors d'une reprise réussie de cette réponse. Si cette première réponse échoue et que l'utilisateur envoie un autre message au lieu de réessayer, la conversation garde `title: null` jusqu'à ce qu'il la renomme. Le modèle reçoit au plus les 2 000 premiers points de code du premier message. Un titre de plus de 6 mots ou de plus de 120 caractères est refusé. Secours : première ligne lisible du premier message, coupée à 40 caractères puis « … », ou « Nouvelle conversation ». Délai de 15 s. Le verrou de la conversation est libéré dès `done` : le message suivant peut partir pendant la génération du titre. |
| Arrêt du serveur | — | Pendant l'arrêt, un envoi ou une reprise reçoit `409` « Le serveur s'arrête. Réessaie dans un instant. » (ou le `503` de Fastify). Les réponses en cours enregistrent leur texte partiel en `interrupted`, avec une échéance de 5 s ; leur flux se ferme sans `done` ni `error`. Code de sortie 0, ou 1 si l'échéance est dépassée. |
| Limites de longueur | « Données invalides : 400 » (§5) | Message : 1 à 20 000 caractères ; titre : 1 à 120 caractères. Les deux sont comptés en **points de code Unicode**, après retrait des espaces autour. Corps de plus de 1 Mio : `413`. |
| Image Docker | Publiée sur GHCR (§7.3) | Image `ghcr.io/<propriétaire>/murphy-server`, construite pour **amd64 seulement**. Elle tourne sous l'utilisateur non root uid 1000 et garde la base dans un volume `/data` (`DB_PATH=/data/murphy.sqlite`), qui doit appartenir à l'uid 1000. Contrôle de santé sur `/health` avec le code d'accès. |
| `pnpm smoke` | Streaming et appels d'outils (§6) | Un troisième essai, informatif, vérifie que le modèle accepte **deux messages utilisateur consécutifs** (la forme d'une conversation après une réponse en erreur). Les appels d'outils sont testés sans streaming. La mesure de la durée du titre et de la fréquence des réponses vides, reportée à l'issue #55, y est faite depuis (options `--titles` et `--no-thinking`). |
| Couverture | 80 % minimum (§6) | Le serveur exige 90 % (lignes, fonctions, instructions) et 85 % (branches). |
