# Plan 1 — Fondations du dépôt et CI : plan d'implémentation

> **Pour les agents :** sous-skill OBLIGATOIRE : utiliser superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans pour exécuter ce plan tâche par tâche. Les étapes utilisent des cases à cocher (`- [ ]`) pour le suivi.

> **État d'exécution (2026-11-28) : plan terminé.**
> - Toutes les tâches sont faites, sauf deux qui demandent une action du propriétaire :
>   - le tableau GitHub Projects (étapes 11.6 et 13.2), qui nécessite l'autorisation `project` ;
>   - le branchement de SonarCloud (étape 11.7).
> - Les revues ont fait évoluer plusieurs fichiers après la rédaction de ce plan : scripts `prepare` et `secretlint`, politique pnpm, ESLint, lefthook, Dependabot, workflows épinglés par SHA. **Les blocs de code ci-dessous sont la version initiale ; la référence est le contenu du dépôt.**
> - Réglages GitHub ajoutés à la fin :
>   - alertes et correctifs de sécurité Dependabot activés ;
>   - titre de PR utilisé comme titre du commit squashé ;
>   - signalement privé de vulnérabilités activé ;
>   - un second ruleset (`.github/ruleset-archive.json`) interdit de pousser des branches `archive/**`.

**Objectif :** un monorepo `murphy` public sur GitHub, avec TypeScript strict, des tests, l'analyse du code, la sécurité et la protection de `main`. Le CI doit être vert, et une première brique réelle doit exister : les événements de streaming partagés.

**Architecture :** monorepo pnpm (`apps/*`, `packages/*`). Le package `@murphy/shared` exporte directement ses sources TypeScript, consommées par le serveur (plan 2) et par l'appli (plan 3). La qualité est vérifiée à trois niveaux :
- **en local**, par un hook pre-commit (secrets, format, lint) ;
- **sur chaque PR**, par GitHub Actions (qualité et sécurité) ;
- **sur GitHub**, par une règle de protection de `main` qui exige ces contrôles.

**Stack :** Node.js 24 LTS, pnpm, TypeScript, zod 4, Vitest, ESLint (typescript-eslint), Prettier, Knip, secretlint, lefthook, GitHub Actions, CodeQL, Semgrep, OSV-Scanner, Gitleaks, Dependabot, SonarCloud.

**Règles transverses :**
- Dossier de travail : la racine du dépôt. Les docs ne contiennent jamais de chemin absolu, qui révélerait le nom d'utilisateur de la machine.
- **Dépôt public** : n'y mettre aucune URL de modèle, aucune clé, aucun nom ni aucune adresse e-mail.
- Le code et les identifiants sont en anglais. Les docs et les textes visibles par l'utilisateur sont en français.

---

## Structure des fichiers créés

```
.
├── .editorconfig
├── .gitignore
├── .nvmrc
├── .prettierignore
├── .prettierrc.json
├── .secretlintignore
├── .secretlintrc.json
├── CLAUDE.md
├── CONTRIBUTING.md
├── README.md
├── eslint.config.js
├── knip.json
├── lefthook.yml
├── package.json
├── pnpm-workspace.yaml
├── sonar-project.properties
├── tsconfig.base.json
├── .github/
│   ├── dependabot.yml
│   ├── pull_request_template.md
│   ├── ruleset-main.json
│   ├── ISSUE_TEMPLATE/{config.yml,feature.yml,bug.yml}
│   └── workflows/{ci.yml,security.yml}
├── scripts/github-setup.sh
└── packages/shared/
    ├── package.json
    ├── tsconfig.json
    ├── vitest.config.ts
    └── src/{index.ts,streamEvents.ts,streamEvents.test.ts}
```

---

### Tâche 1 : Prérequis du poste

**Fichiers :** aucun

- [ ] **Étape 1 : vérifier Node.js**

Lancer : `node --version`
Attendu : `v24.x.x` ou plus. Sinon, installer Node 24 LTS (par exemple `nvm install 24 && nvm use 24`).

- [ ] **Étape 2 : activer pnpm via corepack**

Lancer : `corepack enable && pnpm --version`
Attendu : un numéro de version de pnpm (10.x ou plus).

- [ ] **Étape 3 : vérifier GitHub CLI**

Lancer : `gh --version && gh auth status`
Attendu : `Logged in to github.com`. Sinon, l'utilisateur installe `gh` (https://cli.github.com) puis lance `gh auth login`. **L'utilisateur doit le faire lui-même** : un agent ne saisit jamais d'identifiants.

---

### Tâche 2 : Dépôt Git et fichiers de base

**Fichiers :**
- Créer : `.gitignore`, `.editorconfig`, `.nvmrc`

- [ ] **Étape 1 : initialiser Git**

```bash
git init -b main
```

- [ ] **Étape 2 : créer `.gitignore`**

