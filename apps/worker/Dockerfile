# syntax=docker/dockerfile:1
#
# Worker image (Temporal worker, ffprobe and ffmpeg). Build from the repository root:
#   docker build -f apps/worker/Dockerfile -t media-worker .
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
RUN pnpm turbo build --filter=@repo/worker...

# The app with production dependencies only; workspace packages are copied in (D2).
RUN pnpm --filter=@repo/worker deploy --prod \
    --config.inject-workspace-packages=true /out

FROM ${NODE_IMAGE} AS runtime
# FFmpeg from Debian's packages (D4); tini as PID 1 (D5). ca-certificates:
# the worker's Temporal connection is native (Rust) and trusts only the
# system's root certificates, which the slim image lacks, so TLS to Temporal
# Cloud fails with NativeCertsNotFound without them (add-staging-stage).
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg tini \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
# Owned by root: the app can read its files but not change them.
COPY --from=build /out ./
USER node
# tini forwards SIGTERM to Node, so the worker shuts down cleanly, and reaps
# ffmpeg processes left behind (D5).
ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
