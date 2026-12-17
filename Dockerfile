# syntax=docker/dockerfile:1

# Stage 1: Install deps, generate Prisma 7 client, and build Bun runtime bundle
FROM oven/bun:1-alpine AS builder
WORKDIR /src

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY prisma.config.ts tsconfig.json ./
COPY prisma/ ./prisma/
RUN bunx prisma generate

COPY src/ ./src/
RUN bun run build

# Stage 2: Minimal Bun runtime image (non-root, fast cold start, startup auto-migrations)
FROM oven/bun:1-alpine AS runtime
WORKDIR /app

COPY --from=builder /src/dist ./dist
COPY --from=builder /src/prisma ./prisma

ENV APP_ENV=production \
    DB_AUTO_MIGRATE=true \
    DB_MIN_CONNS=0 \
    DB_MAX_CONNS=5 \
    DB_MAX_CONN_IDLE_TIME=2m

EXPOSE 8080
USER bun
ENTRYPOINT ["bun", "dist/main.js"]
