# Plan B — Socle d'outils + premiers outils : plan d'implémentation

> **Pour les agents :** sous-skill OBLIGATOIRE : utiliser superpowers:subagent-driven-development pour exécuter ce plan tâche par tâche. Chaque tâche correspond à une issue GitHub `[Plan B.N]` et à une PR.

Design de référence : [`docs/superpowers/specs/2026-11-30-etape2-agent-design.md`](../specs/2026-11-30-etape2-agent-design.md), §3.3 et §7. Feuille de route : [`2026-11-30-etape2-feuille-de-route.md`](2026-11-30-etape2-feuille-de-route.md). À lire avant de commencer : [`2026-11-30-planA-notes-de-revue.md`](2026-11-30-planA-notes-de-revue.md).

Chaque tâche suit le cycle habituel : issue GitHub → branche `<type>/<numéro>-<résumé>` → TDD (le test échoue d'abord) → implémentation → `pnpm check` vert → revues par plusieurs agents indépendants → fusion squash. Le CI ne joint jamais le vrai modèle : tout comportement nouveau se teste avec le faux modèle (`apps/server/test/fakeLlm.ts`).

État du dépôt au moment de la rédaction (après le plan A) : les instructions système viennent de `chatInstructions(db)` (personnalité enregistrée) ; le flux de discussion va de `routes/messages.ts` → `stream/reply.ts` → `LlmClient.streamChat` (`llm/client.ts`, SDK `ai` 7.x, `streamText` sans outils) → SSE (`stream/sse.ts`) → événements partagés (`packages/shared/src/streamEvents.ts` : `start`, `delta`, `title`, `done`, `error`) → `apps/mobile/src/api/stream.ts` → état `src/state/messages.ts` → bulles (`MessageBubble`, `MessageList`). Le faux modèle sait déjà répondre un appel d'outil en mode non flux (`kind: 'toolCall'` côté `enqueueJson`) mais pas en mode flux. La table `messages` n'a ni colonne d'activité ni métadonnées. Les flux Maestro vivent dans `apps/mobile/e2e/`.

## Tâches

### 1. Événements de flux des outils (`packages/shared`)

- Quatre nouveaux membres du `streamEventSchema` (union discriminée) :
  - `tool-start` : `{ type, toolCallId: uuid, label: string }` — `label` est le texte français de la bulle, construit par le serveur (« Murphy regarde la météo à Villebidon… »), pour que l'appli n'ait pas à connaître les outils ;
  - `tool-result` : `{ type, toolCallId: uuid, label: string }` — même logique au passé (« a regardé la météo à Villebidon ») ;
  - `action-proposed` : `{ type, actionId: uuid, title: string, detail: string }` — la carte de confirmation (« Titre » + détail de ce qui va être fait) ;
  - `action-decided` : `{ type, actionId: uuid, approved: boolean }` — la résolution de la carte, envoyée quelle que soit la décision (accord, refus, ou annulation par interruption).
- `label`, `title` et `detail` : chaînes bornées (1 à 200 caractères après retrait des espaces), pas de plafond à 4 000.
- Tests : round-trip encodage/décodage SSE de chaque événement, refus des champs manquants ou hors bornes, et vérification qu'un client d'une version antérieure ignore ces événements sans erreur (le comportement existe déjà dans `apps/mobile/src/api/stream.ts` : un type inconnu renvoie `null` et est sauté — un test le fixe).

### 2. Registre d'outils (`apps/server`)

- Nouveau dossier `apps/server/src/tools/` ; `registry.ts` définit :
  ```ts
  interface ToolContext { db: Db; signal: AbortSignal }
  interface ToolDefinition {
    name: string;
    /** Description for the model, in English; never shown to the user. */
    description: string;
    /** Zod schema of the arguments; also given to the model as JSON Schema. */
    parameters: ZodType;
    kind: 'read' | 'write';
    /** French bubble text while the tool runs, e.g. « regarde la météo à Villebidon ». */
    label(args: unknown): string;
    /** French bubble text once done, e.g. « a regardé la météo à Villebidon ». */
    resultLabel(args: unknown): string;
    /** The confirmation card, for a write tool only. */
    proposal?(args: unknown): { title: string; detail: string };
    execute(args: unknown, context: ToolContext): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  }
  ```
- Le registre expose `toolDefinitions()` et convertit chaque outil au format `tool()` du SDK `ai` (schéma JSON généré depuis zod, exécution déléguée). Les arguments renvoyés par le modèle sont validés par le schéma zod avant toute exécution : refus → résultat d'erreur au modèle, jamais d'exécution.
- Tests : conversion au format SDK (nom, description, schéma), validation des arguments (refus d'un type inattendu), résultats `ok`/`ok: false` transmis tels quels.

### 3. Faux modèle : appels d'outils en flux (`apps/server/test`)

- `fakeLlm.ts` gère les `tool_calls` en mode flux (deltas d'appel d'outil, comme le vrai protocole), en plus du mode `json` existant : scénarios `stream` enrichis (un ou plusieurs appels, avec ou sans texte avant).
- Cette tâche ne dépend que du format du faux modèle : elle se teste par ses propres scénarios rejoués, avant que le serveur ne sache appeler des outils.

### 4. Boucle d'agent (`apps/server`)

- `LlmClient.streamChat` accepte `tools` (facultatif) et devient une boucle : requête → appel d'outil → exécution → nouvelle requête avec le résultat → … limitée à **8 tours** d'outils. Le client émet de nouveaux `LlmChunk` : `{ type: 'tool-start', toolCallId, label }` et `{ type: 'tool-result', toolCallId, label, ok }`.
- Un outil en échec (`ok: false`) ne casse rien : son message d'erreur part au modèle comme résultat d'outil, qui reformule ou s'excuse (test).
- À la limite des tours, la requête suivante ne déclare plus d'outils (le modèle doit répondre sans) — pas d'erreur brutale (test).
- Les erreurs LLM existantes (`LlmError`) et le comportement d'interruption restent inchangés ; un appel d'outil en cours respecte le `AbortSignal` (l'exécution reçoit le signal).
- En deux étapes de TDD : d'abord la mécanique de la boucle et les nouveaux chunks, testées contre un `LlmClient` de test en mémoire (les scénarios en série sans HTTP) ; puis les mêmes cas rejoués avec le faux modèle de la tâche 3, en flux.

### 5. La boucle sur le faux modèle, de bout en bout (`apps/server`)

- Tests d'intégration de la tâche 4 avec les scénarios en flux de la tâche 3 : un outil appelé puis réponse, deux outils de suite, outil en échec puis réponse honnête, boucle qui atteint la limite et répond quand même, interruption pendant un appel d'outil.
- Ces tests vivent avec ceux du client (`client.test.ts`) : ils consomment le faux modèle HTTP et rien d'autre ne change.

### 6. Outils date et heure, météo, câblage (`apps/server`)

- `date.ts` : deux outils de lecture (`date`, `time` ou un seul — au plus simple), sans paramètre, fuseau du serveur. Pas de réseau.
- `weather.ts` : outil de lecture `weather`, paramètre `city` (chaîne de 1 à 100 caractères). Le service météo est **injectable** : une interface `WeatherService` (`fetchWeather(city)`) ; l'implémentation par défaut interroge un service public sans clé ni compte (Open-Meteo, URL de base dans `config.ts` avec valeur par défaut — arbitrage à confirmer par le propriétaire, voir « Points d'arbitrage »). L'ajout passe par le schéma de `config.ts` (variable optionnelle avec `.default()`), la mise à jour de `CONFIG_VARIABLES`/`OPTIONAL_VARIABLES` et de `config.test.ts`. Erreur réseau ou ville inconnue → `{ ok: false }` avec un message court, repris par le modèle.
- **Câblage** : le registre est construit dans la composition (`app.ts`/`start.ts`) avec ces outils réels enregistrés, et les définitions passent dans `ReplySettings` jusqu'à `streamChat` — cette tâche ferme le circuit de bout en bout côté serveur (sans encore d'affichage dans l'appli, la tâche 6 reste verte avec l'appli qui ignore les nouveaux événements).
- Aucune ville réelle ni exemple réaliste dans les tests suivis par Git (dépôt public) : les tests utilisent un faux service ou des valeurs factices.
- Tests : réponse des deux outils, échec du service météo transmis comme erreur d'outil, aucune requête réseau dans les tests du registre, et une discussion de bout en bout (faux modèle) qui appelle l'outil météo injecté.

### 7. Relais et persistance des outils (`apps/server`)

- `stream/reply.ts` transmet les événements `tool-start`, `tool-result`, `action-proposed`, `action-decided` au flux SSE, dans l'ordre, entre les `delta` du même message.
- Persistance : migration Drizzle qui ajoute à `messages` une colonne `activity` (texte JSON, absent pour les messages sans outil). Elle stocke la liste `{ label, state: 'running' | 'done' | 'cancelled' }` dans l'ordre. À la relecture de la discussion, l'appli retrouve les bulles (une conversation fermée puis rouverte montre ce que Murphy a fait).
- Le type `Message` de `packages/shared` gagne le champ `activity` correspondant (facultatif), pour que le `GET` des messages le transporte jusqu'à l'appli.
- Le contenu du message reste le texte final ; la colonne est remplie au fil de la réponse et finalisée à `done`.
- Tests : flux avec outil → événements SSE dans l'ordre + colonne remplie ; relecture (`GET` des messages) rend l'activité ; message sans outil → colonne absente.

### 8. Confirmation avant écriture (`apps/server`)

- Un outil d'écriture voit son exécution bloquée : le serveur émet `action-proposed`, attend la décision, puis émet `action-decided` et exécute — ou non.
- La décision arrive par une nouvelle route `POST /conversations/:id/actions/:actionId` avec `{ approved: boolean }` (même authentification, même limite de débit que les autres routes ; `params.ts` ne sait parser qu'un paramètre : il gagne le second). Elle résout la promesse que la réponse en cours attend ; si la réponse n'existe plus (abandon, arrêt du serveur), la route répond 409 en français.
- Refus → l'outil n'est jamais exécuté (test central) ; le modèle reçoit un résultat « refusé par l'utilisateur » et poursuit.
- Interruption pendant l'attente (client parti, conversation supprimée, arrêt) → l'outil est annulé proprement, `action-decided { approved: false }` est émis si quelqu'un écoute encore, la ligne est finalisée comme les autres interruptions.
- Une décision pour une action inconnue ou déjà décidée → 409, sans effet de bord.
- Tests : écriture sans accord n'exécute rien, accord exécute, refus puis réponse du modèle, décision doublon rejetée, interruption pendant l'attente.
- Pour tester le socle sans vrai outil d'écriture (la mémoire vient au plan C, l'agenda au plan F), un outil d'écriture de **test** est défini dans les tests du serveur uniquement — jamais enregistré dans le registre de production.

### 9. Bulles d'outils dans l'appli (`apps/mobile`)

- `src/api/stream.ts` : les quatre nouveaux événements atteignent les gestionnaires (`onToolStart`, `onToolResult`, `onActionProposed`, `onActionDecided`).
- `src/state/messages.ts` : l'activité d'un message assistant est un état (liste de bulles + carte éventuelle), alimenté par les événements et par la relecture (colonne `activity` du `GET`).
- `MessageList`/`MessageBubble` : bulle discrète sous la réponse en cours (« Murphy regarde la météo à Villebidon… », puis le libellé au passé) ; style thème, textes français.
- La mascotte gagne un état « travaille » pendant un appel d'outil (loupe), comme l'état « réfléchit » existant.
- Tests : bulle affichée pendant l'outil, remplacée au résultat, relecture d'une conversation avec activité, mascotte.

### 10. Carte de confirmation dans l'appli (`apps/mobile`)

- Pendant une proposition, une carte dans le fil montre `title`, `detail` et deux boutons : « Faire » (bouton principal) et « Annuler ». Un seul appel d'outil en attente à la fois (le serveur ne propose jamais deux actions simultanément).
- Appui → `POST` de la décision (client API typé, erreurs dans le style existant) ; la carte se résout à l'arrivée de `action-decided` (approuvée → la suite normale ; refusée → libellé « Annulé »). Le bouton pressé est désactivé en attendant.
- Hors ligne ou erreur d'envoi : la carte reste, message d'erreur, nouvelle tentative possible ; si la réponse a été interrompue entre-temps (409), la carte se ferme sans erreur bloquante.
- Tests : carte affichée, Faire envoie la décision et résout, Annuler aussi, erreur réseau réessayable, 409 ferme la carte, relecture d'une action déjà décidée (état figé).

### 11. Parcours e2e Maestro (`apps/mobile/e2e`)

- Un parcours outil : message qui déclenche l'outil météo scénarisé côté serveur de test, bulle visible, réponse finale.
- Un parcours confirmation : carte affichée, « Faire », résultat dans la discussion (et la variante « Annuler » si le coût de mise en place est faible).
- Les flux s'appuient sur le faux modèle du serveur de test (jamais le vrai modèle) — voir le montage des flux existants (`message.yaml`, `conversation.yaml`).

## Points d'arbitrage (à trancher avec le propriétaire, sans bloquer)

- **Service météo** : Open-Meteo proposé par défaut (public, sans clé ni compte, adapté à un dépôt public) ; l'URL de base reste configurable. Si le propriétaire préfère autre chose, seul `weather.ts` change — le socle n'y touche pas.
- **Persistance de l'activité** : la colonne `activity` sur `messages` est une décision de conception de ce plan (le spec demande des appels d'outils « visibles dans la discussion », y compris après relecture). Alternative plus légère : bulles volantes, perdues à la relecture. Le plan part sur la persistance ; le propriétaire peut la retirer avant la tâche 6.
- **Descriptions des outils pour le modèle** : en anglais (identifiants du code), les libellés affichés restant français — cohérent avec la règle du dépôt.
- **Limite de la boucle** : 8 tours, valeur de départ ; ajustable après usage réel.

## Hors périmètre

- Mémoire (plan C), pièces jointes et vision (plan D), recherche web (plan E), agenda (plan F).
- Aucun vrai outil d'écriture en production dans ce plan : le chemin de confirmation est testé avec un outil de test.
- Pas d'interface d'administration des outils ni d'activation par conversation : le registre est statique dans le code.
- Pas de parallélisation des appels d'outils : un appel à la fois, dans l'ordre.
