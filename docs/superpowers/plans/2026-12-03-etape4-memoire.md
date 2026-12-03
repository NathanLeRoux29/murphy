# Étape 4 — Mémoire : plan

Design : [`../specs/2026-12-03-etape4-memoire-design.md`](../specs/2026-12-03-etape4-memoire-design.md). Maquette validée : [`../specs/maquettes/2026-12-03-etape4-memoire.html`](../specs/maquettes/2026-12-03-etape4-memoire.html). Jalon GitHub « Étape 4 — Mémoire ». Chaque issue suit le cycle de `CONTRIBUTING.md` (TDD, `pnpm check`, relectures par plusieurs agents, PR vers `dev`) ; les issues font foi pour le détail.

## Ordre

| Ordre | Issue | Contenu | Dépend de |
| --- | --- | --- | --- |
| 1 | #159 | Formats partagés : fait, événement mémoire, événement SSE `memory`, source de type discussion, types des routes | — |
| 2 | #160 | Stockage et routes de la fiche : tables `memory_facts` et `memory_events`, plafond, filtre des secrets, annulation | #159 |
| 3 | #161 | Outil `memory` et consignes : fiche envoyée à chaque message, fiche pleine, faux modèle | #160 |
| 4 | #162 | Recherche dans les anciennes discussions : index FTS5, outil `search_conversations`, sources de type discussion | #159 |
| 5 | #163 | Appli : ligne « Murphy a retenu » et son panneau | #161 |
| 6 | #164 | Appli : écran Mémoire dans Réglages | #160 |
| 7 | #165 | Appli : ouvrir une discussion citée | #162 |
| 8 | #166 | Parcours Maestro (test automatique de l'appli sur l'émulateur) de la mémoire | toutes |

#162 ne dépend que des formats : elle peut avancer en parallèle de #160 et #161. #160 et #162 ajoutent chacune une migration Drizzle : la seconde fusionnée régénère la sienne après la première, pour garder une suite de migrations sans trou ni doublon. De même, #164 peut commencer dès #160, sans attendre l'outil. Le lien « Voir toute la mémoire » de #163 reste caché derrière une fonction testée tant que #164 n'est pas fusionnée.

Chaque issue serveur ajoute ses scénarios au faux modèle (`apps/server/test/fakeLlm.ts`) et complète le README du serveur ; #166 s'appuie sur ces scénarios pour que le parcours ne joigne jamais le vrai modèle.

## Essai réel

À la fin de l'étape, le propriétaire compile l'APK et vérifie sur le téléphone : Murphy retient un fait dit en passant et l'affiche sous la réponse ; la ligne se corrige et s'annule, et reste après rechargement ; une nouvelle discussion se sert du fait sans redemander ; l'écran Mémoire montre la fiche (ajout, correction, suppression, tout effacer) ; un mot de passe donné à Murphy n'est pas noté et Murphy le dit ; une question sur un échange passé trouve l'ancienne discussion, qui s'ouvre au message cité.
