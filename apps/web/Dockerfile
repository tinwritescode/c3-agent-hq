# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/web/Dockerfile .

# Stage 1: Install with Bun and build with Node, as CI does
FROM node:24-alpine AS builder
COPY --from=oven/bun:1-alpine /usr/local/bin/bun /usr/local/bin/
WORKDIR /src

COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY --parents apps/*/package.json libs/*/package.json ./
RUN bun install --frozen-lockfile --filter @c3/web

COPY libs/ ./libs/
COPY apps/web/ ./apps/web/
WORKDIR /src/apps/web
RUN bun run build

# Stage 2: The Nitro server, which bundles its dependencies
FROM node:24-alpine AS runtime
WORKDIR /app

COPY --from=builder /src/apps/web/.output ./

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000
USER node
ENTRYPOINT ["node", "server/index.mjs"]
