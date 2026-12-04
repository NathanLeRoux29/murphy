# Appli Murphy

L'appli mobile (Android, puis iOS) pour discuter avec Murphy. C'est une appli [Expo](https://expo.dev) (SDK 58), organisée avec Expo Router : les écrans sont dans `src/app/`. Elle ne parle qu'au serveur Murphy (voir [`apps/server/README.md`](../server/README.md)), jamais au modèle.

## Commandes

À lancer depuis `apps/mobile`, ou depuis la racine avec `pnpm --filter @murphy/mobile <commande>` :

| Commande             | Rôle                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm start`         | Lance Metro, qui envoie le code à la version de développement installée sur le téléphone, par le Wi-Fi. |
| `pnpm android`       | Compile la version de développement, l'installe sur un émulateur Android, puis lance Metro.             |
| `pnpm typecheck`     | Génère les types des routes (`.expo/types/router.d.ts`), puis vérifie les types.                        |
| `pnpm test`          | Lance les tests Jest.                                                                                   |
| `pnpm test:coverage` | Lance les tests avec la couverture (seuils : 90 % lignes, fonctions, instructions ; 85 % branches).     |

## Essayer l'appli sur le téléphone

Les essais se font avec une _version de développement_ de l'appli. Elle ne contient pas le code JavaScript de l'appli : elle le reçoit de **Metro**, l'outil d'Expo qui tourne sur le PC, **par le Wi-Fi**, et se recharge à chaque modification du code. Le câble USB sert seulement à copier l'APK sur le téléphone, en mode « Transfert de fichiers » : le débogage USB n'est pas nécessaire. L'appli de tous les jours est l'APK compilé sur le PC (voir [plus bas](#installer-lapk-sur-le-téléphone-compilé-sur-le-pc)). La version de développement et l'APK portent le même identifiant et la même clé : installer l'une remplace l'autre sur le téléphone, en gardant les réglages et les données de l'appli. La version de développement ne marche que tant que Metro tourne : après les essais, réinstaller l'APK de tous les jours (étape 6).

**Réseau et sécurité.** Le téléphone et le PC doivent être sur le même Wi-Fi, celui de la maison, jamais un réseau public. Metro écoute tout le réseau local : sans pare-feu, n'importe quel appareil du Wi-Fi peut récupérer le code de l'appli, mais aussi prendre la main sur la version de développement ouverte et y lire le code d'accès gardé dans les Réglages. Arrêter Metro (Ctrl+C) dès la fin des essais. Si le pare-feu du PC est actif (`sudo ufw status`), n'ouvrir les ports 8081 (Metro) et 3000 (serveur) qu'au téléphone. Son adresse IP se lit dans les réglages Wi-Fi du téléphone (détails du réseau) :

```sh
sudo ufw allow from <IP du téléphone> to any port 8081 proto tcp
sudo ufw allow from <IP du téléphone> to any port 3000 proto tcp
```

Pour retirer une règle, la même commande avec `delete` : `sudo ufw delete allow from <IP du téléphone> to any port 8081 proto tcp`. Si l'IP du téléphone change, refaire les règles.

**Pare-feu et Tailscale.** Si le téléphone joint le serveur par Tailscale (pour les essais comme pour l'APK de tous les jours), le pare-feu doit aussi laisser entrer ce qui arrive par Tailscale, depuis le seul téléphone. Son adresse Tailscale (`100.…`, fixe) se lit dans l'appli Tailscale ou avec `tailscale status` :

```sh
sudo ufw allow in on tailscale0 from <IP Tailscale du téléphone> to any port 3000 proto tcp
```

Cette règle se retire de la même façon : `sudo ufw delete allow in on tailscale0 from <IP Tailscale du téléphone> to any port 3000 proto tcp`.

1. **Compiler la version de développement**, la première fois puis après chaque changement natif (`app.json`, greffon, dépendance native). Il faut les mêmes outils que pour l'APK de tous les jours (SDK Android et JDK complet, voir [plus bas](#installer-lapk-sur-le-téléphone-compilé-sur-le-pc)), avec `assembleDebug` au lieu de `assembleRelease` :

   ```sh
   pnpm install    # à la racine du dépôt, si ce n'est déjà fait
   cd apps/mobile
   pnpm exec expo prebuild --platform android --no-install
   cd android
   JAVA_HOME=<dossier d'Android Studio>/jbr ./gradlew assembleDebug -PreactNativeArchitectures=arm64-v8a
   ```

   La première compilation prend plusieurs minutes. L'APK se trouve dans `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` : le copier sur le téléphone par câble et l'installer comme l'APK de tous les jours (voir [« Copier par câble »](#installer-lapk-sur-le-téléphone-compilé-sur-le-pc)). Le garder dans le dossier `Download` du téléphone : pour revenir à la version de développement après l'APK de tous les jours, il suffit de le rouvrir. Sans changement natif, rien n'est à recompiler : Metro envoie le nouveau code.

2. **Lancer le serveur sur le PC.** Dans `apps/server/.env` (voir [`apps/server/README.md`](../server/README.md#configuration)), vérifier que `HOST` vaut `0.0.0.0` (c'est sa valeur par défaut) : le serveur écoute alors aussi le réseau local, et pas seulement le PC lui-même. Avec Tailscale, voir plutôt [la section du serveur](../server/README.md#accès-depuis-le-téléphone-avec-tailscale). Puis, depuis la racine du dépôt :

   ```sh
   pnpm --filter @murphy/server dev
   ```

   Le journal affiche `"msg":"server ready"` quand le serveur est prêt.

3. **Lancer Metro**, dans un autre terminal, depuis la racine du dépôt :

   ```sh
   pnpm --filter @murphy/mobile start
   ```

   Metro affiche un QR code, et une ligne `Metro:` avec une adresse encodée (`exp+murphy://?__expo_url=http%3A%2F%2F192.168.…%3A8081`). L'IP qui s'y trouve doit être celle du PC sur le Wi-Fi (voir « Trouver l'IP du PC sur le Wi-Fi », juste après ces étapes). Si c'en est une autre (`172.17.…` de Docker, `100.…` de Tailscale), le QR code ne marchera pas : saisir l'adresse à la main à l'étape 4.

4. **Ouvrir l'appli Murphy sur le téléphone.** Sous Android 17 ou plus récent, accepter la demande d'accès aux appareils du réseau local : sans elle, l'appli ne trouve pas Metro. La première fois, la version de développement s'ouvre sur un écran de connexion, avec trois façons de rejoindre Metro :
   - toucher le PC s'il apparaît dans la liste des serveurs trouvés sur le réseau (le pare-feu ou la box peuvent empêcher cette recherche). Si la liste est vide, « Fetch development servers » relance la recherche ; l'indication `npx expo start` affichée par l'appli correspond à l'étape 3, déjà faite ;
   - toucher « Scan QR Code » et viser le QR code du terminal ;
   - saisir `http://<IP du PC sur le Wi-Fi>:8081` dans le champ `http://`, puis toucher « Connect ».

   Si un serveur a été trouvé, « Scan QR Code » et le champ sont repliés sous « New development server ». L'appli charge le code, puis se recharge seule à chaque modification. Les fois suivantes, elle rejoint directement le dernier Metro utilisé, et ne revient à l'écran de connexion que s'il ne répond pas.

5. **Régler et discuter.** Si les Réglages ne sont pas encore remplis, l'appli les ouvre ; sinon, elle ouvre la discussion, et l'adresse se vérifie dans Réglages (menu ☰). L'adresse peut déjà être proposée, si `apps/mobile/.env` existait à la compilation (voir [« Adresse proposée »](#réglages)) :
   - **Adresse du serveur** : l'adresse Tailscale du PC (`http://100.x.y.z:3000`), ou `http://<IP du PC sur le Wi-Fi>:3000` ;
   - **Code d'accès** : celui de `ACCESS_TOKEN` dans `apps/server/.env`.

   Toucher « Tester la connexion » : « Murphy est en ligne · modèle … » doit s'afficher. Toucher « Enregistrer » : au premier réglage, l'appli ouvre la conversation la plus récente, ou l'écran « Nouvelle discussion » s'il n'y en a aucune ; sinon, elle revient à l'écran d'où les Réglages ont été ouverts. Écrire à Murphy.

6. **Après les essais**, arrêter Metro (Ctrl+C) et réinstaller l'APK de tous les jours (`app-release.apk`, voir [plus bas](#installer-lapk-sur-le-téléphone-compilé-sur-le-pc)) : sans Metro, la version de développement ne marche pas.

**Trouver l'IP du PC sur le Wi-Fi (Linux).** `hostname -I` affiche les adresses du PC : celle du Wi-Fi commence en général par `192.168.` ou `10.`. Pour la voir avec le nom de l'interface Wi-Fi (souvent `wlan0` ou `wlp…`) : `ip -4 addr show`, ligne `inet` de cette interface. Les adresses `127.0.0.1` (le PC lui-même), `172.17.…` (Docker) et `100.…` (Tailscale) ne sont pas celles du Wi-Fi.

**Avec Tailscale.** Si Tailscale est installé sur le PC et sur le téléphone, avec le même compte ([`apps/server/README.md`](../server/README.md#accès-depuis-le-téléphone-avec-tailscale)), utiliser l'adresse `http://<adresse Tailscale>:3000` donnée par `tailscale ip -4`. Elle marche aussi hors de chez soi, et la liaison est chiffrée : c'est l'adresse à préférer, car sur le Wi-Fi sans Tailscale le code d'accès circule en clair.

**À vérifier à la main sur le téléphone** (Jest ne mesure ni le clavier ni le défilement) : le clavier ne cache pas la barre de saisie, et ne laisse pas non plus d'espace vide entre elle et lui (la marge de la barre de gestes est retirée tant que le clavier est ouvert) ; la liste reste en bas pendant une réponse, sauf si l'on est remonté ; l'écran ne s'éteint pas pendant une longue réponse ; un lien s'ouvre dans le navigateur ; l'appui long copie et affiche « Copié » ; serveur coupé, le bandeau « Murphy fait dodo » s'affiche sous la barre d'état, et ni l'en-tête de la discussion ni celui des Réglages ne laissent une deuxième fois la hauteur de la barre d'état sous lui (sous Android, l'en-tête natif des Réglages la prend aux marges de la fenêtre : `disableTopInsetApplication` la lui retire tant que le bandeau est là) ; TalkBack et VoiceOver annoncent le bandeau une seule fois ; le menu de côté s'ouvre avec ☰ et en glissant depuis le bord gauche, y compris avec la navigation par gestes d'Android (dont le geste retour part du même bord : la bande de départ du menu est élargie à 64 px, `swipeEdgeWidth`), se ferme en touchant à côté, et le bouton retour d'Android le ferme d'abord.

## Discussion

L'écran de discussion (`src/app/(drawer)/c/[id].tsx`) a un en-tête avec ☰, qui ouvre le menu de côté, et le titre de la conversation. Au lancement, l'appli s'ouvre sur l'écran « Nouvelle discussion » (`src/app/(drawer)/index.tsx`), qui ouvre la conversation la plus récente s'il y en a une, dès que la liste a été lue une première fois : au lancement, après le premier enregistrement des Réglages, après la correction d'un code refusé, ou après le « Réessayer » du bandeau. Cette règle ne vaut que tant qu'aucune conversation n'a été affichée et que l'utilisateur n'a rien écrit : atteint plus tard (menu, conversation supprimée, lien vers une conversation), l'écran reste affiché.

- **État.** Les messages de la conversation ouverte sont dans un store zustand unique, `src/state/messages.ts`. La liste ne s'abonne qu'à la suite des clés des messages, et chaque cellule à son propre message : un morceau de réponse ne fait rendre que la cellule qui le reçoit. Les morceaux (`delta`) sont regroupés et appliqués toutes les 50 ms au plus, toutes les 250 ms une fois que la réponse a des sources (le texte est alors renuméroté en entier à chaque fois).
- **Conversations.** La liste est dans un second store, `src/state/conversations.ts`, triée comme le serveur (dernière modification, puis création, puis identifiant). La création, le renommage et la suppression attendent la réponse du serveur avant de changer la liste. Un titre reçu renomme la conversation sans relire la liste ; sans titre, elle s'appelle « Nouvelle discussion ». La liste est lue dès que les réglages sont connus et après chaque enregistrement ; une demande faite pendant une lecture, sans changement entre-temps, partage cette lecture. Au retour de l'arrière-plan (pas pour le centre de contrôle ni Face ID sur iOS), la liste et la conversation ouverte sont relues (`src/state/refresh.ts`), sauf sans réglages ; la conversation ne l'est pas pendant une réponse. Le store retient aussi si le serveur répond (`connectivity`), d'après tous les appels de l'appli, pour le bandeau « Murphy fait dodo ».
- **Liste.** `FlashList` 2, le plus récent en bas (`maintainVisibleContentPosition`, `startRenderingFromBottom`). Les messages de l'utilisateur sont des bulles à droite ; ceux de Murphy n'ont pas de bulle, portent le nom « Murphy » et un emplacement neutre pour la mascotte (tâche 7).
- **Markdown.** Les réponses sont rendues par le hook `useMarkdown` de `react-native-marked`, avec les jetons du thème (police à chasse fixe du système pour le code). Une réponse vient d'un modèle : seuls les liens `http://`, `https://` et `mailto:` s'ouvrent, dans le navigateur ; les autres (`javascript:`, `intent:`, `file:`…) restent du texte. Une adresse web qui n'est pas publique (le téléphone, le réseau local) ne s'ouvre qu'après la confirmation « Adresse locale » (`src/format/links.ts`). Les images ne sont jamais téléchargées : leur texte alternatif s'affiche à la place.
- **Sources** (maquette C de l'étape 3, `src/components/CitedSources.tsx`). Une réponse qui cite des pages web montre, à la place de chaque `[n]`, un numéro violet touchable, et sous le texte une pastille « N sources » avec les initiales des 3 premiers sites. Seules les sources citées y figurent, renumérotées 1, 2, 3… dans leur ordre d'apparition par `renumberCitations` (`@murphy/shared`), pendant la réponse comme à la relecture. La pastille déplie la liste (numéro, site, titre) ; toucher un numéro la déplie et met sa source en évidence 1,6 s ; toucher une source l'ouvre dans le navigateur, avec les règles des liens ci-dessus. Un lien du texte qui ressemble à un numéro (`[1](…)`) reste du texte : seul un numéro de source mène à une source. Les lecteurs d'écran ont une action « Afficher la source n » par source. Le nom de site arrive déjà du serveur, en punycode s'il pourrait imiter un site connu.
- **Discussions citées** (option B de la maquette de l'étape 4, [`docs/superpowers/specs/maquettes/2026-12-03-etape4-memoire.html`](../../docs/superpowers/specs/maquettes/2026-12-03-etape4-memoire.html) ; `src/components/CitedSources.tsx`, `src/state/citedConversations.ts`). Un message d'une ancienne discussion retrouvé par Murphy est une source comme une page web, dans la même série de numéros : une bulle à la place de l'initiale, « Tes discussions · 12 nov. » (l'année en plus si ce n'est pas celle en cours) et le titre (« Discussion sans titre » sans titre). Rôle lien, lu « Source 1 : tes discussions, 12 novembre, Recette du far breton », indice « Ouvre la discussion ». Tant qu'une réponse arrive, la ligne reste visible mais désactivée (ouvrir une autre discussion couperait la réponse) ; elle redevient touchable à la fin. La toucher vérifie d'abord que la discussion existe : si le serveur répond 404, la ligne devient grise, « Discussion supprimée », n'est plus touchable (jusqu'à la fermeture de l'appli), et l'appli reste où elle est ; un code refusé ouvre les Réglages ; tout autre échec ouvre quand même la discussion, dont l'écran dit l'erreur. Sinon, l'écran de discussion s'ouvre avec les paramètres `message` (le message cité) et `from` (la discussion de départ) : une fois les messages lus, la liste défile jusqu'au message cité, centré, et le met en évidence 1,6 s, en fondu de 0,6 s (immédiat, défilement compris, avec « réduire les animations ») ; si le message n'y est plus, la discussion s'ouvre simplement. L'en-tête montre alors « ← » (« Retour à la discussion ») à la place de ☰, et le retour d'Android, tant que l'écran est affiché, ramène aussi à la discussion de départ (un menu ouvert se ferme d'abord). Un seul niveau de retour : une discussion citée ouverte depuis une discussion citée ramène à cette dernière.
- **Étapes de Murphy** (option B de la maquette des bulles d'outils, [`docs/superpowers/specs/maquettes/2026-12-03-bulles-outils.html`](../../docs/superpowers/specs/maquettes/2026-12-03-bulles-outils.html) ; `src/components/ToolSteps.tsx`, `src/format/activity.ts`). Le store suit les événements `tool-start` et `tool-result` du flux, par appel d'outil, avec le nom de l'outil et l'issue du résultat (`failed` quand le service de l'outil a lâché ; absente, réussite) ; à la fin du flux (`done`, erreur, coupure, arrêt), une étape sans résultat est marquée « (interrompu) ». Une reprise marque de même une ancienne étape restée en cours, et si elle s'arrête avant tout texte, les anciennes étapes reviennent avec l'ancien texte. Au-delà de 50 étapes (`MAX_ACTIVITY_STEPS`), les suivantes sont ignorées. À la relecture, les étapes viennent de la colonne `activity` du serveur, lue plus souplement que le schéma partagé (`src/api/client.ts`) : un état inconnu (serveur plus récent que l'appli) est lu comme terminé, un nom d'outil illisible est ignoré, et des étapes illisibles, ou plus de 50, sont ignorées sans rendre la conversation illisible. Une reprise garde les anciennes étapes jusqu'à son premier outil ou son premier texte visible, comme le texte. Pendant un outil, l'en-tête dit « Murphy » suivi du libellé du serveur tel quel et de « … » (« · étape n » à partir du 2ᵉ outil ; de deux outils en cours, le plus ancien), la cellule s'annonce par ce libellé tant qu'aucun texte n'est écrit (après du texte, elle lit l'en-tête, outil compris, puis le texte), et une annonce polie part au début de chaque outil et à chaque échec, une seule fois : une étape est reconnue par son appel d'outil (ou, relue du serveur, par sa place et son libellé), et ce qu'une cellule montre à son montage, à son recyclage pour un autre message ou à une relecture n'est pas annoncé. La date et l'heure n'apparaissent pas dans cette ligne (trop rapides) mais comptent dans les étapes : l'appli les reconnaît au nom de l'outil (`isQuietStep`) ; la mascotte, elle, travaille aussi pour elles. Une fois le texte arrivé et plus aucun outil en cours, un bouton « N étapes ⌄ » (« · 1 échec » s'il y en a, lu « 3 étapes de Murphy, dont 1 en échec ») se pose à côté de la pastille des sources (seul sur sa ligne, sans s'étirer, quand il n'y a pas de source), avec le même chevron qu'elle (`Chevron.tsx`), et déplie « Ce que Murphy a fait » : les libellés avec une majuscule, une icône par état, « (interrompu) » pour une étape coupée, l'échec en rouge. Repliée par défaut, la liste le redevient quand la cellule est recyclée pour un autre message (`useRecyclingState`).
- **Ligne « Murphy a retenu »** (option A de la maquette de l'étape 4, la ligne discrète ; `src/components/MemoryLines.tsx`, `MemoryLinePanel.tsx`, `src/format/memoryLine.ts`, `src/state/memoryLine.ts`). Ce que Murphy fait à la fiche mémoire pendant une réponse s'affiche en dernier sous elle, après la pastille des sources et « N étapes » : « Murphy a retenu : … › », « Murphy a mis à jour : … (avant : …) », « Murphy a oublié : … » avec le fait barré (« (pour faire de la place) » quand la fiche était pleine ; un remplacement montre l'oubli puis l'ajout). Les lignes arrivent en direct par l'événement `memory` du flux et sont relues avec les messages (`memory` de `GET /messages`) : elles restent après un rechargement, et une reprise garde celles de la réponse. Une ligne par fait jusqu'à deux ; au-delà, une ligne groupée (« Murphy a retenu 3 choses », « Murphy a changé 3 choses dans sa mémoire » pour un mélange) ouvre la liste. Chaque ligne est un bouton de 44 px hors de la cellule du message, avec une étiquette complète (le barré n'est pas lu : le verbe porte le sens) ; une annonce polie la dit une fois la réponse finie, jamais pendant le flux, ni à une relecture, ni dans une cellule recyclée, et après une reprise elle ne compte que les nouvelles lignes.
  - **Panneau.** Modal, fermé par le retour d'Android ou le geste d'échappement des lecteurs d'écran. Il relit la fiche (`GET /memory`) et montre le fait tel qu'il est maintenant, avec son origine et sa date. Il propose de **corriger** le fait (120 caractères, compteur), de le **supprimer** (avec confirmation), et d'**annuler** ce que Murphy a fait (`POST /memory/events/:id/undo`) : revenir à l'ancienne valeur, se souvenir de nouveau, ou ne plus retenir, un remplacement s'annulant comme un échange. Corriger et supprimer n'apparaissent que si le fait est encore sur la fiche. Si Murphy change le fait pendant une correction, le panneau le relit et bloque l'enregistrement avec « Murphy vient de changer ce fait… » jusqu'à ce qu'on reprenne sa version ; le fait est aussi relu juste avant l'envoi. Un refus du serveur, un 409 compris (« Ce fait a changé depuis : l'annulation n'est plus possible. »), s'affiche dans le panneau, qui reste ouvert. « Voir toute la mémoire › » ferme le panneau et ouvre l'écran Mémoire (`openMemory`).
  - **Traces.** Après une action, la ligne garde la trace jusqu'à la prochaine relecture des messages : « Tu as supprimé : … » sur toutes les lignes du fait (celle d'un oubli fait pour lui disparaît, comme sur le serveur), le texte corrigé et son origine sur toutes les lignes du fait, qui ne proposent plus d'annuler, « Mise à jour annulée : … », « Remis en mémoire : … », « Tu as annulé : … ». À la relecture, la ligne montre l'événement tel que Murphy l'a fait, marqué s'il a été annulé.
- **Mascotte** (`src/components/Murphy.tsx`). Dans une réponse, Murphy « réfléchit » jusqu'au premier texte et entre deux outils, « travaille » pendant un outil (la date et l'heure comprises, que la ligne d'état tait), est « content » ensuite, et « a eu un souci » si la réponse échoue. Au travail, il tient un accessoire qui dépend de l'outil et varie, tiré au hasard une fois par message par la cellule de la liste (`useRecyclingState`, tiré de nouveau quand elle est recyclée), puis décalé d'une étape du même genre à l'autre (`pickAccessory`), si bien que deux recherches d'une réponse n'ont pas le même, même séparées par un autre outil : loupe ou jumelles pour la recherche, livre, journal ou lunettes pour une page, parapluie, nuage ou lunettes de soleil pour la météo (seulement pour les réponses enregistrées avant le retrait de l'outil météo ; gardés pour l'étape 6), montre ou sablier pour l'heure, clé ou engrenage pour un outil inconnu. Une étape enregistrée avant que le serveur garde le nom de l'outil compte comme un outil inconnu. Il se balance doucement, sauf avec « mouvement réduit ».
- **Saisie.** « Écris à Murphy… », sur plusieurs lignes. L'envoi est désactivé si le texte est vide ou dépasse 20 000 caractères une fois les espaces retirés (règle partagée avec le serveur). Pendant une réponse, le bouton d'envoi devient stop (passer par les Réglages et revenir ne l'interrompt pas) ; on peut déjà écrire le message suivant, et l'envoi revient dès `done`, sans attendre le titre. L'écran reste allumé pendant la réponse (`expo-keep-awake`).
- **Copie.** Un appui long sur un message copie son texte et affiche « Copié ».
- **Erreurs.** Elles s'affichent sur une ligne, avec le message reçu du serveur. Un code d'accès refusé, quel que soit l'appel, ouvre les Réglages avec « Code d'accès incorrect. » (un seul écran Réglages, et pas s'ils sont déjà ouverts). Une conversation supprimée ailleurs fait relire la liste ; si c'est celle à l'écran, l'appli revient à l'écran « Nouvelle discussion » (en quittant les Réglages s'ils étaient ouverts par-dessus).

## Nouvelle discussion

La mascotte en grand, « Salut, moi c'est Murphy. », « De quoi veux-tu parler ? » et la barre de saisie. Ouvrir l'écran n'appelle pas le serveur (seule la lecture de la liste, faite par le layout racine au lancement). Le premier envoi crée la conversation, puis envoie le message par le store des messages (`sendFirst`, qui ouvre la conversation sans relire ses messages, puisqu'elle est vide), puis ouvre la discussion : le flux démarre avant que l'écran de la discussion soit affiché, et aucun événement n'est perdu. Si la création échoue, le message reste sur l'écran avec « Non envoyé · Réessayer », qui recrée la conversation puis envoie ; un code refusé ouvre les Réglages, comme partout. Si l'utilisateur quitte l'écran pendant la création, il n'y est pas ramené et rien n'est envoyé (une réponse en cours ailleurs n'est pas coupée) : le message attend « Non envoyé · Réessayer », qui l'envoie dans la conversation déjà créée. Tant qu'un message n'est pas envoyé, un nouveau texte reste dans la barre de saisie : seul « Réessayer » relance ; de même pendant la création. Le menu garde l'écran monté : un brouillon y reste d'une visite à l'autre, et il est effacé par un premier envoi réussi ; un message non envoyé y reste aussi, avec « Réessayer », mais son erreur disparaît quand on quitte l'écran.

## Menu de côté

Les écrans de l'accueil et des conversations sont rangés dans le groupe `src/app/(drawer)/` : les adresses ne changent pas (`/`, `/c/<id>`). Son layout utilise le menu d'Expo Router (`expo-router/drawer`) et déclare chaque écran. Le bouton retour d'Android ferme d'abord le menu ouvert. Ensuite, il revient à l'écran visité avant (`backBehavior="history"`), mais il n'y a qu'un écran de discussion (`c/[id]`) : changer de conversation change ses paramètres, pas l'écran. Passer de A à B par le menu puis appuyer sur retour ne revient donc pas à A ; sur une conversation ouverte au lancement, retour quitte l'appli. Le voile posé à côté du menu ouvert le ferme au toucher et s'annonce « Fermer le menu ». Les Réglages restent dans la pile du layout racine, qui garde aussi la redirection vers les Réglages quand ils manquent.

- **Contenu** (`src/components/DrawerContent.tsx`). En-tête « Murphy » avec la mascotte, « Nouvelle discussion », les conversations groupées en « Aujourd'hui », « Hier » et « Plus ancien » (`src/format/groupByDate.ts` : jours du calendrier en heure locale, donc dans le fuseau du téléphone, comptés sans les heures, donc justes aux changements d'heure ; les tests donnent d'autres fuseaux par une fonction, car Jest ne change pas celui du processus), la conversation ouverte mise en évidence, et « Réglages » en bas. Le composant prend ses couleurs dans `src/theme.ts` : le panneau a la couleur des surfaces (`drawerStyle`), car le thème de navigation peint ses cartes en noir.
- **Ouverture.** Chaque ouverture recompte aussitôt les groupes à partir de ce moment, relit la liste et la conversation ouverte (`src/state/refresh.ts`), puis recompte une fois la liste lue.
- **Nouvelle discussion.** Le bouton ouvre l'écran « Nouvelle discussion » (`router.navigate('/')`), sans appel au serveur : la conversation n'est créée qu'au premier envoi.
- **Tests.** Sous Jest, le panneau animé de `react-native-drawer-layout` ne se rend pas (Reanimated 4 sous pnpm : `useSharedValue is not a function`). `test/drawerLayoutStandIn.tsx`, chargé par `jest.config.js`, remplace ce seul panneau par une vue simple : le reste est le vrai menu d'Expo Router, si bien que `renderRouter` teste le layout, le bouton ☰, la navigation et le bouton retour. `DrawerContent` est aussi testé seul, avec des props. Les gestes et les animations se vérifient sur le téléphone.

## Thème

L'appli est toujours sombre. Les couleurs (spec §3.2), les rayons, l'échelle d'espacement de 4 en 4, les polices et la taille tactile minimale (`MIN_TOUCH`, 44 px) sont des jetons figés de `src/theme.ts`. Le même fichier donne le thème de React Navigation (`navigationTheme`) et les options d'en-tête communes aux navigateurs (`headerScreenOptions`). Aucun autre fichier n'écrit de couleur en dur : un test parcourt tout `src/` sauf `src/theme.ts` et échoue sur toute chaîne de couleur (`'#…'`, `'white'`, `'black'`, `'transparent'`, `'rgb(…)'`…). Un autre vérifie le contraste (au moins 4.5:1 pour le texte, 3:1 pour l'accent).

La police Plus Jakarta Sans (graisses 400 à 800, `src/fonts.ts`) est chargée par le layout racine, qui garde l'écran de démarrage tant qu'elle n'est pas prête. Chaque graisse a son propre nom de police (`fontFamily.bold`…) : ne pas ajouter de `fontWeight`, qu'Android appliquerait en plus. La barre de navigation d'Android n'est pas colorée : le SDK 58 affiche l'appli bord à bord.

## Réglages

L'écran Réglages (`src/app/settings.tsx`) demande l'adresse du serveur et le code d'accès. Au premier lancement, ou si les réglages enregistrés sont incomplets, le layout racine mène aux Réglages quelle que soit la route demandée (accueil ou lien profond) ; après un enregistrement réussi, l'appli revient à l'écran d'où les Réglages ont été ouverts (une conversation, « Nouvelle discussion »), ou, au premier lancement, à l'accueil.

- **Stockage.** Les deux valeurs sont gardées dans le stockage chiffré du téléphone (`expo-secure-store`), sous les clés `murphy.serverUrl` et `murphy.accessToken` (`src/settings/storage.ts`). `src/settings/store.ts` les garde en mémoire pour les écrans. Les deux écritures ne sont pas atomiques : si le code ne peut pas être écrit, l'ancienne adresse est remise (ou retirée s'il n'y en avait pas).
- **Le code ne quitte pas l'appareil.** Sur Android, le greffon `expo-secure-store` exclut le stockage chiffré des sauvegardes (Auto Backup et transfert d'appareil). Sur iOS, les valeurs sont rangées dans le trousseau avec `WHEN_UNLOCKED_THIS_DEVICE_ONLY` : lisibles une fois le téléphone déverrouillé, jamais synchronisées par le trousseau iCloud ni restaurées sur un autre appareil. Le greffon est déclaré avec `faceIDPermission: false`, qui retire de l'Info.plist le texte de demande d'accès à Face ID : l'appli n'utilise pas la biométrie.
- **Réseau.** Les appels passent par `src/api/fetch.ts`, qui importe explicitement `fetch` de `expo/fetch` : celui de React Native ignore `redirect: 'error'`, et l'installation globale d'`expo/fetch` peut être coupée par `EXPO_PUBLIC_USE_RN_FETCH`.
- **Adresse.** Une URL `http` ou `https`, sans identifiants ni paramètres (`?`, `#`) ; les `/` finaux sont retirés. Exemple : `http://192.168.1.10:3000`.
- **Adresse proposée.** Pour ne pas taper l'adresse au premier lancement : copier `apps/mobile/.env.example` en `apps/mobile/.env` (ignoré par Git : l'adresse n'apparaît pas dans le dépôt), y décommenter `EXPO_PUBLIC_DEFAULT_SERVER_URL` et mettre l'adresse du serveur, avant de compiler.
  - Tant que les réglages ne sont pas complets (premier lancement, ou adresse et code pas tous deux valides), le champ la propose. Elle reste modifiable et n'est enregistrée qu'avec « Enregistrer ». Des réglages complets ne sont jamais remplacés.
  - Une adresse que le champ refuserait n'est pas proposée (`src/settings/defaultServerUrl.ts`), mais elle est quand même écrite dans l'APK : Expo y écrit la valeur telle quelle à la compilation, et n'importe qui peut l'y lire. Jamais de code d'accès, d'identifiant ni de secret dans ce fichier.
  - Après l'avoir changée, recompiler l'APK avec la commande donnée plus bas : `createBundleReleaseJsAndAssets --rerun` force la mise en paquet du code, car Gradle ne surveille pas `.env` et garderait sinon l'ancienne adresse. Pour la version de développement, Metro relit le fichier : recharger l'appli suffit. Une variable du même nom exportée dans le shell l'emporte sur le fichier.
- **Code d'accès.** Les règles sont celles du serveur, partagées par `@murphy/shared` (`accessTokenProblem`) : au moins 6 caractères ASCII imprimables, sans espace, ne commençant pas par `remplace-moi`. Une fois enregistré, le code n'est plus jamais affiché : l'écran montre « •••• enregistré » et un bouton « Modifier » qui ouvre un champ vide.
- **Tester la connexion.** Appelle `/health` avec les valeurs saisies, sans les enregistrer, et affiche « Murphy est en ligne · modèle … », « Code d'accès incorrect. », « Murphy fait dodo : impossible de joindre le serveur. » ou le message de validation. Le bouton affiche « Test en cours… » et reste désactivé pendant l'appel ; « Enregistrer » aussi pendant l'enregistrement.
- **Modifier le code.** « Modifier » ouvre un champ vide ; « Annuler » revient au code enregistré, pour ne changer que l'adresse.

### Mémoire

L'écran Mémoire (`src/app/memory.tsx`) s'ouvre depuis les Réglages, sous « Personnalité » (« Mémoire N / 100 »), et depuis le lien « Voir toute la mémoire » du panneau d'une ligne « Murphy a retenu » (`src/navigation/openMemory.ts`). Il lit la fiche une fois à l'ouverture (`memoryApi`, `src/api/memory.ts`) et montre une jauge (« 23 faits sur 100 » pour les lecteurs d'écran), violette, jaune à partir de 90 faits (« Plus que N places… ») et rouge à 100 (« Ta fiche est pleine… »), puis les faits du plus récemment appris au plus ancien, avec leur origine en toutes lettres (« Dit par toi », « Déduit par Murphy », « Ajouté par toi ») et leur date. Le panneau d'un fait (`src/components/MemoryPanel.tsx`) donne la discussion d'origine, touchable (ou « Appris dans une discussion supprimée », « Ajouté à la main »), et propose de corriger ou de supprimer ; « Ajouter un fait » (désactivé, avec son explication, quand la fiche est pleine) et « Tout effacer » (avec confirmation : les discussions ne sont pas touchées) complètent l'écran. Chaque changement attend la réponse du serveur ; le panneau reste ouvert et montre l'échec, s'il y en a un.

## Versions des dépendances

Les dépendances Expo et React Native s'installent avec `npx expo install <paquet>`, qui choisit la version attendue par le SDK. Elles ne changent qu'au passage à un nouveau SDK, avec `npx expo install --fix` ; Dependabot les ignore. `npx expo install --check` vérifie qu'elles sont à jour.

`npx expo install --check` ne regarde que les dépendances directes. Les dépendances indirectes natives (par exemple celles du menu de côté d'Expo Router : `react-native-reanimated`, `react-native-gesture-handler`, `react-native-worklets`) sont donc fixées en dépendances directes, comme `react-dom`, même si rien ne les importe encore : sans cela, pnpm prendrait des versions que le SDK n'attend pas, et Worklets plante au lancement de l'appli dès qu'un écart de version existe. `pnpm peers check`, lancé par `pnpm check` et par le CI, détecte ce genre d'écart.

## HTTP en clair : décision

Le serveur Murphy répond en HTTP, pas en HTTPS. Android refuse le HTTP en clair dans les APK de production (la version de développement l'autorise déjà). L'appli l'autorise donc avec le greffon `expo-build-properties` (`android.usesCleartextTraffic: true` dans `app.json`). Un test vérifie que ce réglage est présent.

Le serveur est joint de préférence par [Tailscale](https://tailscale.com), y compris à la maison : la liaison est alors chiffrée par WireGuard. Sur le Wi-Fi local sans Tailscale, le code d'accès circule en clair sur le réseau.

## Installer l'APK sur le téléphone, compilé sur le PC

Pour installer Murphy : compiler l'APK sur le PC, le copier sur le téléphone par câble USB et l'installer à la main. C'est le chemin suivi pour l'appli de tous les jours.

Il faut le SDK Android (`ANDROID_HOME`) et un JDK complet, avec `javac`. Celui fourni avec Android Studio (le dossier `jbr` de son installation) convient ; le Java du système peut n'être qu'un JRE, sans compilateur, et Gradle le refuse alors.

```sh
pnpm install    # à la racine du dépôt, si ce n'est déjà fait
cd apps/mobile
pnpm exec expo prebuild --platform android --no-install
cd android
JAVA_HOME=<dossier d'Android Studio>/jbr ./gradlew createBundleReleaseJsAndAssets --rerun assembleRelease -PreactNativeArchitectures=arm64-v8a
```

Le dossier `android/` est généré par `prebuild` et ignoré par Git. Si `apps/mobile/.env` existe, l'APK propose l'adresse qu'il contient au premier lancement (voir [« Adresse proposée »](#réglages)).

L'APK se trouve dans `android/app/build/outputs/apk/release/app-release.apk`. L'option `-PreactNativeArchitectures=arm64-v8a` limite la compilation aux processeurs réels des téléphones : avec `x86_64`, l'architecture des émulateurs, Android refuse l'installation (« application incompatible »). Sans cette option, l'APK emporte les quatre architectures et pèse plus lourd.

**Copier par câble.** Sur le téléphone, choisir le mode USB « Transfert de fichiers » : le téléphone apparaît alors comme un stockage dans le gestionnaire de fichiers du PC. Copier l'APK dans son dossier `Download`, puis, sur le téléphone, l'ouvrir depuis « Mes fichiers » : Android demande une fois d'autoriser l'installation depuis cette appli, puis installe.

**Signature.** Le build est signé avec la clé de debug du modèle d'Expo, comme le build des tests plus bas : elle ne permet pas de distribuer l'appli, mais suffit pour l'installer sur son propre téléphone. Un APK signé avec une autre clé ne se met pas à jour par-dessus : désinstaller puis réinstaller.

## Tests de bout en bout (Maestro)

Les parcours de `e2e/` pilotent l'appli construite sur un émulateur Android, avec [Maestro](https://maestro.dev), contre le vrai serveur branché sur un faux modèle : le vrai modèle n'est jamais appelé.

| Parcours                     | Ce qu'il vérifie                                                                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reglages.yaml`              | Premier lancement : Réglages, « Tester la connexion » (« Murphy est en ligne »), puis « Enregistrer ».                                           |
| `message.yaml`               | Un message envoyé depuis « Nouvelle discussion », la réponse du faux modèle et le titre automatique.                                             |
| `conversation.yaml`          | Création d'une conversation, puis renommage et suppression par l'appui long dans le menu de côté.                                                |
| `hors-ligne.yaml`            | Adresse vers un port où rien n'écoute : le bandeau « Murphy fait dodo » s'affiche.                                                               |
| `sources.yaml`               | Réponse qui cite une source : le numéro et la pastille « 1 source » s'affichent et déplient la liste.                                            |
| `memoire-fait-retenu.yaml`   | Ligne « Murphy a retenu » sous la réponse : un fait corrigé depuis son panneau, un autre annulé.                                                 |
| `memoire-ecran.yaml`         | Écran Mémoire, depuis les Réglages : ajout à la main, suppression, « Tout effacer » et état vide.                                                |
| `recherche-discussions.yaml` | Recherche dans les anciennes discussions : la source « Tes discussions » s'ouvre au message cité, et le retour ramène à la discussion de départ. |

Chaque parcours part d'une appli vide (`clearState`, dans `e2e/common/reglages.yaml`, qui porte aussi le code d'accès de test) : ils sont indépendants. Le serveur, lui, garde les conversations des parcours précédents tant qu'il tourne, et la fiche mémoire : `memoire-ecran.yaml` la vide d'abord s'il y trouve des faits.

**Le serveur de test.** `pnpm --filter @murphy/server e2e:serve` lance le serveur sur le port 3000 de `127.0.0.1`, avec une base SQLite temporaire (effacée à l'arrêt), le code d'accès de test `code-de-test-bout-en-bout` et un faux modèle qui répond « Bonjour, ici Murphy. Ceci est une réponse de test. » et titre chaque conversation « Sujet : » suivi des trois premiers mots du message. Un message qui contient « cherche sur internet » le fait d'abord chercher sur un faux SearXNG (deux résultats fictifs, lus par un faux lecteur de pages), puis répondre « Selon une recette fictive, la pâte repose une heure [1]. » : la recherche et les pages viennent de faux services, jamais d'Internet. Un message qui contient « cherche dans nos discussions » le fait chercher « crêpes » dans les anciennes discussions de la base temporaire, puis répondre « On en avait parlé : une recette de crêpes [1]. » s'il en trouve une, « Je ne retrouve pas cette discussion. » sinon. Un message qui contient « retiens que », « mets a jour », « oublie ca » ou « retiens mon code » lui fait retenir, mettre à jour, oublier un fait de la fiche mémoire, ou tenter de retenir un code refusé (voir la section Mémoire du README du serveur). Il ne lit aucun `.env` : seuls `PORT` et `HOST` viennent de l'environnement, jamais les réglages du modèle. Depuis l'émulateur, la boucle locale du PC est jointe à l'adresse `http://10.0.2.2:3000`. Pour un téléphone sur le réseau local, `HOST=0.0.0.0` ouvre le serveur à toutes les interfaces.

**En local**, avec un émulateur démarré, le SDK Android (`ANDROID_HOME`), un JDK et la CLI Maestro installés :

```sh
pnpm --filter @murphy/server e2e:serve   # dans un premier terminal
cd apps/mobile
pnpm exec expo prebuild --platform android --no-install
(cd android && EXPO_PUBLIC_DEFAULT_SERVER_URL= ./gradlew createBundleReleaseJsAndAssets --rerun assembleRelease -PreactNativeArchitectures=x86_64)
adb install -r android/app/build/outputs/apk/release/app-release.apk
maestro test e2e
```

Le build release est signé avec la clé de debug du modèle d'Expo : il ne sert qu'aux tests. `EXPO_PUBLIC_DEFAULT_SERVER_URL=` vide, dans le shell, l'emporte sur `apps/mobile/.env`, et `--rerun` refait la mise en paquet du code : l'APK de test ne propose aucune adresse. Le parcours des Réglages efface aussi le champ avant de la saisir.

**Dans le CI**, le workflow `.github/workflows/mobile-e2e.yml` fait la même chose sur un émulateur API 35 (`google_apis`, x86_64), pour les changements qui touchent `apps/mobile`, `apps/server` ou `packages/shared`. Il n'est pas obligatoire pour fusionner. Sur une PR, il ne tourne que si elle porte l'étiquette `e2e`, à poser quand la PR est prête : la pose lance les parcours, puis chaque envoi sur la PR les relance. Sans l'étiquette, le job est ignoré, sans échec. Il tourne aussi sur `dev` après chaque fusion, et à la main (« Run workflow »).

Pour aller plus vite, il garde trois caches : celui de Gradle, avec son cache de build (`--build-cache`) ; celui de ccache, pour le C++ des modules natifs (ses statistiques sont dans le résumé du job) ; et un instantané de l'émulateur, repris au lieu d'un démarrage à froid. Leur clé suit `pnpm-lock.yaml` et `app.json` (et, pour l'émulateur, ses réglages) ; un cache enregistré sur `dev` sert à toutes les PR, un cache enregistré sur une PR ne sert qu'à elle. Il mesure aussi le démarrage à froid (`adb shell am start -W`, trois essais après un arrêt forcé), à titre d'information, dans le résumé du job. En cas d'échec, les captures et les journaux de Maestro, et le journal du serveur, sont joints au job (artefact `maestro`).
