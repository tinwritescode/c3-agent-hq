# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/api/Dockerfile .

# Stage 1: Install deps, generate Prisma 7 client, and build Bun runtime bundle
FROM oven/bun:1-alpine AS builder
WORKDIR /src

COPY package.json bun.lock bunfig.toml tsconfig.json tsconfig.base.json ./
COPY --parents apps/*/package.json libs/*/package.json ./
RUN bun install --frozen-lockfile --filter @c3/api

WORKDIR /src/apps/api
COPY apps/api/prisma.config.ts apps/api/tsconfig.json ./
COPY apps/api/prisma/ ./prisma/
RUN bunx prisma generate

COPY apps/api/src/ ./src/
RUN bun run build

# Stage 2: Minimal Bun runtime image (non-root, fast cold start, startup auto-migrations)
FROM oven/bun:1-alpine AS runtime
WORKDIR /app

COPY --from=builder /src/apps/api/dist ./dist
COPY --from=builder /src/apps/api/prisma ./prisma

ENV APP_ENV=production \
    DB_AUTO_MIGRATE=true \
    DB_MIN_CONNS=0 \
    DB_MAX_CONNS=5 \
    DB_MAX_CONN_IDLE_TIME=2m

EXPOSE 8080
USER bun
ENTRYPOINT ["bun", "dist/main.js"]
