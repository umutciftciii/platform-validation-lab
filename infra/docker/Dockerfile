# syntax=docker/dockerfile:1.7
# One image for all four Node services of the local stack (web-bv, web-corporate, admin, api).
# Compose picks the service by working directory and command. Local/dev use only, not a
# production deploy artifact.

ARG NODE_IMAGE=node:24.22.2-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NEXT_TELEMETRY_DISABLED=1 \
    TURBO_TELEMETRY_DISABLED=1 \
    CI=1
# Prisma's tooling needs OpenSSL; slim images do not ship it.
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && apt-get clean \
 && corepack enable
WORKDIR /repo

# Development image (compose.dev.yaml). Holds only the toolchain: the source is bind-mounted
# and node_modules / build output live in named volumes. The mount points are created here,
# owned by `node`, so Docker seeds each new named volume with that ownership. /data/media is the
# API's media storage (PM-2, product images), a named volume of its own.
FROM base AS dev
ENV NODE_ENV=development \
    npm_config_store_dir=/pnpm-store
RUN mkdir -p /pnpm-store /repo/.turbo /repo/node_modules \
      /repo/apps/web-bv/node_modules /repo/apps/web-bv/.next \
      /repo/apps/web-corporate/node_modules /repo/apps/web-corporate/.next \
      /repo/apps/admin/node_modules /repo/apps/admin/.next \
      /repo/apps/api/node_modules /repo/apps/api/dist /repo/apps/api/src/generated \
      /repo/packages/config/node_modules /repo/packages/ui/node_modules \
      /repo/packages/contracts/node_modules /repo/packages/contracts/dist \
      /repo/packages/content-schema/node_modules /repo/packages/content-schema/dist \
      /repo/packages/test-utils/node_modules /repo/packages/test-utils/dist \
      /repo/packages/contracts/.turbo /repo/packages/content-schema/.turbo \
      /repo/packages/test-utils/.turbo \
      /repo/tools/smoke/node_modules /repo/tools/visual-qa/node_modules \
      /repo/tools/migrations/node_modules \
      /data/media /run/dp-secrets/email \
 && chown -R node:node /pnpm-store /repo /data/media /run/dp-secrets \
 && chmod 700 /data/media /run/dp-secrets /run/dp-secrets/email
USER node
# Bake pnpm into the image so containers start without a network download.
RUN corepack prepare pnpm@10.28.1 --activate

# Download every package in the lockfile once; this layer only changes with the lockfile.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN --mount=type=cache,id=dream-petroleum-platform-pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && pnpm fetch --frozen-lockfile

FROM deps AS build
COPY . .
# DP-517: --prefer-offline, not --offline. The store is a BuildKit cache mount; when the deps layer
# comes from a layer cache (CI imports it from the GitHub cache) `pnpm fetch` did not run in this
# build and the mount may lack packages (ERR_PNPM_NO_OFFLINE_TARBALL). The lockfile still pins every
# version and integrity hash; a package missing from the store is downloaded instead of failing.
RUN --mount=type=cache,id=dream-petroleum-platform-pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile --prefer-offline
# Node heap cap per process; turbo.json limits parallel tasks to 2. BuildKit cannot hard-limit
# memory per build on Docker Desktop, so stack.sh budgets this build before starting it.
RUN NODE_OPTIONS=--max-old-space-size=1536 pnpm turbo run build

# `docker build --target check` runs the quality gate without producing a runtime image.
FROM build AS check
RUN NODE_OPTIONS=--max-old-space-size=1536 pnpm turbo run lint typecheck test

# DP-516: the runtime gets the build output and the production dependencies only. This stage starts
# from the finished build, drops every node_modules tree (dev tools: TypeScript, ESLint, Vitest,
# Turbo, Tailwind, ...) and the Turbopack build caches, then reinstalls only the `dependencies` of
# the four services and of the two workspace packages they load at runtime (contracts, ui) from the
# same pnpm store (prefer-offline, see the build stage). The projects are named one by one: `--filter <pkg>...` would also pick
# their workspace devDependencies (@dream/config brings ESLint, @dream/test-utils). The musl builds
# of native packages (Next.js SWC, ...) are removed afterwards: the base image is Debian (glibc), so
# they can never load (the lockfile records no libc field, so `pnpm install --libc` cannot skip them).
# Only this stage's final file tree is copied into the runtime stage below, so nothing deleted here
# costs a layer.
# Runtime needs that look like dev tools are real dependencies on purpose: the Prisma CLI runs
# `migrate deploy` in the migrate service (apps/api `prisma`), Next.js loads next.config.ts with
# its own SWC binary and optimises images with sharp (both dependencies of `next`).
FROM build AS runtime-files
RUN find . -name node_modules -type d -prune -exec rm -rf {} + \
 && rm -rf .turbo apps/*/.turbo packages/*/.turbo apps/*/.next/cache \
 && find . -name '*.tsbuildinfo' -delete
RUN --mount=type=cache,id=dream-petroleum-platform-pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile --prefer-offline --prod \
      --filter @dream/api --filter @dream/web-bv --filter @dream/web-corporate \
      --filter @dream/admin --filter @dream/contracts --filter @dream/ui \
 && rm -rf node_modules/.pnpm/*-linux-*-musl@*
# Next.js writes its image/ISR cache under .next/cache at runtime: the directories stay, owned by
# the node user (the rest of the tree keeps root as owner, read-only for the services).
RUN mkdir -p apps/web-bv/.next/cache apps/web-corporate/.next/cache apps/admin/.next/cache \
 && chown -R node:node apps/web-bv/.next apps/web-corporate/.next apps/admin/.next

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=runtime-files /repo /repo
# CRM-EMAIL-UX (ADR-032 D26): the protected e-mail key store. A named volume is mounted here on
# the API only; created empty by the image with the node user as owner (0700), so the volume takes
# that owner on first mount and the API can write its key file, and nothing else in the image can.
RUN mkdir -p /data/media && chown node:node /data/media && chmod 700 /data/media \
 && mkdir -p /run/dp-secrets/email && chown -R node:node /run/dp-secrets \
 && chmod 700 /run/dp-secrets /run/dp-secrets/email
USER node
