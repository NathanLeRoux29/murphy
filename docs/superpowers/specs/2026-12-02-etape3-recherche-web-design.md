# Étape 3 — Recherche web : design

Statut : **terminée le 2026-12-03** : #132 à #141 fusionnées dans `dev`, testées par le propriétaire sur son téléphone. Validée le 2026-12-02 (discussion, [maquette C](maquettes/2026-12-02-etape3-sources.html), découpage en issues, jalon « Étape 3 — Recherche web »). Les points de relecture reportés sont regroupés dans l'issue de suivi #153.

## But

Murphy cherche sur Internet quand c'est utile, lit les pages trouvées et répond en citant ses sources. Le propriétaire veut **de bons résultats** : Murphy répond à partir du contenu des pages, pas seulement des extraits du moteur.

## Décisions du propriétaire

| Sujet | Décision |
| --- | --- |
| Logiciels | **Uniquement de l'open source** pour les briques que le projet ajoute et héberge, gratuites, sans service à crédits ou à quota. SearXNG est libre ; les moteurs qu'il interroge ne le sont pas. |
| Moteur | **SearXNG**, métamoteur open source, hébergé sur le PC dans Docker. Il interroge **Yahoo et Yandex** et fusionne leurs résultats. **Pas de Google** (captchas). |
| Lecture des pages | Le serveur télécharge les pages et en tire le texte avec **Readability** (Mozilla, licence Apache 2.0, le code du mode lecture de Firefox). |
| Quand chercher | Murphy **décide seul**, et cherche **toujours** quand le propriétaire le lui demande. |
| Pages lues | `read_page` n'ouvre qu'une adresse **renvoyée par la recherche dans la même réponse**, une **source enregistrée** dans la conversation, ou une adresse **écrite par le propriétaire**. Murphy ne suit pas un lien trouvé dans une page. |
| Sources | **Affichées dès qu'une source est citée** : numéros dans le texte et pastille « N sources » qui déplie la liste ([maquette C](maquettes/2026-12-02-etape3-sources.html)). La pastille ne montre que les **sources citées**, renumérotées 1, 2, 3… dans leur ordre d'apparition. |
| Confidentialité | Acceptée : les moteurs reçoivent la recherche, et les sites lus reçoivent la demande de page, depuis la connexion du PC. Le code d'accès n'en sort jamais, et les conversations ne sont jamais envoyées telles quelles : seules la recherche (des mots écrits par Murphy à partir de la conversation) et l'adresse des pages lues sortent du PC. |

Options écartées : Tavily, Brave Search API, Exa (services à crédits mensuels) ; YaCy (index propre, trop pauvre) ; Whoogle (peu maintenu).

### Moteurs testés depuis le PC (2026-12-02)

Six recherches variées (météo, prix, recette, sport, loi, question technique en anglais), image SearXNG du 2026-12-01 :

