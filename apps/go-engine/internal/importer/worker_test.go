package importer

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/tinwritescode/c3-nest/go-engine/internal/exporter"
)

func TestParseAndValidateItems(t *testing.T) {
	validJSON := []byte(`[{"title":"  Hello 🚀 ","body":"  world \n "}]`)
	items, err := ParseAndValidateItems(validJSON)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(items) != 1 || items[0].Title != "Hello 🚀" || items[0].Body != "world" {
		t.Fatalf("unexpected validated items: %+v", items)
	}

	// Exactly 120 Unicode runes (multi-byte UTF-8) must succeed.
	runeTitle := strings.Repeat("á", MaxNoteTitleRunes)
	raw, _ := json.Marshal([]ImportItem{{Title: runeTitle, Body: ""}})
	if _, err := ParseAndValidateItems(raw); err != nil {
		t.Fatalf("expected 120 Unicode runes to pass, got %v", err)
	}

	// 121 Unicode runes must fail.
	tooLong, _ := json.Marshal([]ImportItem{{Title: runeTitle + "x", Body: ""}})
	if _, err := ParseAndValidateItems(tooLong); err == nil {
		t.Fatalf("expected >120 Unicode runes to fail")
	}

	if _, err := ParseAndValidateItems([]byte(`[]`)); err == nil {
		t.Fatalf("expected empty batch to fail")
	}
}

func applyRepoMigrations(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	// Prisma migrations are owned by the API project (apps/api).
	migrationsDir := filepath.Join("..", "..", "..", "api", "prisma", "migrations")
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		t.Fatalf("read migrations dir %s: %v", migrationsDir, err)
	}
	var dirs []string
	for _, e := range entries {
		if e.IsDir() {
			dirs = append(dirs, e.Name())
		}
	}
	sort.Strings(dirs)
	for _, dir := range dirs {
		sqlBytes, err := os.ReadFile(filepath.Join(migrationsDir, dir, "migration.sql"))
		if err != nil {
			t.Fatalf("read migration %s: %v", dir, err)
		}
		if _, err := pool.Exec(ctx, string(sqlBytes)); err != nil {
			t.Fatalf("apply migration %s: %v", dir, err)
		}
	}
}

