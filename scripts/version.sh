#!/usr/bin/env bash
# Écrit le numéro de version exact de Murphy : 0.1.N.
#
# Un seul numéro pour tout le dépôt. « 0.1 » est écrit à la main (champ
# `version` du package.json racine, majeur et mineur) ; N est le nombre de
# commits de HEAD, donc de dev : chaque PR fusionnée (un commit squashé) le
# fait monter de 1, sans qu'aucun fichier ne change. Le numéro est calculé là
# où il sert : l'étiquette v0.1.N posée sur dev, l'image du serveur, l'APK.
#
# Hors d'un dépôt git, sans git, ou dans un historique superficiel (le compte
# y serait faux), il écrit la version du package.json suivie de « -dev ».
#
# Usage : bash scripts/version.sh   (depuis n'importe quel dossier)

set -uo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Le package.json est formaté par Prettier : la ligne `"version": "X.Y.Z"` est
# au premier niveau, indentée de deux espaces.
version="$(sed -nE 's/^  "version": "([0-9]+\.[0-9]+\.[0-9]+)",?$/\1/p' "$root/package.json" 2>/dev/null | head -n 1)"
if [ -z "$version" ]; then
  echo "version.sh : pas de champ version (X.Y.Z) dans $root/package.json" >&2
  exit 1
fi

if [ "$(git -C "$root" rev-parse --is-shallow-repository 2>/dev/null)" = false ] &&
  count="$(git -C "$root" rev-list --count HEAD 2>/dev/null)" &&
  [[ "$count" =~ ^[1-9][0-9]*$ ]]; then
  echo "${version%.*}.$count"
else
  echo "$version-dev"
fi
