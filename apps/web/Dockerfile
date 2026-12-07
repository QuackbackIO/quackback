# syntax=docker/dockerfile:1

# ============================================================================
# Quackback Docker Build
#
# Features:
#   - Auto-runs migrations on startup (like Grafana, Metabase)
#   - Optional demo data with SEED_DATABASE=true. The seed creates sample
#     content and a demo admin with a publicly known password, so it is never
#     for a real install. This image runs with NODE_ENV=production, where the
#     seed refuses to run unless SEED_ALLOW_PRODUCTION=true is also set.
#
# Example:
#   docker build -t quackback -f apps/web/Dockerfile .
#   docker run -e DATABASE_URL=... quackback
#
# Throwaway demo only:
#   docker run -e DATABASE_URL=... -e SEED_DATABASE=true \
#     -e SEED_ALLOW_PRODUCTION=true quackback
# ============================================================================

# Base image with Bun
FROM oven/bun:1.4.0 AS base
WORKDIR /app

# ============================================================================
# Builder stage - install deps and build
# ============================================================================
FROM base AS builder

WORKDIR /app

# Copy source files
COPY package.json bun.lock tsconfig.json ./
COPY apps/web ./apps/web
COPY packages ./packages
COPY scripts ./scripts

# Install all dependencies (including devDependencies for build)
ENV HUSKY=0
RUN bun install --frozen-lockfile

# Set build-time environment
ENV NODE_ENV=production

# Build the widget bundle first — apps/web imports packages/widget/dist/browser.js
# via a Vite ?raw import, so the file must exist before the TanStack Start build runs.
RUN bun run --filter @quackback/widget build

# Build the TanStack Start application
WORKDIR /app/apps/web
RUN bun run build

# Patch Nitro's lazy SSR loading: Nitro wraps the SSR renderer chunk in
# `defineLazyEventHandler(() => import("./_chunks/ssr-renderer.mjs"))` which
# only fires the import when the FIRST request arrives. That puts ~200ms of
# module evaluation + ~1s of dependency cold-start on the critical path of
# every cold start.
#
# Inject an unconditional `import("./_chunks/ssr-renderer.mjs")` right after
# the lazy handler is declared. Bun fires the import as a side effect; by the
# time Knative finishes its pod-readiness propagation (~1s) and forwards
# the buffered request, the SSR module is already in V8's module cache
# and the lazy handler resolves synchronously. Top-level await (TLA)
# would also work but delays the TCP listen — losing the parallelism
# between Bun module load and Knative routing setup.
#
# The trailing grep turns a silent no-op into a loud build failure: if a
# future Nitro upgrade reshapes the server entry again, the image build
# fails here instead of shipping without the pre-warm.
RUN sed -i 's|defineLazyEventHandler(() => import("./_chunks/ssr-renderer.mjs"));|defineLazyEventHandler(() => import("./_chunks/ssr-renderer.mjs"));\nimport("./_chunks/ssr-renderer.mjs").catch(() => {});|' /app/apps/web/.output/server/index.mjs && grep -q 'ssr-renderer.mjs").catch' /app/apps/web/.output/server/index.mjs

# Bundle the migration script so the runner doesn't need /app/node_modules.
# The CLI entrypoint at packages/db/src/migrate.ts pulls in dotenv + drizzle-orm
# + postgres + a few node builtins. `bun build --target=bun --bundle` rolls all
# of that into one .mjs the runner can execute with no installed deps. This
# drops the production image from ~2 GB to ~150 MB.
WORKDIR /app
RUN bun build packages/db/src/migrate.ts \
    --target=bun \
    --bundle \
    --outfile=/tmp/migrate.mjs && \
    bun build packages/db/src/seed.ts \
    --target=bun \
    --bundle \
    --outfile=/tmp/seed.mjs

# The fleet migrator, bundled the same way and for a stronger reason: under
# pooled tenancy it is a role of this image, not a developer script. It reads
# the control registry, claims the workspaces behind their target version and
# migrates each one, and a release rollout invokes it between the schema step
# and the deploy step. Left out of the image, `QUACKBACK_ROLE=migrator` is a
# role nothing can actually run, and the migrate-then-deploy gate has no first
# half — the whole point of building one artifact is that it carries every role
# the fleet needs.
#
# It pulls in `apps/web/src/lib/server/**`, so it is bundled from the repo root
# where the `@/` tsconfig path resolves.
RUN bun build apps/web/scripts/fleet-migrator.ts \
    --target=bun \
    --bundle \
    --outfile=/tmp/fleet-migrator.mjs

# ============================================================================
# Production runner
# ============================================================================
FROM oven/bun:1.4.0-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

# Create non-root user for security (alpine uses addgroup/adduser, not groupadd/useradd)
RUN addgroup -S -g 1001 nodejs && \
    adduser -S -u 1001 -G nodejs quackback

# Copy the built server bundle (self-contained — Nitro inlines all runtime deps)
COPY --from=builder --chown=quackback:nodejs /app/apps/web/.output ./.output

# Copy the bundled migration script + drizzle SQL files. The bundle is a
# single self-contained .mjs (no node_modules required); the SQL files are
# read at runtime by drizzle's migrator.
COPY --from=builder --chown=quackback:nodejs /tmp/migrate.mjs ./migrate.mjs
COPY --from=builder --chown=quackback:nodejs /tmp/seed.mjs ./seed.mjs
COPY --from=builder --chown=quackback:nodejs /tmp/fleet-migrator.mjs ./fleet-migrator.mjs
COPY --from=builder --chown=quackback:nodejs /app/packages/db/drizzle ./drizzle

# Copy entrypoint script
COPY --chown=quackback:nodejs apps/web/docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh

# Create writable directories for Bun runtime
RUN mkdir -p /app/.cache && chown -R quackback:nodejs /app/.cache

# Switch to non-root user
USER quackback

# Set Bun's cache directory to a writable location
ENV BUN_INSTALL_CACHE_DIR=/app/.cache

# Migrations folder location (consumed by migrate.mjs via MIGRATIONS_FOLDER env)
ENV MIGRATIONS_FOLDER=/app/drizzle

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Default behavior: run migrations on startup. K8s deployments should set
# SKIP_MIGRATIONS=true and run migrations from a pre-upgrade Helm hook Job
# instead — that way cold starts don't wait on a DB round-trip.
ENTRYPOINT ["./docker-entrypoint.sh"]
