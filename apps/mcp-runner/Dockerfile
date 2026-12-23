# Image du runner des serveurs MCP locaux (profil compose `mcp`). À construire depuis la racine du dépôt :
#   docker build -f apps/mcp-runner/Dockerfile .
# Aucun secret dans l'image : le jeton arrive par l'environnement au lancement (mcp-runner.env).
# Le runner tourne en root, mais compose ne lui laisse que SETUID, SETGID et KILL : de quoi lancer
# chaque serveur local sous l'utilisateur de son emplacement et l'arrêter, rien d'autre.

# node:24-slim (Debian bookworm), épinglée par l'empreinte de sa liste de manifestes, comme le serveur.
FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build

WORKDIR /repo
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

COPY package.json ./
RUN corepack enable pnpm && pnpm --version

# Les manifestes seuls d'abord. Le serveur MCP de test, dépendance des tests du runner : son
# manifeste seul, pour que l'installation trouve le paquet ; il ne va pas dans l'image.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mcp-runner/package.json apps/mcp-runner/
COPY packages/shared/package.json packages/shared/
COPY packages/mcp-test-server/package.json packages/mcp-test-server/
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json ./
COPY apps/mcp-runner/tsconfig.json apps/mcp-runner/tsdown.config.ts apps/mcp-runner/
COPY apps/mcp-runner/src apps/mcp-runner/src
COPY packages/shared/src packages/shared/src
RUN pnpm --filter @murphy/mcp-runner build

# uv et uvx, pour les serveurs `uvx …`, épinglés par l'empreinte de leur image.
FROM ghcr.io/astral-sh/uv:0.13.15@sha256:9e1afff0fa28872489c48436636abdb8b81f1a7cb4ad2052e73cb28b834f0027 AS uv

FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8090

WORKDIR /app

COPY --from=uv /uv /uvx /usr/local/bin/
# Le runner en un seul fichier, ses paquets dedans : pas de node_modules à lui.
COPY --from=build /repo/apps/mcp-runner/dist/runner.mjs ./

# iptables, pour le filtre de sortie des serveurs (egress.sh). npm et npx restent : ils lancent
# les serveurs `npx …`. corepack et yarn sont inutiles. Un utilisateur par emplacement (20001 à
# 20003), sans mot de passe ni shell. /work est un tmpfs monté par compose (taille fixe, 1733) :
# le runner y fait faire à chaque utilisateur son dossier (0700) à son démarrage, puis le ferme
# en 0711.
RUN apt-get update \
 && apt-get install -y --no-install-recommends iptables \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/corepack /opt/yarn-v* \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && for slot in 1 2 3; do \
      uid=$((20000 + slot)); \
      groupadd --gid "$uid" "mcp$slot" \
      && useradd --uid "$uid" --gid "$uid" --home-dir "/work/$slot" --no-create-home \
           --shell /usr/sbin/nologin "mcp$slot"; \
    done \
 && mkdir /work && chmod 711 /work
COPY apps/mcp-runner/egress.sh /usr/local/bin/murphy-egress

EXPOSE 8090

# Le jeton est lu dans l'environnement du conteneur au moment du contrôle, jamais écrit dans l'image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8090)+'/health',{headers:{authorization:'Bearer '+process.env.MCP_RUNNER_TOKEN},signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"]

# Le runner reste root : il lui faut SETUID et SETGID pour lancer chaque serveur sous l'utilisateur
# de son emplacement, et KILL pour les arrêter ; compose lui retire toute autre capacité, et
# murphy-egress lui retire NET_ADMIN et SETPCAP une fois le filtre posé. Le code des serveurs, lui,
# ne tourne jamais en root.
# nosemgrep: dockerfile.security.missing-user-entrypoint.missing-user-entrypoint
ENTRYPOINT ["murphy-egress"]
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["node", "runner.mjs"]
