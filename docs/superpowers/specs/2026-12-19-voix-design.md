# Voix — design

Étape 9. Discutée avec le propriétaire et validée le 2026-12-19, avec sa [maquette](maquettes/2026-12-19-voix.html). Les points ouverts de la maquette sont tranchés comme elle les propose :
- micro à la place de la flèche ;
- icône mains libres en haut ;
- pas de coupure au silence en dictée ;
- mains libres par-dessus la discussion en cours ;
- liste des mots pour « oui » et « non » ;
- sans carte graphique, la voix est masquée.

La réalisation se fait en parallèle de l'étape Documents.

## Décisions

- **Portée** : dictée (le micro remplit le champ, on relit puis on envoie), écoute (un haut-parleur sur chaque réponse) et **mode mains libres**.
- **Mains libres** :
  - l'appli reste ouverte et l'écran allumé ;
  - fin de phrase détectée par le silence (environ 1,5 s) ;
  - Murphy répond **court** à l'oral, et ce texte court reste affiché dans la discussion ;
  - un toucher de l'écran coupe Murphy ;
  - une carte se confirme **à la voix**.
- **Reconnaissance** : Whisper, sur le serveur.
- **Voix** : Qwen3-TTS 1.7B (Apache 2.0), voix **Serena** ; Aiden se choisit dans les Réglages. Le propriétaire a jugé Piper et Kokoro trop faibles.
- **Déménagement du serveur sans régression** : le serveur actuel tourne sur un PC avec une RTX 4060, mais il n'y restera pas. Changer de machine ne doit rien casser :
  - l'appli ne parle qu'au serveur Murphy ;
  - les services vocaux sont à part, et leurs adresses sont des réglages ;
  - un service absent masque seulement les boutons qui en dépendent.
- **Murphy vivant** (demande du propriétaire) : en mains libres, sa bouche bouge quand il parle, au rythme du son, et son visage change : il écoute, réfléchit, parle, est ravi, perplexe ou désolé. Il cligne des yeux de temps en temps.
- **Le son n'est jamais gardé** : il sert à la reconnaissance puis disparaît. Seul le texte reste.

## Mesures (PC actuel, 2026-12-19)

- **Whisper** (Speaches, faster-whisper), sur processeur seul, pour 12 s de parole :
  - `small` : environ 3 s, quelques fautes ;
  - `large-v3-turbo` : environ 8 s, sans faute.

  Sur la carte graphique, le turbo devrait passer sous la seconde.
- **Qwen3-TTS 1.7B** (`Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`, `speaker="Serena"`, `language="French"`) :
  - sur la carte graphique : à peu près le temps réel (13,6 s de calcul pour 14 s de son), environ 5 Go de mémoire graphique ;
  - sur processeur seul : 59 s pour 16 s de son, donc inutilisable en direct.

**Conséquence** : la lecture se fait **phrase par phrase**. Le son commence dès que la première phrase est prête, et les suivantes se calculent pendant qu'elle se joue.

## Ce que voit le propriétaire

1. **Dicter** : champ vide → le bouton d'envoi devient un micro (`mic`, « Dicter un message »).
   - Pendant l'enregistrement : ✕ (abandonner), point rouge, durée, niveau du micro, ✓ (terminer).
   - Pas de coupure au silence ; 2 minutes au plus.
   - Pendant la reconnaissance, une roue remplace le ✓. Le texte s'ajoute ensuite à ce qui était écrit.
2. **Écouter** : un haut-parleur (`volume-2`, « Écouter la réponse ») à droite de « Murphy », sur chaque réponse finie.
   - Pendant la lecture, il devient un carré violet qui arrête.
   - Lancer une autre réponse arrête la première ; quitter la discussion arrête aussi.
   - Murphy lit sans les tableaux ni les blocs de code.
3. **Mains libres** : l'icône `audio-lines`, en haut à côté du menu des outils, ouvre un écran plein par-dessus la discussion en cours. Depuis « Nouvelle discussion », elle en crée une.
   - États :
     - « Je t'écoute… », avec des anneaux qui suivent la voix ;
     - « Je réfléchis… », avec la ligne d'état de la discussion ;
     - « Murphy parle », avec ce qu'il dit en sous-titre.
   - Visage : « écoute » (grands yeux, petit sourire), « réfléchit » (celui d'aujourd'hui), « parle » (la bouche suit le son et se ferme entre les phrases), « ravi » (carte confirmée), « perplexe » (réponse incomprise), « désolé » (erreur). Clignement des yeux de temps en temps.
   - Boutons : Pause (`mic-off`) et Terminer (`x`).
   - L'écran reste allumé tant que le mode est ouvert.
