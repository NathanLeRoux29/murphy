# Connecter Google depuis l’appli (#503) — design

Maquette validée par le propriétaire le 2026-12-26 : [`maquettes/2026-12-26-connexion-google.html`](maquettes/2026-12-26-connexion-google.html).

## Les choix du propriétaire

- Un bouton **« Connecter Google »** dans Réglages › Google. La page de consentement de Google s’ouvre dans le navigateur du téléphone, puis l’appli reprend la main toute seule.
- Le retour de Google passe par l’**adresse HTTPS de Tailscale** du serveur (`tailscale serve`), joignable seulement dans le réseau Tailscale. **Jamais Funnel.**
- **Changer de compte** et **se déconnecter** se font aussi dans l’appli, la déconnexion après une confirmation.
- Les commandes du PC (`google:connect`, `google:disconnect`) restent, en secours.

Propositions de la maquette, validées avec elle :

- **un seul client Google**, de type « Application Web », remplace le client « Application de bureau » ;
- l’**adresse du compte** s’affiche sur la ligne d’état ;
- une connexion **n’allume pas** les notifications des mails ;
- la déconnexion **efface la connexion du serveur même si Google ne répond pas**, et le dit ;
- le bouton n’apparaît **que si le serveur est préparé**.

Hors périmètre : plusieurs comptes Google (#504) et les services MCP.

## Ce qui existe

- `apps/server/src/google/connect.ts` : la commande `google:connect`. PKCE, `state`, écoute sur `127.0.0.1` avec un port pris au hasard, adresse de retour à coller dans le terminal, échange du code (`exchangeConsent`), enregistrement (`db.googleConnection.save`). `disconnectGoogle` : révocation puis effacement, même si Google ne répond pas (un 400 = accès déjà retiré).
- `google/oauth.ts` : `consentAddress` (droits agenda et `gmail.modify`, `access_type=offline`, `prompt=consent`), `createGoogleOAuth`, `revokeGoogleToken`.
- `db/googleConnection.ts` : une seule ligne (`refreshToken`, `scope`, `state`, `connectedAt`).
- `GET /google/status` : `disconnected` | `connected` (`gmail`, `connectedAt`, `mailAlerts`) | `expired`.
- `apps/mobile/src/app/google-settings.tsx` : l’écran, en lecture seule. Encadrés « depuis le PC ».
- L’appli a le schéma `murphy` (`app.json`). `expo-web-browser` n’est **pas** installé.

## Comment ça marche

```
Appli                         Serveur (http://100.x:3000)              Google
 │ POST /google/connect ─────▶ crée une tentative {id, state, verifier}
 │ ◀── { id, address }         (en mémoire, 10 min, usage unique)
 │ openAuthSessionAsync(address, "murphy://google")
 │ ── navigateur ──────────────────────────────────────────────────▶ consentement
 │                             GET https://<pc>.ts.net/google/callback?state&code ◀── redirection
 │                             échange le code, enregistre, note le résultat
 │ ◀── 302 murphy://google?attempt=<id>
 │ GET /google/connect/<id> ─▶ { outcome }
 │ affiche le résultat, relit /google/status
```

### Serveur

**Configuration.**
- Nouvelle variable facultative `GOOGLE_REDIRECT_URL`, par exemple `https://ton-pc.exemple.ts.net/google/callback`.
- Elle est validée comme les autres adresses : `https`, un nom d’hôte, sans identifiants ni paramètres, chemin exactement `/google/callback`.
- Elle n’est acceptée qu’avec `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` ; sinon le serveur refuse de démarrer et nomme la variable.
- Sans elle, la connexion depuis l’appli est indisponible (`appConnect: false`). Rien d’autre ne change.

**Droits demandés.** `consentAddress` ajoute `openid email` aux deux droits actuels.
- Google renvoie alors un `id_token` à l’échange. On n’en lit que la charge utile : il arrive directement de Google, en TLS, et sa signature n’est pas vérifiée.
- L’adresse est gardée seulement si `email_verified` est vrai. Sinon `email` vaut `null`, et la connexion marche quand même.
- `grantedRights` ne change pas : `openid`/`email` ne sont pas des droits de Murphy.

**Base.** Une migration ajoute à `google_connection` une colonne `email` (texte, nullable).
- `save({ refreshToken, scope, email })` l’écrit.
- Les connexions d’avant gardent `null`.

**Tentatives** (`google/appConnect.ts`, nouveau) : un registre en mémoire des tentatives de connexion.
- Chaque tentative a un `id` et un `state` tirés au hasard (32 octets, base64url), le `verifier` PKCE, son heure de création et son résultat.
- Elle vit 10 minutes et sert une seule fois. Au plus 5 tentatives vivent en même temps : la plus ancienne part.
- Le résultat (`outcome`) vaut :
  - `pending`, puis l’un de ceux-ci : `connected`, `connectedWithoutGmail`, `denied`, `noCalendarRight`, `noRefreshToken`, `codeRefused`, `refusedByGoogle`, `unavailable`, `notStored`, `expired` ;
  - ce sont les mêmes que ceux de la commande, à partager avec `exchangeConsent` : on extrait la logique d’échange, on ne la recopie pas.
- Une tentative est gardée 10 minutes après son résultat, pour que l’appli puisse le lire.
- Un redémarrage du serveur oublie les tentatives : l’appli dit alors « La page de Google a expiré : recommence ».

**Routes.**

| Route | Accès | Rôle |
| --- | --- | --- |
| `POST /google/connect` | code d’accès | Crée une tentative. Répond `200 { id, address }`. `409 not_configured` sans `GOOGLE_REDIRECT_URL` ni client. Limite : 10 par minute. |
| `GET /google/connect/:id` | code d’accès | `200 { outcome }`. Un id inconnu ou expiré donne `outcome: "expired"`, jamais 404. |
| `GET /google/callback` | **sans code d’accès** (c’est le navigateur) | Voir plus bas. Limite : 30 par minute et par adresse. |
| `DELETE /google/connection` | code d’accès | Même travail que `disconnectGoogle`. Répond `200 { result: "revoked" \| "alreadyGone" \| "failed" \| "none" }`. Efface dans tous les cas. |

**`GET /google/callback`** : c’est la seule route sans code d’accès. Le `state` (256 bits, usage unique, 10 minutes) la protège.
- `state` inconnu, expiré ou déjà servi : `404` et une page « Cette page de connexion n’est plus valable : recommence depuis l’appli Murphy. ».
- Sinon :
  1. la tentative est marquée servie ;
  2. `error` ou `code` sont traités comme dans `exchangeConsent`, avec `redirect_uri = GOOGLE_REDIRECT_URL` ;
  3. le résultat est noté ;
  4. la route répond `302 Location: murphy://google?attempt=<id>`.
- La redirection porte l’id de la tentative, jamais le code ni le `state`.
- En-têtes de la page d’erreur : `no-store`, `no-referrer`, `nosniff`, et une CSP `default-src 'none'`.
- Le code de Google n’est jamais journalisé : le journal de Fastify ne doit pas écrire l’adresse de cette requête avec sa query. Il faut le vérifier et le tester.

**`GET /google/status`** gagne deux champs, dans `packages/shared`, qui restent compatibles :
- `appConnect: boolean`, présent dans les trois états ;
- `email: string | null`, présent dans `connected` et `expired`.

**Commande du PC.** `google:connect` écoute désormais sur le port fixe **8765** (`http://127.0.0.1:8765`) au lieu d’un port pris au hasard.
- Un client Web n’accepte que des adresses de retour déclarées. Un client de bureau accepte n’importe quel port de bouclage : ce changement marche donc avec les deux types de client.
- Port occupé : « Le port 8765 est déjà pris : ferme l’autre commande google:connect, puis relance. ». La commande s’arrête avec le code 1.
- Le collage de l’adresse dans le terminal reste possible.

**Ancienne connexion.** Après le changement de client, Google refuse le jeton de l’ancien client : la connexion passe à `expired`, ce qui existe déjà. L’écran propose alors « Reconnecter Google ». Il n’y a pas de migration à faire.

### Appli

- **Dépendance.** Ajouter `expo-web-browser` (module Expo, libre) avec `pnpm expo install`. C’est une dépendance native : il faudra un nouvel APK. Ajouter son mock Jest.
- **API** (`api/google.ts`) : `connect()`, `attempt(id)`, `disconnect()`.
- **Écran `google-settings.tsx`** (maquette, parties 1 à 3) :
  - Ligne d’état : l’adresse du compte quand elle est connue, sinon « depuis le … » comme aujourd’hui. « Gmail non connecté » reste prioritaire.
  - `appConnect` vrai :
    - non connecté : bouton blanc « Connecter Google » (icône `ExternalLink`) et la petite phrase d’aide ;
    - Gmail manquant ou accès expiré : encadré jaune (nouveaux textes de la maquette) et bouton « Reconnecter Google » ;
    - connecté : en bas, « Changer de compte » (bouton secondaire) et « Déconnecter Google » (texte rouge) ;
    - expiré : « Déconnecter Google » aussi.
  - `appConnect` faux : comme aujourd’hui (encadrés « depuis le PC »), avec le texte gris de la maquette (« pas encore préparée sur le serveur… »).
  - **Connecter** :
    1. `POST /google/connect` ;
    2. `WebBrowser.openAuthSessionAsync(address, 'murphy://google')` ;
    3. au retour, quel qu’il soit (succès, fermeture, retour à l’appli), `GET /google/connect/:id` ;
    4. relecture de l’état.
    - Pendant l’opération, le bouton est occupé (indicateur) et un second appui ne fait rien.
  - **Messages** sous le bouton (rouge), selon `outcome` :
    - `pending` : « Connexion non terminée : rien n’a changé. » ;
    - `denied` : « Accès refusé sur la page de Google : rien n’a changé. » ;
    - `expired` : « La page de Google a expiré : recommence. » ;
    - `unavailable` : « Google ne répond pas : réessaie dans un instant. » ;
    - `noCalendarRight` : « L’accès à l’agenda n’a pas été accordé : reconnecte-toi en laissant la case de l’agenda cochée. » ;
    - les autres : « La connexion a échoué : recommence. » ;
    - erreur réseau : le message habituel (`failureMessage`).
  - **Résultats en vert** :
    - `connected` : la ligne verte « Google connecté : agenda et Gmail. » ;
    - `connectedWithoutGmail` : pas de ligne verte, l’encadré jaune suffit.
  - **Déconnecter** : une feuille de confirmation reprend le composant de confirmation existant s’il y en a un (sinon une feuille comme la maquette), avec Annuler et Déconnecter (rouge). Selon `result` :
    - `revoked`, `alreadyGone` ou `none` : ligne verte « Google déconnecté. » ;
    - `failed` : ligne jaune « Google n’a pas pu être prévenu : retire aussi Murphy depuis ton compte Google (Sécurité › Applications tierces). ».

    Ensuite, relecture de l’état et `syncMailAlerts`, pour que la tâche de fond suive.
  - Les lignes de résultat s’effacent en quittant l’écran.
- **Ligne « Google » des Réglages** : sans changement, sauf que « Non connecté · voir le guide » devient « Non connecté » quand `appConnect` est vrai.

### Documentation

README du serveur, section Google :
- la connexion depuis l’appli devient le chemin principal ;
- la **préparation unique** est décrite pas à pas (maquette, partie 4) : HTTPS de Tailscale dans la console d’administration, `tailscale serve --bg 3000` (ou `tailscale serve --bg http://100.x.y.z:3000` quand le port n’est publié que sur l’adresse Tailscale), client « Application Web » avec les deux adresses de retour (`https://<pc>.ts.net/google/callback` et `http://127.0.0.1:8765`), identifiants et `GOOGLE_REDIRECT_URL` dans le fichier d’environnement, conteneur recréé ;
- un rappel : le nom de la machine apparaît dans les registres publics des certificats, mais jamais Funnel ;
- la commande du PC est décrite comme un secours ;
- `GOOGLE_REDIRECT_URL` est ajoutée au tableau des variables ;
- les nouvelles routes sont ajoutées au tableau des routes.

Aucun nom de machine réel ni aucune adresse réelle dans le dépôt.

## Sécurité

- Le téléphone ne reçoit jamais de jeton, de code de Google ni de `state`. Il ne reçoit que l’adresse de consentement (qui contient le `state`, comme toute page OAuth) et un id de tentative.
- `GET /google/callback` est sans code d’accès. Cela ne pose pas de problème : elle n’accepte qu’un `state` vivant, une fois, et n’agit qu’en échangeant un code que seul Google peut avoir donné pour ce `state` et ce `verifier`.
- Les tentatives sont seulement en mémoire, jamais dans la base.
- Un id de tentative ne donne que le résultat, et seulement avec le code d’accès.

## Découpage

1. **Serveur** (issue A) :
   - `GOOGLE_REDIRECT_URL` ;
   - `openid email`, colonne `email` ;
   - tentatives et les quatre routes ;
   - champs de `/google/status` (schémas partagés) ;
   - port fixe de la commande ;
   - README ;
   - tests en processus, avec le faux Google des tests existants.
2. **Appli** (issue B, après A) :
   - `expo-web-browser` ;
   - API ;
   - écran (connecter, changer de compte, déconnecter, messages) ;
   - ligne des Réglages ;
   - tests Jest.
   - Dépendance native, donc **1 passage e2e** (parcours existants). Pas de nouveau parcours Maestro : le CI ne peut pas parler à Google.

## Plan de test

- **Serveur :**
  - validation de `GOOGLE_REDIRECT_URL` ;
  - adresse de consentement (scope avec `openid email`, `redirect_uri`) ;
  - tentative : création, expiration, usage unique, au plus 5, chaque résultat ;
  - callback : `state` inconnu → 404, refus → `denied`, sans agenda → rien enregistré, avec `id_token` → email gardé seulement si vérifié ;
  - redirection `murphy://google?attempt=` sans code ;
  - journal sans code ;
  - `DELETE` : révoqué, déjà retiré (400), Google en panne (efface quand même), aucune connexion ;
  - commande : port 8765, port occupé.
- **Appli :**
  - boutons selon l’état et `appConnect` ;
  - parcours de connexion avec un faux `openAuthSessionAsync` (succès, fermeture) et chaque `outcome` ;
  - double appui ignoré ;
  - déconnexion : confirmation, annulation, chacun des résultats ;
  - adresse du compte sur la ligne d’état.
- **Essai réel par le propriétaire**, après la préparation : connecter, changer de compte, déconnecter, depuis le téléphone.
