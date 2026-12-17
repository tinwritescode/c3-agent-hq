package exporter

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const flushEveryRows = 256

// NoteRecord represents a single exported row from the shared `notes` table.
type NoteRecord struct {
	ID        string
	OwnerID   string
	Title     string
	Body      string
	Version   int32
	CreatedAt time.Time
	UpdatedAt time.Time
}

// RowStream abstracts a forward-only database row cursor so unit tests can exercise
// streaming CSV generation, cancellation, and error handling without a live DB.
type RowStream interface {
	Next() bool
	Scan(dest ...any) error
	Err() error
	Close()
}

// NoteStore is the narrow consumer-owned seam used by the CSV exporter.
type NoteStore interface {
	QueryNotesByOwner(ctx context.Context, ownerID string) (RowStream, error)
}

// PGNoteStore streams owner-scoped notes directly from PostgreSQL via pgxpool.
type PGNoteStore struct {
	pool *pgxpool.Pool
}

// NewPGNoteStore wraps a pgxpool.Pool behind the narrow NoteStore seam.
func NewPGNoteStore(pool *pgxpool.Pool) *PGNoteStore {
	return &PGNoteStore{pool: pool}
}

func (s *PGNoteStore) QueryNotesByOwner(ctx context.Context, ownerID string) (RowStream, error) {
	rows, err := s.pool.Query(
		ctx,
		`SELECT id::text, owner_id, title, body, version, created_at, updated_at
		 FROM notes
		 WHERE owner_id = $1
		 ORDER BY created_at ASC, id ASC`,
		ownerID,
	)
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// Ensure pgx.Rows satisfies RowStream at compile time.
var _ RowStream = (pgx.Rows)(nil)

// CSVHeaders defines the canonical column order shared with NestJS InProcessNoteExporter.
var CSVHeaders = []string{"id", "owner_id", "title", "body", "version", "created_at", "updated_at"}

// Handler serves `GET /internal/notes/export.csv?owner_id=<id>` as a streaming RFC 4180 CSV.
//
// Memory stays O(1) regardless of row count because rows are scanned from the pgx cursor
// and flushed directly into the HTTP response stream in small batches.
type Handler struct {
	store NoteStore
	log   *slog.Logger
}

// NewHandler creates a streaming CSV export HTTP handler.
func NewHandler(store NoteStore, log *slog.Logger) *Handler {
	if log == nil {
		log = slog.Default()
	}
	return &Handler{store: store, log: log}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeProblem(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	ownerID := strings.TrimSpace(r.URL.Query().Get("owner_id"))
	if ownerID == "" {
		writeProblem(w, http.StatusBadRequest, "owner_id query parameter is required")
		return
	}

	reqID := w.Header().Get("X-Request-Id")
	rows, err := h.store.QueryNotesByOwner(r.Context(), ownerID)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			h.log.Warn("export query canceled", "request_id", reqID, "owner_id", ownerID, "err", err)
			return
		}
		h.log.Error("export query failed", "request_id", reqID, "owner_id", ownerID, "err", err)
		writeProblem(w, http.StatusInternalServerError, "internal server error")
		return
	}
	defer rows.Close()

	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="notes.csv"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Export-Engine", "go")
	w.WriteHeader(http.StatusOK)

	if r.Method == http.MethodHead {
		return
	}

	flusher, canFlush := w.(http.Flusher)
	cw := csv.NewWriter(w)

	if err := cw.Write(CSVHeaders); err != nil {
		h.log.Warn("export header write failed", "request_id", reqID, "err", err)
		return
	}

	var count int
	for rows.Next() {
		var rec NoteRecord
		if err := rows.Scan(
			&rec.ID,
			&rec.OwnerID,
			&rec.Title,
			&rec.Body,
			&rec.Version,
			&rec.CreatedAt,
			&rec.UpdatedAt,
		); err != nil {
			h.log.Error("export row scan failed", "request_id", reqID, "owner_id", ownerID, "err", err)
			return
		}

		record := []string{
			rec.ID,
			rec.OwnerID,
			rec.Title,
			rec.Body,
			strconv.FormatInt(int64(rec.Version), 10),
			rec.CreatedAt.UTC().Format(time.RFC3339Nano),
			rec.UpdatedAt.UTC().Format(time.RFC3339Nano),
		}
		if err := cw.Write(record); err != nil {
			h.log.Warn("export row write failed", "request_id", reqID, "err", err)
			return
		}

		count++
		if count%flushEveryRows == 0 {
			cw.Flush()
			if err := cw.Error(); err != nil {
				h.log.Warn("export stream flush failed", "request_id", reqID, "err", err)
				return
			}
			if canFlush {
				flusher.Flush()
			}
		}
	}

	if err := rows.Err(); err != nil {
		h.log.Error("export cursor iteration failed", "request_id", reqID, "owner_id", ownerID, "err", err)
		return
	}

	cw.Flush()
	if err := cw.Error(); err != nil {
		h.log.Warn("export final flush failed", "request_id", reqID, "err", err)
		return
	}
	if canFlush {
		flusher.Flush()
	}

	h.log.Info("exported notes csv", "request_id", reqID, "owner_id", ownerID, "rows", count)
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
