# Plan A — Personnalité : notes de revue

État au 1er décembre 2026. Toutes les tâches 1 à 6 sont fusionnées sur `main`
(issues #79 à #84 fermées, PR #86, #87, #89, #90, #91, #92).

## Tâche 7 — vérification sur le téléphone (issue #85, en attente)

Point de test propriétaire, non réalisé au moment de la rédaction : le
propriétaire doit installer l'APK reconstruit, écrire une personnalité, puis
vérifier que « Qui es-tu ? » suit le texte écrit, et que la remise à zéro
retrouve le comportement d'origine. À faire au réveil du propriétaire ; le
reste du plan (B et suivants) avance sans attendre.

## Divergences assumées par rapport au plan

- **Tâche 2** : store `SettingStore` avec méthodes `get`/`put` (le plan
  prévoyait des fonctions libres `getSetting`/`putSetting`) — conforme au
  pattern du dépôt.
- **Tâche 3** : le corps du `PUT /personality` est un objet `{ text }` et non
  une chaîne nue, pour suivre le style des autres requêtes du dépôt
  (`{ content }`, `{ title }`).
- **Tâche 4** : `systemPrompt.ts` n'a pas été supprimé comme le plan le
  prévoyait (fichier devenu non référencé) : il est devenu le résolveur
  `chatInstructions(db)` (personnalité enregistrée, sinon
  `DEFAULT_PERSONALITY`), puis a été renommé `chatInstructions.ts` avec
  l'accord du propriétaire. Une seule source de vérité pour le texte par
  défaut. Garde-fous défensifs ajoutés à la lecture : valeur vide → défaut,
  valeur trop longue → tronquée en points de code (au moment de la lecture,
  côté serveur, pas à l'enregistrement ni dans le schéma zod).
- **Tâche 4** : les instructions sont lues **au moment de chaque réponse** :
  un changement de personnalité s'applique à la réponse suivante sans
  redémarrage, et une réponse en cours n'est pas interrompue (testé de bout
  en bout avec le faux modèle).
- **Tâche 6** : compteur et validation comptent en **points de code**
  (`Array.from`), alignés sur le schéma zod du serveur (un émoji = un
  caractère) ; au-delà de la limite, l'écran affiche « Texte trop long ».
- **Tâche 6** : la confirmation de la remise à zéro est un bouton à deux
  appuis (« Remettre à zéro » puis « Confirmer la remise à zéro »), pas un
  panneau avec « Annuler » comme la suppression de conversation — adaptation
  assumée pour un bouton en ligne.
- **Tâche 6** : sur l'écran Personnalité, un 401 s'affiche en ligne sans
  rediriger vers Réglages (même comportement que l'écran Réglages lui-même,
  d'où l'on vient) — différent des écrans de discussion, choix assumé.
- **Tâche 6** : après un enregistrement réussi, le texte affiché devient la
  valeur renvoyée par le serveur (espaces de bout retirés) — saut visuel
  possible, cohérent avec la référence partagée.

## Points à retenir pour les plans suivants

À lire avant de rédiger les plans B et suivants : ces points conditionnent
des choix à venir.

- La revue sécurité de la tâche 2 a relevé un point **hors périmètre** :
  les fichiers annexes SQLite (`-wal`, `-shm`) sortent en 0644 pendant
  l'activité, contournant le 0600 de la base (issue #88, non urgent).
- La validation des clés/valeurs du store `settings` se fait au niveau des
  routes (clé = constante du module, valeur plafonnée par le schéma) — à
  conserver si d'autres clés de réglage apparaissent (plan C, mémoire).
- Toute future feature qui exposerait la personnalité à un tiers
  transformerait l'auto-injection d'instructions en injection
  cross-utilisateur (mémo de la revue sécurité de la tâche 4).