4. **Confirmer à la voix** : Murphy lit la carte et finit par « Je confirme ? ». La carte s'affiche avec « Réponds « oui » ou « non » ».
   - Mots acceptés pour oui : « oui », « oui vas-y », « vas-y », « confirme », « d'accord », « c'est bon ».
   - Pour non : « non », « annule », « laisse tomber ».
   - Autre réponse : « Je n'ai pas compris : oui ou non ? », une seule fois. Ensuite : « Je laisse la carte à l'écran. »
   - Le « oui » fait exactement ce que fait le bouton. Murphy dit « C'est noté. » et se remet à écouter.
5. **Réglages › Voix** : une nouvelle ligne des Réglages.
   - Choix Serena ou Aiden, avec ▶ pour une phrase d'essai.
   - L'état de la reconnaissance et de la voix sur ce serveur, avec le nom des modèles (seul endroit où ils apparaissent).
   - La phrase sur le son non gardé.
6. **Sans service vocal** : pas de micro, de mains libres ni de haut-parleur. L'écran est celui d'aujourd'hui. Si seule la voix manque, la dictée reste.
7. **Erreurs**, sous le champ, ou dans l'écran mains libres :
   - « Micro refusé : autorise-le dans les réglages d'Android. »
   - « Je n'ai rien entendu. »
   - « La reconnaissance vocale ne répond pas. Réessaie ou écris ton message. »
   - « Murphy ne peut pas lire cette réponse à voix haute pour l'instant. »

## Services vocaux (Docker)

- **Reconnaissance** : Speaches (MIT), qui fournit une API compatible OpenAI (`/v1/audio/transcriptions`). Il existe une image pour carte graphique (modèle `large-v3-turbo`) et une image pour processeur seul (modèle `small`) ; le modèle est un réglage.
- **Voix** : un serveur Qwen3-TTS qui fournit une API compatible OpenAI (`/v1/audio/speech`). Il est choisi dans la première issue, après mesure du délai avant le premier son et de la cohabitation avec Whisper dans les 8 Go de la carte graphique. Candidats :
  - vLLM-Omni (Apache 2.0, projet vLLM, lecture en continu) ;
  - un serveur FastAPI communautaire sous Apache 2.0.

  Image et modèle épinglés.
