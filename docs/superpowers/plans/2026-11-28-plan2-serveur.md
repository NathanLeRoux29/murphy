# Plan 2 — Serveur Murphy : plan d'implémentation

> **État d'exécution (2026-11-29) :** le plan 2 est **terminé** : la PR de la tâche 15 est la dernière. Seule reste la vérification finale avec un vrai `.env` (`pnpm smoke`, puis une discussion avec `curl`), que le propriétaire fait à la main : elle appelle le vrai modèle et ne passe jamais par le CI. Non fait : la mesure, par `pnpm smoke`, de la durée de génération du titre et de la fréquence des réponses vides (notes de revue, « Tâche 12 — suite ») ; elle est reportée à l'issue #55 « pnpm smoke : mesurer la durée du titre et la fréquence des réponses vides ». Le code de `apps/server` et de `packages/shared` fait désormais **référence** ; là où ce plan s'en écarte, c'est le code qui a raison. Les exigences et constats ajoutés pendant les revues sont dans [`2026-11-28-plan2-notes-de-revue.md`](2026-11-28-plan2-notes-de-revue.md), les écarts avec le design au §11 de la spec, et l'utilisation du serveur dans `apps/server/README.md`.

> **Pour les agents :** sous-skill OBLIGATOIRE : utiliser superpowers:subagent-driven-development pour exécuter ce plan tâche par tâche. Chaque tâche correspond à une issue GitHub `[Plan 2.N]` et à une PR.

**Objectif :** un serveur `apps/server` qui permet de discuter avec Murphy en streaming, d'enregistrer les conversations et de les gérer, protégé par un code d'accès, testé sans jamais appeler le vrai modèle.

**Architecture :** Fastify expose une API JSON et un flux SSE. Les routes dépendent de trois briques injectées :
- la configuration validée ;
- les accès à la base SQLite (Drizzle) ;
- un client de modèle (`LlmClient`) qui enveloppe le Vercel AI SDK.

Les tests d'intégration lancent la vraie application avec une base en mémoire et un **faux modèle** : un petit serveur HTTP local compatible OpenAI. Le contrat des événements de streaming vient de `@murphy/shared`.

**Stack (versions vérifiées le 2026-11-28) :** Node.js 24, Fastify 5, `@fastify/rate-limit` 11, Vercel AI SDK (`ai` 7, `@ai-sdk/openai-compatible` 3), better-sqlite3 13, Drizzle ORM 0.45 avec drizzle-kit 0.31, zod 4, pino 10, Vitest 5, tsdown, tsx, Docker.

## Comment lire ce plan

Les bibliothèques ont beaucoup évolué. Ce plan fixe donc, pour chaque tâche, **les fichiers, les interfaces exactes, les comportements et la liste des tests à écrire**. Il ne recopie pas chaque ligne de code. L'agent qui implémente doit :

1. **Vérifier l'API réelle des versions installées** (types dans `node_modules`, documentation officielle) avant d'écrire du code qui en dépend. Si une API diffère de ce que le plan suppose, il s'adapte **en gardant les contrats du plan** et le signale dans son rapport.
2. **Suivre le TDD strict** : écrire les tests listés, les voir échouer pour la bonne raison, écrire le code minimal, nettoyer.
3. **Ne rien ajouter** qui ne soit pas demandé (YAGNI).

Ce plan a été relu par un agent qui a vérifié par des essais réels les points marqués « mesuré ».

## Règles transverses

- **Une tâche = une branche + une PR.**
  - Branche : `feat/<numéro d'issue>-<résumé>` créée depuis `main` à jour.
  - Titre de PR au format de commit, corps avec `Closes #<numéro>`.
  - `main` est protégée : jamais de push direct.
- **Avant d'ouvrir la PR :** `pnpm check` passe en local.
- **Fusion :** squash quand les 5 contrôles sont verts et que les deux revues (conformité, qualité) n'ont plus de remarque. Ne pas supprimer la branche.
- **Ne jamais supprimer** de fichier, de branche ni d'historique. Ne jamais utiliser `--no-verify`.
- **Dépôt public :** aucune URL de modèle, clé, code d'accès, nom de personne, e-mail ni chemin absolu dans un fichier suivi, une PR ou une issue.
- **Node via nvm :** si `node` ou `pnpm` est introuvable, lancer `. "$NVM_DIR/nvm.sh"` avant la commande.
- **Versions partagées :** `zod`, `typescript`, `vitest`, `@vitest/coverage-v8` passent par `catalog:`. Toute nouvelle dépendance utilisée par plusieurs packages rejoint le catalogue.
- **Politique de dépendances :**
  - une nouvelle dépendance doit avoir plus de 24 h (`minimumReleaseAge`) ;
  - `strictDepBuilds` est activé : une dépendance avec script d'installation doit recevoir une entrée explicite dans `allowBuilds` ;
  - si `trustPolicy: no-downgrade` refuse un paquet, utiliser un `trustPolicyExclude` justifié, sans désactiver la politique.
- **Contrôles obligatoires :** ne jamais renommer les jobs `quality`, `codeql`, `semgrep`, `osv-scanner` et `gitleaks`, et ne jamais leur ajouter de filtre `paths:`.
- **Issue #1 :** à partir du 2026-12-04, traiter l'issue #1 en priorité (passage de `minimumReleaseAge` à 10080). Sinon le job `quality` échoue sur toutes les PR dès le 2026-12-05.
- **Langues :** code et identifiants en anglais, messages destinés à l'utilisateur en français.
- **Confidentialité des journaux :** ne jamais passer au journal la configuration, des en-têtes, une erreur du AI SDK, le contenu d'un message ni l'URL du modèle. Voir la tâche 11.
- **Tests :** pas de `sleep` arbitraire. Attendre une condition avec `vi.waitFor`, et injecter les durées (minuteries, intervalles) par les options de l'application.
- **Identifiants de test :** `z.uuid()` refuse les UUID sans version valide. Utiliser la forme `00000000-0000-4000-8000-00000000000N`.

## Compléments au design

Le design de l'étape 1 est complété sur ces points, reportés dans la spec par la même PR que ce plan.

| Sujet | Décision |
|---|---|
| Événement `start` | Premier événement du flux : `{ type: 'start', userMessageId, assistantMessageId }`. L'appli connaît ainsi les identifiants même si la suite échoue. |
| Message de la réponse | La ligne `assistant` est créée **dès le début** (`interrupted`, contenu vide), puis mise à jour à la fin. Un arrêt brutal du serveur laisse donc une trace cohérente. |
| Réessayer une réponse | Route `POST /conversations/:id/messages/retry`. Elle régénère la dernière réponse sur place, sans dupliquer le message de l'utilisateur. |
| Identité de Murphy | Des instructions système fixes : Murphy, assistant personnel, répond en français, de façon claire et concise. |
| Délai d'inactivité | Si le modèle n'envoie rien pendant 60 s, la réponse est abandonnée : `llm_timeout` avant tout texte, `interrupted` après. La minuterie repart à chaque morceau reçu, texte ou raisonnement. |
| Maintien de connexion | Le serveur envoie un commentaire SSE `: ping` toutes les 15 s. |
| Adresse d'écoute | Variable `HOST`, `0.0.0.0` par défaut. |
| URL du modèle | `LLM_BASE_URL` accepte une URL qui finit par `/chat/completions` : le serveur retire ce suffixe. |
| Limitation de débit | 300 requêtes par minute et par adresse IP, **appliquée avant la vérification du code d'accès**. `trustProxy` reste désactivé. |
| Ordre des événements | `start`, `delta`…, `done`, puis `title` (première réponse seulement), puis fermeture. |
| Hors périmètre | CORS, pagination des messages, `GET /conversations/:id`. |

