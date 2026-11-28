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
