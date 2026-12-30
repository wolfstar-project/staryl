# syntax=docker/dockerfile:1.29

# ================ #
#   Base Stage     #
# ================ #

# Do NOT pin to $BUILDPLATFORM: the `runner` stage inherits from `base`, so pinning
# the base image to the builder's architecture bakes build-host binaries (dumb-init,
# node, …) into the runtime image. Under a QEMU-emulated multi-arch build the arm64
# manifest entry then contains amd64 binaries (and vice versa), so the container
# crashes on start with `/usr/bin/dumb-init: Exec format error`. Omitting --platform
# lets Docker build natively for $TARGETPLATFORM so every binary matches the run arch.
FROM node:26-alpine AS base

WORKDIR /usr/src/app

ENV CI="true"
ENV LOG_LEVEL=info
ENV FORCE_COLOR=true

RUN apk add --no-cache dumb-init

ENTRYPOINT ["dumb-init", "--"]

# ================ #
#   pnpm Stage     #
# ================ #

# Only the stages that install or build need pnpm: the runtime image does not carry it.
FROM base AS pnpm

ENV PNPM_HOME="/pnpm"
ENV PATH="/opt/pnpm:$PNPM_HOME:$PATH"
ENV pnpm_config_store_dir="/pnpm/store"

# Node 25 and later no longer ship Corepack, so `corepack enable` exits 127 and no image builds.
# pnpm comes from its official image instead: a standalone binary, pinned to `packageManager` in
# package.json, with no npm install and nothing fetched at run time. Keep the two in step: on a
# mismatch pnpm downloads the `packageManager` version during the build.
COPY --from=ghcr.io/pnpm/pnpm:12.21.0-alpine /opt/pnpm /opt/pnpm

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./

# ================ #
#   Builder Stage  #
# ================ #

FROM pnpm AS builder

ENV NODE_ENV="development"

# Installed before the sources are copied, so a source change keeps this layer cached.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY prisma.config.ts prisma.config.ts
COPY scripts/ scripts/
COPY src/ src/
COPY tsconfig.base.json tsconfig.base.json
COPY stars.config.ts stars.config.ts

RUN pnpm run prisma:generate \
    && pnpm run build

# ================ #
#   Deps Stage     #
# ================ #

FROM pnpm AS deps

ENV NODE_ENV="production"

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile

# ================ #
#   Runner Stage   #
# ================ #

FROM base AS runner

ENV NODE_ENV="production"
ENV NODE_OPTIONS="--enable-source-maps --max_old_space_size=4096"

# The manifests and the production `node_modules`, without pnpm or its store.
COPY --from=deps /usr/src/app ./
COPY --chown=node:node --from=builder /usr/src/app/dist dist
COPY --chown=node:node --from=builder /usr/src/app/src/.env src/.env

# The data contract and the Prisma CLI ship with the image so the platform can apply the schema
# before each deployment: `node_modules/.bin/prisma db update --no-advance-ref`. Copied after the
# install, which does not read them, so a schema change keeps the install layer cached.
COPY --chown=node:node src/contract.prisma src/contract.prisma
COPY --chown=node:node prisma.config.ts prisma.config.ts
COPY --chown=node:node --from=builder /usr/src/app/src/generated src/generated

USER node

CMD [ "node", "dist/main.mjs" ]