func TestWorkerAndExporterPostgreSQLIntegration(t *testing.T) {
	dbURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("connect pgxpool: %v", err)
	}
	defer pool.Close()

	applyRepoMigrations(t, ctx, pool)

	ownerA := "go-worker-test-a-" + uuid.NewString()
	ownerB := "go-worker-test-b-" + uuid.NewString()
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM notes WHERE owner_id IN ($1, $2)`, ownerA, ownerB)
		_, _ = pool.Exec(context.Background(), `DELETE FROM note_import_jobs WHERE owner_id IN ($1, $2)`, ownerA, ownerB)
	}()

	// Enqueue 3 jobs: valid batch for ownerA (20 rows), stale processing job for ownerB (5 rows), invalid payload job.
	jobA := uuid.New()
	itemsA := make([]ImportItem, 20)
	for i := range itemsA {
		itemsA[i] = ImportItem{Title: "Imported A", Body: "Line 1, \"quoted\"\nLine 2"}
	}
	payloadA, _ := json.Marshal(itemsA)
	if _, err := pool.Exec(ctx,
		`INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items) VALUES ($1, $2, 'pending', $3::jsonb, $4)`,
		jobA, ownerA, string(payloadA), len(itemsA),
	); err != nil {
		t.Fatalf("insert jobA: %v", err)
	}

	jobStale := uuid.New()
	payloadB, _ := json.Marshal([]ImportItem{
		{Title: "Recovered 1", Body: "ok"},
		{Title: "Recovered 2", Body: "ok"},
	})
	if _, err := pool.Exec(ctx,
		`INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items, started_at)
		 VALUES ($1, $2, 'processing', $3::jsonb, 2, NOW() - INTERVAL '10 minutes')`,
		jobStale, ownerB, string(payloadB),
	); err != nil {
		t.Fatalf("insert jobStale: %v", err)
	}

	jobBad := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items) VALUES ($1, $2, 'pending', '[]'::jsonb, 0)`,
		jobBad, ownerA,
	); err != nil {
		t.Fatalf("insert jobBad: %v", err)
	}

	worker := NewWorker(Options{
		Pool:            pool,
		Log:             slog.New(slog.NewTextHandler(io.Discard, nil)),
		Concurrency:     2,
		PollInterval:    50 * time.Millisecond,
		StaleJobTimeout: time.Minute,
	})

	recovered, err := worker.RecoverStaleJobs(ctx)
	if err != nil {
		t.Fatalf("recover stale jobs: %v", err)
	}
	if recovered < 1 {
		t.Fatalf("expected >= 1 recovered stale job, got %d", recovered)
	}

	// Drain all queued jobs via concurrent ProcessNext calls.
	for i := 0; i < 10; i++ {
		processed, err := worker.ProcessNext(ctx)
		if err != nil {
			t.Fatalf("ProcessNext error: %v", err)
		}
		if !processed {
			break
		}
	}

	var statusA, statusB, statusBad, errBad string
	var countA, countB int
	if err := pool.QueryRow(ctx, `SELECT status, imported_count FROM note_import_jobs WHERE id = $1`, jobA).Scan(&statusA, &countA); err != nil {
		t.Fatalf("query jobA: %v", err)
	}
	if statusA != "completed" || countA != 20 {
		t.Fatalf("expected jobA completed with 20 rows, got status=%q count=%d", statusA, countA)
	}

	if err := pool.QueryRow(ctx, `SELECT status, imported_count FROM note_import_jobs WHERE id = $1`, jobStale).Scan(&statusB, &countB); err != nil {
		t.Fatalf("query jobStale: %v", err)
	}
	if statusB != "completed" || countB != 2 {
		t.Fatalf("expected recovered jobStale completed with 2 rows, got status=%q count=%d", statusB, countB)
	}

	// Prove stale-attempt fencing (S1): a late worker holding an older attempt lease
	// cannot insert duplicate notes or overwrite a completed job back to failed.
	staleClaim := Job{ID: jobStale.String(), OwnerID: ownerB, Attempt: 0}
	if _, err := worker.executeCopyAndComplete(ctx, staleClaim, []ImportItem{{Title: "Dup", Body: "No"}}); !errors.Is(err, errLostJobOwnership) {
		t.Fatalf("expected errLostJobOwnership for stale attempt, got %v", err)
	}
	if err := worker.markJobFailed(ctx, jobStale.String(), 0, sanitizedExecutionErrorMessage); err != nil {
		t.Fatalf("stale markJobFailed returned unexpected error: %v", err)
	}
	var fencedStatus string
	var fencedCount, ownerBNotes int
	if err := pool.QueryRow(ctx, `SELECT status, imported_count FROM note_import_jobs WHERE id = $1`, jobStale).Scan(&fencedStatus, &fencedCount); err != nil {
		t.Fatalf("re-query jobStale: %v", err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM notes WHERE owner_id = $1`, ownerB).Scan(&ownerBNotes); err != nil {
		t.Fatalf("count ownerB notes: %v", err)
	}
	if fencedStatus != "completed" || fencedCount != 2 || ownerBNotes != 2 {
		t.Fatalf("stale attempt corrupted completed job: status=%q count=%d notes=%d", fencedStatus, fencedCount, ownerBNotes)
	}

	if err := pool.QueryRow(ctx, `SELECT status, error_message FROM note_import_jobs WHERE id = $1`, jobBad).Scan(&statusBad, &errBad); err != nil {
		t.Fatalf("query jobBad: %v", err)
	}
	if statusBad != "failed" || errBad == "" {
		t.Fatalf("expected jobBad failed with error_message, got status=%q err=%q", statusBad, errBad)
	}

	// Verify live PGNoteStore streams all 20 imported rows for ownerA as valid RFC 4180 CSV.
	expHandler := exporter.NewHandler(exporter.NewPGNoteStore(pool), slog.New(slog.NewTextHandler(io.Discard, nil)))
	req := httptest.NewRequest(http.MethodGet, "/internal/notes/export.csv?owner_id="+ownerA, nil)
	rec := httptest.NewRecorder()
	expHandler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 from PG CSV export, got %d", rec.Code)
	}
	rows, err := csv.NewReader(strings.NewReader(rec.Body.String())).ReadAll()
	if err != nil {
		t.Fatalf("parse exported CSV: %v", err)
	}
	if len(rows) != 21 {
		t.Fatalf("expected 21 CSV lines (header + 20 notes), got %d", len(rows))
	}
}

func TestWorkerNotifiesOnImportFinished(t *testing.T) {
	dbURL := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dbURL == "" {
		t.Skip("TEST_DATABASE_URL not set; skipping PostgreSQL NOTIFY integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		t.Fatalf("connect pgxpool: %v", err)
	}
	defer pool.Close()

	applyRepoMigrations(t, ctx, pool)

	owner := "go-notify-test-" + uuid.NewString()
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM notes WHERE owner_id = $1`, owner)
		_, _ = pool.Exec(context.Background(), `DELETE FROM note_import_jobs WHERE owner_id = $1`, owner)
	}()

	listenConn, err := pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("acquire listen connection: %v", err)
	}
	defer listenConn.Release()

	if _, err := listenConn.Exec(ctx, "LISTEN "+NoteImportFinishedChannel); err != nil {
		t.Fatalf("LISTEN %s: %v", NoteImportFinishedChannel, err)
	}

	waitForJobNotification := func(expectedJobID string) ImportFinishedNotification {
		t.Helper()
		waitCtx, waitCancel := context.WithTimeout(ctx, 5*time.Second)
		defer waitCancel()
		for {
			raw, err := listenConn.Conn().WaitForNotification(waitCtx)
			if err != nil {
				t.Fatalf("WaitForNotification for job %s: %v", expectedJobID, err)
			}
			var notif ImportFinishedNotification
			if err := json.Unmarshal([]byte(raw.Payload), &notif); err != nil {
				t.Fatalf("unmarshal notification payload %q: %v", raw.Payload, err)
			}
			if notif.ID == expectedJobID {
				return notif
			}
		}
	}

	worker := NewWorker(Options{
		Pool:            pool,
		Log:             slog.New(slog.NewTextHandler(io.Discard, nil)),
		Concurrency:     1,
		PollInterval:    50 * time.Millisecond,
		StaleJobTimeout: time.Minute,
	})

	// 1. Valid job commits imported notes and emits a `completed` NOTIFY inside the same transaction.
	goodJobID := uuid.New()
	goodPayload, _ := json.Marshal([]ImportItem{
		{Title: "Notify Note 1", Body: "Body 1"},
		{Title: "Notify Note 2", Body: "Body 2"},
	})
	if _, err := pool.Exec(ctx,
		`INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items) VALUES ($1, $2, 'pending', $3::jsonb, 2)`,
		goodJobID, owner, string(goodPayload),
	); err != nil {
		t.Fatalf("insert goodJob: %v", err)
	}

	if processed, err := worker.ProcessNext(ctx); err != nil || !processed {
		t.Fatalf("ProcessNext goodJob: processed=%v err=%v", processed, err)
	}
	goodNotif := waitForJobNotification(goodJobID.String())
	if goodNotif.OwnerID != owner || goodNotif.Status != "completed" || goodNotif.ImportedCount != 2 || goodNotif.TotalItems != 2 {
		t.Fatalf("unexpected completed notification: %+v", goodNotif)
	}
	if goodNotif.CompletedAt == nil || *goodNotif.CompletedAt == "" {
		t.Fatalf("expected non-empty completed_at in notification: %+v", goodNotif)
	}
	// Notes must already be visible in PostgreSQL the instant the notification arrives.
	var visibleNotes int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM notes WHERE owner_id = $1`, owner).Scan(&visibleNotes); err != nil {
		t.Fatalf("count visible notes: %v", err)
	}
	if visibleNotes != 2 {
		t.Fatalf("expected 2 committed notes when notification arrived, got %d", visibleNotes)
	}

	// 2. Invalid job transitions to `failed` and emits a `failed` NOTIFY with its error message.
	badJobID := uuid.New()
	if _, err := pool.Exec(ctx,
		`INSERT INTO note_import_jobs (id, owner_id, status, payload, total_items) VALUES ($1, $2, 'pending', '[]'::jsonb, 0)`,
		badJobID, owner,
	); err != nil {
		t.Fatalf("insert badJob: %v", err)
	}
	if processed, err := worker.ProcessNext(ctx); err != nil || !processed {
		t.Fatalf("ProcessNext badJob: processed=%v err=%v", processed, err)
	}
	badNotif := waitForJobNotification(badJobID.String())
	if badNotif.OwnerID != owner || badNotif.Status != "failed" || badNotif.ErrorMessage == "" {
		t.Fatalf("unexpected failed notification: %+v", badNotif)
	}

	// 3. Stale attempt leases must NOT emit notifications.
	staleClaim := Job{ID: goodJobID.String(), OwnerID: owner, Attempt: 0}
	if _, err := worker.executeCopyAndComplete(ctx, staleClaim, []ImportItem{{Title: "Dup", Body: "No"}}); !errors.Is(err, errLostJobOwnership) {
		t.Fatalf("expected errLostJobOwnership, got %v", err)
	}
	if err := worker.markJobFailed(ctx, goodJobID.String(), 0, sanitizedExecutionErrorMessage); err != nil {
		t.Fatalf("unexpected error on stale markJobFailed: %v", err)
	}
	quietCtx, quietCancel := context.WithTimeout(ctx, 200*time.Millisecond)
	defer quietCancel()
	if unexpected, err := listenConn.Conn().WaitForNotification(quietCtx); err == nil {
		t.Fatalf("expected no notification from stale attempt, got %+v", unexpected)
	}
}
