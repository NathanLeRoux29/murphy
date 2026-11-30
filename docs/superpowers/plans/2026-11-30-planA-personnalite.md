# Plan A — Personnalité : plan d'implémentation

> **Pour les agents :** sous-skill OBLIGATOIRE : utiliser superpowers:subagent-driven-development pour exécuter ce plan tâche par tâche. Chaque tâche correspond à une issue GitHub `[Plan A.N]` et à une PR.

Design de référence : [`docs/superpowers/specs/2026-11-30-etape2-agent-design.md`](../specs/2026-11-30-etape2-agent-design.md), §3.1. Feuille de route : [`2026-11-30-etape2-feuille-de-route.md`](2026-11-30-etape2-feuille-de-route.md).

Chaque tâche suit le cycle habituel : issue GitHub → branche `<type>/<numéro>-<résumé>` → TDD (le test échoue d'abord) → implémentation → `pnpm check` vert → revues par plusieurs agents indépendants → fusion squash. Le CI ne joint jamais le vrai modèle.

État du dépôt au moment de la rédaction : le serveur envoie un prompt système figé (`SYSTEM_PROMPT` dans `apps/server/src/llm/systemPrompt.ts`) à chaque requête de discussion (`client.ts`) ; la base SQLite est gérée avec Drizzle (`apps/server/src/db/schema.ts`, deux tables : `conversations`, `messages`) ; l'appli a un écran Réglages (`apps/mobile/src/app/settings.tsx`) avec un stockage chiffré (`src/settings/`) et un client API typé (`src/api/`) ; les schémas partagés vivent dans `packages/shared`.

## Tâches

### 1. Schéma partagé de la personnalité (`packages/shared`)

- Schéma zod `personalitySchema` : `text` (chaîne de 1 à 4 000 caractères — la chaîne vide est refusée, c'est la remise à zéro qui rétablit la valeur par défaut ; espaces de bout en bout retirés). Exporter aussi `PERSONALITY_MAX_LENGTH = 4000` et la personnalité par défaut du serveur (`DEFAULT_PERSONALITY`, le texte actuel de `SYSTEM_PROMPT`, reformulé si besoin).
- Le schéma est le même pour valider la requête `PUT` et la réponse `GET`.
- Tests : accepte une chaîne normale, refuse au-delà de 4 000 caractères, refuse la chaîne vide, refuse les types non chaîne.

### 2. Table et accès en base (`apps/server`)

- Table `settings` : `key` (texte, clé primaire) et `value` (texte). Une ligne, clé `personality`.
- Accès : `getSetting(key)` (renvoie `undefined` si absent) et `putSetting(key, value)` (insertion ou remplacement), dans un nouveau fichier `apps/server/src/db/settings.ts` sur le modèle de `conversations.ts`.
- Migration Drizzle pour créer la table (les bases existantes du propriétaire sont migrées au démarrage, comme les migrations précédentes).
- Tests avec une base en mémoire : absente au début, écrite, relue, remplacée.

### 3. Routes `GET /personality` et `PUT /personality` (`apps/server`)

- `GET` renvoie `{ text: string }` : la valeur enregistrée, ou la valeur par défaut si rien n'est enregistré (la réponse ne distingue pas les deux cas, c'est voulu : l'appli édite toujours « le texte courant »).
- `PUT` accepte le même schéma, enregistre, renvoie la valeur enregistrée. Erreurs : 400 si le schéma refuse (avec l'enveloppe d'erreur habituelle), 401 sans code d'accès (comme les autres routes).
- Limite de débit : suivre ce que font les routes existantes (`rateLimit.ts`).
- Tests d'intégration dans `app.test.ts` ou un fichier dédié : lecture à vide (défaut), écriture, relecture, refus hors limite, refus sans code d'accès.

### 4. Le serveur envoie la personnalité enregistrée (`apps/server`)

- Le flux de discussion (`llm/client.ts`) envoie comme instructions système : la personnalité enregistrée si elle existe, sinon `DEFAULT_PERSONALITY`. `systemPrompt.ts` n'est alors plus référencé : sa suppression éventuelle se fera avec l'accord du propriétaire (règle du dépôt).
- Le titre automatique n'est pas touché : il a ses propres instructions (`title.ts`), la personnalité ne doit pas les modifier.
- La personnalité est lue au moment de la requête (changer le texte s'applique à la réponse suivante, sans redémarrage).
- Tests avec le faux modèle : sans personnalité enregistrée, la requête porte la valeur par défaut ; après enregistrement, la requête porte la nouvelle valeur ; un message en cours au moment du changement n'est pas interrompu.

### 5. Client API de l'appli (`apps/mobile`)

- `getPersonality()` et `putPersonality(text)` dans `src/api/`, sur le modèle des autres appels : authentification, erreurs hors enveloppe, types venant de `@murphy/shared`.
- Tests du client (mock de `fetch`) : succès, erreur 400 (texte trop long), erreur réseau.

### 6. Écran « Personnalité » (`apps/mobile`)

- Nouvel écran Expo Router, accessible depuis les Réglages (une ligne « Personnalité » comme les réglages existants).
- Zone de texte multi-lignes préremplie avec la valeur renvoyée par `GET`, compteur de caractères restants, bouton « Enregistrer » (désactivé si inchangé ou hors limite) et action « Remettre à zéro » avec confirmation (remet le texte par défaut et l'enregistre).
- Pendant l'enregistrement : indicateur ; en cas d'échec : message d'erreur dans le style existant, le texte tapé n'est pas perdu.
- Le style suit le thème (`theme.ts`) et la police existants ; textes visibles en français.
- Tests de composants : affichage de la valeur, compteur, désactivation du bouton, remise à zéro avec confirmation.

### 7. Vérification sur le téléphone (point de test propriétaire)

- Le propriétaire installe l'APK reconstruit, écrit une personnalité (« Tu es direct et efficace… » ou ce qu'il veut), puis envoie « Qui es-tu ? » : la réponse doit suivre le texte écrit.
- Remettre une personnalité neutre, vérifier que la réponse redevient celle d'avant.
- Les constatations vont dans les notes de revue du plan (fichier `2026-11-30-planA-notes-de-revue.md`, créé si besoin).

## Hors périmètre

- Rien sur les outils, la mémoire, les pièces jointes ou la recherche web (plans suivants).
- Pas d'historique des modifications de la personnalité : une seule valeur, remplacée.
- Pas de plusieurs personnalités avec profils : un seul texte.
