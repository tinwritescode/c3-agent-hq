.PHONY: up down db-tools docs docs-build prisma-gen prisma-check test typecheck fmt fmt-check lint ci run build parity

up:
	docker compose up -d

down:
	docker compose down

db-tools:
	docker compose --profile tools up -d

docs:
	bun run --cwd web dev

docs-build:
	bun run --cwd web build

prisma-gen:
	bunx prisma generate

prisma-check:
	bunx prisma validate

test:
	bun test

typecheck:
	bun run typecheck

fmt:
	bun run fmt

fmt-check:
	bun run fmt:check

lint:
	bun run check

build:
	bun run build

parity:
	bun run prove:parity

ci: prisma-gen fmt-check lint typecheck prisma-check test build docs-build

run:
	bun run start
