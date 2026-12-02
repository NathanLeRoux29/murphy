# Murphy

Appli personnelle pour discuter avec Murphy, un agent IA, depuis son téléphone (Android, puis iOS).

## Structure

```
apps/mobile      → appli Expo (React Native)   — plan 3 (voir apps/mobile/README.md)
apps/server      → serveur Node.js             — plan 2 (voir apps/server/README.md)
packages/shared  → schémas et types partagés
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

## Documentation

- Serveur : [`apps/server/README.md`](apps/server/README.md)
- Design de l'étape 1 : `docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`
- Feuille de route : [`docs/superpowers/plans/feuille-de-route.md`](docs/superpowers/plans/feuille-de-route.md)
- Contribuer : `CONTRIBUTING.md`
