package exporter

import (
	"context"
	"encoding/csv"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type fakeRowStream struct {
	records []NoteRecord
	idx     int
	iterErr error
	closed  bool
}

func (f *fakeRowStream) Next() bool {
	if f.idx >= len(f.records) {
		return false
	}
	f.idx++
	return true
}

func (f *fakeRowStream) Scan(dest ...any) error {
	rec := f.records[f.idx-1]
	*(dest[0].(*string)) = rec.ID
	*(dest[1].(*string)) = rec.OwnerID
	*(dest[2].(*string)) = rec.Title
	*(dest[3].(*string)) = rec.Body
	*(dest[4].(*int32)) = rec.Version
	*(dest[5].(*time.Time)) = rec.CreatedAt
	*(dest[6].(*time.Time)) = rec.UpdatedAt
	return nil
}

func (f *fakeRowStream) Err() error { return f.iterErr }
func (f *fakeRowStream) Close()     { f.closed = true }

type fakeStore struct {
	stream    *fakeRowStream
	queryErr  error
	lastOwner string
}

func (s *fakeStore) QueryNotesByOwner(_ context.Context, ownerID string) (RowStream, error) {
	s.lastOwner = ownerID
	if s.queryErr != nil {
		return nil, s.queryErr
	}
	return s.stream, nil
}

func TestExportHandlerStreamsRFC4180CSV(t *testing.T) {
	created := time.Date(2026, 12, 17, 13, 0, 0, 123456000, time.UTC)
	stream := &fakeRowStream{
		records: []NoteRecord{
			{
				ID:        "550e8400-e29b-41d4-a716-446655440000",
				OwnerID:   "user-a",
				Title:     `Hello, "Go" Engine`,
				Body:      "Line 1\nLine 2",
				Version:   2,
				CreatedAt: created,
				UpdatedAt: created,
			},
		},
	}
	store := &fakeStore{stream: stream}
	handler := NewHandler(store, slog.New(slog.NewTextHandler(io.Discard, nil)))

	req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id=user-a", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if store.lastOwner != "user-a" {
		t.Fatalf("expected owner user-a, got %q", store.lastOwner)
	}
	if !stream.closed {
		t.Fatalf("expected row stream to be closed")
	}
	if got := rec.Header().Get("X-Export-Engine"); got != "go" {
		t.Fatalf("expected X-Export-Engine=go, got %q", got)
	}

	parsed, err := csv.NewReader(strings.NewReader(rec.Body.String())).ReadAll()
	if err != nil {
		t.Fatalf("failed to parse streamed CSV: %v", err)
	}
	if len(parsed) != 2 {
		t.Fatalf("expected 2 CSV rows (header + 1 note), got %d", len(parsed))
	}
	if parsed[0][0] != "id" || parsed[0][6] != "updated_at" {
		t.Fatalf("unexpected CSV header: %v", parsed[0])
	}
	if parsed[1][2] != `Hello, "Go" Engine` || parsed[1][3] != "Line 1\nLine 2" || parsed[1][4] != "2" {
		t.Fatalf("unexpected CSV record: %v", parsed[1])
	}
	if parsed[1][5] != "2026-12-17T13:00:00.123456Z" {
		t.Fatalf("expected RFC3339Nano UTC timestamp, got %q", parsed[1][5])
	}
}

func TestExportHandlerValidationAndErrors(t *testing.T) {
	silent := slog.New(slog.NewTextHandler(io.Discard, nil))

	t.Run("missing owner_id returns 400 problem+json", func(t *testing.T) {
		handler := NewHandler(&fakeStore{}, silent)
		req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400, got %d", rec.Code)
		}
	})

	t.Run("db query failure returns 500 before writing CSV headers", func(t *testing.T) {
		handler := NewHandler(&fakeStore{queryErr: errors.New("connection lost")}, silent)
		req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id=demo", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("expected 500, got %d", rec.Code)
		}
		if rec.Header().Get("Content-Type") != "application/problem+json" {
			t.Fatalf("expected problem+json, got %q", rec.Header().Get("Content-Type"))
		}
		if strings.Contains(rec.Body.String(), "connection lost") {
			t.Fatalf("internal db error leaked to response: %s", rec.Body.String())
		}
	})
}