## Structure des fichiers

```
apps/server/
├── package.json            → @murphy/server
├── tsconfig.json           → extends base, "types": ["node"]
├── vitest.config.ts        → couverture ≥ 90 % (branches ≥ 85 %)
├── vitest.perf.config.ts   → tests de performance, sans couverture
├── tsdown.config.ts        → bundle ESM, @murphy/shared inclus
├── drizzle.config.ts
├── Dockerfile
├── .env.example
├── README.md
├── drizzle/                → migrations SQL générées
├── scripts/smoke.ts        → test manuel contre le vrai modèle
├── perf/overhead.perf.ts   → mesure du délai ajouté
├── src/
│   ├── config.ts           → loadConfig(env)
│   ├── logger.ts           → options pino, masquage des secrets
│   ├── errors.ts           → AppError, registerErrorHandler()
│   ├── auth.ts             → registerAuth(), code d'accès
│   ├── rateLimit.ts        → registerRateLimit()
│   ├── db/schema.ts        → tables Drizzle
│   ├── db/client.ts        → createDb(path, options)
│   ├── db/conversations.ts → accès aux conversations
│   ├── db/messages.ts      → accès aux messages
│   ├── llm/client.ts       → LlmClient, LlmError, createLlmClient()
│   ├── llm/history.ts      → selectHistory()
│   ├── llm/systemPrompt.ts → instructions de Murphy
│   ├── llm/title.ts        → generateTitle(), fallbackTitle()
│   ├── llm/probe.ts        → sondes du script smoke
│   ├── stream/sse.ts       → openSseStream(reply)
│   ├── stream/reply.ts     → streamAssistantReply(), ActiveReplies
│   ├── routes/health.ts
│   ├── routes/conversations.ts
│   ├── routes/messages.ts
│   ├── app.ts              → buildApp(deps)
│   └── server.ts           → point d'entrée
└── test/
    ├── fakeLlm.ts          → faux modèle compatible OpenAI
    └── helpers.ts          → buildTestApp(), readSse(), readRawSse()

packages/shared/src/
├── streamEvents.ts         → ajout de l'événement `start`
├── api.ts                  → schémas des ressources et des requêtes
└── api.test.ts
```

