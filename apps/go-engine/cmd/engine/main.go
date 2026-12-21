package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tinwritescode/c3-nest/go-engine/internal/config"
	"github.com/tinwritescode/c3-nest/go-engine/internal/exporter"
	"github.com/tinwritescode/c3-nest/go-engine/internal/importer"
	"github.com/tinwritescode/c3-nest/go-engine/internal/server"
)

// Composition Root for the C3 NestJS Hybrid Go Engine.
//
// Runs two production offload patterns side-by-side in one minimal (~15MB) binary:
//  1. Sync streaming RPC:   GET /internal/notes/export.csv (O(1) memory pgx -> CSV stream)
//  2. Async outbox worker:  Postgres FOR UPDATE SKIP LOCKED + pgx.CopyFrom bulk note importer
//     (with POST /internal/imports/wake for instant Railway Serverless wake-up).
func main() {
	cfg, err := config.Load()
	if err != nil {
		slog.Error("failed to load go-engine config", "err", err)
		os.Exit(1)
	}

	log := newLogger(cfg.IsProduction())

	rootCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := openPool(rootCtx, cfg)
	if err != nil {
		log.Error("failed to connect to postgresql", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	log.Info("connected to postgresql",
		"max_conns", cfg.DBMaxConns,
		"min_conns", cfg.DBMinConns,
	)

	var (
		worker   *importer.Worker
		workerWG sync.WaitGroup
		wakeFn   func()
	)
	if cfg.WorkerEnabled {
		worker = importer.NewWorker(importer.Options{
			Pool:            pool,
			Log:             log.With("module", "importer"),
			Concurrency:     cfg.WorkerConcurrency,
			PollInterval:    cfg.WorkerPollEvery,
			StaleJobTimeout: cfg.StaleJobTimeout,
		})
		wakeFn = worker.Wake
		workerWG.Add(1)
		go func() {
			defer workerWG.Done()
			worker.Run(rootCtx)
		}()
	}

	exportHandler := exporter.NewHandler(
		exporter.NewPGNoteStore(pool),
		log.With("module", "exporter"),
	)

	httpSrv := &http.Server{
		Addr:              cfg.ListenAddr(),
		Handler:           server.NewHandler(server.Options{InternalSecret: cfg.InternalSecret, ExportHandler: exportHandler, OnWakeImports: wakeFn, Log: log}),
		ReadHeaderTimeout: cfg.ReadTimeout,
		ReadTimeout:       cfg.ReadTimeout,
		WriteTimeout:      cfg.WriteTimeout,
		IdleTimeout:       cfg.IdleTimeout,
	}

	ln, err := net.Listen("tcp", cfg.ListenAddr())
	if err != nil {
		log.Error("go-engine failed to listen", "addr", cfg.ListenAddr(), "err", err)
		stop()
		workerWG.Wait()
		os.Exit(1)
	}

	errCh := make(chan error, 1)
	go func() {
		log.Info("go-engine listening",
			"addr", ln.Addr().String(),
			"worker_enabled", cfg.WorkerEnabled,
			"worker_concurrency", cfg.WorkerConcurrency,
		)
		if serveErr := httpSrv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
		}
		close(errCh)
	}()

	select {
	case serveErr := <-errCh:
		if serveErr != nil {
			log.Error("go-engine http server failed", "err", serveErr)
			stop()
			workerWG.Wait()
			os.Exit(1)
		}
	case <-rootCtx.Done():
		log.Info("go-engine shutting down")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
		defer cancel()
		if err := httpSrv.Shutdown(shutdownCtx); err != nil {
			log.Error("go-engine http shutdown timed out", "err", err)
		}
		workerWG.Wait()
	}
}

func newLogger(isProd bool) *slog.Logger {
	opts := &slog.HandlerOptions{Level: slog.LevelInfo}
	if !isProd {
		opts.Level = slog.LevelDebug
		return slog.New(slog.NewTextHandler(os.Stdout, opts))
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, opts))
}

func openPool(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, err
	}
	poolCfg.MaxConns = cfg.DBMaxConns
	poolCfg.MinConns = cfg.DBMinConns
	poolCfg.MaxConnLifetime = cfg.DBMaxConnLifetime
	poolCfg.MaxConnIdleTime = cfg.DBMaxConnIdleTime
	poolCfg.ConnConfig.ConnectTimeout = cfg.DBConnectTimeout

	connectCtx, cancel := context.WithTimeout(ctx, cfg.DBConnectTimeout)
	defer cancel()

	pool, err := pgxpool.NewWithConfig(connectCtx, poolCfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(connectCtx); err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}
