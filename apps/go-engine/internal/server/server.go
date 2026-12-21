package server

import (
	"crypto/subtle"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	HeaderRequestID      = "X-Request-Id"
	HeaderInternalSecret = "X-Internal-Secret"
)

// Options wires the internal Go engine HTTP routes behind narrow seams.
type Options struct {
	InternalSecret string
	ExportHandler  http.Handler
	OnWakeImports  func()
	Log            *slog.Logger
}

// NewHandler constructs the Go engine HTTP mux with:
//   - GET /healthz                       (public liveness probe for container hosts / Docker)
//   - GET /internal/notes/export.csv     (sync streaming CSV export, protected by X-Internal-Secret)
//   - POST /internal/imports/wake        (Serverless-friendly worker nudge, protected by X-Internal-Secret)
func NewHandler(opts Options) http.Handler {
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			writeProblem(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodHead {
			return
		}
		_, _ = w.Write([]byte(`{"status":"ok","engine":"go"}`))
	})

	if opts.ExportHandler != nil {
		mux.Handle("/internal/notes/export.csv", requireInternalSecret(opts.InternalSecret, opts.ExportHandler))
	}

	wakeHandler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeProblem(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if opts.OnWakeImports != nil {
			opts.OnWakeImports()
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte(`{"status":"accepted"}`))
	})
	mux.Handle("/internal/imports/wake", requireInternalSecret(opts.InternalSecret, wakeHandler))

	return withRequestIDAndLogging(log, mux)
}

func requireInternalSecret(expected string, next http.Handler) http.Handler {
	expectedBytes := []byte(expected)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		provided := r.Header.Get(HeaderInternalSecret)
		if len(expectedBytes) == 0 || subtle.ConstantTimeCompare([]byte(provided), expectedBytes) != 1 {
			writeProblem(w, http.StatusUnauthorized, "missing or invalid internal engine secret")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

func (sr *statusRecorder) WriteHeader(code int) {
	if sr.wroteHeader {
		return
	}
	sr.status = code
	sr.wroteHeader = true
	sr.ResponseWriter.WriteHeader(code)
}

func (sr *statusRecorder) Write(p []byte) (int, error) {
	if !sr.wroteHeader {
		sr.WriteHeader(http.StatusOK)
	}
	return sr.ResponseWriter.Write(p)
}

func (sr *statusRecorder) Flush() {
	if f, ok := sr.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (sr *statusRecorder) Unwrap() http.ResponseWriter {
	return sr.ResponseWriter
}

func withRequestIDAndLogging(log *slog.Logger, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqID := strings.TrimSpace(r.Header.Get(HeaderRequestID))
		if reqID == "" {
			reqID = uuid.NewString()
		}
		w.Header().Set(HeaderRequestID, reqID)

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		defer func() {
			if recovered := recover(); recovered != nil {
				log.Error("panic recovered in go-engine http handler",
					"request_id", reqID,
					"method", r.Method,
					"path", r.URL.Path,
					"panic", recovered,
				)
				if !rec.wroteHeader {
					writeProblem(rec, http.StatusInternalServerError, "internal server error")
				}
			}
			latencyMs := float64(time.Since(start).Microseconds()) / 1000.0
			attrs := []any{
				"method", r.Method,
				"path", r.URL.Path,
				"status", rec.status,
				"latency_ms", latencyMs,
				"request_id", reqID,
			}
			if rec.status >= http.StatusInternalServerError {
				log.Error("go-engine http request", attrs...)
			} else {
				log.Info("go-engine http request", attrs...)
			}
		}()

		next.ServeHTTP(rec, r)
	})
}

func writeProblem(w http.ResponseWriter, status int, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"title":  http.StatusText(status),
		"status": status,
		"detail": detail,
	})
}