```gitignore
node_modules/
dist/
coverage/
.expo/
*.log
.DS_Store

# Secrets et données locales : ne jamais committer
.env
.env.*
!.env.example
*.sqlite
*.sqlite-journal
data/
```

- [ ] **Étape 3 : créer `.editorconfig`**

```ini
root = true

[*]
charset = utf-8
end_of_line = lf
indent_style = space
indent_size = 2
insert_final_newline = true
trim_trailing_whitespace = true

[*.md]
trim_trailing_whitespace = false
```

- [ ] **Étape 4 : créer `.nvmrc`**

```
24
```

- [ ] **Étape 5 : premier commit (fichiers de base et docs existantes)**

```bash
git add .gitignore .editorconfig .nvmrc docs/
git commit -m "chore: initialise le dépôt avec le design et les plans de l'étape 1"
```

---

### Tâche 3 : Monorepo pnpm et TypeScript strict

**Fichiers :**
- Créer : `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`

- [ ] **Étape 1 : créer `package.json` à la racine**

```json
{
  "name": "murphy",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=24"
  },
  "scripts": {
    "prepare": "lefthook install",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "lint": "eslint .",
    "typecheck": "pnpm -r typecheck",
    "test": "pnpm -r test",
    "test:coverage": "pnpm -r test:coverage",
    "knip": "knip",
    "secretlint": "secretlint \"**/*\"",
    "check": "pnpm format:check && pnpm lint && pnpm typecheck && pnpm test:coverage && pnpm knip && pnpm secretlint"
  }
}
```

- [ ] **Étape 2 : fixer la version de pnpm**

Lancer : `corepack use pnpm@latest`
Attendu : le champ `"packageManager": "pnpm@<version>+sha512..."` est ajouté à `package.json`.

- [ ] **Étape 3 : créer `pnpm-workspace.yaml`**

```yaml
packages:
  - 'apps/*'
  - 'packages/*'
```

- [ ] **Étape 4 : créer `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "noPropertyAccessFromIndexSignature": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "resolveJsonModule": true,
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true
  }
}
```

`moduleResolution: "Bundler"` permet des imports sans extension, compatibles à la fois avec Metro (l'appli) et avec tsup ou tsx (le serveur).

- [ ] **Étape 5 : installer les outils de la racine**

```bash
pnpm add -D -w typescript@~6.0.3 eslint @eslint/js typescript-eslint eslint-config-prettier globals prettier knip lefthook secretlint
pnpm approve-builds lefthook
```

Attendu : `pnpm-lock.yaml` est créé, puis le script d'installation de lefthook est autorisé dans `pnpm-workspace.yaml`. Une nouvelle installation (`pnpm install`) se termine alors avec le code 0.

Deux précisions :
- TypeScript est **figé en 6.0.x** parce que typescript-eslint n'accepte que `typescript <6.1`. TypeScript 7, réécrit en Go, n'est pas encore pris en charge.
- La règle `preset-recommend` est intégrée à secretlint depuis la version 14 : il n'y a pas de paquet séparé à installer.

- [ ] **Étape 6 : commit**

```bash
git add package.json pnpm-workspace.yaml tsconfig.base.json pnpm-lock.yaml
git commit -m "chore: monorepo pnpm et configuration TypeScript stricte"
```

---

### Tâche 4 : Package `shared`, événements de streaming (TDD)

> **Note d'exécution :** après la revue qualité, cette tâche a été durcie dans le commit `refactor(shared)`.
> - Framing SSE conforme à la spécification.
> - `decodeStreamEvent` renvoie `null` pour les blocs sans données et pour les types inconnus.
> - Validation à l'encodage, et ajout de `splitSseBlocks`.
> - Catalogue pnpm, et seuil de couverture à 100 %.
>
> Le code ci-dessous est la version initiale. **La référence est le code du dépôt.**

Les événements SSE (`delta`, `title`, `done`, `error`) sont le contrat entre le serveur et l'appli (design §4.5). On les définit une seule fois, avec des schémas zod, et les deux côtés les réutilisent.

**Fichiers :**
- Créer : `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/vitest.config.ts`
- Créer : `packages/shared/src/streamEvents.ts`, `packages/shared/src/index.ts`
- Test : `packages/shared/src/streamEvents.test.ts`

- [ ] **Étape 1 : créer `packages/shared/package.json`**

```json
{
  "name": "@murphy/shared",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": {
      "types": "./src/index.ts",
      "default": "./src/index.ts"
    }
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

- [ ] **Étape 2 : créer `packages/shared/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true
  },
  "include": ["src", "vitest.config.ts"]
}
```

- [ ] **Étape 3 : installer les dépendances du package**

```bash
pnpm --filter @murphy/shared add zod
pnpm --filter @murphy/shared add -D vitest @vitest/coverage-v8 typescript@~6.0.3
```

Le package déclare lui-même `typescript`, parce que son script `typecheck` appelle `tsc`. Sans ça, Knip signalerait un binaire non déclaré.

- [ ] **Étape 4 : créer `packages/shared/vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/index.ts'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
```

- [ ] **Étape 5 : écrire le test qui échoue**

Créer `packages/shared/src/streamEvents.test.ts` :

```ts
import { describe, expect, it } from 'vitest';
import { decodeStreamEvent, encodeStreamEvent, type StreamEvent } from './streamEvents';

