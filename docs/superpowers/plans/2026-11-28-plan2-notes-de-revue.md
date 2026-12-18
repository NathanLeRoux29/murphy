# Plan 2 et suite — Notes issues des revues

Ce document réunit les exigences et constats issus des revues de code du plan 2. Ils complètent le plan [`2026-11-28-plan2-serveur.md`](2026-11-28-plan2-serveur.md). **La section d'une tâche fait partie de ses exigences** : l'agent qui implémente la tâche et ses relecteurs doivent la lire.

## État du code utile à connaître

- **Fin d'une réponse.**
  - `streamAssistantReply` (`apps/server/src/stream/reply.ts`) ne lève jamais d'exception.
  - `describeFailure` est le seul endroit qui décide du statut et du contenu enregistrés en cas d'échec. Pour une reprise, il laisse la ligne intacte (contenu et statut) quand aucun nouveau texte visible n'est arrivé.
- **Raisons d'abandon.** Elles sont typées : `client`, `idle`, `delete` et `shutdown`. La première raison donnée l'emporte. L'issue d'une réponse se décide toujours d'après cette raison, jamais d'après le `kind` de l'erreur, car `LlmError('aborted')` est identique dans les quatre cas.
- **Verrou par conversation.** `ActiveReplies.finish(id, controller)` ne retire que sa propre entrée.
- **Base de données.**
  - `Db.transaction(fn)` imbrique les transactions des stores sous forme de points de sauvegarde.
  - Le message de l'utilisateur et la ligne de réponse sont insérés dans une seule transaction.
  - Toute écriture après `db.close()` lève `TypeError: The database connection is not open`.
- **Minuteries.** Elles sont injectables par `AppDeps.timers`. `apps/server/test/timers.ts` fournit deux variantes : des minuteries manuelles, et des minuteries qui enregistrent les poignées pour vérifier qu'elles sont toutes annulées.
- **Délai d'inactivité.** Seuls les morceaux de texte et de raisonnement relancent le minuteur.
- **Corps JSON vide.** `acceptEmptyJsonBody(app)` est global : une route POST sans corps fonctionne avec ou sans `content-type: application/json`.
- **Client du modèle (`streamChat`).**
  - Il annule lui-même la requête quand le consommateur arrête de lire.
  - Il refuse les redirections.
  - Il considère une réponse faite uniquement d'espaces comme vide.
  - Une liste de messages vide est refusée par le SDK avant toute requête.
- **zod 4.** `max()` compte les points de code Unicode, pas les unités UTF-16. Pour comparer à `MAX_TITLE_LENGTH`, utiliser `[...texte].length` ou le schéma partagé.
- **pnpm.** Un bloc `permissions` existe dans `pnpm-workspace.yaml`. Désormais, `pnpm approve-builds` écrit là, et non dans `allowBuilds`.

## Comportement mesuré du SDK face au faux modèle

Versions : `ai` 7.0.184, `@ai-sdk/openai-compatible` 3.0.96, `maxRetries: 0`, itération sur `result.stream`.

| Scénario du faux modèle | Ce que fait le SDK |
|---|---|
| `stream` | morceaux de texte, puis fin `stop` |
| `stream` avec `[]` ou `['']` | aucun texte (cas `empty`) |
| `reasoning` | morceaux de raisonnement issus de `delta.reasoning_content`, puis le texte |
| `stall` + abandon | texte, puis une partie `abort` |
| `cut` | texte, puis une **exception** `APICallError` avec `statusCode` 200 → `network` |
| `truncated` avec du texte | une **partie** `error` (`InvalidResponseDataError`, fin sans raison) après le texte → fin normale de `streamChat` |
| `hang` + abandon | partie `abort` |
| `error` 500 | partie `error`, `APICallError` avec `statusCode` 500 |
| port fermé | partie `error`, `APICallError` sans statut. **Son message contient l'hôte et le port : ne jamais le journaliser.** |
| `json` (`generateText`) | le texte |
| `toolCall` avec outils déclarés | `toolCalls`, fin `tool-calls` |

Les erreurs du SDK contiennent l'URL, le corps de la requête et celui de la réponse. Elles ne sont jamais attachées à `LlmError` et ne doivent jamais être journalisées.

## Tâche 10 — Titre automatique

- **Le titre ne doit jamais abîmer une réponse terminée.** Avec un seul `try`, tout ce qui suit `done` retomberait dans le `catch` : la ligne `complete` passerait à `error` et un événement `error` partirait après `done`. Structure à adopter :
  1. La phase de réponse se termine à `done`.
  2. Aussitôt, de façon synchrone : annuler le minuteur d'inactivité, libérer le verrou (`activeReplies.finish(id, controller)`), et lever un drapeau qui rend inopérant le rappel de départ du client (`SseStream` n'a pas de `off`).
  3. Le titre tourne dans son **propre** `try/catch`, qui n'émet jamais `error` et ne modifie jamais la ligne du message.
  4. Le titre a son **propre** `AbortController`. Pas `controller.signal`, que le rappel de départ du client abandonne.
  5. Le `finally` arrête le ping, journalise la ligne de fin **avant** `close()`, puis ferme le flux.
