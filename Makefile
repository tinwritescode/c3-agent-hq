.PHONY: up down db-tools hybrid-up docs docs-build prisma-gen prisma-check test typecheck fmt fmt-check lint ci run build parity go-run go-test go-vet go-build

up:
	docker compose up -d

down:
	docker compose down

db-tools:
	docker compose --profile tools up -d

hybrid-up:
	docker compose --profile hybrid up -d --build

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

go-run:
	cd go-engine && go run ./cmd/engine

go-vet:
	cd go-engine && go vet ./...

go-test:
	cd go-engine && go test -race ./...

go-build:
	cd go-engine && go build -o /dev/null ./cmd/engine

ci: prisma-gen fmt-check lint typecheck prisma-check test build go-vet go-test go-build docs-build

run:
	bun run start
