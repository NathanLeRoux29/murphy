# Murphy

Appli personnelle pour discuter avec Murphy, un agent IA, depuis son téléphone (Android, puis iOS).

## Structure

```
apps/mobile      → appli Expo (React Native)   — plan 3 (à venir)
apps/server      → serveur Node.js             — plan 2 (à venir)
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

## Documentation

- Design de l'étape 1 : `docs/superpowers/specs/2026-11-28-etape1-discussion-murphy-design.md`
- Feuille de route : `docs/superpowers/plans/2026-11-28-etape1-feuille-de-route.md`
- Contribuer : `CONTRIBUTING.md`