- **Registre des titres.** Une fois le verrou libéré, `abortAll()` n'atteint plus le titre. Les générations de titre vont donc dans un registre séparé que le hook `onClose` abandonne aussi. Ce registre conserve les promesses, pour que la tâche 11 puisse les attendre.
- **Réponses de raisonnement seul.** `complete` renvoie `''` dans ce cas et ne retire pas les espaces. La requête de titre n'a pas de plafond de jetons : un modèle qui réfléchit raisonne d'abord. `titleTimeoutMs` compte donc.
- **Envoi pendant le titre.** Un envoi lancé dès la réception de `done` doit obtenir 200, pas 409.

## Tâche 11 — Journaux et point d'entrée

- **Arrêt.** Aujourd'hui, `onClose` appelle `abortAll()` sans attendre : `app.close()` se termine en environ 3 ms alors que les réponses enregistrent encore, et un `db.close()` juste après perd le texte partiel.
  - `ActiveReplies` doit conserver la promesse de chaque réponse.
  - Le registre des titres doit conserver les siennes.
  - `onClose` attend le tout avec une échéance.
  - Ensuite seulement, `db.close()`.
- **Sérialiseur `err` de pino.** pino sérialise toutes les propriétés énumérables d'une erreur : une erreur brute du SDK qui atteindrait le journal y écrirait l'URL du modèle et le corps de la requête.
- **Chemin journalisé.** Retirer le schéma, l'autorité et le fragment du chemin de la requête. Aujourd'hui, une cible de requête en forme absolue est journalisée telle quelle.
- **Valeurs de la ligne de fin de flux.** `complete`, `interrupted`, `stopped` (arrêt par le client) et `error:<code>`. Cette ligne doit aussi indiquer le délai du premier mot et le nombre de caractères.
- **Fastify.** Une URL mal formée produit « incoming request » sans « request completed ».
- **Test manquant.** Vérifier qu'un appel aux stores échoue après `close()`.
- **Arrêt et titres (revue de la tâche 10).**
  - `onClose` devient asynchrone. Il attend `titles.abortAll()`, qui attend désormais chaque génération, et les réponses, avec une échéance. Ensuite seulement, `db.close()`.
  - Invariant à garder et à tester : aucun `await` entre `activeReplies.finish` et `titles.run`.
  - `app.close()` de Fastify coupe les sockets SSE détournées en 2 ms environ. Un client qui attend encore son titre reçoit donc un flux coupé après `done`.
- **Découpage.** `reply.ts` dépasse 400 lignes. Envisager de déplacer `TitleGenerations`, `nameConversation` et `firstQuestionOf` dans `stream/title.ts`.

## Tâche 12 — suite (smoke)

