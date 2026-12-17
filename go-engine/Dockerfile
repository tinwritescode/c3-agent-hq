# syntax=docker/dockerfile:1

# Stage 1: Build static Go engine binary (stdlib HTTP + pgx/v5 streaming exporter & SKIP LOCKED worker)
FROM golang:alpine AS builder
WORKDIR /src
ENV GOTOOLCHAIN=auto

COPY go.mod go.sum ./
RUN go mod download

COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/c3-go-engine ./cmd/engine

# Stage 2: Minimal distroless runtime (~15MB total image, non-root, fast Railway Serverless cold-start)
FROM gcr.io/distroless/static-debian12:nonroot
WORKDIR /app
COPY --from=builder /out/c3-go-engine /app/c3-go-engine

ENV APP_ENV=production \
    ADDR=:8081 \
    DB_MIN_CONNS=0 \
    DB_MAX_CONNS=5 \
    DB_MAX_CONN_IDLE_TIME=2m \
    WORKER_CONCURRENCY=2 \
    WORKER_POLL_INTERVAL=500ms

EXPOSE 8081
USER nonroot:nonroot
ENTRYPOINT ["/app/c3-go-engine"]
