# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/docs/Dockerfile .

# Stage 1: Build static Astro Starlight interactive docs site + Pagefind search index
FROM oven/bun:1-alpine AS builder
WORKDIR /src
COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY --parents apps/*/package.json libs/*/package.json ./
RUN bun install --frozen-lockfile --filter @c3/docs
COPY apps/docs/ ./apps/docs/
COPY docs/rules/ ./docs/rules/
WORKDIR /src/apps/docs
ARG PUBLIC_SITE_URL=https://c3.tinwritescode.xyz
ENV PUBLIC_SITE_URL=${PUBLIC_SITE_URL}
ARG PUBLIC_API_URL=http://localhost:8080
ENV PUBLIC_API_URL=${PUBLIC_API_URL}
RUN bun run build

# Stage 2: Ultra-lightweight Caddy static file server (~5MB RAM, fast Serverless cold-start)
FROM caddy:2-alpine
COPY apps/docs/Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /src/apps/docs/dist /srv

ENV PORT=8080
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
