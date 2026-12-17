package config

import (
	"strings"
	"testing"
	"time"
)

func mapLookup(vals map[string]string) func(string) (string, bool) {
	return func(key string) (string, bool) {
		v, ok := vals[key]
		return v, ok
	}
}

func TestLoadFromLookupDefaultsAndPortPrecedence(t *testing.T) {
	cfg, err := LoadFromLookup(mapLookup(map[string]string{
		"PORT": "9090",
	}))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.ListenAddr() != ":9090" {
		t.Fatalf("expected :9090 from PORT, got %q", cfg.ListenAddr())
	}
	if cfg.DBMinConns != 0 || cfg.DBMaxConns != 10 {
		t.Fatalf("unexpected pool defaults: min=%d max=%d", cfg.DBMinConns, cfg.DBMaxConns)
	}
	if cfg.WorkerPollEvery != 500*time.Millisecond {
		t.Fatalf("unexpected default poll interval: %v", cfg.WorkerPollEvery)
	}
}

func TestLoadFromLookupRejectsWeakProductionSecret(t *testing.T) {
	cases := []struct {
		name   string
		secret string
	}{
		{"default", DefaultInternalSecret},
		{"short", "too-short"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadFromLookup(mapLookup(map[string]string{
				"APP_ENV":                   "production",
				"GO_ENGINE_INTERNAL_SECRET": tc.secret,
			}))
			if err == nil || !strings.Contains(err.Error(), "GO_ENGINE_INTERNAL_SECRET") {
				t.Fatalf("expected production secret error, got %v", err)
			}
		})
	}
}

func TestLoadFromLookupAcceptsStrongProductionSecret(t *testing.T) {
	cfg, err := LoadFromLookup(mapLookup(map[string]string{
		"APP_ENV":                   "production",
		"GO_ENGINE_INTERNAL_SECRET": "a-very-strong-internal-secret-32-bytes!",
		"WORKER_CONCURRENCY":        "4",
		"WORKER_POLL_INTERVAL":      "250ms",
	}))
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !cfg.IsProduction() || cfg.WorkerConcurrency != 4 || cfg.WorkerPollEvery != 250*time.Millisecond {
		t.Fatalf("unexpected parsed config: %+v", cfg)
	}
}
