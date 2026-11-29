# Appli Murphy

L'appli mobile (Android, puis iOS) pour discuter avec Murphy. C'est une appli [Expo](https://expo.dev) (SDK 58), organisée avec Expo Router : les écrans sont dans `src/app/`. Elle ne parle qu'au serveur Murphy (voir [`apps/server/README.md`](../server/README.md)), jamais au modèle.

## Commandes

À lancer depuis `apps/mobile`, ou depuis la racine avec `pnpm --filter @murphy/mobile <commande>` :

| Commande             | Rôle                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `pnpm start`         | Lance Metro et affiche le QR code à scanner avec Expo Go.                                           |
| `pnpm android`       | Lance Metro et ouvre l'appli sur un émulateur ou un téléphone Android branché.                      |
| `pnpm typecheck`     | Génère les types des routes (`.expo/types/router.d.ts`), puis vérifie les types.                    |
| `pnpm test`          | Lance les tests Jest.                                                                               |
| `pnpm test:coverage` | Lance les tests avec la couverture (seuils : 90 % lignes, fonctions, instructions ; 85 % branches). |

## Thème

L'appli est toujours sombre. Les couleurs (spec §3.2), les rayons, l'échelle d'espacement de 4 en 4, les polices et la taille tactile minimale (`MIN_TOUCH`, 44 px) sont des jetons figés de `src/theme.ts`. Le même fichier donne le thème de React Navigation (`navigationTheme`) et les options d'en-tête communes aux navigateurs (`headerScreenOptions`). Aucun autre fichier n'écrit de couleur en dur : un test parcourt tout `src/` sauf `src/theme.ts` et échoue sur toute chaîne de couleur (`'#…'`, `'white'`, `'black'`, `'transparent'`, `'rgb(…)'`…). Un autre vérifie le contraste (au moins 4.5:1 pour le texte, 3:1 pour l'accent).

La police Plus Jakarta Sans (graisses 400 à 800, `src/fonts.ts`) est chargée par le layout racine, qui garde l'écran de démarrage tant qu'elle n'est pas prête. Chaque graisse a son propre nom de police (`fontFamily.bold`…) : ne pas ajouter de `fontWeight`, qu'Android appliquerait en plus. La barre de navigation d'Android n'est pas colorée : le SDK 58 affiche l'appli bord à bord.

## Réglages

L'écran Réglages (`src/app/settings.tsx`) demande l'adresse du serveur et le code d'accès. Au premier lancement, ou si les réglages enregistrés sont incomplets, le layout racine mène aux Réglages quelle que soit la route demandée (accueil ou lien profond) ; après un enregistrement réussi, l'appli revient à l'accueil.

- **Stockage.** Les deux valeurs sont gardées dans le stockage chiffré du téléphone (`expo-secure-store`), sous les clés `murphy.serverUrl` et `murphy.accessToken` (`src/settings/storage.ts`). `src/settings/store.ts` les garde en mémoire pour les écrans. Les deux écritures ne sont pas atomiques : si le code ne peut pas être écrit, l'ancienne adresse est remise (ou retirée s'il n'y en avait pas).
- **Le code ne quitte pas l'appareil.** Sur Android, le greffon `expo-secure-store` exclut le stockage chiffré des sauvegardes (Auto Backup et transfert d'appareil). Sur iOS, les valeurs sont rangées dans le trousseau avec `WHEN_UNLOCKED_THIS_DEVICE_ONLY` : lisibles une fois le téléphone déverrouillé, jamais synchronisées par le trousseau iCloud ni restaurées sur un autre appareil. Le greffon est déclaré avec `faceIDPermission: false`, qui retire de l'Info.plist le texte de demande d'accès à Face ID : l'appli n'utilise pas la biométrie.
- **Réseau.** Les appels passent par `src/api/fetch.ts`, qui importe explicitement `fetch` de `expo/fetch` : celui de React Native ignore `redirect: 'error'`, et l'installation globale d'`expo/fetch` peut être coupée par `EXPO_PUBLIC_USE_RN_FETCH`.
- **Adresse.** Une URL `http` ou `https`, sans identifiants ni paramètres (`?`, `#`) ; les `/` finaux sont retirés. Exemple : `http://192.168.1.10:3000`.
- **Code d'accès.** Les règles sont celles du serveur, partagées par `@murphy/shared` (`accessTokenProblem`) : au moins 16 caractères ASCII imprimables, sans espace, ne commençant pas par `remplace-moi`. Une fois enregistré, le code n'est plus jamais affiché : l'écran montre « •••• enregistré » et un bouton « Modifier » qui ouvre un champ vide.
- **Tester la connexion.** Appelle `/health` avec les valeurs saisies, sans les enregistrer, et affiche « Murphy est en ligne · modèle … », « Code d'accès incorrect. », « Murphy fait dodo : impossible de joindre le serveur. » ou le message de validation. Le bouton affiche « Test en cours… » et reste désactivé pendant l'appel ; « Enregistrer » aussi pendant l'enregistrement.
- **Modifier le code.** « Modifier » ouvre un champ vide ; « Annuler » revient au code enregistré, pour ne changer que l'adresse.

## Versions des dépendances

Les dépendances Expo et React Native s'installent avec `npx expo install <paquet>`, qui choisit la version attendue par le SDK et par Expo Go. Elles ne changent qu'au passage à un nouveau SDK, avec `npx expo install --fix` ; Dependabot les ignore. `npx expo install --check` vérifie qu'elles sont à jour.

`npx expo install --check` ne regarde que les dépendances directes. Les dépendances indirectes natives (par exemple celles du menu de côté d'Expo Router : `react-native-reanimated`, `react-native-gesture-handler`, `react-native-worklets`) sont donc fixées en dépendances directes, comme `react-dom`, même si rien ne les importe encore : sans cela, pnpm prendrait des versions que le SDK n'attend pas, et Worklets plante dans Expo Go dès qu'un écart de version existe. `pnpm peers check`, lancé par `pnpm check` et par le CI, détecte ce genre d'écart.

## HTTP en clair : décision

Le serveur Murphy répond en HTTP, pas en HTTPS. Android refuse le HTTP en clair dans les APK de production (le mode débogage et Expo Go l'autorisent déjà). L'appli l'autorise donc avec le greffon `expo-build-properties` (`android.usesCleartextTraffic: true` dans `app.json`). Un test vérifie que ce réglage est présent.

Le serveur est joint de préférence par [Tailscale](https://tailscale.com), y compris à la maison : la liaison est alors chiffrée par WireGuard. Sur le Wi-Fi local sans Tailscale, le code d'accès circule en clair sur le réseau.
