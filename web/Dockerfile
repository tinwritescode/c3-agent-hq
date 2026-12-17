# syntax=docker/dockerfile:1

# Stage 1: Build static Astro Starlight interactive docs site + Pagefind search index
FROM oven/bun:1-alpine AS builder
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . ./
ARG PUBLIC_SITE_URL=https://c3.tinwritescode.xyz
ENV PUBLIC_SITE_URL=${PUBLIC_SITE_URL}
ARG PUBLIC_API_URL=http://localhost:8080
ENV PUBLIC_API_URL=${PUBLIC_API_URL}
RUN bun run build

# Stage 2: Ultra-lightweight Caddy static file server (~5MB RAM, fast Serverless cold-start)
FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=builder /src/dist /srv

ENV PORT=8080
EXPOSE 8080
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
