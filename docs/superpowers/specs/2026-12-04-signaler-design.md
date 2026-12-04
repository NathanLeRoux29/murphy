# Signaler un bug ou une idée : design

Statut : **discuté le 2026-12-04** : décisions du propriétaire dans #178, [maquette validée](maquettes/2026-12-04-signaler.html). Plan : [`../plans/2026-12-04-signaler.md`](../plans/2026-12-04-signaler.md). Les issues font foi pour le détail.

## But

Le propriétaire dit à Murphy « il y a un bug, ça fait ceci » ou « j'ai une idée », et Murphy prépare une issue pour ce dépôt, à regarder plus tard. Rien ne part sur GitHub sans l'accord du propriétaire : le dépôt est public, chaque issue l'est aussi.

Cette petite étape construit aussi la **confirmation avant écriture** : la carte que l'Agenda reprendra pour créer ou modifier un événement.

## Décisions du propriétaire

| Sujet | Décision | Raison |
| --- | --- | --- |
| Validation | Murphy propose l'issue dans une **carte** ; rien n'est créé avant « Créer l'issue ». | Dépôt public : une erreur ou une donnée personnelle ne doit jamais partir sans relecture. |
| Contenu | La description du propriétaire, reformulée par Murphy, plus un **contexte technique** : version de l'appli, système, outils utilisés dans la réponse, date. **Jamais** d'extrait de discussion ni de fait de la mémoire. | Assez pour reproduire, rien de personnel. |
| Étiquettes | `bug` pour un correctif, `feature` pour une idée, plus `à discuter` ; la partie concernée (`mobile`, `serveur`, `shared`) quand Murphy la devine. | Aucun agent ne prend une issue `à discuter` sans l'accord du propriétaire, qui retire l'étiquette une fois la décision prise. |
| Titre | Au **format du dépôt** (`fix(mobile): …`, `feat(server): …`), deviné par Murphy, corrigeable. | Les issues se rangent comme les autres. |
| GitHub injoignable | La carte reste avec **Réessayer** ; le serveur garde la proposition. | Rien n'est perdu. |
| Interface | **Carte dans la discussion** (A), sous la réponse ; **réduite à une ligne** une fois créée ou annulée, qui rouvre le détail dans un panneau ; **panneau « Modifier »** (A) : titre, bug ou idée, texte. | Voir la maquette : la carte se lit avec la réponse, le fil reste léger, et une correction ne demande pas un aller-retour avec le modèle. |
| Placement | Petite étape **avant l'Agenda**. | Elle construit la confirmation que l'Agenda réutilise. |

Options écartées : création directe sans carte ; extraits de discussion dans l'issue ; panneau qui s'ouvre par-dessus la discussion (B) ; correction en le demandant à Murphy (B, impossible quand le modèle est en panne).

## Confirmation avant écriture

Le plan B de l'étape 2 prévoyait une confirmation **bloquante** (#102, #104) : la réponse attendait la décision du propriétaire. Elle est remplacée par une confirmation **asynchrone**, qui permet de quitter la discussion et de revenir, et de réessayer après une panne de GitHub :

