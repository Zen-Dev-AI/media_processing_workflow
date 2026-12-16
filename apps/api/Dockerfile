# syntax=docker/dockerfile:1
#
# API image. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t media-api .
# Runs the API by default; `node dist/migrate.js` applies database migrations.
# See openspec/changes/containerize-apps/design.md.

# Debian, not Alpine: Temporal's native module ships glibc builds only (D1).
ARG NODE_IMAGE=node:24.14-trixie-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# Download every locked package once; this layer changes only with the lockfile.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm fetch

COPY . .
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --offline --frozen-lockfile
RUN pnpm turbo build --filter=@repo/api...

# The app with production dependencies only; workspace packages are copied in (D2).
RUN pnpm --filter=@repo/api deploy --prod \
    --config.inject-workspace-packages=true /out

FROM ${NODE_IMAGE} AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
# Owned by root: the app can read its files but not change them.
COPY --from=build /out ./
USER node
EXPOSE 3001
# tini forwards SIGTERM to Node and reaps child processes (D5).
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
