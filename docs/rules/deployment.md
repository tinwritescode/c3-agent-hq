---
title: Deployment
description: Docker images, the compose stack and how a deployed web server reaches the API.
---

These rules cover every app and `docker-compose.yml`.

## image-per-app

Give every app a `Dockerfile` and a `docker-build` target. E2E projects need neither. Build from the repo root, so the image gets the libraries and the one lockfile.

**Reason:** The template must run on any host, not only on Vercel. CI builds the images of affected projects through this target, so a broken one stops the pull request.

**Enforcer:** `test:tools/rules/test/deployment.spec.ts#every app but the E2E tests has a Dockerfile and a docker-build target`, `ci:docker#Build Docker images`

**Bad**

```bash
docker build apps/web
```

**Good**

```json
{ "docker-build": { "command": "docker build -f apps/web/Dockerfile -t c3-nest-web ." } }
```

## compose-is-local

Publish ports in `docker-compose.yml` on `127.0.0.1`, and set `APP_ENV: development` for each of our own services.

**Reason:** The stack signs in anyone who opens it, with secrets that are in the repo. On `127.0.0.1` nobody else on the network can reach it, and `APP_ENV` is how an app knows that those shortcuts are allowed.

**Enforcer:** `test:tools/rules/test/deployment.spec.ts#compose publishes ports on this machine only, each set by a variable`, `test:tools/rules/test/deployment.spec.ts#every service compose builds declares itself local`

**Bad**

```yaml
ports:
  - '3000:3000'
```

**Good**

```yaml
ports:
  - '127.0.0.1:${WEB_PORT:-3000}:3000'
```

## compose-runs-twice

In `docker-compose.yml`, take every port from a variable that `.env.example` lists, and set no `container_name`.

**Reason:** The E2E tests start a stack of their own next to the one you work with. A fixed port or name makes the second one fail.

**Enforcer:** `test:tools/rules/test/deployment.spec.ts#no compose service has a container_name`, `test:tools/rules/test/deployment.spec.ts#.env.example lists every variable of docker-compose.yml`, `ci:compose#Run the E2E tests against the images`

**Bad**

```yaml
postgres:
  container_name: c3-nest-postgres
```

**Good**

```bash
docker compose -p my-second-stack --profile stack up -d --build --wait
```

## one-public-api-address

Set `PUBLIC_API_URL` to the address the browser uses. When the web server needs another one, set `API_INTERNAL_URL` too; never change the client's `baseUrl` on one side only.

**Reason:** The address is part of every query key. With two of them the browser does not find what the server loaded, and asks the API again on every page.

**Enforcer:** `test:apps/web/src/api/server-fetch.spec.ts#sends a request for the public address to the internal one, otherwise unchanged`, `ci:compose#Run the E2E tests against the images`

**Bad**

```yaml
environment:
  PUBLIC_API_URL: http://api:8080
```

**Good**

```yaml
environment:
  PUBLIC_API_URL: http://localhost:8080
  API_INTERNAL_URL: http://api:8080
```

## run-the-vercel-output

Prove a change to the Nitro config or to server startup with `bunx nx run web:build:vercel` and the E2E test that serves its output.

**Reason:** Vercel gets a different server entry than Docker and local runs do. A build that succeeds can still fail on its first request.

**Enforcer:** `test:apps/web-e2e/src/vercel/build-output.spec.ts#the output for Vercel renders the Notes on the server and starts in the browser`

**Bad**

```bash
vercel deploy # to find out whether it works
```

**Good**

```bash
bunx nx run web-e2e:e2e --grep "output for Vercel"
```
