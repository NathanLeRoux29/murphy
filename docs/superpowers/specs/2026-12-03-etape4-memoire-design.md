# Étape 4 — Mémoire : design

Statut : **discutée et découpée le 2026-12-03** : décisions du propriétaire, [maquette validée](maquettes/2026-12-03-etape4-memoire.html), issues #159 à #166 dans le jalon « Étape 4 — Mémoire ». Plan : [`../plans/2026-12-03-etape4-memoire.md`](../plans/2026-12-03-etape4-memoire.md). Les issues font foi pour le détail.

## But

Murphy se souvient de ce qui compte sur le propriétaire d'une discussion à l'autre, sans qu'on le lui répète, et le propriétaire voit toujours ce qui est retenu et peut le corriger. La mémoire a deux parties :

1. une **fiche** de faits courts (« Habite à Grenoble »), lue par Murphy à chaque message ;
2. un outil de **recherche dans les anciennes discussions**, pour retrouver un échange passé (« la recette dont on avait parlé »).

## Décisions du propriétaire

| Sujet | Décision | Raison |
| --- | --- | --- |
| Forme | Une fiche de faits courts et un outil de recherche dans les anciennes discussions. | La fiche couvre ce qui sert souvent ; la recherche retrouve le détail sans tout garder dans la fiche. |
| Qui écrit | Murphy écrit les faits **seul** ; l'appli montre « Murphy a retenu : … » sous la réponse, corrigeable. | Pas de friction à chaque fait, mais rien de caché : chaque changement se voit et s'annule. |
| Taille | **Toute la fiche** part avec chaque message : 100 faits au plus, de 120 caractères au plus (environ 3 500 jetons avec les références courtes). | Pas de recherche à faire pour la fiche, pas de fait oublié faute d'avoir été retrouvé ; coût et latence acceptés. |
| Questions | Seulement quand une information manque pour bien répondre, **au plus une par réponse**, jamais pour remplir la fiche. | Murphy reste un assistant, pas un questionnaire. |
| Exclusions | Mots de passe, codes, numéros de carte, clés ; rien d'autre. Filtre **côté serveur** en plus des consignes ; Murphy dit quand il refuse un fait. | Le modèle peut se tromper ; le serveur ne laisse pas passer ce qui est reconnaissable. |
| Discussion supprimée | Ses faits restent (« Appris dans une discussion supprimée ») ; elle n'est plus cherchable. | Un fait appartient à la fiche, pas à la discussion ; supprimer une discussion, c'est ne plus pouvoir la relire. |
| Recherche | Par **mots-clés**, SQLite **FTS5**, tout en local. Toutes les discussions existantes sont indexées (sans en tirer de faits) ; la discussion en cours est exclue ; **5 extraits** au plus. | Open source, rien de plus à héberger, aucun envoi à un service ; la discussion en cours est déjà dans le contexte. |
| Mise à jour et oubli | Murphy peut mettre à jour ou oublier un fait et le signale (« a mis à jour », « a oublié »), avec **annulation tant que le fait n'a pas changé depuis**. | Mettre à jour plutôt que dupliquer ; l'annulation ne doit jamais écraser une correction plus récente. |
| Départ | Fiche **vide** ; pas d'extraction des anciennes discussions. | Pas de faits tirés en masse sans que le propriétaire les voie passer un par un. |
| Fiche pleine | Murphy **remplace lui-même le fait le moins utile** (oubli et ajout en une seule fois), le signale, et l'annulation fait revenir l'ancien fait à la place du nouveau. | Pas de blocage en pleine discussion, et pas de perte silencieuse. |
| Ajout à la main | Dès cette étape (« Ajouté par toi »). | Le propriétaire peut dire à Murphy ce qu'il veut sans passer par une discussion. |
| Interface | Ligne discrète (option A) ; écran Mémoire dans **Réglages, sous Personnalité** (option A), avec « Voir toute la mémoire » dans chaque panneau ; discussion retrouvée = **source numérotée** dans la pastille des sources (option B) ; question de Murphy en texte normal. | Voir la maquette : la réponse reste au premier plan, le menu reste aux discussions, et les discussions citées reprennent le mécanisme des sources déjà codé. |
| Couleurs | Style visuel d'origine de la maquette : jauge **violette**, **jaune** à partir de 90 faits, **rouge** à 100 ; message coloré assorti (« Plus que N places… » en jaune, « Ta fiche est pleine… » en rouge) ; bouton « Ajouter un fait » neutre. | Le propriétaire voit d'un coup d'œil que la fiche se remplit ; Murphy fait quand même de la place lui-même quand elle est pleine. |
| Bulles d'outils | Pas de bulle pour l'outil `memory` (la ligne mémoire la remplace) ; la recherche dans les discussions a des bulles aux libellés variés, comme les autres outils. | Ne pas dire deux fois la même chose sous une réponse. |

