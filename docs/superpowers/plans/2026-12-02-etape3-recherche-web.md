# Étape 3 — Recherche web : plan

Design : [`../specs/2026-12-02-etape3-recherche-web-design.md`](../specs/2026-12-02-etape3-recherche-web-design.md). Jalon GitHub « Étape 3 — Recherche web ». Chaque issue suit le cycle de `CONTRIBUTING.md` (TDD, `pnpm check`, relectures par plusieurs agents, PR vers `dev`).

## Ordre

| Ordre | Issue | Contenu | Dépend de |
| --- | --- | --- | --- |
| 1 | #132 | Spec, plan, feuille de route | — |
| 2 | #133 | SearXNG dans Docker sur le PC, `SEARXNG_URL` | #132 |
| 3 | #134 | Client SearXNG, faux SearXNG des tests | #133 |
| 4 | #135 | Lecteur de pages sécurisé (Readability) | #132 |
| 5 | #136 | Outil `web_search` | #134, #135 |
| 6 | #137 | Outil `read_page` | #135, #136 |
| 7 | #138 | Sources dans le flux et enregistrées | #136 |
| 8 | #139 | Consignes de recherche et de citation | #136 |
| 9 | #141 | Pastille des sources, liste, parcours Maestro (test automatique de l'appli sur l'émulateur) | #138 |
| 10 | #140 | Numéros des sources dans la réponse (appli) | #138, #141 |

#134 et #135 sont indépendantes. #141 passe avant #140 : toucher un numéro ouvre la liste de la pastille.

#141 comprend aussi la partie serveur de son parcours Maestro : un scénario du faux modèle qui appelle `web_search`, un faux SearXNG et un faux lecteur de pages injectés dans le serveur de bout en bout, pour que le parcours ne joigne jamais Internet.

## Essai réel

À la fin de l'étape, le propriétaire lance SearXNG ([README du serveur](../../../apps/server/README.md), section ajoutée par #133), compile l'APK, et vérifie sur le téléphone : une question d'actualité déclenche une recherche, « cherche … » en force une, les numéros et la pastille s'affichent, une source s'ouvre dans le navigateur, la relecture de la conversation garde les sources.
