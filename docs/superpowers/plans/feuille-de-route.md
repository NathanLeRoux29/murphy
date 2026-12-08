# Feuille de route de Murphy

Murphy est un assistant IA personnel : il discute, cherche, retient, agit (agenda, outils), voit et produit des images, et à terme parle. Des pages dédiées (cuisine, muscu) viendront ensuite, une fois l'assistant complet.

Cette feuille de route suit les **jalons GitHub** du même nom. L'ordre a été fixé par le propriétaire le 2026-12-02 ; le même jour, il a placé la recherche web avant la mémoire. Le propriétaire veut **uniquement des briques open source** pour ce que le projet ajoute et héberge, sans service à crédits ou à quota.

## Méthode pour chaque étape

Aucune étape ne démarre sans le propriétaire.

1. **Pause** : rien n'est codé ni planifié seul.
2. **Discussion** avec le propriétaire : ce que la fonctionnalité veut dire, les possibilités, les choix et leurs conséquences. Le propriétaire tranche.
3. **Maquette** validée par le propriétaire dès qu'il y a de l'interface.
4. **Découpage en issues** dans le jalon de l'étape, validé par le propriétaire.
5. **Réalisation** selon le plan lié aux issues (TDD, relectures, `CONTRIBUTING.md`).

Le design et le plan de l'étape sont écrits à l'issue de la discussion, dans `docs/superpowers/specs/` et `docs/superpowers/plans/`.

## Étapes

| Étape                                          | Contenu                                                                                                 | État                                                                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1 — Discussion                                 | Appli, discussion en direct avec Murphy, serveur, CI                                                    | Fusionnée ; restent les performances de l'appli (#31) et une mesure du vrai modèle (#55)                                                                                                |
| 2 — Socle de l'agent (personnalité, outils)    | Personnalité modifiable, registre d'outils, boucle d'agent, relais des outils dans l'appli              | Personnalité, socle serveur et bulles d'outils fusionnés (#156, #157) ; restent la vérification de la personnalité sur le téléphone (#85), le mode 0600 des fichiers WAL/SHM de SQLite (#88), le parcours Maestro des bulles d'outils (#105) et le plafond d'appels d'outils par réponse (#158) |
| 3 — Recherche web                              | Murphy cherche sur Internet et cite ses sources                                                         | Terminée le 2026-12-03, testée sur le téléphone : SearXNG (Yahoo, Yandex) et Readability, open source ([design](../specs/2026-12-02-etape3-recherche-web-design.md), [plan](2026-12-02-etape3-recherche-web.md), #132 à #141) ; restent les points de relecture reportés, regroupés dans l'issue de suivi #153 |
| 4 — Mémoire                                    | Ce que Murphy retient du propriétaire, et comment le propriétaire le voit et le corrige                 | Terminée le 2026-12-04 : fiche de faits courts et recherche dans les anciennes discussions (SQLite FTS5) ([design](../specs/2026-12-03-etape4-memoire-design.md), [plan](2026-12-03-etape4-memoire.md), #159 à #166) ; testée sur le téléphone ; depuis la PR #191, Murphy retient d'office les faits durables (#190) |
| 4 bis — Signaler un bug ou une idée            | Murphy prépare une issue du dépôt, créée après accord ; confirmation avant écriture asynchrone          | Terminée le 2026-12-04, testée sur le téléphone avec une vraie issue créée (#206) : outil `report_issue`, confirmation asynchrone, carte de proposition dans l'appli ([design](../specs/2026-12-04-signaler-design.md), [plan](2026-12-04-signaler.md), #178, #184 à #187) |
| 5 — Agenda Google                              | Lire et écrire dans Google Agenda, confirmation avant toute modification                                | Validée le 2026-12-06, découpée (#238, #239 à #245) ([design](../specs/2026-12-05-etape5-agenda-design.md), [plan](2026-12-06-etape5-agenda.md)) : carte de création compacte, rappels par défaut de l'agenda, invités et Google Meet hors de l'étape ; reprend la confirmation avant écriture de l'étape 4 bis ; API REST de Google Calendar appelée directement, pas le serveur MCP de Google (piste de l'étape 8). Découpage validé le 2026-12-07 (« tous les suivants » gardé, sélecteurs de date natifs, références courtes pour les agendas) ; réalisation en cours |
| 6 — Outils                                     | Calculs et conversions, icônes Lucide et menu des outils à droite, listes, rappels et minuteurs        | Design validé le 2026-12-07 ([design](../specs/2026-12-07-etape6-outils-design.md), maquette validée) ; découpage en issues à valider. Météo dédiée abandonnée : la recherche web reste la voie de la météo |
| 7 — Photos                                     | Voir les photos envoyées, en générer ; lire des documents (PDF, texte), à rediscuter                                                                 | « Murphy voit tes photos » réalisée le 2026-12-07 ([design](../specs/2026-12-05-etape7-photos-design.md), #209, #210 à #214) : jusqu'à 3 photos par message, depuis la galerie ou l'appareil photo, vues par le modèle, en grille dans la bulle et en plein écran ; reste l'essai sur le téléphone avec le nouvel APK, puis la fermeture de #209 ; suivi : annonce « Nouvel essai » (#247) ; génération mise de côté (aucun modèle d'image sur la passerelle) et documents à rediscuter |
| 8 — Intégrations                               | Gmail, Garmin Connect et autres services                                                                | À discuter ; piste notée le 2026-12-06 : brancher Murphy sur des serveurs MCP ajoutés dans les Réglages, chaque action qui écrit passant par une carte de confirmation (étape à part, à discuter) |
| 9 — Voix                                       | Dicter à Murphy (STT), l'écouter (TTS)                                                                  | À discuter                                                                                                                   |
| Plus tard — Cuisine (repas, recettes, courses) | Repas de la semaine, propositions de recettes, ingrédients disponibles, liste de courses                | Ordre et contenu décidés plus tard                                                                                           |
| Plus tard — Muscu et préparation physique      | Séances générées, ajoutées à l'agenda, suivi                                                            | Ordre et contenu décidés plus tard                                                                                           |
| Plus tard — Briefing, actualités, dépenses     | Briefing du matin (agenda, rappels, listes), fils d'actualité (RSS), suivi des dépenses                 | Mis de côté le 2026-12-07 pour s'y pencher vraiment plus tard                                                                |
| Plus tard — Plusieurs utilisateurs             | Un conteneur par personne (sous-dossier de `~/murphy/data`) ou de vrais comptes dans un même serveur      | Idée notée le 2026-12-07 ; à discuter le moment venu ([serveur dans Docker](../specs/2026-12-07-serveur-docker-design.md)) |

## Documents antérieurs

- Étape 1 : [design](../specs/2026-11-28-etape1-discussion-murphy-design.md), [feuille de route](2026-11-28-etape1-feuille-de-route.md).
- Ancienne « Étape 2 — Murphy agent » : [design](../specs/2026-11-30-etape2-agent-design.md), [feuille de route](2026-11-30-etape2-feuille-de-route.md). Ses plans A et B forment l'étape 2 actuelle ; ses plans C à F sont redistribués (mémoire → étape 4, photos et documents → 7, recherche web → 3, agenda → 5) et seront rediscutés avec le propriétaire avant de démarrer. Ces documents servent de point de départ à la discussion, pas de décision.