describe('encodeStreamEvent', () => {
  it('encodes a delta event as an SSE block', () => {
    expect(encodeStreamEvent({ type: 'delta', text: 'Salut' })).toBe(
      'event: delta\ndata: {"type":"delta","text":"Salut"}\n\n',
    );
  });

  it('keeps text containing newlines on a single data line', () => {
    const block = encodeStreamEvent({ type: 'delta', text: 'ligne 1\nligne 2' });
    const dataLines = block.split('\n').filter((line) => line.startsWith('data: '));
    expect(dataLines).toHaveLength(1);
  });
});

describe('decodeStreamEvent', () => {
  const events: StreamEvent[] = [
    { type: 'delta', text: 'Bonjour' },
    { type: 'title', title: 'Idées de repas' },
    { type: 'done', messageId: '0b7e4c1e-6f1a-4c55-9a43-2f0f2d7f8a10' },
    { type: 'error', code: 'llm_timeout', message: 'Murphy ne répond pas.' },
  ];

  it.each(events)('round-trips %o', (event) => {
    expect(decodeStreamEvent(encodeStreamEvent(event))).toEqual(event);
  });

  it('rejects a block without a data line', () => {
    expect(() => decodeStreamEvent('event: delta\n\n')).toThrow('SSE block has no data line');
  });

  it('rejects an unknown event type', () => {
    expect(() => decodeStreamEvent('data: {"type":"nope"}\n\n')).toThrow();
  });

  it('rejects an error event with an unknown code', () => {
    expect(() =>
      decodeStreamEvent('data: {"type":"error","code":"boom","message":"x"}\n\n'),
    ).toThrow();
  });

  it('rejects a done event whose messageId is not a uuid', () => {
    expect(() => decodeStreamEvent('data: {"type":"done","messageId":"42"}\n\n')).toThrow();
  });
});
```

- [ ] **Étape 6 : lancer le test et vérifier qu'il échoue**

Lancer : `pnpm --filter @murphy/shared test`
Attendu : ÉCHEC avec une erreur de résolution du type `Failed to resolve import "./streamEvents"`.

- [ ] **Étape 7 : écrire l'implémentation minimale**

Créer `packages/shared/src/streamEvents.ts` :

```ts
import { z } from 'zod';

export const streamErrorCodeSchema = z.enum([
  'llm_error',
  'llm_timeout',
  'interrupted',
  'invalid_request',
  'not_found',
  'unauthorized',
  'internal',
]);

export const deltaEventSchema = z.object({
  type: z.literal('delta'),
  text: z.string(),
});

export const titleEventSchema = z.object({
  type: z.literal('title'),
  title: z.string().min(1),
});

export const doneEventSchema = z.object({
  type: z.literal('done'),
  messageId: z.uuid(),
});

export const errorEventSchema = z.object({
  type: z.literal('error'),
  code: streamErrorCodeSchema,
  message: z.string().min(1),
});

export const streamEventSchema = z.discriminatedUnion('type', [
  deltaEventSchema,
  titleEventSchema,
  doneEventSchema,
  errorEventSchema,
]);

export type StreamErrorCode = z.infer<typeof streamErrorCodeSchema>;
export type StreamEvent = z.infer<typeof streamEventSchema>;

const DATA_PREFIX = 'data: ';

/** Serialises one event as an SSE block. JSON.stringify never emits raw newlines, so data stays on one line. */
export function encodeStreamEvent(event: StreamEvent): string {
  return `event: ${event.type}\n${DATA_PREFIX}${JSON.stringify(event)}\n\n`;
}

