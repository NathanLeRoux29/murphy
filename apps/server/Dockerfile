# Image du serveur Murphy. À construire depuis la racine du dépôt :
#   docker build --build-arg MURPHY_VERSION="$(bash scripts/version.sh)" -f apps/server/Dockerfile .
# Aucun secret dans l'image : la configuration arrive par l'environnement au lancement.

# node:24-slim (Debian bookworm), épinglée par l'empreinte de sa liste de manifestes.
# Dependabot met à jour le tag et l'empreinte ensemble.
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build

WORKDIR /repo
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# La version de pnpm (et son empreinte) vient du champ `packageManager` du package.json racine.
COPY package.json ./
RUN corepack enable pnpm && pnpm --version

# Les manifestes seuls d'abord : la couche des dépendances reste en cache tant qu'ils ne changent pas.
# La politique de pnpm-workspace.yaml (strictDepBuilds, minimumReleaseAge, trustPolicy) s'applique ici aussi.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
# Le serveur MCP de test et le runner des serveurs locaux, dépendances de développement des tests du
# serveur : leurs manifestes seuls, pour que l'installation trouve les paquets. Ni leur code ni eux
# ne vont dans l'image (`deploy --prod`).
COPY packages/mcp-test-server/package.json packages/mcp-test-server/
COPY apps/mcp-runner/package.json apps/mcp-runner/
RUN pnpm install --frozen-lockfile

# Seulement ce que le build lit : ni les tests, ni les docs, ni les fichiers locaux.
COPY tsconfig.base.json ./
COPY apps/server/tsconfig.json apps/server/tsdown.config.ts apps/server/
COPY apps/server/src apps/server/src
COPY apps/server/drizzle apps/server/drizzle
COPY packages/shared/src packages/shared/src
RUN pnpm --filter @murphy/server build \
 && pnpm --filter @murphy/server deploy --prod /out

FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/data/murphy.sqlite

WORKDIR /app

# Le champ `files` du package limite le dossier déployé à dist/ et drizzle/ ; drizzle/ reste à côté de dist/.
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/drizzle ./drizzle

# npm, npx, corepack et yarn de l'image de base sont inutiles au serveur (le contrôle de santé utilise node -e) :
# ils sont retirés, avec leurs vulnérabilités. Ils pèsent encore dans la couche de base, partagée avec node:24-slim.
# Le serveur applique chmod 600 à la base à chaque démarrage : le volume doit appartenir à son utilisateur.
# Le dossier est créé et attribué avant VOLUME, sinon Docker l'initialise au nom de root.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && mkdir -p /data && chown node:node /data && chmod 700 /data
VOLUME /data

# La version 0.1.N, rendue par /health : calculée hors de l'image par scripts/version.sh (l'image
# n'a ni git ni l'historique) et passée par `--build-arg MURPHY_VERSION=…` (workflow Docker,
# deploy/murphy-update). Sans elle, le serveur dit la version du package.json suivie de « -dev ».
# Déclarée à la fin : la changer ne refait aucune couche lourde.
ARG MURPHY_VERSION
ENV MURPHY_VERSION=${MURPHY_VERSION}

# L'utilisateur `node` de l'image de base, en numérique : vérifiable par l'hôte (runAsNonRoot…).
USER 1000:1000
EXPOSE 3000

# Le code d'accès est lu dans l'environnement du conteneur au moment du contrôle : il n'est jamais écrit dans l'image.
# Sans lui, chaque contrôle écrirait un 401 dans le journal.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health',{headers:{authorization:'Bearer '+process.env.ACCESS_TOKEN},signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"]

CMD ["node", "dist/server.js"]