1. Le modèle appelle un outil d'écriture (`kind: 'write'`). Le serveur valide les arguments, enregistre une **action** en attente et envoie l'événement SSE `action-proposed`. Le modèle reçoit « proposé au propriétaire, rien n'est fait » et termine sa réponse sans prétendre l'inverse.
2. L'action est liée au message de Murphy, comme `sources`, `activity` et `memory` : `GET /messages` la rend avec son état, pour que la carte survive au rechargement.
3. Le propriétaire **modifie** (`PATCH`), **confirme** ou **annule** (`POST` d'une décision). Confirmer exécute l'outil sur les arguments enregistrés, revalidés par le schéma de l'outil ; jamais sur ce que le modèle enverrait de nouveau.
4. États : `pending` → `running` → `done` (avec un résultat, ici le numéro et l'adresse de l'issue) ou `failed` (service en panne : confirmer de nouveau réessaie) ; `pending` ou `failed` → `cancelled`. Toute autre transition répond 409. Un seul envoi à la fois.
5. Au message suivant, Murphy apprend l'issue de l'action par une note du serveur dans l'historique (« action créée : issue #182 » ou « annulée »), neutralisée comme les autres notes.

Une réponse propose **une action au plus** : un deuxième appel est refusé au modèle avec un message clair.

## L'outil `report_issue`

- Arguments : `kind` (`bug` ou `feature`), `title` (format du dépôt, 100 caractères au plus), `body` (ce qui se passe et ce qui était attendu, ou l'idée), `scope` facultatif (`mobile`, `server`, `shared`).
- Le serveur construit le texte de l'issue : sections « Ce qui se passe » et « Ce qui était attendu » pour un bug, « L'idée » pour une idée, puis « Contexte » et la ligne « Créée par Murphy depuis l'appli, à discuter avant toute réalisation. »
- Le **contexte** vient du serveur et de l'appli, jamais du modèle : version et système envoyés par l'appli avec chaque message, outils de la réponse (bulles), date du jour.
- Le **filtre des secrets** de la mémoire passe sur le titre et le texte, à la proposition comme après une modification : un secret bloque la proposition, et Murphy le dit.
- **GitHub** : `POST /repos/{dépôt}/issues` avec un jeton à grain fin limité aux issues de ce seul dépôt (`GITHUB_TOKEN`, `GITHUB_REPO` dans l'environnement du serveur, jamais dans l'appli ni dans le dépôt). Sans configuration, l'outil n'est pas proposé au modèle, et Murphy dit que la fonction n'est pas branchée. Le délai de réponse est borné ; une panne donne `failed`.
- Pas de bulle d'outil : la carte la remplace.
- **Consignes** : proposer une issue quand le propriétaire signale un problème ou une idée pour Murphy lui-même ; reformuler sans inventer ; demander une précision au plus si la description ne suffit pas ; ne jamais recopier la discussion ni la mémoire.

Le CI n'appelle jamais GitHub : un faux serveur GitHub sert aux tests et au serveur de bout en bout.

## Appli

- **Carte** sous la réponse, après la pastille des sources, les étapes et la ligne mémoire : en-tête « Nouvelle issue sur le dépôt », titre, étiquettes écrites en toutes lettres, texte sur trois lignes (« Lire tout »), contexte joint, rappel « Le dépôt est public », boutons **Créer l'issue**, **Modifier**, **Annuler**.
- **États** : envoi (boutons désactivés), créée et annulée **réduites à une ligne** (« ✓ Issue #182 créée · titre › », « ⊘ Issue annulée · titre barré › ») qui ouvre le détail dans un panneau (« Voir sur GitHub ↗ » pour une issue créée), GitHub injoignable (carte entière, **Réessayer**).
- **Panneau « Modifier »** : bug ou idée, titre (compteur), texte ; « Enregistrer » met la carte à jour, qui attend toujours « Créer ».
- Le composant de la carte est générique (titre, détail, actions) : l'Agenda le reprendra avec son propre contenu.
- Accessibilité : la carte est une région nommée, boutons de 44 px, annonce polie du résultat, panneaux modaux fermés par le retour système, étiquettes jamais signalées par la seule couleur.

## Sécurité

- Le jeton GitHub ne quitte jamais le serveur et n'apparaît dans aucun journal.
- Ce qui part sur GitHub est exactement ce que la carte montre, après la dernière modification du propriétaire.
- Le texte de l'issue est échappé pour ne pas mentionner de personne (`@nom`) ni fermer d'autre issue (`fixes #12`) par accident.
- Une page web lue par Murphy ne peut pas créer d'issue : seule la décision du propriétaire, par l'appli, déclenche l'envoi.
