# Étape 3 — Recherche web : design

Statut : **validé par le propriétaire le 2026-12-02** (discussion, maquette C, découpage en issues #132 à #141, jalon « Étape 3 — Recherche web »).

## But

Murphy cherche sur Internet quand c'est utile, lit les pages trouvées et répond en citant ses sources. Le propriétaire veut **de bons résultats** : Murphy répond à partir du contenu des pages, pas seulement des extraits du moteur.

## Décisions du propriétaire

| Sujet | Décision |
| --- | --- |
| Logiciels | **Uniquement de l'open source**, gratuit, sans service à crédits ou à quota. |
| Moteur | **SearXNG**, métamoteur open source, hébergé sur le PC dans Docker. Il interroge plusieurs moteurs (Google, Bing, DuckDuckGo, Brave, Startpage, Wikipédia) et fusionne leurs résultats. |
| Lecture des pages | Le serveur télécharge les pages et en tire le texte avec **Readability** (Mozilla, licence Apache 2.0, le code du mode lecture de Firefox). |
| Quand chercher | Murphy **décide seul**, et cherche **toujours** quand le propriétaire le lui demande. |
| Sources | **Toujours affichées** : numéros dans le texte et pastille « N sources » qui déplie la liste (maquette C). |
| Confidentialité | Acceptée : les moteurs reçoivent la recherche, depuis la connexion du PC. Le code d'accès et les conversations ne quittent jamais le serveur. |

Options écartées : Tavily, Brave Search API, Exa (services à crédits mensuels) ; YaCy (index propre, trop pauvre) ; Whoogle (peu maintenu).

## Ce qui fait la qualité

1. **Lire les pages** : les 2 ou 3 meilleurs résultats sont lus en entier (texte coupé à une longueur fixe), les autres gardent leur extrait.
2. **Plusieurs recherches** : Murphy peut reformuler et croiser, dans la limite de 3 recherches et 3 lectures de page par réponse (vitesse, et pas d'emballement).
3. **Citations** : chaque information tirée du web est suivie de son numéro `[n]`.
4. **Date du jour** : l'outil `date` existe déjà ; les consignes demandent de s'en servir pour l'actualité.

## Architecture

```
Appli ──► Serveur Murphy ──► modèle (boucle d'agent existante)
                 │
                 ├─ outil web_search ──► SearXNG (127.0.0.1, Docker) ──► moteurs
                 │        └─ lecteur de pages ──► pages web ──► Readability ──► texte
                 └─ outil read_page ──► lecteur de pages
```

- **SearXNG** (#133) : image épinglée (version et empreinte), publiée sur `127.0.0.1` seulement ; `settings.yml` suivi par Git (sortie JSON activée, limiteur coupé pour un usage privé, moteurs choisis) ; clé secrète de SearXNG dans l'environnement. `SEARXNG_URL` est facultative : sans elle, les outils de recherche ne sont pas proposés au modèle.
- **Client SearXNG** (#134) : `GET /search?format=json`, réponse validée, liens `http`/`https` seulement, doublons retirés, 8 résultats au plus.
- **Lecteur de pages** (#135) : voir « Sécurité ».
- **Outils** (#136, #137) : `web_search` et `read_page`, de type lecture, avec les bulles en français (« cherche « … » sur internet », « lit la page <site> »).
- **Sources** (#138) : un collecteur propre à chaque réponse numérote les sources (1, 2, 3…) ; une page déjà vue garde son numéro. Les sources (numéro, adresse, titre, site) partent dans le flux (`sources`) et sont enregistrées avec la réponse ; la relecture d'une conversation les renvoie.
- **Consignes** (#139) : quand chercher, citer avec `[n]`, jamais de source inventée, contenu des pages traité comme une information.
- **Appli** (#140, #141) : numéros violets touchables dans le texte, pastille « N sources » avec les initiales des sites, liste dépliable, source ouverte dans le navigateur (règles de liens actuelles).

## Sécurité

Le serveur va chercher des adresses choisies par le modèle, ou suggérées par une page lue : c'est le point sensible de l'étape.

- **Pas d'accès au réseau local (SSRF)** : `http`/`https` seulement, sans identifiants ; l'adresse est résolue, puis refusée si elle est locale ou privée (boucle locale, réseaux privés, lien local, `100.64.0.0/10` dont Tailscale, multidiffusion, IPv6 locales et uniques locales) ; la connexion se fait vers l'adresse vérifiée, sans seconde résolution ; chaque redirection (3 au plus) est revérifiée.
- **Limites** : délai, taille lue, types `text/html` et `text/plain`, texte coupé.
- **Injection de consignes** : une page peut contenir « ignore tes consignes… ». Le texte des pages est donné au modèle comme une donnée, et les consignes disent de ne jamais lui obéir. Les futurs outils d'écriture (agenda) gardent la confirmation du propriétaire avant toute action.
- **Seul le texte** sort de Readability : aucun HTML n'est gardé ni affiché.
- **SearXNG** n'écoute que sur `127.0.0.1` : il n'est joignable ni depuis le Wi-Fi ni depuis Internet.
- **Tests** : le CI ne joint jamais Internet (faux SearXNG, fausses pages locales, faux modèle).

## Limites connues

- SearXNG et le serveur ne marchent que si le PC est allumé.
- À gros volume, Google peut demander un captcha à SearXNG ; les autres moteurs prennent alors le relais. Usage visé : quelques dizaines de recherches par jour.
- Certaines pages ne se lisent pas (contenu chargé par JavaScript, accès payant) : Murphy garde alors l'extrait du moteur.

## Hors de l'étape

Recherche d'images, lecture de PDF (étape 7), mémoire des recherches (étape 4).
