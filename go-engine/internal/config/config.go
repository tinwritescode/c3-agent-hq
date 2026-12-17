package config

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultAddr              = ":8081"
	DefaultInternalSecret    = "dev-only-internal-secret-change-me"
	MinProductionSecretBytes = 16
)

// Config holds typed runtime settings for the hybrid Go engine.
// Mirrors C3 NestJS env conventions (Railway PORT precedence, Go duration strings,
// serverless-friendly pgxpool defaults with DB_MIN_CONNS=0).
type Config struct {
	AppEnv            string
	Addr              string
	Port              string
	DatabaseURL       string
	InternalSecret    string
	DBMaxConns        int32
	DBMinConns        int32
	DBMaxConnLifetime time.Duration
	DBMaxConnIdleTime time.Duration
	DBConnectTimeout  time.Duration
	ReadTimeout       time.Duration
	WriteTimeout      time.Duration
	IdleTimeout       time.Duration
	ShutdownTimeout   time.Duration
	WorkerEnabled     bool
	WorkerConcurrency int
	WorkerPollEvery   time.Duration
	StaleJobTimeout   time.Duration
}

// Load parses and validates environment variables from the process environment.
func Load() (Config, error) {
	return LoadFromLookup(os.LookupEnv)
}

// LoadFromLookup parses and validates config from a custom lookup function (for deterministic tests).
func LoadFromLookup(lookup func(string) (string, bool)) (Config, error) {
	get := func(key, fallback string) string {
		if v, ok := lookup(key); ok && strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
		return fallback
	}

	parseDur := func(key, fallback string) (time.Duration, error) {
		raw := get(key, fallback)
		d, err := time.ParseDuration(raw)
		if err != nil {
			return 0, fmt.Errorf("invalid duration for %s (%q): %w", key, raw, err)
		}
		return d, nil
	}

	parseInt := func(key string, fallback int) (int, error) {
		raw := get(key, "")
		if raw == "" {
			return fallback, nil
		}
		n, err := strconv.Atoi(raw)
		if err != nil {
			return 0, fmt.Errorf("invalid integer for %s (%q): %w", key, raw, err)
		}
		return n, nil
	}

	parseBool := func(key string, fallback bool) (bool, error) {
		raw := get(key, "")
		if raw == "" {
			return fallback, nil
		}
		switch strings.ToLower(raw) {
		case "true", "1", "yes":
			return true, nil
		case "false", "0", "no":
			return false, nil
		default:
			return false, fmt.Errorf("invalid boolean for %s (%q)", key, raw)
		}
	}

	dbMaxConns, err := parseInt("DB_MAX_CONNS", 10)
	if err != nil {
		return Config{}, err
	}
	dbMinConns, err := parseInt("DB_MIN_CONNS", 0)
	if err != nil {
		return Config{}, err
	}
	workerConcurrency, err := parseInt("WORKER_CONCURRENCY", 2)
	if err != nil {
		return Config{}, err
	}
	workerEnabled, err := parseBool("WORKER_ENABLED", true)
	if err != nil {
		return Config{}, err
	}

	dbMaxConnLifetime, err := parseDur("DB_MAX_CONN_LIFETIME", "1h")
	if err != nil {
		return Config{}, err
	}
	dbMaxConnIdleTime, err := parseDur("DB_MAX_CONN_IDLE_TIME", "2m")
	if err != nil {
		return Config{}, err
	}
	dbConnectTimeout, err := parseDur("DB_CONNECT_TIMEOUT", "10s")
	if err != nil {
		return Config{}, err
	}
	readTimeout, err := parseDur("READ_TIMEOUT", "10s")
	if err != nil {
		return Config{}, err
	}
	writeTimeout, err := parseDur("WRITE_TIMEOUT", "60s")
	if err != nil {
		return Config{}, err
	}
	idleTimeout, err := parseDur("IDLE_TIMEOUT", "60s")
	if err != nil {
		return Config{}, err
	}
	shutdownTimeout, err := parseDur("SHUTDOWN_TIMEOUT", "10s")
	if err != nil {
		return Config{}, err
	}
	workerPollEvery, err := parseDur("WORKER_POLL_INTERVAL", "500ms")
	if err != nil {
		return Config{}, err
	}
	staleJobTimeout, err := parseDur("STALE_JOB_TIMEOUT", "5m")
	if err != nil {
		return Config{}, err
	}

	cfg := Config{
		AppEnv:            get("APP_ENV", "development"),
		Addr:              get("ADDR", DefaultAddr),
		Port:              get("PORT", ""),
		DatabaseURL:       get("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/c3?sslmode=disable"),
		InternalSecret:    get("GO_ENGINE_INTERNAL_SECRET", DefaultInternalSecret),
		DBMaxConns:        int32(dbMaxConns),
		DBMinConns:        int32(dbMinConns),
		DBMaxConnLifetime: dbMaxConnLifetime,
		DBMaxConnIdleTime: dbMaxConnIdleTime,
		DBConnectTimeout:  dbConnectTimeout,
		ReadTimeout:       readTimeout,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       idleTimeout,
		ShutdownTimeout:   shutdownTimeout,
		WorkerEnabled:     workerEnabled,
		WorkerConcurrency: workerConcurrency,
		WorkerPollEvery:   workerPollEvery,
		StaleJobTimeout:   staleJobTimeout,
	}

	if cfg.DBMaxConns < 1 {
		return Config{}, errors.New("DB_MAX_CONNS must be >= 1")
	}
	if cfg.DBMinConns < 0 || cfg.DBMinConns > cfg.DBMaxConns {
		return Config{}, errors.New("DB_MIN_CONNS must be between 0 and DB_MAX_CONNS")
	}
	if cfg.WorkerEnabled && cfg.WorkerConcurrency < 1 {
		return Config{}, errors.New("WORKER_CONCURRENCY must be >= 1 when WORKER_ENABLED=true")
	}
	if cfg.WorkerPollEvery < 10*time.Millisecond {
		return Config{}, errors.New("WORKER_POLL_INTERVAL must be >= 10ms")
	}
	if cfg.IsProduction() {
		if cfg.InternalSecret == "" ||
			cfg.InternalSecret == DefaultInternalSecret ||
			len(cfg.InternalSecret) < MinProductionSecretBytes {
			return Config{}, fmt.Errorf(
				"GO_ENGINE_INTERNAL_SECRET must be set to a strong secret of at least %d bytes in production",
				MinProductionSecretBytes,
			)
		}
	}

	return cfg, nil
}

// IsProduction returns true when APP_ENV is "production".
func (c Config) IsProduction() bool {
	return c.AppEnv == "production"
}

// ListenAddr resolves the TCP bind address, giving PaaS-injected PORT precedence
// when ADDR has not been explicitly customized.
func (c Config) ListenAddr() string {
	if c.Port != "" && (c.Addr == "" || c.Addr == DefaultAddr) {
		return ":" + c.Port
	}
	if c.Addr == "" {
		return DefaultAddr
	}
	return c.Addr
}