/** Parses and validates one SSE block produced by encodeStreamEvent. Throws on malformed input. */
export function decodeStreamEvent(block: string): StreamEvent {
  const dataLine = block.split('\n').find((line) => line.startsWith(DATA_PREFIX));
  if (dataLine === undefined) {
    throw new Error('SSE block has no data line');
  }
  return streamEventSchema.parse(JSON.parse(dataLine.slice(DATA_PREFIX.length)));
}
```

Créer `packages/shared/src/index.ts` :

```ts
export * from './streamEvents';
```

- [ ] **Étape 8 : lancer les tests et vérifier qu'ils passent**

Lancer : `pnpm --filter @murphy/shared test`
Attendu : SUCCÈS, 10 tests passent.

- [ ] **Étape 9 : vérifier la couverture et les types**

Lancer : `pnpm --filter @murphy/shared test:coverage && pnpm typecheck`
Attendu : couverture de 100 % sur `streamEvents.ts`, aucune erreur de type.

- [ ] **Étape 10 : commit**

```bash
git add packages/shared pnpm-lock.yaml
git commit -m "feat(shared): événements de streaming SSE validés par zod"
```

---

### Tâche 5 : ESLint et Prettier

**Fichiers :**
- Créer : `eslint.config.js`, `.prettierrc.json`, `.prettierignore`

- [ ] **Étape 1 : créer `eslint.config.js`**

```js
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['**/node_modules/', '**/dist/', '**/coverage/', '**/.expo/']),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettier,
]);
```

- [ ] **Étape 2 : créer `.prettierrc.json`**

```json
{
  "singleQuote": true,
  "trailingComma": "all",
  "printWidth": 100
}
```

- [ ] **Étape 3 : créer `.prettierignore`**

```
pnpm-lock.yaml
coverage/
dist/
.expo/
docs/
```

Le dossier `docs/` est exclu pour que Prettier ne reformate pas les tableaux des specs.

- [ ] **Étape 4 : formater, puis vérifier le lint**

Lancer : `pnpm format && pnpm lint`
Attendu : `pnpm lint` se termine sans erreur ni avertissement.

- [ ] **Étape 5 : vérifier que le lint détecte bien une erreur**

Ajouter temporairement la ligne `export const unsafe: any = 1;` à la fin de `packages/shared/src/index.ts`, puis lancer `pnpm lint`.
Attendu : une erreur `@typescript-eslint/no-explicit-any`. **Retirer la ligne**, relancer `pnpm lint` et vérifier qu'il n'y a plus d'erreur.

- [ ] **Étape 6 : commit**

```bash
git add eslint.config.js .prettierrc.json .prettierignore packages/shared
git commit -m "chore: ESLint strict (typescript-eslint) et Prettier"
```

---

### Tâche 6 : Knip, secretlint et hooks Git

Le dépôt est public, et une clé poussée sur une branche est publique tout de suite. Le hook pre-commit bloque donc les secrets **avant** le commit. Le CI n'est qu'un second filet.

**Fichiers :**
- Créer : `knip.json`, `.secretlintrc.json`, `.secretlintignore`, `lefthook.yml`

- [ ] **Étape 1 : créer `knip.json`**

```json
{
  "workspaces": {
    ".": {},
    "packages/shared": {
      "entry": ["src/index.ts"],
      "project": ["src/**/*.ts"]
    }
  }
}
```

- [ ] **Étape 2 : lancer Knip**

Lancer : `pnpm knip`
Attendu : aucune sortie, code de retour 0.

- [ ] **Étape 3 : créer `.secretlintrc.json`**

```json
{
  "rules": [{ "id": "@secretlint/secretlint-rule-preset-recommend" }]
}
```

- [ ] **Étape 4 : créer `.secretlintignore`**

```
pnpm-lock.yaml
```

Après la revue qualité, ce fichier ne contient plus que le lockfile.
- `.git` et `node_modules` sont déjà ignorés par secretlint lui-même.
- Ignorer les dossiers de build laisserait passer un secret ajouté de force dans ces dossiers.
- Si un commit ne touche **que** des fichiers de config de secretlint, le hook échoue avec « Not found target files ». Il faut alors les committer avec un autre fichier.

- [ ] **Étape 5 : vérifier que secretlint bloque un secret**

Lancer :

Le fichier de test est créé **hors du dépôt**, dans un dossier temporaire, pour ne jamais rien avoir à supprimer dans le dépôt :

```bash
LEAK_DIR="$(mktemp -d)"
printf 'token = "ghp_%s"\n' "$(printf 'a%.0s' $(seq 1 36))" > "$LEAK_DIR/leak-test.txt"
pnpm exec secretlint "$LEAK_DIR/leak-test.txt"; echo "exit=$?"
```

Attendu : secretlint signale un GitHub token et affiche `exit=1`.

- [ ] **Étape 6 : vérifier que le dépôt est propre**

Lancer : `pnpm secretlint`
Attendu : aucune détection, code de retour 0.

- [ ] **Étape 7 : créer `lefthook.yml`**

```yaml
pre-commit:
  parallel: true
  commands:
    secrets:
      run: pnpm exec secretlint {staged_files}
    format:
      glob: '*.{ts,tsx,js,json,yml,yaml}'
      run: pnpm exec prettier --check {staged_files}
    lint:
      glob: '*.{ts,tsx,js}'
      run: pnpm exec eslint {staged_files}
