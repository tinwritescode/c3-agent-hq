package server

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func silentLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestServerHealthzAuthWakeAndRequestID(t *testing.T) {
	var wakes atomic.Int32
	exportStub := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Export-Engine", "go")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("id,title\n"))
	})

	h := NewHandler(Options{
		InternalSecret: "test-internal-secret-value",
		ExportHandler:  exportStub,
		OnWakeImports:  func() { wakes.Add(1) },
		Log:            silentLogger(),
	})

	t.Run("public healthz returns 200 and generates request id", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if rec.Header().Get(HeaderRequestID) == "" {
			t.Fatalf("expected generated %s header", HeaderRequestID)
		}
		if !strings.Contains(rec.Body.String(), `"engine":"go"`) {
			t.Fatalf("unexpected body: %s", rec.Body.String())
		}
	})

	t.Run("rejects internal endpoints with missing or wrong secret", func(t *testing.T) {
		for _, secret := range []string{"", "wrong-secret"} {
			req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id=demo", nil)
			if secret != "" {
				req.Header.Set(HeaderInternalSecret, secret)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)

			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("secret=%q: expected 401, got %d", secret, rec.Code)
			}
			if rec.Header().Get("Content-Type") != "application/problem+json" {
				t.Fatalf("expected application/problem+json, got %q", rec.Header().Get("Content-Type"))
			}
		}
	})

	t.Run("propagates X-Request-Id and invokes export with valid secret", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id=demo", nil)
		req.Header.Set(HeaderInternalSecret, "test-internal-secret-value")
		req.Header.Set(HeaderRequestID, "req-correlate-123")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", rec.Code)
		}
		if got := rec.Header().Get(HeaderRequestID); got != "req-correlate-123" {
			t.Fatalf("expected propagated request id, got %q", got)
		}
	})

	t.Run("wake endpoint returns 202 and signals worker", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/internal/imports/wake", nil)
		req.Header.Set(HeaderInternalSecret, "test-internal-secret-value")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusAccepted {
			t.Fatalf("expected 202, got %d", rec.Code)
		}
		if wakes.Load() != 1 {
			t.Fatalf("expected 1 wake invocation, got %d", wakes.Load())
		}
	})

	t.Run("recovers panics cleanly as 500 RFC 9457 problem details", func(t *testing.T) {
		panicking := NewHandler(Options{
			InternalSecret: "test-internal-secret-value",
			ExportHandler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
				panic("boom")
			}),
			Log: silentLogger(),
		})
		req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id=demo", nil)
		req.Header.Set(HeaderInternalSecret, "test-internal-secret-value")
		rec := httptest.NewRecorder()
		panicking.ServeHTTP(rec, req)

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("expected 500, got %d", rec.Code)
		}
		if strings.Contains(rec.Body.String(), "boom") {
			t.Fatalf("panic detail leaked in response body: %s", rec.Body.String())
		}
	})
}
