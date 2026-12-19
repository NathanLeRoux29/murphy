#!/usr/bin/env bash
# Un morceau des parcours Maestro, lancé par android-emulator-runner une fois l'émulateur démarré
# (.github/workflows/mobile-e2e.yml, job « parcours »).
# Entrées : APK (chemin de l'APK), E2E_FLOWS (parcours, un par ligne), E2E_COUNT (leur
# nombre), E2E_TAGS (tags retenus, vide quand tout tourne) et E2E_COLD_START (1 : mesure du
# démarrage à froid, à titre d'information, dans cold-start.txt).
# En cas d'échec, une capture de l'écran et l'arbre de ses éléments (uiautomator) sont ajoutés aux
# sorties de Maestro, jointes au job.
set -euo pipefail

out="$RUNNER_TEMP/maestro-output"
mkdir -p "$out"

# Juste après la reprise de l'instantané, le système peut afficher « Pixel Launcher isn't
# responding » par-dessus l'appli, et la fenêtre reste ouverte : Maestro ne voit plus l'appli.
# Le réglage hide_error_dialogs n'est lu par le système qu'au changement suivant de sa
# configuration : un aller-retour de la taille du texte (font_scale), avant l'installation de
# l'appli, le lui fait relire. Le système ferme alors sans fenêtre l'appli qui ne répond plus (le
# launcher redémarre seul ; si c'était l'appli testée, le parcours échouerait, ses éléments
# disparus). Une fenêtre déjà ouverte est fermée par la diffusion CLOSE_SYSTEM_DIALOGS.
hide_error_dialogs() {
  adb shell settings put global hide_error_dialogs 1
  set_font_scale 1.15
  set_font_scale 1.0
  close_system_dialogs
}

# Change la taille du texte et attend (10 s au plus) que le système applique la configuration.
set_font_scale() {
  local applied=''
  adb shell settings put system font_scale "$1"
  for _ in $(seq 20); do
    applied=$(adb shell "dumpsys window | grep -m1 -o 'mGlobalConfiguration={[0-9.]*'" || true)
    if [ "$applied" = "mGlobalConfiguration={$1" ]; then return 0; fi
    sleep 0.5
  done
  echo "::warning::taille du texte $1 non appliquée (${applied:-configuration illisible})"
}

close_system_dialogs() {
  adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null || true
}

capture_screen() {
  adb exec-out screencap -p > "$out/ecran-final.png" || true
  adb shell uiautomator dump /sdcard/ecran-final.xml > /dev/null && adb pull /sdcard/ecran-final.xml "$out/" > /dev/null || true
  adb shell dumpsys window | grep -iE "not responding|Application Error" > "$out/fenetres-systeme.txt" || true
}

# Les fichiers du parcours des documents (e2e/documents-de-test/), dans le dossier Download de
# l'émulateur, où le sélecteur de fichiers d'Android les montre : Maestro ne range que des images
# et des vidéos (addMedia). Android les indexe dès leur écriture ; la diffusion le lui redemande
# au besoin, et l'attente (10 s au plus) laisse l'index les montrer avant les parcours.
push_test_documents() {
  local file name names=()
  for file in apps/mobile/e2e/documents-de-test/*; do
    name=$(basename "$file")
    names+=("$name")
    adb push "$file" "/sdcard/Download/$name" > /dev/null
    adb shell am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE \
      -d "file:///sdcard/Download/$name" > /dev/null || true
  done
  for _ in $(seq 20); do
    if indexed "${names[@]}"; then return 0; fi
    sleep 0.5
  done
  echo "::warning::documents de test absents de l'index de l'émulateur (${names[*]})"
}

# Vrai quand chacun des noms donnés est dans l'index des fichiers de l'émulateur.
indexed() {
  local listed name
  listed=$(adb shell content query --uri content://media/external/file --projection _display_name || true)
  for name in "$@"; do
    if ! grep -qF "_display_name=$name" <<< "$listed"; then return 1; fi
  done
}

adb wait-for-device
hide_error_dialogs
adb install -r "$APK"
push_test_documents

if [ "${E2E_COLD_START:-0}" = 1 ]; then
  # Trois lancements après un arrêt forcé, avec 3 s pour que l'appli finisse de s'afficher.
  for run in 1 2 3; do
    adb shell am force-stop dev.murphy.app
    adb shell am start -W -n dev.murphy.app/.MainActivity | tee -a "$RUNNER_TEMP/cold-start.txt"
    sleep 3
  done
  adb shell am force-stop dev.murphy.app
  close_system_dialogs
fi

mapfile -t flows <<< "$E2E_FLOWS"
tag_args=()
if [ -n "${E2E_TAGS:-}" ]; then tag_args=(--include-tags "$E2E_TAGS"); fi
# Les images que les parcours rangent dans la galerie (addMedia) : quand Maestro reçoit plusieurs
# fichiers, il refuse une image qui n'en fait pas partie (« not found in workspace »). Elles
# s'ajoutent donc aux parcours ; Maestro ne joue que les fichiers YAML.
mapfile -t media < <(find apps/mobile/e2e -maxdepth 1 -name '*.png' | sort)

status=0
maestro test --format junit --output "$out/rapport.xml" --test-output-dir "$out" \
  "${tag_args[@]}" "${flows[@]}" "${media[@]}" || status=$?

# Aucun parcours ne doit manquer : le rapport en compte autant que le morceau en a reçu.
played=$(grep -c '<testcase' "$out/rapport.xml" || true)
if [ "$played" != "$E2E_COUNT" ]; then
  echo "::error::$played parcours joués sur $E2E_COUNT attendus"
  status=1
fi

if [ "$status" != 0 ]; then capture_screen; fi
exit "$status"