Détails tranchés : la ligne mémoire reste après rechargement ; une ligne par fait jusqu'à 2, une ligne groupée au-delà ; un fait corrigé par le propriétaire devient « Dit par toi », sauf un fait ajouté à la main, qui reste « Ajouté par toi » ; trois origines, « Dit par toi », « Déduit par Murphy », « Ajouté par toi » ; une discussion citée s'ouvre au message cité, mis en évidence un instant ; rien d'automatique pour les faits datés (« part en vacances en juillet ») ; l'appli tutoie.

Options écartées : la puce (ligne B, trop proche de la pastille des sources) ; la Mémoire dans le menu (accès B) ; le lien dans le texte pour une discussion (B, le modèle devrait écrire un identifiant) ; une « carte question » à réponses toutes faites ; le refus quand la fiche est pleine ; l'oubli automatique du fait le plus ancien (perte silencieuse) ; une recherche par sens (embeddings), qui demanderait un modèle de plus.

## Données et formats

Formats partagés dans `@murphy/shared` (#159) ; le serveur et l'appli valident avec les mêmes schémas.

- **Fait** : `id`, `text`, `origin`, `createdAt`, `updatedAt`, `conversationId` et `conversationTitle` (tous deux `null` pour un ajout à la main ou une discussion supprimée). `text` : une phrase courte, 120 caractères au plus (`MAX_MEMORY_FACT_LENGTH`), sans retour à la ligne ni caractère invisible ou d'inversion du sens d'écriture, comme les titres des sources. `origin` : `said`, `inferred`, `manual`. 100 faits au plus (`MAX_MEMORY_FACTS`).
- **Événement mémoire** : `id`, `kind` (`saved`, `updated`, `forgotten`), `factId`, `text`, `previous` (ancienne valeur, pour `updated`), `undone`, et pour un oubli fait pour libérer de la place `reason: 'make_room'` et `replacedBy` (`id` du fait retenu à sa place). Un message de Murphy porte la liste de ses événements (`memory`), comme `sources` et `activity`. Lecture tolérante : un `kind` inconnu est ignoré, jamais la conversation entière.
- **Flux** : événement SSE `memory`, un par changement, envoyé au moment où l'outil agit.
- **Source de type discussion** : `{ kind: 'conversation', conversationId, messageId, title, date }`, dans la même liste que les sources web et sous le même plafond (`MAX_SOURCES`). Une source web sans `kind` reste valide (lignes déjà enregistrées). `renumberCitations` traite les deux.
- **Stockage** (#160) : table `memory_facts` (`conversation_id` en `ON DELETE SET NULL`) ; table `memory_events` liée au message de Murphy (`message_id` en cascade), qui garde de quoi réafficher la ligne et annuler, dont `reason` et `replacedBy`. Supprimer un fait supprime les événements qui le nomment ; « Tout effacer » supprime tous les événements ; la base écrase le contenu supprimé (`secure_delete`) et vide son journal WAL après chaque effacement.
- **Index** (#162) : table FTS5 ordinaire (sans contenu externe) sur le texte des messages (propriétaire et Murphy), avec `message_id`, `conversation_id` et la date en colonnes `UNINDEXED`, tokenizer `unicode61 remove_diacritics 2` (accents et casse ignorés). Des déclencheurs la tiennent à jour : ajout et suppression de message, et `AFTER UPDATE OF content ON messages` seulement, car `setActivity` réécrit la ligne du message pendant le flux. La migration indexe tous les messages existants.
- **Routes** (même authentification que le reste) : `GET /memory`, `POST /memory`, `PATCH /memory/:id`, `DELETE /memory/:id`, `DELETE /memory`, `POST /memory/events/:id/undo`. `GET /messages` rend `memory` pour chaque message de Murphy.

## Flux

### Murphy retient, met à jour, oublie

1. À chaque message, le serveur ajoute après la personnalité une section délimitée qui contient **toute la fiche**, traitée comme des données (même neutralisation que les notes d'historique). Le propriétaire ne peut pas l'effacer en modifiant la personnalité. Chaque fait y porte une **référence courte** (`f1`, `f2`…) plutôt que son UUID : moins de jetons, et pas d'identifiant long à recopier. Le serveur garde la correspondance pour la durée de la réponse et la traduit dans l'outil.
2. Le modèle appelle l'outil `memory` : `remember { text, replaces? }`, `update { ref, text }` ou `forget { ref }`.
3. Le serveur vérifie (longueur, format, filtre des secrets, plafond), écrit le fait, crée l'événement lié au message en cours et l'envoie dans le flux (`memory`).
4. L'appli affiche la ligne sous la réponse, après la pastille des sources et « N étapes » ; une annonce polie la lit une fois la réponse finie.

Un fait refusé (secret, trop long) revient au modèle avec un message clair : Murphy dit au propriétaire qu'il ne l'a pas noté.

**Fiche pleine** : `remember` sans `replaces` est refusé avec un message qui demande au modèle de choisir le fait le moins utile et de rappeler `remember` avec `replaces` (sa référence). Avec `replaces`, le serveur oublie l'ancien fait et retient le nouveau **en une seule transaction** ; l'événement `forgotten` porte `reason: 'make_room'` et `replacedBy`. Si le nouveau fait est refusé (secret, trop long), rien n'est oublié. La réponse porte deux lignes, « a oublié » et « a retenu ».

### Consignes

Un bloc fixe du serveur (#161), comme celui de la recherche web :

- retenir ce que le propriétaire **dit** de durable et utile sur lui ; ne pas déduire à la légère (une météo demandée pour Grenoble ne veut pas dire « habite à Grenoble ») ; `inferred` seulement pour une déduction solide ;
- jamais de mot de passe, code, numéro de carte ou clé ;
- une question seulement si une information manque pour bien répondre, au plus une par réponse, jamais pour remplir la fiche ; si la fiche répond déjà, s'en servir sans redemander ;
- mettre à jour plutôt que dupliquer ; oublier à la demande ;
- chercher dans les discussions quand le propriétaire fait référence à un échange passé.

### Le propriétaire corrige

- **Depuis la ligne** (#163) : un panneau propose de corriger (120 caractères, compteur), de supprimer (avec confirmation) ou d'annuler. Après l'action, la ligne garde la trace (« Tu as supprimé : … », « Mise à jour annulée : … ») jusqu'au rechargement ; une suppression faite par le propriétaire ne s'annule pas, et elle emporte les lignes qui nomment le fait : au rechargement, elles ont disparu des anciennes réponses.
- **Depuis l'écran Mémoire** (#164) : jauge, liste du plus récent au plus ancien avec l'origine et la date, panneau d'un fait (discussion d'origine touchable, ou « Appris dans une discussion supprimée »), ajout à la main, tout effacer avec confirmation (« Tes discussions ne sont pas touchées »). À partir de 90 faits : « Plus que N places… » ; à 100 : « Ta fiche est pleine… » ; l'ajout à la main est alors désactivé avec l'explication « Pour ajouter un fait à la main, supprime d'abord un fait. », et la route le refuse (409).
- Un fait corrigé par le propriétaire passe à `origin: said`, sauf un fait ajouté à la main, qui garde `origin: manual` (décision du propriétaire du 2026-12-03).

### Annulation

`POST /memory/events/:id/undo` n'agit que **si aucun fait touché par l'annulation n'a changé depuis l'événement** ; sinon 409 et l'appli l'explique.

| Événement | Annuler |
| --- | --- |
| `saved` | supprime le fait ; pour le nouveau fait d'un remplacement, fait le même échange que `make_room` |
| `updated` | remet l'ancienne valeur |
| `forgotten` | remet le fait tel qu'il était |
| `forgotten` avec `reason: 'make_room'` | échange toujours : remet l'ancien fait et retire celui retenu à sa place (`replacedBy`), que la fiche soit pleine ou non ; 409 si l'ancien **ou** le nouveau a changé depuis |

Un remplacement s'annule depuis l'un ou l'autre de ses deux événements, et les deux sont annulés ensemble. Au rechargement, la ligne montre l'événement tel que Murphy l'a fait, marqué s'il a été annulé ; le panneau lit l'état actuel du fait dans la fiche (corrigé). Un fait supprimé par le propriétaire emporte ses événements : leur annulation répond 404. Remettre un fait oublié (oubli ordinaire) dans une fiche redevenue pleine est refusé (409) : le propriétaire fait d'abord de la place.

### Recherche dans les anciennes discussions

1. Le modèle appelle `search_conversations { query }` (#162).
2. Le serveur construit la requête FTS5 lui-même à partir des mots : chaque mot est échappé, aucun opérateur ni syntaxe brute du modèle ne passe.
3. La discussion en cours est exclue. Au plus 5 extraits, triés par pertinence, chacun avec quelques phrases autour du passage trouvé, la date et le titre de la discussion.
4. Chaque extrait devient une source de type `conversation` : Murphy cite `[n]` comme pour le web, et le serveur sait à quel message renvoie le numéro. Le modèle n'écrit jamais d'identifiant.
5. Dans l'appli (#165), la ligne de source montre une bulle, « Tes discussions · 12 nov. » et le titre ; la toucher ouvre la discussion **au message cité**, mis en évidence un instant, avec retour à la discussion de départ. Si la discussion a été supprimée depuis, la ligne est grise (« Discussion supprimée ») et ne se touche pas ; la discussion s'ouvre au message cité, même si son texte a changé depuis.

Bulles aux libellés variés, comme les autres outils : « fouille tes vieilles discussions pour “…” », « remonte le fil de vos échanges sur “…” ».

## Sécurité et vie privée

- **Secrets** : le filtre du serveur (#160) s'applique à toute écriture de fait (outil, ajout à la main, correction) : numéros de carte (contrôle de Luhn), clés et jetons reconnaissables (préfixes connus, longues suites aléatoires), faits qui donnent un mot de passe ou un code. Un test par motif, et des faits ordinaires qui passent (« Code en TypeScript », « Habite au 12 rue … »). Le filtre réduit le risque sans le supprimer : un secret écrit en toutes lettres peut passer ; la ligne sous la réponse le montre alors au propriétaire, qui le supprime.
- **Injection de consignes** : une page lue ou un ancien message peut pousser Murphy à retenir un faux fait, qui reviendrait ensuite à chaque message. Garde-fous : la fiche et les extraits de discussions sont rendus au modèle comme des données délimitées et neutralisées, jamais comme des consignes ; chaque fait fait 120 caractères au plus ; chaque écriture se voit sous la réponse et s'annule.
- **Requêtes FTS5** construites par le serveur : pas d'injection d'opérateurs ni de SQL.
- **Tout reste sur le PC** : la fiche et l'index sont dans la base SQLite du serveur. Comme le reste de la discussion, la fiche part vers le modèle avec chaque message ; elle ne part vers aucun autre service.
- **Suppression** : supprimer une discussion retire ses messages de l'index ; ses faits restent, sans lien vers elle. « Tout effacer » vide la fiche et supprime tous les événements (les lignes « Murphy a retenu » disparaissent des anciennes réponses, plus rien n'est annulable), sans toucher aux discussions ; supprimer un fait supprime aussi les événements qui le nomment. Le contenu supprimé est écrasé dans le fichier SQLite (`secure_delete`), et le journal WAL est vidé juste après : le texte effacé ne reste ni dans l'un ni dans l'autre.
- **Tests** : le CI n'appelle jamais le vrai modèle ; le faux modèle (`apps/server/test/fakeLlm.ts`) joue retenir, mettre à jour, oublier, fiche pleine, secret refusé et recherche dans les discussions.

## Accessibilité

- Zones tactiles de 44 px au moins (`MIN_TOUCH`) : ligne mémoire, lignes de source, boutons des panneaux ; un fait de la liste fait 56 px.
- Ligne mémoire : hors de la cellule du message (comme « Réessayer »), rôle bouton, étiquette complète (« Murphy a retenu : Habite à Annecy »), indice « Ouvre le panneau pour corriger ou supprimer » ; le barré d'un fait oublié n'est pas lu, le verbe porte le sens. Annonce polie à la fin de la réponse, pas pendant le flux.
- Panneaux : modaux, titre en en-tête, retour système et geste d'échappement qui ferment.
- Écran Mémoire : jauge en rôle barre de progression (« 23 faits sur 100 ») ; origine écrite en toutes lettres, pas seulement en couleur ; actions « Corriger » et « Supprimer » proposées au lecteur d'écran.
- Source de type discussion : rôle lien, « Source 1 : tes discussions, 12 novembre, Recette du far breton », indice « Ouvre la discussion ». Mise en évidence du message cité en fondu, immédiate avec « mouvement réduit ».
- Couleurs du thème uniquement, aucune en dur.

## Risques et limites connues

- **Coût** : environ 3 500 jetons de plus par message quand la fiche est pleine (100 faits avec leurs références courtes).
- **Faits de travers** : le modèle peut retenir une déduction fausse ou un fait inutile malgré les consignes ; la ligne sous la réponse et l'annulation sont là pour ça. Le choix du « fait le moins utile » quand la fiche est pleine est celui du modèle.
- **Mots-clés seulement** : « gâteau » ne trouve pas « far breton ». Murphy peut reformuler et relancer la recherche, 3 fois au plus par réponse (et dans la limite des tours d'outils).
- **Faits datés** : rien ne les fait expirer ; le propriétaire ou Murphy les met à jour.
- **Filtre des secrets** imparfait (voir plus haut).
- La maquette garde des lignes d'outil dessinées à l'ancienne et présente encore les options écartées : ce design et les issues font foi.

## Hors de l'étape

Recherche par sens (embeddings) ; extraction de faits depuis les anciennes discussions ; expiration des faits datés ; annulation d'une suppression faite par le propriétaire (elle est confirmée avant).
