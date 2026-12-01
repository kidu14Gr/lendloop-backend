# syntax=docker/dockerfile:1.7
# LendLoop API images.
#   docker build .                  → runtime image (default, last stage)
#   docker build --target migrate . → one-off image that applies DB migrations
# Multi-stage: dev dependencies and build tools never reach the runtime image.

ARG NODE_VERSION=24-alpine

# ── 1. All dependencies (cached unless lockfile/schema changes) ───────────────
FROM node:${NODE_VERSION} AS deps
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# postinstall runs `prisma generate`, which needs the schema copied above.
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# ── 2. Build ─────────────────────────────────────────────────────────────────
FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# ── 3. Production dependencies only ──────────────────────────────────────────
FROM node:${NODE_VERSION} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: postinstall needs the Prisma CLI (a dev dependency); the
# client is already generated and compiled into dist/ by the build stage.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# ── 4. Migration runner (run once per deploy, before the API) ────────────────
# Built from `build` so the seed (`npx prisma db seed`) can reuse the app's
# validation schemas in src/.
FROM build AS migrate
ENV NODE_ENV=production
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

# ── 5. Runtime ───────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS runtime
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app

# tini: correct signal forwarding (graceful SIGTERM shutdown) and zombie reaping.
RUN apk add --no-cache tini

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/dist ./dist

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health/live" >/dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/main.js"]