- Les deux services sont **facultatifs** dans le `compose` : un profil `voix` les active. Leurs adresses, modèles et voix passent par l'environnement du serveur Murphy, jamais en dur dans le dépôt.
- **Machine sans carte graphique** : la reconnaissance tourne sur le processeur avec `small`, et la voix est absente. La voix d'Android en secours est un point à valider.
- **Script de mesure** (`pnpm voice:smoke`, hors CI, comme pour les titres #55) : il mesure la reconnaissance et le premier son sur la vraie machine, et se relance après chaque déménagement.

## Serveur

- `GET /voice` : `{ transcription: { ready, model }, speech: { ready, model, voices, voice } }`. La disponibilité est vérifiée auprès des services, avec un cache court.
- `POST /voice/transcriptions` :
  - corps : le son brut (AAC/M4A, enregistré par le téléphone), 5 Mo et 2 minutes au plus ;
  - réponse : `{ text }` ;
  - le son reste en mémoire seulement, jamais écrit sur disque ;
  - Whisper reçoit `language=fr` ;
  - débit : 30 par minute.
- `POST /voice/speech` :
  - corps : `{ text }`, une ou quelques phrases, 600 caractères au plus ;
  - réponse : le son (MP3 ou Opus) dans la voix choisie, en flux.
- **Choix de la voix** : un réglage du serveur (`GET`/`PUT /settings/voice`), pour qu'il vaille partout.
- **Mode oral** : `POST /conversations/:id/messages` accepte `spoken: true`. Le tour reçoit alors une consigne en français : réponse courte, sans liste, tableau ni Markdown, heures et nombres dits comme à l'oral. Le texte affiché est ce même texte court. Quand une carte est proposée, la réponse finit par une phrase qui la résume et demande « Je confirme ? ».
- **Découpage du texte à lire** (`packages/shared`) : on retire le Markdown, les tableaux et le code, puis on coupe en phrases, regroupées jusqu'à environ 200 caractères. La fonction est partagée par l'appli et par les tests.
- **Faux services vocaux** pour les tests et le serveur e2e : la transcription rend un texte fixe, la voix rend un court silence. Le CI n'appelle jamais Whisper ni Qwen3-TTS.

## Appli

- Nouvelles dépendances open source : enregistrement et lecture (`expo-audio`), écran allumé (`expo-keep-awake`), permission `RECORD_AUDIO`. Ce sont des modules natifs, donc il faudra un nouvel APK.
- **Dictée** : le bouton micro dans `Composer`, l'état d'enregistrement avec le niveau, l'envoi à `/voice/transcriptions`, l'ajout au champ, les erreurs.
- **Lecture** : une file de phrases. Chaque phrase est demandée à `/voice/speech` pendant que la précédente joue ; un seul lecteur à la fois dans l'appli.
- **Mains libres** :
  - détection du silence par le niveau du micro (seuil et 1,5 s, réglables dans le code) ;
  - la boucle : écoute → transcription → message `spoken` → lecture de la réponse → écoute ;
  - un toucher pour interrompre, Pause, Terminer ;
  - la confirmation à la voix : les mots acceptés sont reconnus sur le téléphone, puis les points d'accès des cartes existants sont appelés.
- **Mascotte** : de nouvelles humeurs dans `Murphy.tsx` (`ecoute`, `parle`, `ravi`, `perplexe` ; « désolé » prolonge `oups`), et un clignement. La bouche de `parle` s'ouvre selon le volume du son joué, lu par les échantillons du lecteur d'`expo-audio`. S'ils ne sont pas disponibles, elle suit un rythme régulier tant qu'il y a du son. L'animation tourne sur le fil natif.
- Disponibilité lue à `GET /voice` au démarrage et à l'ouverture des Réglages.
- Accessibilité : chaque bouton a son libellé, et l'état du mode mains libres est annoncé.

## Tests

- **Serveur** :
  - `GET /voice` avec un service absent, l'autre, ou les deux ;
  - transcription : refus d'un son trop lourd ou trop long, service en panne ;
  - voix : texte trop long, voix inconnue ;
  - mode oral : consigne ajoutée, faux modèle ;
  - réglage de la voix ;
  - découpage du texte (Markdown, tableaux, code, abréviations, heures).
- **Appli** :
  - micro et flèche selon le champ, enregistrement, abandon, texte ajouté, erreurs ;
  - haut-parleur, arrêt, une seule lecture à la fois ;
  - boutons masqués sans service ;
  - mains libres, avec la boucle simulée : silence, interruption, oui / non / incompris.
- **Parcours Maestro** avec le faux service vocal : dictée (texte fixe dans le champ), haut-parleur présent, mains libres ouvert puis fermé.

## Découpage

1. `feat(serveur)` : services vocaux dans Docker (profil `voix`), choix et mesure du serveur Qwen3-TTS, réglages d'adresse, `GET /voice`, script `voice:smoke`.
2. `feat(shared,serveur)` : `POST /voice/transcriptions`, `POST /voice/speech`, réglage de la voix, découpage du texte à lire, faux services vocaux.
3. `feat(shared,serveur)` : mode oral (`spoken`), avec sa consigne et la phrase de confirmation des cartes.
4. `feat(mobile)` : dictée dans le champ (micro, enregistrement, transcription, permission).
5. `feat(mobile)` : écoute des réponses (haut-parleur, lecture phrase par phrase) et Réglages › Voix.
6. `feat(mobile)` : mode mains libres (écran, silence, boucle, interruption, confirmation à la voix, expressions et bouche de la mascotte).
7. `test(mobile)` : parcours Maestro de la voix.

Ordre : 1 → 2 → (3, 4, 5) → 6 → 7. Les nouvelles humeurs de la mascotte peuvent partir à part, avant 6.

## Essai réel

Avec un nouvel APK :
- dicter une liste de courses ;
- écouter une longue réponse : mesurer le délai avant le premier son ;
- un aller-retour en mains libres, une coupure au toucher, un rendez-vous confirmé par « oui », un autre refusé par « non » ;
- changer de voix ;
- arrêter le service de voix et vérifier que l'appli masque les boutons sans erreur.