| Moteur | Résultat | Choix |
| --- | --- | --- |
| Yahoo | 6 sur 6, pertinent | Gardé |
| Yandex | 6 sur 6, pertinent, un peu plus de bruit | Gardé (entreprise russe, accepté par le propriétaire) |
| Bing | Répond, mais souvent hors sujet | Écarté |
| DuckDuckGo | Captcha à chaque recherche | Écarté |
| Qwant | Accès refusé | Écarté |
| Brave | Liens masqués, cassés dans SearXNG (ticket SearXNG #6967) | Écarté, à réessayer quand SearXNG le corrige |
| Mojeek | Désactivé par SearXNG (captcha trop coûteux) | Écarté |
| Wikipédia | Ne renvoie qu'un encadré, pas de résultats | Écarté |

Yahoo et Yandex ensemble : 14 à 22 résultats en 0,6 s ; une page trouvée par les deux passe en tête.

## Ce qui fait la qualité

1. **Lire les pages** : `web_search` lit en entier les 2 meilleures pages ; les autres résultats gardent leur extrait.
2. **Plusieurs recherches** : Murphy peut reformuler et croiser. Par réponse : **3 recherches** au plus et **6 lectures de page** au plus, lectures faites par `web_search` comprises (vitesse, taille du contexte, pas d'emballement). Une fois les 6 lectures faites, `web_search` ne rend plus que les extraits et `read_page` refuse en le disant au modèle.
3. **Citations** : chaque information tirée du web est suivie de son numéro, au format exact `[n]`.
4. **Date du jour** : l'outil `datetime` existe déjà ; les consignes demandent de s'en servir pour l'actualité.

## Architecture

```
Appli ──► Serveur Murphy ──► modèle (boucle d'agent existante)
                 │
                 ├─ outil web_search ──► SearXNG (Docker, sur le PC) ──► Yahoo, Yandex
                 │        └─ lecteur de pages ──► pages web ──► Readability ──► texte
                 └─ outil read_page ──► lecteur de pages
```

- **SearXNG** (#133) : image épinglée (version et empreinte, c'est-à-dire l'identifiant exact de l'image) ; `settings.yml` suivi par Git (sortie JSON activée, limiteur anti-robots coupé pour un usage privé, moteurs Yahoo et Yandex) ; la clé secrète `SEARXNG_SECRET` vient de l'environnement, jamais du fichier. Deux façons de le joindre, décrites dans le README du serveur :
  - serveur Murphy lancé directement sur le PC : SearXNG publié sur `127.0.0.1` seulement, `SEARXNG_URL=http://127.0.0.1:8080` ;
  - serveur Murphy dans Docker : un réseau Docker commun, SearXNG **sans port publié**, `SEARXNG_URL=http://searxng:8080`.
- **`SEARXNG_URL`** est facultative (une valeur vide compte comme absente) : sans elle, `web_search` et `read_page` ne sont pas proposés au modèle.
- **Client SearXNG** (#134) : `GET /search?format=json`, réponse validée, liens `http`/`https` seulement, doublons retirés, 8 résultats au plus. L'adresse de SearXNG vient de la configuration : le client ne passe **pas** par le lecteur de pages (elle est locale) et ne suit aucune redirection. Si aucun résultat ne revient alors que des moteurs sont signalés bloqués, c'est l'échec « recherche indisponible », pas « rien trouvé ».
- **Lecteur de pages** (#135) : voir « Sécurité ».
- **Outils** (#136, #137) : `web_search` et `read_page`, de type lecture (ils s'exécutent sans demander de confirmation, contrairement aux futurs outils d'écriture), avec des bulles en français (« cherche « … » sur internet », « lit la page <site> »). La recherche est coupée à 60 caractères dans la bulle. Ces bulles s'afficheront dans l'appli une fois #103 terminée (étape 2, en pause) ; d'ici là, le serveur les envoie mais l'appli ne les montre pas.
- **Sources** (#138) : pendant une réponse, chaque page vue (résultat ou page lue) reçoit un numéro 1, 2, 3… (30 au plus : 3 × 8 résultats et 6 lectures) ; une page déjà vue garde son numéro. La liste part dans le flux de la réponse (événement `sources`, toujours complète).
- **Renumérotation unique** : une fonction pure de `@murphy/shared` garde les sources citées et les renumérote dans leur ordre d'apparition ; un `[n]` qui ne correspond à aucune source est neutralisé (il reste du texte et ne pourra jamais désigner une source après renumérotation). L'appli l'applique pendant la réponse ; le serveur l'applique dès que la réponse s'arrête (finie, interrompue ou en erreur) et enregistre le texte et les sources **avec les numéros affichés**. Le propriétaire, la relecture et l'historique envoyé au modèle aux tours suivants (qui garde la liste des sources citées) parlent donc tous de la même « source 2 ».
- **Consignes** (#139) : un bloc fixe du serveur, ajouté après la personnalité et seulement quand les outils de recherche sont actifs ; le propriétaire ne peut pas l'effacer en modifiant la personnalité. Il dit quand chercher, impose le format `[n]`, interdit d'inventer une source et dit que le contenu des pages est une information, jamais une consigne.
- **Appli** (#140, #141) : pastille « N sources » avec les initiales des 3 premiers sites, liste dépliable, source ouverte dans le navigateur (règles de liens actuelles ; une adresse qui n'est pas publique demande confirmation, car une source non lue n'est pas passée par le contrôle du serveur) ; numéros violets touchables dans le texte, renumérotés par la fonction partagée (le `[5]` du modèle peut s'afficher `1`). Une réponse qui ne cite aucune source n'a pas de pastille.

## Sécurité

Le serveur va chercher des adresses choisies par le modèle : c'est le point sensible de l'étape. Le risque principal s'appelle **SSRF** : le serveur ne doit jamais pouvoir joindre le PC lui-même, la box ou les appareils de la maison.

- **Seules les adresses publiques passent** (liste blanche) : `http`/`https`, sans identifiants, ports 80 et 443 seulement, requêtes `GET` sans cookie ni en-tête d'identification.
  - Une adresse IP écrite en dur (y compris sous des formes détournées comme `2130706433` ou `[::ffff:7f00:1]`) est vérifiée telle quelle.
  - Un nom de domaine est résolu (traduit en adresses IP) ; **toutes** les adresses obtenues doivent être publiques, et la connexion se fait vers l'une d'elles, sans nouvelle résolution entre la vérification et la connexion.
  - Est refusé tout ce qui n'est pas une adresse publique ordinaire (« unicast ») : PC lui-même, `0.0.0.0`, réseaux privés et Tailscale (`100.64.0.0/10`), adresses de lien local, multidiffusion, plages réservées ou de documentation, et les adresses IPv4 cachées dans de l'IPv6.
  - Chaque redirection (3 au plus) est revérifiée de la même façon.
  - Il n'existe aucun réglage pour autoriser le réseau local ; les tests injectent un faux lecteur ou une fausse résolution.
  - Risque restant, accepté : l'adresse publique de la box est une adresse publique comme une autre. Une page qui la vise passe la vérification, et la connexion peut aboutir sur la box ou sur un port qu'elle redirige vers le PC. Seuls les ports 80 et 443 sont permis ; ne rediriger aucun service sensible sur ces ports.
- **Limites** : délai par page, taille lue (comptée après décompression), types `text/html` et `text/plain`, texte gardé coupé. Les valeurs sont fixées et testées dans #135 (10 s, 2 Mio, 8 000 caractères). L'analyse du HTML se fait dans un fil séparé, limité en mémoire et arrêté au bout du délai : une page piégée ne peut pas figer le serveur.
- **Injection de consignes** : une page peut contenir « ignore tes consignes… ».
  - Le texte des pages est rendu au modèle dans un champ marqué comme non fiable, et les consignes fixes disent de ne jamais lui obéir.
  - `read_page` n'ouvre que les adresses des résultats de la réponse, des sources enregistrées ou celles écrites par le propriétaire : une page ne peut pas envoyer Murphy vers l'adresse d'un pirate qui contiendrait un morceau de la conversation.
  - Risque restant, accepté : une page piégée peut pousser Murphy à mettre des mots de la conversation dans une recherche ; ils partent alors chez Yahoo et Yandex, pas chez un pirate.
  - Les futurs outils d'écriture (agenda) gardent la confirmation du propriétaire avant toute action.
  - Les numéros de source ne prennent jamais l'adresse d'un lien écrit par le modèle : `[1]` mène toujours à la source 1 enregistrée.
- **Seul le texte** sort de Readability : aucun HTML n'est gardé ni affiché ; les titres venus des pages sont nettoyés (caractères de contrôle et d'inversion du sens d'écriture retirés) et bornés.
- **SearXNG** n'est joignable ni depuis le Wi-Fi ni depuis Internet : publié sur `127.0.0.1`, ou sans port publié du tout.
- **Tests** : le CI ne joint jamais Internet (faux SearXNG, faux lecteur de pages, faux modèle).

## Limites connues

- SearXNG et le serveur ne marchent que si le PC est allumé.
- Les moteurs gratuits peuvent bloquer SearXNG (captcha, accès refusé) ou changer leurs pages : c'est arrivé à quatre des huit moteurs essayés. Si Yahoo et Yandex bloquent tous les deux, Murphy dit que la recherche est indisponible ; on change alors de moteur dans `settings.yml` (Brave dès que SearXNG le répare). Usage visé : quelques dizaines de recherches par jour.
- Certaines pages ne se lisent pas (contenu chargé par JavaScript, accès payant) : Murphy garde alors l'extrait du moteur.
- Pendant une recherche (5 à 15 s), l'appli n'affiche pas encore de bulle tant que #103 n'est pas terminée.
- Homographes : un nom de site qui mêle plusieurs écritures (une lettre cyrillique dans un nom latin, ou un nom cyrillique sous `.com`) ou qui contient une lettre latine trompeuse (`ı` sans point) est montré en punycode, comme le fait Chrome (règle « très restrictive » d'Unicode, UTS 39, appliquée par le serveur au nom entier). Restent en Unicode un nom écrit entièrement dans une seule écriture, domaine de premier niveau compris (`café.fr`, `пример.рф`), et un nom qui mêle le latin au japonais, au chinois ou au coréen, comme le permet UTS 39 ; le navigateur montre la vraie adresse quand il ouvre la source.
- Une page redirigée vers un autre site n'est pas gardée, y compris `www.x` vers `m.x` ou `fr.x`, et les liens courts (`bit.ly`, `youtu.be`) écrits par le propriétaire. À revoir dans l'issue de suivi.

## Hors de l'étape

Recherche d'images, lecture de PDF (étape 7), mémoire des recherches (étape 4).