```

- [ ] **Étape 8 : installer les hooks**

Lancer : `pnpm exec lefthook install`
Attendu : `.git/hooks/pre-commit` existe.

- [ ] **Étape 9 : lancer la vérification complète**

Lancer : `pnpm check`
Attendu : toutes les étapes passent (format, lint, types, tests avec couverture, Knip, secretlint).

- [ ] **Étape 10 : commit (le hook doit se lancer)**

```bash
git add knip.json .secretlintrc.json .secretlintignore lefthook.yml
git commit -m "chore: Knip, secretlint et hook pre-commit lefthook"
```

Attendu : lefthook affiche les contrôles `secrets`, `format` et `lint`, tous au vert.

---

### Tâche 7 : Documentation pour les contributeurs et les agents

**Fichiers :**
- Créer : `README.md`, `CONTRIBUTING.md`, `CLAUDE.md`

- [ ] **Étape 1 : créer `README.md`**

````markdown
# Murphy

Appli personnelle pour discuter avec Murphy, un agent IA, depuis son téléphone (Android, puis iOS).

## Structure

```
apps/mobile      → appli Expo (React Native)   — plan 3
apps/server      → serveur Node.js             — plan 2
packages/shared  → schémas et types partagés
docs/            → specs et plans
```

## Démarrer

```bash
corepack enable
pnpm install
pnpm check   # format, lint, types, tests, Knip, secretlint
```

## Documentation

- Design de l'étape 1 : `docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`
- Feuille de route : `docs/superpowers/plans/2026-11-28-etape1-feuille-de-route.md`
- Contribuer : `CONTRIBUTING.md`
````

- [ ] **Étape 2 : créer `CONTRIBUTING.md`**

```markdown
# Contribuer à Murphy

## Cycle d'une issue

1. Prendre une issue du jalon en cours et la passer en « En cours ».
2. Créer une branche : `git switch -c <type>/<numéro>-<résumé>` (ex. `feat/12-route-health`).
3. **TDD obligatoire** : écrire le test, le voir échouer, écrire le code minimal, le voir passer, nettoyer.
4. `pnpm check` doit passer en local.
5. Ouvrir une PR qui référence l'issue (`Closes #12`) et remplir le modèle de PR.
6. **Revue par plusieurs agents indépendants** : bugs, sécurité, propreté du code. Corriger, puis relancer une revue jusqu'à ce qu'il ne reste rien.
7. Fusionner (squash) quand tous les contrôles du CI sont verts. L'issue se ferme alors toute seule.

## Commits

Format : `type(portée): résumé en français`. Types : `feat`, `fix`, `test`, `refactor`, `chore`, `docs`, `ci`, `perf`.

## Secrets

Le dépôt est **public**. Aucune URL de modèle, aucune clé, aucun code d'accès, aucune donnée personnelle dans le code. La configuration passe par `.env`, ignoré par Git. Le hook pre-commit (secretlint) et le CI (Gitleaks) bloquent les fuites.
```

- [ ] **Étape 3 : créer `CLAUDE.md`**

```markdown
# Règles du projet Murphy pour les agents

- Lire le design avant toute tâche : `docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`.
- **TDD strict** : aucun code de production sans un test qui a d'abord échoué.
- Chaque PR est relue par plusieurs agents indépendants (bugs, sécurité, propreté) avant la fusion.
- Le dépôt est **public** : ne jamais écrire d'URL de modèle, de clé, de code d'accès, de nom ni d'adresse e-mail dans un fichier suivi par Git.
- Code et identifiants en anglais ; textes visibles par l'utilisateur et docs en français.
- L'agent s'appelle **Murphy** dans l'interface ; le nom du modèle n'apparaît que dans les Réglages.
- Avant de déclarer une tâche finie : `pnpm check` doit passer.
- Le CI n'appelle jamais le vrai modèle : utiliser le faux modèle des tests.
```

- [ ] **Étape 4 : formater et commit**

```bash
pnpm format
git add README.md CONTRIBUTING.md CLAUDE.md
git commit -m "docs: README, guide de contribution et règles pour les agents"
```

---

### Tâche 8 : Modèles d'issue et de PR, Dependabot

**Fichiers :**
- Créer : `.github/ISSUE_TEMPLATE/config.yml`, `.github/ISSUE_TEMPLATE/feature.yml`, `.github/ISSUE_TEMPLATE/bug.yml`
- Créer : `.github/pull_request_template.md`, `.github/dependabot.yml`

- [ ] **Étape 1 : créer `.github/ISSUE_TEMPLATE/config.yml`**

```yaml
blank_issues_enabled: false
```

- [ ] **Étape 2 : créer `.github/ISSUE_TEMPLATE/feature.yml`**

```yaml
name: Fonctionnalité
description: Une tâche issue d'un plan
labels: ['feature']
body:
  - type: input
    id: plan
    attributes:
      label: Plan et tâche
      description: 'Ex. : Plan 2, tâche 5'
    validations:
      required: true
  - type: textarea
    id: goal
    attributes:
      label: Objectif
      description: Ce que cette tâche apporte, en une ou deux phrases.
    validations:
      required: true
  - type: textarea
    id: acceptance
    attributes:
      label: Critères d'acceptation
      description: Comportements vérifiables, chacun couvert par un test.
      value: |
        - [ ]
    validations:
      required: true
