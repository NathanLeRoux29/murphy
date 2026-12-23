# Image de test du runner, pour l'essai Docker du CI (docker.yml) : jamais publiée.
# Dérivée de l'image du runner, elle installe le serveur MCP de test « Notes de test » dans le
# préfixe global de npm, pour que `npx murphy-mcp-test` le trouve sans rien télécharger.
# À construire depuis la racine du dépôt, après l'image du runner :
#   docker build --build-arg RUNNER_IMAGE=murphy-mcp-runner:test -f apps/mcp-runner/test/Dockerfile .
ARG RUNNER_IMAGE=murphy-mcp-runner:test

FROM node:24-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build

WORKDIR /repo
ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

COPY package.json ./
RUN corepack enable pnpm && pnpm --version

COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/mcp-test-server/package.json packages/mcp-test-server/
RUN pnpm install --frozen-lockfile --filter @murphy/mcp-test-server

COPY packages/mcp-test-server/src packages/mcp-test-server/src
RUN pnpm --filter @murphy/mcp-test-server deploy --prod /out

FROM ${RUNNER_IMAGE}

# Hors de node_modules, où Node refuse de lire du TypeScript : npm n'en fait qu'un lien.
COPY --from=build /out /opt/murphy-mcp-test
RUN npm install --global --no-audit --no-fund /opt/murphy-mcp-test \
 && command -v murphy-mcp-test