- **Titre sur le vrai modèle.** `pnpm smoke` mesure aussi la durée d'une génération de titre, et la fréquence des réponses vides (raisonnement seul).
- **Réflexion désactivée.** Si le point d'accès le permet, envisager une option du fournisseur qui désactive la réflexion pour la seule requête de titre.
- **Fait (issue #55).** `pnpm smoke` fait N demandes de titre (`--titles`, 5 par défaut) avec la requête de l'appli, et affiche médiane, maximum, réponses vides, inutilisables, échecs et réponses plus lentes que `titleTimeoutMs`. `--no-thinking=<champ>` ajoute une série dont les requêtes portent un champ qui désactive la réflexion (`chat_template_kwargs`, `thinking` ou `reasoning_effort`). L'appli n'en envoie aucun : à décider d'après les mesures sur le vrai modèle.

## Tâche 13 — Test de performance

- **Mesure.** Utiliser l'application réelle avec `rateLimitMax` relevé, pour que la limite de débit ne fausse pas la mesure.
- **Seuil.** Seule la médiane fait foi. Le 95ᵉ centile est affiché à titre d'information.

## Tâche 14 — Docker et publication

- **Permissions.** `createDb` applique `chmod 600` au fichier de base à chaque démarrage. Sur un fichier dont le processus n'est pas propriétaire (volume Docker), cela lève un `EPERM` brut. Le volume doit appartenir à l'utilisateur du conteneur, et l'`EPERM` doit être intercepté avec un message clair en français.
- **Chemin de la base.** La valeur par défaut de `DB_PATH` est relative au dossier courant. Fixer `DB_PATH` et `WORKDIR` dans l'image.
- **Dépendance vulnérable.** L'`override` d'esbuild (dépendance de drizzle-kit) doit rester en place.
- **Contenu déployé.** Le champ `files` de `apps/server/package.json` (`dist`, `drizzle`) limite ce que `pnpm --filter @murphy/server deploy --prod` copie : ni `.env`, ni `src/`, ni `test/`, ni `coverage/` (vérifié sur une copie du dépôt).
- **Chemin absolu dans le dossier déployé.** `pnpm deploy --prod` écrit dans le dossier déployé un `pnpm-workspace.yaml` qui contient un chemin absolu `file:///…` vers `packages/shared`. Sans danger dans l'image, mais il ne doit pas finir dans une couche d'image publiée qui compte pour le propriétaire, et il ne doit jamais être recopié dans le dépôt.

### Suite (Docker)

- **Architecture.** L'image n'est construite que pour amd64. Un Raspberry Pi ou un autre hôte arm64 demandera une construction multi-architecture (`platforms` de `docker/build-push-action`, avec QEMU ou un runner arm64). better-sqlite3 fournit déjà un binaire `linux-arm64`.
- **Image de base.** Passer à une base distroless (sans shell ni gestionnaire de paquets) est un durcissement possible plus tard. Le contrôle de santé en `node -e` le permet déjà.
- **Taille.** Retirer npm, corepack et yarn dans l'étape finale enlève leurs vulnérabilités de l'image, mais pas leur poids : ces fichiers restent dans la couche de `node:24-slim`, que l'image partage. Aplatir l'image en une couche (`FROM scratch` puis `COPY --from=… / /`) a été essayé :
  - gain : 33 Mo décompressés et 4 Mo compressés ;
  - coût : plus aucune couche partagée avec l'image de base, donc chaque mise à jour retélécharge toute l'image ;
  - hadolint le signale (DL3067).

  Ce choix n'a pas été retenu. Un vrai gain de taille passera par distroless.
- **Corepack.** Corepack quitte Node après la version 24. À la prochaine version majeure de Node, l'installation de pnpm dans le Dockerfile devra changer : par exemple, télécharger la version du `packageManager` et vérifier son empreinte.

## Plan 3 — Appli mobile

- **Lecture du flux.**
  - Utiliser `splitSseBlocks` et `decodeStreamEvent` de `@murphy/shared`.
  - Ignorer les `null` : pings `: ping` et types inconnus.
  - À la fin du flux, appeler une dernière fois `splitSseBlocks(rest + '\n\n')`.
- **Ordre des événements.**
  1. `start` (`userMessageId`, `assistantMessageId`)
  2. `delta`…
  3. `done` (`messageId`)
  4. `title`, au premier échange seulement
  5. fermeture du flux

  En cas d'échec, `error { code, message }` remplace la suite. Le serveur envoie l'un de ces codes : `llm_error`, `llm_timeout`, `interrupted` ou `internal`. Le schéma partagé accepte aussi `invalid_request`, `not_found` et `unauthorized` : l'appli doit tolérer tout code connu.

  Deux cas sans événement d'erreur :
  - si la conversation est supprimée ou si le serveur s'arrête, le flux se ferme sans `done` ni `error` : l'appli traite ce cas comme une interruption et relit les messages ;
  - après un stop du client, aucun événement n'est envoyé.
- **409 juste après un stop.** Le serveur peut répondre 409 « Une réponse est déjà en cours. » pendant environ 10 ms : le verrou n'est libéré qu'une fois la réponse enregistrée. L'appli réessaie une fois après un court délai au lieu d'afficher une erreur.
- **Reprise qui échoue avant tout nouveau texte.** Le client reçoit `start` puis `error`, mais la ligne enregistrée garde son ancien contenu et son ancien statut. L'appli ne vide pas l'ancienne bulle à la réception de `start`. Elle ne la remplace qu'à l'arrivée du premier `delta`, ou relit les messages à la réception de `error`.
- **Réponse faite uniquement d'espaces.** Elle est traitée comme une absence de texte (`llm_error`), même si des `delta` blancs ont été envoyés.
- **Flux ouvert après `done`.** Le flux peut rester ouvert jusqu'à `titleTimeoutMs` (15 s) après `done`.
  - L'appli traite `done` comme la fin de la réponse : elle réactive la saisie et termine la bulle.
  - Elle continue de lire `title` en arrière-plan.
  - Elle n'attend jamais la fermeture du flux avant l'envoi suivant.
  - Une coupure après `done` n'est pas une erreur.
- **`offline` avant le flux (tâche 8a).** Un `onFailure({ kind: 'offline' })` du client de streaming ne prouve pas que le message n'a pas été enregistré. Le serveur enregistre le message de l'utilisateur **avant** d'envoyer ses en-têtes : si le délai de connexion expire ou si le réseau tombe à ce moment-là, le message peut déjà exister. Après un `offline`, l'appli relit donc les messages avant de proposer « Non envoyé · Réessayer ». Sinon, « Réessayer » créerait un doublon, ou recevrait une 409 si la réponse est encore en cours.
- **Conversation sans titre.** Certaines conversations n'ont jamais de titre : la première réponse a échoué, ou la génération du titre a été coupée par un arrêt du serveur. L'appli affiche un titre provisoire quand `title` vaut `null`.

## Étape 2 — Outils

- **Délai d'inactivité.** Seuls le texte et le raisonnement relancent le minuteur. L'option `includeRawChunks: true` du SDK permettrait à tout morceau reçu, y compris les deltas d'appels d'outils, de le relancer. À envisager quand les outils arriveront.
- **Résultat de `pnpm smoke`.**
  - Il sonde les appels d'outils sans streaming. Un « OUI » ne garantit pas les appels d'outils en streaming.
  - Il indique aussi si le modèle accepte deux messages utilisateur consécutifs, ce qui se produit après une réponse en erreur.