Chaque fichier de `src/` a son fichier de test voisin, sauf `server.ts` (point d'entrée, exclu de la couverture et testé par un lancement réel à la tâche 11).

---

### Tâche 1 : Schémas d'API partagés et événement `start`

**Fichiers :** créer `packages/shared/src/api.ts`, `api.test.ts` ; modifier `streamEvents.ts`, `streamEvents.test.ts`, `index.ts`.

**Événement `start` :** ajouter au contrat `{ type: 'start', userMessageId: z.uuid(), assistantMessageId: z.uuid() }`, dans l'union `streamEventSchema`. Les tests existants d'aller-retour et de rejet gagnent ce type.

**Exports de `api.ts` (zod 4) :**

```ts
export const messageRoleSchema = z.enum(['user', 'assistant']);
export const messageStatusSchema = z.enum(['complete', 'interrupted', 'error']);

export const conversationSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const messageSchema = z.object({
  id: z.uuid(),
  conversationId: z.uuid(),
  role: messageRoleSchema,
  content: z.string(),
  status: messageStatusSchema,
  createdAt: z.iso.datetime(),
});

export const MAX_MESSAGE_LENGTH = 20_000;
export const MAX_TITLE_LENGTH = 120;

export const createMessageRequestSchema = z.object({
  content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});
export const renameConversationRequestSchema = z.object({
  title: z.string().trim().min(1).max(MAX_TITLE_LENGTH),
});

export const healthResponseSchema = z.object({ status: z.literal('ok'), model: z.string().min(1) });
export const conversationListResponseSchema = z.object({ conversations: z.array(conversationSchema) });
export const messageListResponseSchema = z.object({ messages: z.array(messageSchema) });

export const apiErrorCodeSchema = z.enum(['invalid_request', 'unauthorized', 'not_found', 'conflict', 'rate_limited', 'internal']);
export const apiErrorSchema = z.object({
  error: z.object({ code: apiErrorCodeSchema, message: z.string().min(1) }),
});
```

Plus les types déduits : `Conversation`, `Message`, `MessageRole`, `MessageStatus`, `CreateMessageRequest`, `RenameConversationRequest`, `HealthResponse`, `ApiError`, `ApiErrorCode`.

**Tests à écrire :**
- `start` : aller-retour encodage/décodage ; un identifiant non UUID est refusé ;
- une conversation valide est acceptée, avec un titre `null` aussi ;
- un `id` qui n'est pas un UUID est refusé ; une date non ISO est refusée ;
- `createMessageRequestSchema` retire les espaces autour du contenu ;
- un contenu vide ou fait seulement d'espaces est refusé ;
- un contenu de `MAX_MESSAGE_LENGTH + 1` caractères est refusé, de `MAX_MESSAGE_LENGTH` accepté ;
- mêmes trois cas pour le titre avec `MAX_TITLE_LENGTH` ;
- un rôle ou un statut inconnu est refusé ;
- `apiErrorSchema` refuse un code inconnu.

**Fin de tâche :** couverture de `shared` toujours à 100 % (tout nouveau fichier de schéma doit être importé par un test), `pnpm check` vert.

---

### Tâche 2 : Squelette du serveur et configuration

**Fichiers :** créer `apps/server/package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.example`, `src/config.ts`, `src/config.test.ts` ; modifier `pnpm-workspace.yaml`, `sonar-project.properties`, `eslint.config.js`, `packages/shared/vitest.config.ts`, et `knip.json` si nécessaire.

**Mise en place du package :**
- Nom `@murphy/server`, `private`, `type: module`.
- Scripts `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `test:coverage` (`vitest run --coverage`). Les trois sont obligatoires, sinon `pnpm -r` saute le package sans rien dire.
- Dépendances : `zod` (`catalog:`). `@murphy/shared` (`workspace:*`) est ajouté à la tâche qui l'importe en premier, pour que Knip ne le signale pas. En développement : `typescript`, `vitest`, `@vitest/coverage-v8`, `@types/node` (tous en `catalog:` ; `@types/node` version 24 rejoint le catalogue).
- `tsconfig.json` : `extends` la base, `"types": ["node"]`, `noEmit`, `include` couvrant `src`, `test`, `scripts`, `perf` et les fichiers de config `.ts`. ESLint refuse tout fichier TypeScript qui n'appartient à aucun `tsconfig`.
- `vitest.config.ts` : couverture v8, seuils 90 (lignes, fonctions, instructions) et 85 (branches), exclusions `src/server.ts`, les tests, `test/`, `scripts/`, `perf/`.
- Rapport lcov : dans `apps/server` **et** `packages/shared`, utiliser `reporter: ['text', ['lcov', { projectRoot: '../..' }]]`, et vérifier que le rapport contient `SF:apps/server/src/...`. Sans cela, SonarCloud ne distingue pas les fichiers d'un package à l'autre.
- `sonar-project.properties` : `sonar.sources=packages,apps`, `sonar.tests=packages,apps`, et les deux rapports lcov.
- `eslint.config.js` : règle `no-console: 'error'` pour `apps/server/src/**`.
- `knip.json` : ajouter un bloc `apps/server` seulement si Knip signale un point d'entrée non détecté.

**`loadConfig(env: NodeJS.ProcessEnv): Config`**

| Variable | Règle | Défaut |
|---|---|---|
| `LLM_BASE_URL` | URL http(s) obligatoire. Un suffixe `/chat/completions` et les `/` finaux sont retirés. | — |
| `LLM_API_KEY` | Obligatoire, non vide | — |
| `LLM_MODEL` | Obligatoire, non vide | — |
| `ACCESS_TOKEN` | Obligatoire, au moins 16 caractères, différent de la valeur d'exemple | — |
| `PORT` | Entier de 0 à 65535 (0 = port libre, pour les tests) | `3000` |
| `HOST` | Chaîne non vide | `0.0.0.0` |
| `DB_PATH` | Chaîne non vide | `./data/murphy.sqlite` |
| `LLM_IDLE_TIMEOUT_MS` | Entier positif | `60000` |
| `LOG_LEVEL` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` ou `silent` | `info` |

`Config` est un objet figé : `{ llm: { baseUrl, apiKey, model, idleTimeoutMs }, accessToken, port, host, dbPath, logLevel }`.

En cas d'erreur, `loadConfig` lève une `ConfigError` dont le message **liste toutes les variables fautives par leur nom**, sans jamais afficher leur valeur.

**`.env.example` :** toutes les variables, un commentaire par variable, des valeurs factices (`https://exemple.invalid/v1`). La valeur d'exemple d'`ACCESS_TOKEN` est `remplace-moi` : trop courte, elle fait échouer la validation tant qu'on ne l'a pas changée.

**Tests à écrire :**
- une configuration complète est chargée, avec les défauts appliqués ;
- chaque variable obligatoire manquante est nommée dans l'erreur (test paramétré) ;
- plusieurs variables manquantes sont toutes nommées dans une seule erreur ;
- le message d'erreur ne contient aucune des valeurs fournies ;
- `LLM_BASE_URL` : `https://exemple.test/v1/chat/completions` et `https://exemple.test/v1/` donnent `https://exemple.test/v1` ;
- `LLM_BASE_URL` qui n'est pas une URL http(s) est refusée ;
- `ACCESS_TOKEN` de 15 caractères est refusé, de 16 accepté ;
- `PORT` non numérique, `-1` et `70000` sont refusés ; `0` est accepté ;
- `LOG_LEVEL` inconnu est refusé ;
- l'objet renvoyé est figé ;
- **synchronisation** : les variables de `.env.example` sont exactement celles que `loadConfig` connaît ;
- `.env.example` chargé tel quel est refusé à cause d'`ACCESS_TOKEN`.

---

### Tâche 3 : Base SQLite

**Fichiers :** créer `src/db/schema.ts`, `src/db/client.ts`, `src/db/conversations.ts`, `src/db/messages.ts`, leurs tests, `drizzle.config.ts`, `drizzle/` (migration générée) ; ajouter le script `db:generate`.

**Dépendances :** `better-sqlite3`, `drizzle-orm` ; en développement `drizzle-kit`, `@types/better-sqlite3`. better-sqlite3 13 embarque ses binaires et n'a pas de script d'installation. Si `esbuild` (tiré par drizzle-kit) demande une autorisation, lui donner une entrée explicite dans `allowBuilds`. Si `pnpm format:check` rejette les fichiers générés dans `drizzle/`, ajouter ce dossier à `.prettierignore`.

**Schéma :**

```
conversations(id TEXT PK, title TEXT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)
messages(id TEXT PK, conversation_id TEXT NOT NULL → conversations(id) ON DELETE CASCADE,
         role TEXT NOT NULL CHECK(role IN ('user','assistant')),
         content TEXT NOT NULL,
         status TEXT NOT NULL CHECK(status IN ('complete','interrupted','error')),
         created_at INTEGER NOT NULL,
         seq INTEGER NOT NULL,
         UNIQUE(conversation_id, seq))
INDEX conversations(updated_at)
```

Les dates sont des entiers en millisecondes. `seq` est un compteur croissant par conversation, calculé dans la même transaction synchrone que l'insertion : il donne un ordre stable même quand deux messages ont la même milliseconde.

**`createDb(path: string, options: { migrationsFolder: string; now?: () => number; newId?: () => string }): Db`**
- `path` vaut `':memory:'` pour les tests ; le dossier parent d'un fichier est créé s'il n'existe pas ;
- active `journal_mode = WAL` et `foreign_keys = ON` ;
- applique les migrations de `migrationsFolder`. **Ce chemin est obligatoire et fourni par l'appelant** : calculé dans `client.ts`, il serait faux une fois le code compilé en un seul fichier (mesuré) ;
- renvoie `{ conversations, messages, close() }`.

**Interfaces :** les fonctions renvoient des objets au format de `@murphy/shared` (dates en ISO).

```ts
interface ConversationStore {
  create(): Conversation;
  list(): Conversation[];                      // updatedAt décroissant
  get(id: string): Conversation | undefined;
  rename(id: string, title: string): Conversation | undefined;
  setTitleIfEmpty(id: string, title: string): boolean;
  remove(id: string): boolean;
}

interface MessageStore {
  append(input: { conversationId: string; role: MessageRole; content: string; status: MessageStatus }): Message;
  update(id: string, patch: { content: string; status: MessageStatus }): Message | undefined;
  list(conversationId: string): Message[];     // seq croissant
  last(conversationId: string): Message | undefined;
}
```

`append` et `update` mettent à jour `updated_at` de la conversation, dans la même transaction.

**Tests à écrire (base en mémoire, horloge et identifiants injectés) :**
- `create` renvoie une conversation sans titre, avec deux dates égales ;
- `list` trie par `updatedAt` décroissant ;
- `get` renvoie `undefined` pour un identifiant inconnu ;
- `rename` change le titre et `updatedAt`, et renvoie `undefined` si la conversation n'existe pas ;
- `setTitleIfEmpty` pose le titre une seule fois, ne remplace pas un titre existant, et renvoie `false` pour une conversation inconnue ;
- `remove` supprime la conversation **et ses messages**, et renvoie `false` si elle n'existe pas ;
- `append` numérote `seq` à partir de 1 par conversation et met à jour `updatedAt` ;
- `append` sur une conversation inconnue lève une erreur ;
- `list` des messages respecte l'ordre d'ajout même avec une horloge figée ;
- `update` change le contenu et le statut, et renvoie `undefined` si le message n'existe pas (ou plus) ;
- `last` est correct, y compris sur une conversation vide ;
- un rôle ou un statut invalide est refusé par la base ;
- les données survivent à une fermeture et réouverture, avec un fichier dans un dossier temporaire ;
- les migrations s'appliquent deux fois de suite sans erreur.

---

### Tâche 4 : Erreurs, limitation de débit et authentification

**Fichiers :** créer `src/errors.ts`, `src/rateLimit.ts`, `src/auth.ts`, leurs tests.

**Dépendances :** `fastify`, `@fastify/rate-limit`, `@murphy/shared`.

**`errors.ts` :**
- `class AppError extends Error { constructor(public statusCode: number, public code: ApiErrorCode, message: string) }` ;
- fabriques `invalidRequest(message)`, `unauthorized()`, `notFound(message)`, `conflict(message)` ;
- `registerErrorHandler(app)` : toute erreur devient `{ error: { code, message } }`, conforme à `apiErrorSchema`.

| Erreur | Réponse |
|---|---|
| `AppError` | Son statut, son code, son message |
| Erreur 4xx de Fastify (JSON invalide, corps vide avec `content-type: application/json`, 413, 415) | Même statut, `invalid_request`, « Requête invalide. » |
| Dépassement de débit | `429 rate_limited`, « Trop de requêtes. Réessaie dans un instant. » |
| Route inconnue | `404 not_found`, « Route introuvable. » |
| Toute autre erreur | `500 internal`, « Erreur interne du serveur. » ; l'erreur d'origine est journalisée |

**`rateLimit.ts` :** `registerRateLimit(app, { max })` enregistre `@fastify/rate-limit` (fenêtre d'une minute, par adresse IP) et un gestionnaire de route inconnue lui aussi limité (`setNotFoundHandler({ preHandler: app.rateLimit() }, …)`).

**`auth.ts` :** `registerAuth(app, accessToken)` ajoute un hook global **`preParsing`**.
- Pourquoi `preParsing` : le hook de limitation de débit s'exécute au niveau de la route, après `onRequest`. Un contrôle du code en `onRequest` répondrait 401 avant que la limite ne compte la requête (mesuré : cinq mauvais codes, cinq 401, jamais de 429). En `preParsing`, la limite passe d'abord, et le corps n'est toujours pas lu pour une requête non autorisée.
- La requête doit porter `Authorization: Bearer <code>`.
- Comparaison en temps constant : `timingSafeEqual` sur les empreintes SHA-256 des deux valeurs, ce qui évite aussi de révéler la longueur.
- En cas d'échec : `401 unauthorized`, « Code d'accès incorrect. », avec l'en-tête `WWW-Authenticate: Bearer`.
- Aucune route n'est exemptée, `/health` compris.

**Ordre d'enregistrement imposé :** gestionnaire d'erreurs, limitation de débit (attendue avec `await`), authentification, puis les routes **déclarées dans des plugins**. Des routes déclarées directement après un `app.register(rateLimit)` non attendu ne sont pas limitées du tout (mesuré).

**Tests à écrire (application minimale : `registerErrorHandler`, `registerRateLimit`, `registerAuth`, une route `/ping` dans un plugin) :**
- sans en-tête → 401, corps conforme à `apiErrorSchema`, en-tête `WWW-Authenticate` présent ;
- schéma `Basic` → 401 ;
- `Bearer` avec un mauvais code de même longueur, plus court, plus long → 401 ;
- `Bearer` avec le bon code → 200 ;
- avec une limite de 3 : la 4ᵉ requête **avec un mauvais code** reçoit 429, et la 4ᵉ requête valide aussi ;
- le corps d'une requête non autorisée n'est pas lu (un JSON invalide avec un mauvais code donne 401, pas 400) ;
- une `AppError` levée dans une route donne son statut et son code ;
- une erreur inattendue donne 500 avec le message générique, sans le message d'origine ;
- JSON invalide → `400 invalid_request` ; corps vide avec `content-type: application/json` → 400 ; type de contenu inconnu → 415 ; corps trop gros → 413 ; tous avec le code `invalid_request` ;
- route inconnue → `404 not_found`, et elle est limitée en débit.

---

### Tâche 5 : Application, `/health` et conversations

**Fichiers :** créer `src/app.ts`, `src/logger.ts` (version minimale), `src/llm/client.ts` (types seulement), `src/routes/health.ts`, `src/routes/conversations.ts`, `test/helpers.ts`, leurs tests.

```ts
interface AppOptions {
  rateLimitMax: number;      // défaut 300
  pingIntervalMs: number;    // défaut 15_000
  titleTimeoutMs: number;    // défaut 15_000
}
interface AppDeps {
  config: Config;
  db: Db;
  llm: LlmClient;
  options?: Partial<AppOptions>;
  loggerStream?: DestinationStream;   // pour capturer les journaux en test
}
export function buildApp(deps: AppDeps): Promise<FastifyInstance>;
```

- `buildApp` est **asynchrone** et suit l'ordre d'enregistrement de la tâche 4.
- Fastify est créé avec `trustProxy: false` et `forceCloseConnections: true`.
- `src/llm/client.ts` déclare dès maintenant `LlmClient`, `ChatMessage` et `LlmError` (voir tâche 7) ; l'implémentation vient à la tâche 7.

| Route | Réponse |
|---|---|
| `GET /health` | `200 { status: 'ok', model }` |
| `GET /conversations` | `200 { conversations }` |
| `POST /conversations` | `201` et la conversation créée (corps de requête vide accepté) |
| `PATCH /conversations/:id` | `200` et la conversation renommée |
| `DELETE /conversations/:id` | `204` sans corps |
| `GET /conversations/:id/messages` | `200 { messages }` |

**Messages d'erreur (en français, jamais le message par défaut de zod) :**
- identifiant mal formé → `400`, « Identifiant de conversation invalide. » ;
- titre invalide → `400`, « Le titre doit contenir entre 1 et 120 caractères. » ;
- conversation inconnue → `404`, « Conversation introuvable. ».

**`test/helpers.ts` :** `buildTestApp(overrides?)` construit l'application avec une base en mémoire, une configuration de test, un `LlmClient` factice et un journal `silent`, et renvoie `{ app, db, authHeaders }`.

**Tests à écrire (`app.inject`) :**
- `/health` renvoie le nom du modèle et valide `healthResponseSchema` ; sans code → 401 ;
- avec `rateLimitMax: 3`, la 4ᵉ requête avec un mauvais code reçoit 429 (vérifie le câblage réel de `buildApp`) ;
- création → 201, puis la conversation apparaît dans la liste ;
- la liste est triée par `updatedAt` décroissant ;
- renommage → 200 avec le nouveau titre, nettoyé de ses espaces ;
- renommage avec un titre vide ou trop long → 400 avec le message français ;
- renommage, suppression et lecture des messages d'une conversation inconnue → 404 ;
- identifiant mal formé → 400 ;
- suppression → 204, puis la conversation n'est plus listée et ses messages ont disparu ;
- lecture des messages : dans l'ordre, conformes à `messageListResponseSchema`.

---

### Tâche 6 : Faux modèle compatible OpenAI

**Fichiers :** créer `test/fakeLlm.ts`, `test/fakeLlm.test.ts` ; mettre à jour la mention du faux modèle dans `CLAUDE.md`.

Un serveur `node:http` local qui imite `POST /chat/completions` au format OpenAI. Il distingue deux sortes de requêtes, **avec une file de scénarios pour chacune** :
- les requêtes en streaming (`stream: true`) : réponse SSE `data: {...}` terminée par `data: [DONE]` ;
- les requêtes complètes (sans `stream`) : réponse JSON.

Deux files séparées évitent qu'une requête de titre (complète) ne consomme le scénario prévu pour une réponse en streaming.

```ts
type StreamScenario =
  | { kind: 'stream'; chunks: string[]; chunkDelayMs?: number; firstChunkDelayMs?: number }
  | { kind: 'reasoning'; reasoning: string[]; chunks: string[] }   // morceaux de raisonnement, puis texte
  | { kind: 'stall'; chunks: string[] }       // envoie les morceaux puis ne dit plus rien
  | { kind: 'cut'; chunks: string[] }         // envoie les morceaux puis coupe la connexion
  | { kind: 'truncated'; chunks: string[] }   // fin propre, sans finish_reason ni [DONE]
  | { kind: 'hang' }                          // n'envoie jamais rien
  | { kind: 'error'; status: number; body?: unknown };

type JsonScenario =
  | { kind: 'json'; content: string }
  | { kind: 'toolCall'; name: string; arguments: string }
  | { kind: 'hang' }
  | { kind: 'error'; status: number; body?: unknown };

interface FakeLlm {
  baseUrl: string;                                   // http://127.0.0.1:<port>/v1
  enqueueStream(...scenarios: StreamScenario[]): void;
  enqueueJson(...scenarios: JsonScenario[]): void;
  requests: { headers: IncomingHttpHeaders; body: unknown; stream: boolean; aborted: boolean }[];
  close(): Promise<void>;
}
export function startFakeLlm(): Promise<FakeLlm>;
```

- Sans scénario en file : un flux qui contient « ok » pour une requête en streaming, une réponse JSON « ok » pour une requête complète.
- `requests[n].aborted` passe à `true` quand le client coupe la connexion avant la fin.
- Le serveur écoute sur `127.0.0.1` et un port libre (`listen(0)`).
- `closedPortUrl()` renvoie une URL sur un port qui refuse les connexions (port 2, hors de la plage éphémère, vérifié avant usage), pour tester un modèle injoignable.

**Tests à écrire (avec `fetch`) :**
- un flux renvoie les morceaux dans l'ordre, au format OpenAI, et se termine par `[DONE]` ;
- le corps, les en-têtes (dont `authorization`) et l'indicateur `stream` de la requête sont enregistrés ;
- `error` renvoie le statut et le corps demandés, dans les deux files ;
- `cut` coupe la connexion après les morceaux ; `truncated` termine proprement sans `[DONE]` ;
- `stall` envoie les morceaux puis garde la connexion ouverte ;
- `hang` ne répond pas, et `aborted` passe à `true` quand le client abandonne ;
- `reasoning` envoie des morceaux de raisonnement avant le texte ;
- `json` renvoie une réponse complète ; `toolCall` renvoie un appel d'outil avec `finish_reason: 'tool_calls'` ;
- une requête complète ne consomme pas la file des flux, et inversement ;
- les scénarios d'une file sont consommés dans l'ordre ;
- `close()` ferme aussi les connexions en attente.

---

### Tâche 7 : Client du modèle et historique

**Fichiers :** compléter `src/llm/client.ts` ; créer `src/llm/history.ts`, `src/llm/systemPrompt.ts`, leurs tests.

**Dépendances :** `ai`, `@ai-sdk/openai-compatible`.

```ts
export type LlmErrorKind = 'http' | 'network' | 'aborted' | 'empty';

/** Erreur volontairement pauvre : aucun détail venu du modèle ou du SDK. */
export class LlmError extends Error {
  constructor(public readonly kind: LlmErrorKind, public readonly status?: number) { super(`LLM ${kind}`); }
}

export interface ChatMessage { role: 'user' | 'assistant'; content: string }
export type LlmChunk = { type: 'text'; text: string } | { type: 'activity' };

export interface LlmClient {
  /** Itère les morceaux. `activity` signale que le modèle travaille (raisonnement) sans produire de texte. */
  streamChat(input: { messages: ChatMessage[]; signal: AbortSignal }): AsyncIterable<LlmChunk>;
  /** Réponse complète non streamée, pour le titre. */
  complete(input: { instructions: string; prompt: string; signal: AbortSignal }): Promise<string>;
}

export function createLlmClient(config: Config['llm']): LlmClient;
```

**Comportement du AI SDK 7 (mesuré), dont le code doit tenir compte :**
- le flux de texte seul (`textStream`) **se termine normalement sans rien lever** sur une erreur HTTP 500, un morceau d'erreur, une fin sans `finish_reason`, un hôte injoignable et un abandon. Il faut donc itérer le flux complet (`result.stream`) et traiter ses parties `error` et `abort` ;
- le message système se passe par `instructions` ; un rôle `system` dans `messages` est refusé ;
- par défaut le SDK réessaie (trois requêtes sur un 500) : fixer `maxRetries: 0` pour `streamChat` **et** `complete` ;
- les erreurs du SDK (`APICallError`) portent le corps de la requête, l'URL et la réponse du modèle.

**Règles :**
- une partie d'erreur ou une exception devient une `LlmError` : `http` avec le statut quand il vaut 400 ou plus, sinon `network` ;
- une partie `abort`, ou un abandon par `signal`, devient `aborted`, et la requête vers le modèle est réellement coupée ;
- un flux qui se termine sans aucun texte lève `LlmError('empty')` ;
- les morceaux de texte vides sont ignorés ; un morceau de raisonnement donne `{ type: 'activity' }` ;
- **l'erreur d'origine n'est jamais attachée à `LlmError`** (pas de `cause`) : elle contient des données privées.

**`selectHistory(messages: Message[], limit = 50, excludeId?: string): ChatMessage[]`** — fonction pure :
1. retire le message `excludeId` (la réponse en cours de génération) ;
2. retire les messages dont le contenu est vide ;
3. garde les `limit` derniers ;
4. retire les messages `assistant` en tête, pour commencer par un message `user` ;
5. renvoie `{ role, content }`.

**`SYSTEM_PROMPT` :** « Tu es Murphy, un assistant personnel. Tu réponds en français, de façon claire et concise, en Markdown quand cela aide la lecture. Si tu ne sais pas, tu le dis. »

**Tests à écrire :**
- *historique* : liste vide ; retrait des contenus vides ; retrait du message exclu ; limite à 50 avec 60 messages (ce sont les 50 derniers) ; retrait d'un message `assistant` en tête après la coupe ; les messages `interrupted` non vides sont gardés ; l'entrée n'est pas modifiée.
- *client, contre le faux modèle* :
  - les morceaux de texte arrivent dans l'ordre ;
  - la requête reçue contient le modèle configuré, `stream: true`, les instructions de Murphy, puis l'historique ;
  - l'en-tête `authorization` porte la clé ;
  - `error` 500 → `LlmError` `http` avec `status: 500` ;
  - `cut` → les premiers morceaux sont reçus, puis `LlmError` `network` ;
  - `truncated` avec du texte → le texte est reçu et le flux se termine sans erreur ;
  - flux sans aucun texte → `LlmError` `empty` ;
  - `reasoning` → des `activity` puis le texte ;
  - abandon pendant un `hang` → `LlmError` `aborted`, et `requests[0].aborted` vaut `true` ;
  - modèle injoignable (`closedPortUrl`) → `LlmError` `network` ;
  - une seule requête est envoyée sur un 500, pour `streamChat` comme pour `complete` ;
  - `complete` renvoie le texte du scénario `json` et lève `LlmError` sur un 500 ;
  - **confidentialité** : pour un 500 dont le corps recopie le message de l'utilisateur, `JSON.stringify` et `util.inspect` de l'erreur levée ne contiennent ni ce message, ni la clé, ni l'URL du modèle.

---

### Tâche 8 : Envoi d'un message en streaming

**Fichiers :** créer `src/stream/sse.ts`, `src/stream/reply.ts`, `src/routes/messages.ts`, leurs tests ; compléter `test/helpers.ts` avec `readSse()` et `readRawSse()`.

**`openSseStream(reply): SseStream`** prend la main sur la réponse (`reply.hijack()`), écrit les en-têtes (`content-type: text/event-stream; charset=utf-8`, `cache-control: no-cache, no-transform`, `x-accel-buffering: no` ; l'en-tête `connection` est laissé à Node, qui ferme la connexion si le client le demande) et **les envoie tout de suite** (`flushHeaders()`). Si l'envoi des en-têtes échoue, la connexion est détruite et l'erreur relancée. Sans cela, le client ne reçoit rien avant le premier morceau du modèle (mesuré).

```ts
interface SseStream {
  send(event: StreamEvent): void;            // encodeStreamEvent
  ping(): void;                              // ': ping\n\n'
  close(): void;
  onClientClose(callback: () => void): void; // le client est parti avant la fin
  readonly closed: boolean;
}
```

- Après `close()`, `send` et `ping` ne font rien.
- **Détection du départ du client :** événement `close` de `reply.raw` alors que `reply.raw.writableEnded` est faux. **Ne jamais écouter `request.raw.on('close')`** : il se déclenche dès que le corps de la requête est lu, donc sur chaque POST (mesuré).

**`ActiveReplies`** : une `Map<conversationId, AbortController>` des réponses en cours, avec `start(id)` (renvoie le contrôleur, ou `undefined` si une réponse est déjà en cours), `finish(id)`, `abort(id)` et `abortAll()`. `abortAll()` est appelé par un hook `onClose` de l'application.

**`POST /conversations/:id/messages`** (cas nominal ; les erreurs sont en tâche 9) :
1. valide l'identifiant et le corps → sinon 400 en JSON (« Le message doit contenir entre 1 et 20000 caractères. »), **avant** d'ouvrir le flux ;
2. conversation inconnue → 404 en JSON ;
3. réponse déjà en cours pour cette conversation → `409 conflict`, « Une réponse est déjà en cours. » ;
4. enregistre le message de l'utilisateur (`complete`) et la ligne de la réponse (`assistant`, `interrupted`, contenu vide) ;
5. ouvre le flux et envoie `start` avec les deux identifiants ;
6. chaque morceau de texte du modèle → un événement `delta` ;
7. à la fin : met à jour la réponse (`complete`, texte complet), envoie `done`, libère le verrou, ferme le flux.

**`streamAssistantReply(ctx)`** contient la logique commune à l'envoi et à la reprise : historique (sans la réponse en cours), appel du modèle, événements, mise à jour finale. Tout le travail après `hijack()` est dans un `try/catch/finally` qui **ferme toujours le flux et libère toujours le verrou** : après `hijack()`, une exception n'atteint plus le gestionnaire d'erreurs de Fastify et laisserait la connexion ouverte (mesuré).

**`DELETE /conversations/:id` pendant une réponse :** la route abandonne la réponse en cours (`abort`) puis supprime. La mise à jour finale porte sur une ligne qui n'existe plus : `update` renvoie `undefined`, sans erreur.

**Aides de test :** `readSse(response)` renvoie la liste des `StreamEvent` (avec `splitSseBlocks` et `decodeStreamEvent`) ; `readRawSse(response)` renvoie le texte brut, pour vérifier les `ping`.

**Tests à écrire (vraie application, vrai `LlmClient`, faux modèle ; serveur lancé sur un port libre) :**
- le flux a le bon `content-type`, et **la réponse 200 arrive alors que le modèle n'a encore rien envoyé** (`hang` côté modèle) ;
- les événements sont `start`, `delta` × N, `done`, dans cet ordre, et la concaténation des `delta` donne le texte complet ;
- les identifiants de `start` sont ceux du message `user` et du message `assistant` enregistrés ; `done` porte celui du message `assistant` ;
- pendant le flux, la ligne `assistant` existe déjà en `interrupted` ; après, elle est `complete` avec le texte complet ;
- le modèle reçoit l'historique complet au deuxième échange (user, assistant, user), sans la réponse vide en cours ;
- corps invalide → 400 en JSON, rien n'est enregistré, le modèle n'est pas appelé ;
- conversation inconnue → 404 en JSON ;
- deuxième envoi pendant une réponse → 409, puis de nouveau possible une fois la première finie ;
- suppression de la conversation pendant une réponse → 204, la requête vers le modèle est abandonnée, aucune erreur n'est journalisée ;
- `app.close()` pendant un flux en attente se termine rapidement et abandonne la requête vers le modèle ;
- `updatedAt` de la conversation avance ;
- sans code d'accès → 401.

---

### Tâche 9 : Erreurs du flux et stop

**Fichiers :** modifier `src/stream/reply.ts`, `src/routes/messages.ts` et leurs tests.

| Situation | Message `assistant` | Événement envoyé |
|---|---|---|
| Erreur du modèle avant tout texte (`http`, `network`, `empty`) | `error`, contenu vide | `error` `llm_error`, « Murphy a rencontré un problème. Réessaie. » |
| Inactivité du modèle avant tout texte | `error`, contenu vide | `error` `llm_timeout`, « Murphy ne répond pas. Réessaie. » |
| Erreur ou inactivité du modèle après du texte | `interrupted`, texte partiel | `error` `interrupted`, « La réponse a été interrompue. » |
| Le client coupe la connexion (stop) | `interrupted`, texte partiel (même vide) | aucun, le flux est fermé |
| Erreur inattendue | `error`, texte partiel | `error` `internal`, « Erreur interne du serveur. » |

- **Délai d'inactivité** (`config.llm.idleTimeoutMs`) : une minuterie repart à chaque morceau reçu du modèle (`text` ou `activity`). À l'expiration, l'appel est abandonné.
- Dans tous les cas, l'appel au modèle est abandonné (`AbortController`) et le verrou est libéré.
- Tant que le flux est ouvert, un `ping` part toutes les `pingIntervalMs`.
- Les minuteries sont toutes annulées à la fin, quel que soit le chemin.

**Tests à écrire :**
- `error` 500 → `start` puis un seul `error` `llm_error` ; message `assistant` `error` vide ; le message `user` est enregistré ;
- flux sans texte → `llm_error` ;
- `hang` avec un délai d'inactivité de 100 ms → `error` `llm_timeout` ; la requête vers le faux modèle est abandonnée ;
- `stall` après deux morceaux → deux `delta` puis `error` `interrupted` ; message `interrupted` avec le texte partiel ;
- `cut` après deux morceaux → même résultat ;
- `reasoning` plus long que le délai d'inactivité, mais dont chaque morceau arrive à temps → la réponse aboutit (`done`) ;
- le client coupe pendant un `stall` (après le premier `delta`) → message `interrupted` avec le texte reçu ; la requête vers le faux modèle est abandonnée ; un nouvel envoi fonctionne ;
- un `ping` apparaît dans le **texte brut** du flux pendant une attente (intervalle de test de 20 ms) ;
- après chaque scénario, aucune minuterie ne reste active (minuteries injectées ou espionnées) ;
- une erreur inattendue dans le traitement (par exemple `db.messages.update` qui lève) → `error` `internal`, flux fermé, verrou libéré.

---

### Tâche 9b : Reprise d'une réponse

**Fichiers :** modifier `src/routes/messages.ts`, `src/stream/reply.ts` et leurs tests.

**`POST /conversations/:id/messages/retry`** (sans corps) :
- dernier message `assistant` en `error` ou `interrupted` → il est **régénéré sur place** : même identifiant ;
- dernier message `assistant` `complete`, ou conversation vide → `409 conflict`, « Rien à réessayer. » ;
- l'événement `start` porte l'identifiant du dernier message `user` et celui de la réponse régénérée ;
- la réponse en cours de régénération est exclue de l'historique envoyé au modèle ;
- **si la reprise échoue avant tout texte, l'ancien contenu et l'ancien statut sont conservés** (on ne perd pas un texte partiel pour le remplacer par rien) ; si elle échoue après du texte, le nouveau texte partiel remplace l'ancien (`interrupted`) ;
- mêmes règles de verrou, d'erreurs et d'événements que l'envoi.

Comme la ligne `assistant` est créée dès l'envoi (tâche 8), le cas « dernier message `user` sans réponse » ne peut arriver que si le serveur s'est arrêté entre les deux écritures. Il est traité : une ligne de réponse est alors créée.

**Tests à écrire :**
- après `llm_error` → le même identifiant passe à `complete` avec le nouveau texte ; il n'y a toujours qu'un message `user` ;
- après `interrupted` → le texte partiel est remplacé par la réponse complète ;
- `start` porte les bons identifiants ;
- reprise qui échoue avant tout texte sur une réponse `interrupted` non vide → l'ancien texte et le statut `interrupted` sont conservés, événement `error` `llm_error` ;
- reprise qui échoue après du texte → nouveau texte partiel, `interrupted` ;
- dernier message `user` sans réponse → une réponse est créée ;
- réponse `complete` ou conversation vide → 409 ;
- conversation inconnue → 404 ; réponse déjà en cours → 409 ;
- l'historique envoyé au modèle ne contient pas la réponse en erreur.

---

### Tâche 10 : Titre automatique

**Fichiers :** créer `src/llm/title.ts`, `src/llm/title.test.ts` ; modifier `src/stream/reply.ts` et ses tests.

- `fallbackTitle(firstUserMessage: string): string` : première ligne non vide, espaces réduits, coupée à 40 caractères ; si elle est coupée, elle se termine par « … » (41 caractères au plus).
- `cleanTitle(raw: string): string | undefined` : retire les guillemets, le point final et les sauts de ligne, réduit les espaces. Renvoie `undefined` si le résultat est vide, dépasse 6 mots ou dépasse `MAX_TITLE_LENGTH`.
- `generateTitle(llm, firstUserMessage, { signal, timeoutMs }): Promise<string>` : demande au modèle « un titre de 6 mots maximum, sans guillemets ni ponctuation finale, dans la langue du message ». Renvoie `cleanTitle(réponse)` ou, en cas d'échec, de délai dépassé ou de résultat invalide, `fallbackTitle`.

**Dans le flux, après `done`, si la conversation n'a pas de titre et que la réponse est `complete` :**
1. **le verrou de la conversation est libéré dès `done`** : l'utilisateur peut envoyer son message suivant pendant que le titre se génère ;
2. le serveur génère le titre (délai `titleTimeoutMs`) ;
3. il l'enregistre avec `setTitleIfEmpty` ; **l'événement `title` n'est envoyé que si cette fonction renvoie `true`** (la conversation a pu être renommée ou supprimée entre-temps) ;
4. il ferme le flux.

- Une seule génération de titre à la fois par conversation (un `Set` des générations en cours).
- Après `done`, le départ du client ne change pas le statut du message et n'abandonne pas la génération : le titre est quand même enregistré.
- Une erreur de génération ne produit jamais d'événement `error`.
- `app.close()` abandonne les générations en cours.

**Tests à écrire :**
- *secours* : message court inchangé ; message long coupé à 40 + « … » ; première ligne seulement ; espaces multiples réduits ; message commençant par des lignes vides.
- *nettoyage* : guillemets droits et français retirés ; point final retiré ; 7 mots → `undefined` ; chaîne vide → `undefined` ; trop long → `undefined`.
- *génération* : titre valide (scénario `json`) ; réponse de 10 mots → secours ; erreur 500 → secours ; modèle muet (`hang`) → secours après le délai (délai de test court) ; une seule requête est envoyée.
- *flux* :
  - au premier échange : `start`, `delta`…, `done`, `title`, et la conversation a ce titre ;
  - au deuxième échange : pas d'événement `title`, et aucune requête de titre vers le modèle ;
  - une conversation renommée pendant la génération garde son titre, et aucun `title` n'est envoyé ;
  - après une réponse en erreur : pas de titre ;
  - après une reprise réussie du premier échange : le titre est généré ;
  - un deuxième message envoyé pendant la génération du titre est accepté (pas de 409) et ne lance pas une seconde génération ;
  - le client part juste après `done` : le message reste `complete` et le titre est enregistré.

---

### Tâche 11 : Journaux et point d'entrée

**Fichiers :** compléter `src/logger.ts`, créer `src/logger.test.ts`, `src/server.ts`, `src/server.test.ts`, `tsdown.config.ts` ; modifier `package.json`.

**Dépendances :** `pino` si importé directement ; en développement `tsdown`, `tsx`. tsup n'est plus maintenu et renvoie vers tsdown. Si tsdown bloque, tsup 9 reste une solution de repli (il fonctionne avec TypeScript 6 et la cible `node24`), à signaler dans le rapport.

**`buildLoggerOptions(config)`** :
- niveau `config.logLevel` ;
- sérialiseur de requête réduit à : méthode, chemin **sans la chaîne de requête**, identifiant de requête. Aucun en-tête, aucun corps ;
- `redact` avec des **chemins explicites** (`req.headers.authorization`, `req.headers.cookie`, `headers.authorization`, `config.accessToken`, `config.llm.apiKey`), censure `[masqué]`. Les jokers profonds ne fonctionnent pas dans pino (mesuré) : le masquage est un second filet. **La règle principale est de ne jamais passer ces objets au journal.**
- une `LlmError` est journalisée par son seul `kind` et son `status`.

Chaque flux journalise une ligne de fin : identifiant de conversation, issue (`complete`, `interrupted`, `error` et son code), durée totale, délai du premier mot, nombre de caractères. **Pas le texte.**

**`server.ts` :** `loadConfig(process.env)` → `createDb(dbPath, { migrationsFolder })` → `createLlmClient` → `buildApp` → `listen({ host, port })`.
- `migrationsFolder` vaut `fileURLToPath(new URL('../drizzle', import.meta.url))` : ce chemin est juste depuis `src/server.ts` comme depuis `dist/server.js`.
- Une `ConfigError` affiche son message sur la sortie d'erreur et termine avec le code 1.
- `SIGINT` et `SIGTERM` ferment l'application (ce qui abandonne les réponses en cours) puis la base, et terminent avec le code 0.

**Scripts :**
- `dev` : `tsx watch --env-file=.env src/server.ts` ;
- `build` : bundle ESM unique `dist/server.js`, cible Node 24, `@murphy/shared` inclus dans le bundle, `better-sqlite3` externe ;
- `start` : `node --env-file-if-exists=.env dist/server.js`.

**Tests à écrire :**
- *journaux* (application en mémoire, journal capturé) : après une série de requêtes (200, 401 avec un mauvais code, envoi d'un message, modèle qui répond 500 **avec un corps qui recopie le message de l'utilisateur**, erreur interne simulée), **aucune ligne ne contient** le code d'accès, le mauvais code essayé, la clé du modèle, l'URL du modèle, le texte du message envoyé ni le texte de la réponse ;
- la ligne de fin de flux contient l'issue, la durée et le nombre de caractères ;
- une erreur interne journalise le message d'origine, mais la réponse HTTP reste générique ;
- *démarrage* (`server.test.ts`, le build est lancé dans `beforeAll`) : le serveur compilé, lancé en processus enfant avec `PORT=0`, un faux modèle et une base dans un dossier temporaire, répond à `/health` (le port est lu dans la ligne de journal de démarrage) ; les migrations sont trouvées ; il s'arrête sur `SIGTERM` avec le code 0 ;
- `SIGTERM` pendant un flux en attente : le processus se termine quand même rapidement ;
- démarrage sans `ACCESS_TOKEN` : code de sortie 1 et message qui nomme la variable.

---

### Tâche 12 : Test manuel contre le vrai modèle

**Fichiers :** créer `scripts/smoke.ts`, `src/llm/probe.ts`, `src/llm/probe.test.ts` ; ajouter le script `smoke` (`tsx --env-file=.env scripts/smoke.ts`), aussi exposé à la racine (`pnpm smoke`).

**`probe.ts`** (testé contre le faux modèle) :
- `probeStreaming(config, signal): Promise<{ ok: boolean; firstTokenMs?: number; totalMs?: number; chars?: number; error?: LlmErrorKind }>` — envoie « Réponds par le mot : pong » ;
- `probeToolCalling(config, signal): Promise<{ supported: boolean; detail: string }>` — envoie une requête avec un outil `get_time` et vérifie que la réponse contient un appel à cet outil.

**`smoke.ts`** charge la configuration, lance les deux sondes sur le vrai modèle et affiche un compte rendu en français. **Il n'affiche ni la clé, ni l'URL, ni le nom d'hôte du modèle** : sa sortie peut finir dans une PR publique. Code de sortie 0 si le streaming fonctionne, 1 sinon. Le résultat des appels d'outils est informatif : il prépare l'étape 2.

**Ce script n'est jamais lancé dans le CI.**

**Tests à écrire :** streaming réussi (mesures présentes) ; erreur 500 → `ok: false` avec le type d'erreur ; scénario `toolCall` → `supported: true` ; réponse texte sans appel d'outil → `supported: false` ; erreur 400 sur la requête avec outils → `supported: false` avec le détail.

---

### Tâche 13 : Test de performance

**Fichiers :** créer `perf/overhead.perf.ts`, `vitest.perf.config.ts` ; ajouter le script `perf` ; modifier `.github/workflows/ci.yml`.

**Mesure :** l'application réelle (base en mémoire, journal `silent`, `rateLimitMax` relevé pour ne pas fausser la mesure) face au faux modèle qui répond sans délai.
1. 20 requêtes d'échauffement.
2. 100 envois de message à la suite, chacun dans une nouvelle conversation.
3. Pour chacun, le **délai ajouté** = temps entre l'envoi de la requête et la réception du premier `delta`, moins le temps médian d'un appel direct au faux modèle jusqu'à son premier morceau (mesuré juste avant).

**Seuil :** médiane < 50 ms (c'est l'exigence du design). Le 95ᵉ centile et le maximum sont affichés à titre d'information, sans faire échouer le test. En cas d'échec, le test est relancé une fois (`retry: 1`) : les machines du CI sont partagées.

Le test est séparé des tests unitaires (`vitest.perf.config.ts`, fichiers `*.perf.ts`, sans couverture) et lancé par `pnpm --filter @murphy/server perf`. Dans le CI, une étape « Performance du serveur » l'exécute dans le job `quality`, après les tests.

**Vérification :** lancer le test 5 fois de suite en local, et noter médiane, p95 et maximum dans la PR.

---

### Tâche 14 : Docker et publication

**Fichiers :** créer `apps/server/Dockerfile`, `.dockerignore` (racine), `.github/workflows/docker.yml` ; modifier `.github/dependabot.yml`.

**`.dockerignore` :** le contexte de build est la racine du dépôt. Les motifs sans `**/` ne valent qu'à la racine, donc un `.env` réel dans `apps/server/` entrerait dans le contexte. Utiliser `**/.env*` (avec `!**/.env.example`), `**/data`, `**/*.sqlite*`, `**/node_modules`, `**/coverage`, `**/dist`, `.git`.

**Image :**
- plusieurs étapes à partir de `node:24-slim`, image épinglée par empreinte (`@sha256:…`) ;
- étape de build : `pnpm install --frozen-lockfile`, `pnpm --filter @murphy/server build`, puis `pnpm --filter @murphy/server deploy --prod <dossier>` pour obtenir les seules dépendances de production (dont le binaire de better-sqlite3) ;
- étape finale : `dist/`, `drizzle/` **à côté de `dist/`**, et les dépendances de production ;
- le dossier `/data` est créé et attribué à l'utilisateur non root **avant** `VOLUME /data` ;
- `USER` non root, `NODE_ENV=production`, `DB_PATH=/data/murphy.sqlite`, port 3000 exposé ;
- `CMD ["node", "dist/server.js"]` ;
- `HEALTHCHECK` : `node -e` avec `fetch` sur `/health`, le code d'accès étant lu dans l'environnement. L'image `slim` n'a pas `curl`, et un contrôle sans code écrirait un 401 dans le journal à chaque intervalle ;
- aucun secret dans l'image.

**Workflow `docker.yml` :**
- sur les PR : construction de l'image sans publication ;
- sur `main` : construction et publication sur `ghcr.io/<propriétaire en minuscules>/murphy-server`, étiquettes `latest` et empreinte du commit ;
- `permissions: packages: write` au niveau du seul job de publication ;
- actions épinglées par SHA avec la version en commentaire ; `persist-credentials: false` ;
- le job n'est **pas** ajouté aux contrôles obligatoires.

**`dependabot.yml` :** ajouter l'écosystème `docker` (cooldown de 7 jours, préfixe `chore`).

**Vérifications :**
- l'image se construit en local ;
- lancée avec des variables de test et le faux modèle, elle devient `healthy`, répond à `/health`, et une conversation survit à un redémarrage du conteneur (volume) ;
- le processus ne tourne pas en root (`id -u` ≠ 0) ;
- le contexte de build ne contient aucun `.env` réel (essai avec un `apps/server/.env` factice) ;
- Semgrep (commande du CI) et actionlint ne signalent rien ;
- taille de l'image notée dans la PR.

---

### Tâche 15 : Documentation du serveur

**Fichiers :** créer `apps/server/README.md` ; modifier le `README.md` racine et la spec.

- `apps/server/README.md`, en français :
  - prérequis ;
  - configuration (copier `.env.example` vers `.env`, choisir un code d'accès d'au moins 16 caractères) ;
  - commandes (`dev`, `test`, `perf`, `smoke`, `build`, `start`, `db:generate`) ;
  - tableau des routes et des événements SSE ;
  - exemple de discussion complète avec `curl -N` ;
  - lancement avec Docker ;
  - où sont les données et comment les sauvegarder.
- `README.md` racine : retirer « (à venir) » pour `apps/server` et pointer vers son README.
- Spec : reporter ce qui a changé pendant l'exécution (variables, limites de longueur, colonne `seq`).

**Vérification finale du plan 2 :**
- `pnpm check` et le test de performance passent ;
- avec un vrai `.env` : `pnpm smoke` réussit, puis une discussion complète avec `curl` fonctionne (création, envoi avec réponse en streaming, titre, liste, renommage, reprise, suppression) ;
- le compte rendu note si le modèle accepte les appels d'outils.