```

- [ ] **Étape 3 : créer `.github/ISSUE_TEMPLATE/bug.yml`**

```yaml
name: Bug
description: Quelque chose ne marche pas comme prévu
labels: ['bug']
body:
  - type: textarea
    id: what
    attributes:
      label: Ce qui se passe
    validations:
      required: true
  - type: textarea
    id: expected
    attributes:
      label: Ce qui devrait se passer
    validations:
      required: true
  - type: textarea
    id: steps
    attributes:
      label: Étapes pour reproduire
      value: |
        1.
    validations:
      required: true
```

- [ ] **Étape 4 : créer `.github/pull_request_template.md`**

```markdown
## Quoi

Closes #

## Vérifications

- [ ] Les tests ont été écrits **avant** le code (TDD) et ont d'abord échoué
- [ ] `pnpm check` passe en local
- [ ] Relu par plusieurs agents indépendants (bugs, sécurité, propreté) et retours traités
- [ ] Aucune URL de modèle, aucune clé ni aucune donnée personnelle dans le diff
```

- [ ] **Étape 5 : créer `.github/dependabot.yml`**

```yaml
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    cooldown:
      default-days: 1
    labels: ['dependencies']
    groups:
      minor-and-patch:
        update-types: ['minor', 'patch']
    ignore:
      # typescript-eslint ne supporte pas encore TypeScript 7
      - dependency-name: typescript
        update-types: ['version-update:semver-major']
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
    labels: ['dependencies', 'ci']
