# Murphy

[![version](https://img.shields.io/github/v/tag/NathanLeRoux29/murphy?sort=semver&label=version)](https://github.com/NathanLeRoux29/murphy/tags)

Appli personnelle pour discuter avec Murphy, un agent IA, depuis son téléphone (Android, puis iOS).

## Structure

```
apps/mobile      → appli Expo (React Native)   — plan 3 (voir apps/mobile/README.md)
apps/server      → serveur Node.js             — plan 2 (voir apps/server/README.md)
packages/shared  → schémas et types partagés
packages/mcp-test-server → serveur MCP de test « Notes de test » (tests seulement)
docs/            → specs et plans
```

## Démarrer

Prérequis : Node 24 (`nvm use`, voir `.nvmrc`)

```bash
corepack enable
pnpm install
pnpm check   # format, lint, types, tests, Knip, secretlint
```

## Lancer le serveur

Le serveur Murphy se configure avec un fichier `apps/server/.env` (à créer à partir de `apps/server/.env.example`, jamais committé), puis se lance avec Node ou avec Docker. Tout est expliqué dans [`apps/server/README.md`](apps/server/README.md) : configuration, commandes, API, Docker, sauvegarde et dépannage.

```bash
cd apps/server
cp .env.example .env   # puis remplacer les valeurs factices
pnpm build
pnpm start
```

## Numéro de version

Un seul numéro pour tout le dépôt : `0.1.N`. `0.1` est écrit à la main, dans le champ `version` des `package.json` (racine, `apps/mobile`, `apps/server`, `packages/shared`, tous à `0.1.0`) ; on reste en 0.x. N est le nombre de commits de `dev` : chaque PR fusionnée (un commit squashé) le fait monter de 1, sans qu'aucun fichier ne change. Le numéro exact est calculé là où il sert, toujours par `scripts/version.sh` (`bash scripts/version.sh` l'affiche) :

- **le badge ci-dessus** lit la dernière étiquette `v0.1.N`, que le workflow `Version` pose sur chaque commit poussé sur `dev` (il ne pousse jamais de commit) ;
- **le serveur** rend sa version dans `GET /health` : elle est passée à l'image Docker à sa construction (voir le README du serveur) ;
- **l'appli** calcule `version` (`0.1.N`) et le `versionCode` d'Android (`N`) à la compilation, dans `apps/mobile/app.config.ts` : chaque nouvel APK est une mise à jour pour Android. Les Réglages affichent sa version, et celle du serveur après « Tester la connexion ».

Hors d'un dépôt git, sans git, ou dans un historique superficiel (le compte y serait faux), le numéro devient `0.1.0-dev`. Pour passer en 0.2, changer le champ `version` des quatre `package.json`.

## Documentation

- Serveur : [`apps/server/README.md`](apps/server/README.md)
- Design de l'étape 1 : `docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`
- Feuille de route : [`docs/superpowers/plans/feuille-de-route.md`](docs/superpowers/plans/feuille-de-route.md)
- Contribuer : `CONTRIBUTING.md`