```

- [ ] **Étape 6 : formater et commit**

```bash
pnpm format
git add .github
git commit -m "chore: modèles d'issue et de PR, Dependabot"
```

---

### Tâche 9 : Workflow CI qualité (et SonarCloud)

**Fichiers :**
- Créer : `.github/workflows/ci.yml`, `sonar-project.properties`

- [ ] **Étape 1 : créer `sonar-project.properties`**

```properties
sonar.sources=packages,apps
sonar.exclusions=**/node_modules/**,**/coverage/**,**/dist/**,**/*.test.ts,**/*.test.tsx
sonar.tests=packages,apps
sonar.test.inclusions=**/*.test.ts,**/*.test.tsx
sonar.javascript.lcov.reportPaths=packages/shared/coverage/lcov.info
```

La clé du projet et l'organisation sont passées par le workflow, à partir du propriétaire du dépôt. Aucun identifiant personnel n'est écrit dans le dépôt.

- [ ] **Étape 2 : créer `.github/workflows/ci.yml`**

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  quality:
    runs-on: ubuntu-latest
    env:
      SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v5
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm format:check
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test:coverage
      - run: pnpm knip
      - run: pnpm secretlint
      - name: SonarCloud
        if: env.SONAR_TOKEN != ''
        uses: SonarSource/sonarqube-scan-action@v5
        with:
          args: >
            -Dsonar.organization=${{ github.repository_owner }}
            -Dsonar.projectKey=${{ github.repository_owner }}_${{ github.event.repository.name }}
```

- [ ] **Étape 3 : valider la syntaxe YAML en local**

Lancer : `pnpm exec prettier --check .github/workflows/ci.yml`
Attendu : `All matched files use Prettier code style!`

- [ ] **Étape 4 : commit**

```bash
git add .github/workflows/ci.yml sonar-project.properties
git commit -m "ci: workflow qualité (format, lint, types, tests, Knip, secretlint, SonarCloud)"
```

---

### Tâche 10 : Workflow sécurité

**Fichiers :**
- Créer : `.github/workflows/security.yml`

- [ ] **Étape 1 : créer `.github/workflows/security.yml`**

```yaml
name: Security

on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '0 6 * * 1'

permissions:
  contents: read

jobs:
  codeql:
    runs-on: ubuntu-latest
    permissions:
      actions: read
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v5
      - uses: github/codeql-action/init@v4
        with:
          languages: javascript-typescript
          queries: security-and-quality
      - uses: github/codeql-action/analyze@v4

  semgrep:
    runs-on: ubuntu-latest
    container:
      image: semgrep/semgrep
    steps:
      - uses: actions/checkout@v5
      - run: semgrep scan --config p/default --config p/typescript --error --metrics=off

  osv-scanner:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: docker run --rm -v "$PWD:/src" ghcr.io/google/osv-scanner:latest scan source --recursive /src

  gitleaks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: gitleaks/gitleaks-action@v2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

- [ ] **Étape 2 : formater et commit**

```bash
pnpm exec prettier --write .github/workflows/security.yml
git add .github/workflows/security.yml
git commit -m "ci: workflow sécurité (CodeQL, Semgrep, OSV-Scanner, Gitleaks)"
```

---

### Tâche 11 : Dépôt GitHub public, étiquettes, jalons, tableau

**Fichiers :**
- Créer : `scripts/github-setup.sh`

- [ ] **Étape 1 : créer `scripts/github-setup.sh`**

```bash
#!/usr/bin/env bash
# Crée (ou met à jour) les étiquettes et les jalons du dépôt courant. Idempotent.
set -euo pipefail

labels=(
  "feature|0E8A16|Nouvelle fonctionnalité"
  "bug|D73A4A|Quelque chose ne marche pas"
  "mobile|A78BFA|Appli Expo"
  "serveur|1D76DB|Serveur Node.js"
  "shared|5319E7|Package partagé"
  "ci|FBCA04|CI/CD et outillage"
  "perf|F9A03F|Performance"
  "dependencies|0366D6|Mises à jour de dépendances"
)
for entry in "${labels[@]}"; do
  IFS='|' read -r name color description <<<"$entry"
  gh label create "$name" --color "$color" --description "$description" --force
done

milestones=("Étape 1 — Discussion" "Étape 2 — Gmail et Agenda" "Étape 3 — Recettes et courses" "Étape 4 — Entraînement")
existing=$(gh api "repos/{owner}/{repo}/milestones?state=all" --jq '.[].title')
for title in "${milestones[@]}"; do
  if ! grep -Fxq "$title" <<<"$existing"; then
    gh api "repos/{owner}/{repo}/milestones" -f title="$title" >/dev/null
    echo "Jalon créé : $title"
  fi
done
```

- [ ] **Étape 2 : rendre le script exécutable et commit**

```bash
chmod +x scripts/github-setup.sh
git add scripts/github-setup.sh
git commit -m "chore: script de création des étiquettes et des jalons GitHub"
```

- [ ] **Étape 3 : vérifier une dernière fois qu'aucun secret n'est présent**

Lancer : `pnpm secretlint && git log --all --format='%an <%ae>' | sort -u && git log --all -p | grep -nE '/home/[[:alnum:]]|claude\.ai/artifact/[[:alnum:]]' || echo "historique propre"`

Si le `grep` trouve quelque chose dans d'anciens commits, on publie un historique propre **sans rien supprimer** :
1. Garder l'historique actuel dans une branche locale de sauvegarde, jamais poussée : `git branch archive/historique-local`.
2. Créer un commit sans parent qui reprend **exactement l'arbre du dernier commit** : `NEW=$(git commit-tree "HEAD^{tree}" -m "chore: socle du projet Murphy (étape 1, plan 1)")`.
3. Sauvegarder l'ancienne `main` et faire pointer `main` sur ce commit : `git branch archive/main-avant-publication && git branch -f main "$NEW"`. L'arbre étant identique, le dossier de travail ne change pas.

> **Ne pas utiliser `git switch --orphan` suivi de `git add -A`.** `--orphan` retire du dossier les fichiers suivis, dont `.gitignore`, et `git add -A` indexe alors `node_modules`. C'est arrivé à l'exécution. Le commit fautif est conservé dans la branche locale `archive/publication-ratee`, qui ne doit jamais être poussée.

Adresse e-mail des commits : configurer l'adresse `noreply` GitHub **dans ce dépôt uniquement**, pour ne pas publier l'adresse personnelle :

```bash
git config user.email "$(gh api user --jq '"\(.id)+\(.login)@users.noreply.github.com"')"
```

À faire **avant** l'étape 2, pour que le commit unique porte cette adresse.
Attendu : secretlint ne détecte rien. **Montrer à l'utilisateur** l'identité de commit affichée : elle deviendra publique. S'il préfère une adresse masquée, il peut utiliser son adresse `noreply` GitHub (`git config user.email`) et réécrire les commits locaux **avant** de pousser.

- [ ] **Étape 4 : créer le dépôt public et pousser (avec l'accord explicite de l'utilisateur)**

```bash
gh repo create murphy --public --source=. --remote=origin --push
```

Attendu : l'URL du dépôt s'affiche et `main` est poussée.

Après la création, **ne pas activer la « default setup » de CodeQL** dans les réglages du dépôt : elle entre en conflit avec le workflow `security.yml`. Vérifier avec `gh api repos/{owner}/{repo}/code-scanning/default-setup --jq .state`, qui doit renvoyer `not-configured`.

- [ ] **Étape 5 : créer les étiquettes et les jalons**

Lancer : `./scripts/github-setup.sh`
Attendu : 8 étiquettes créées ou mises à jour, et 4 jalons créés.

- [ ] **Étape 6 : créer le tableau de suivi**

```bash
gh auth refresh -s project
gh project create --owner @me --title "Murphy"
gh project list --owner @me
```

Noter le numéro du projet `Murphy`, puis lancer `gh project link <numéro> --owner @me --repo "$(gh repo view --json nameWithOwner -q .nameWithOwner)"`.
**Étape manuelle pour l'utilisateur**, dans l'interface GitHub : vue Board, champ Status avec les colonnes « À faire », « En cours », « En revue », « Fait ».

- [ ] **Étape 7 : brancher SonarCloud (étape manuelle pour l'utilisateur)**

1. Se connecter sur https://sonarcloud.io avec GitHub et importer le dépôt `murphy`.
2. Dans *Administration → Analysis Method*, **désactiver « Automatic Analysis »** : l'analyse passe par le CI.
3. Créer un jeton, puis l'ajouter au dépôt : `gh secret set SONAR_TOKEN` (le coller quand c'est demandé).
4. Vérifier que la clé du projet affichée par SonarCloud est bien `<propriétaire>_murphy`. Si l'organisation est en minuscules et le propriétaire GitHub non, mettre la valeur exacte dans `-Dsonar.organization` du workflow.

---

### Tâche 12 : Protection de `main` et vérification du CI sur une PR

**Fichiers :**
- Créer : `.github/ruleset-main.json`

- [ ] **Étape 1 : créer `.github/ruleset-main.json`**

```json
{
  "name": "Protection de main",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "quality", "integration_id": 15368 },
          { "context": "codeql", "integration_id": 15368 },
          { "context": "semgrep", "integration_id": 15368 },
          { "context": "osv-scanner", "integration_id": 15368 },
          { "context": "gitleaks", "integration_id": 15368 }
        ]
      }
    }
  ]
}
```

`required_approving_review_count` vaut 0 parce que GitHub ne permet pas d'approuver sa propre PR. La revue est faite par les agents (voir CONTRIBUTING).

- [ ] **Étape 2 : ouvrir une PR de vérification avec ce fichier**

```bash
git switch -c ci/protection-main
pnpm exec prettier --write .github/ruleset-main.json
git add .github/ruleset-main.json
git commit -m "ci: règle de protection de main"
git push -u origin ci/protection-main
gh pr create --fill --title "ci: règle de protection de main"
```

- [ ] **Étape 3 : attendre le CI et vérifier qu'il est vert**

Lancer : `gh pr checks --watch`
Attendu : `quality`, `codeql`, `semgrep`, `osv-scanner` et `gitleaks` sont tous à `pass`. Si l'un échoue, lire le journal (`gh run view --log-failed`), corriger sur la branche et pousser.

- [ ] **Étape 4 : fusionner, puis activer la protection**

```bash
gh pr merge --squash
git switch main && git pull
gh api "repos/{owner}/{repo}/rulesets" -X POST --input .github/ruleset-main.json
```

Attendu : la réponse JSON contient `"enforcement": "active"`.

- [ ] **Étape 5 : vérifier que la protection bloque un push direct**

```bash
git switch -c test/push-direct
git commit --allow-empty -m "test: push direct"
git push origin test/push-direct:main; echo "exit=$?"
git switch main
```

La branche locale `test/push-direct` est conservée : on ne supprime rien.

Attendu : le push est refusé (« Repository rule violations ») et le dernier echo affiche `exit=1`.

---

### Tâche 13 : Issues des plans 2 et 3

- [ ] **Étape 1 : créer une issue par ligne des plans 2 et 3 de la feuille de route**

Pour chaque ligne de `docs/superpowers/plans/2026-11-28-etape1-feuille-de-route.md` (plans 2 et 3), lancer :

```bash
gh issue create \
  --title "<Plan N.T> <intitulé de la ligne>" \
  --label feature --label <serveur|mobile|shared|ci|perf> \
  --milestone "Étape 1 — Discussion" \
  --body "Plan N, tâche T — voir docs/superpowers/plans/2026-11-28-etape1-feuille-de-route.md. Les critères d'acceptation seront précisés lors de la rédaction détaillée du plan N."
```

Attendu : 15 issues pour le plan 2 et 15 issues pour le plan 3.

Créer aussi l'**issue de suivi de la dérogation** `minimumReleaseAge`. Titre : « Passer minimumReleaseAge à 10080 et retirer le nosemgrep (à partir du 2026-12-04) », étiquette `ci`. Reporter son numéro dans le commentaire de `pnpm-workspace.yaml`. Le CI échoue de lui-même à partir du 2026-12-05 si c'est oublié.

- [ ] **Étape 2 : ajouter les issues au tableau**

```bash
for n in $(gh issue list --milestone "Étape 1 — Discussion" --limit 100 --json number -q '.[].number'); do
  gh project item-add <numéro-du-projet> --owner @me --url "$(gh issue view "$n" --json url -q .url)"
done
```

Attendu : les 30 issues apparaissent dans la colonne « À faire » du tableau.
