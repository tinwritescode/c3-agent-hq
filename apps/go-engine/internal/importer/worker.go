package importer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	MaxImportItems                 = 5000
	MaxNoteTitleRunes              = 120
	MaxNoteBodyRunes               = 5000
	NoteImportFinishedChannel      = "c3_note_import_finished"
	maxNotifyErrorMessageRunes     = 1000
	sanitizedExecutionErrorMessage = "bulk import failed due to an internal error"
)

// ImportFinishedNotification is the JSON payload emitted via PostgreSQL NOTIFY
// inside the same transaction that transitions a Note Import Job to `completed` or `failed`.
type ImportFinishedNotification struct {
	ID            string  `json:"id"`
	OwnerID       string  `json:"owner_id"`
	Status        string  `json:"status"`
	TotalItems    int     `json:"total_items"`
	ImportedCount int     `json:"imported_count"`
	ErrorMessage  string  `json:"error_message"`
	CreatedAt     string  `json:"created_at"`
	StartedAt     *string `json:"started_at"`
	CompletedAt   *string `json:"completed_at"`
	UpdatedAt     string  `json:"updated_at"`
}

var errLostJobOwnership = errors.New("import job lost processing ownership")

// ImportItem matches the JSON payload stored by NestJS `NoteImportService`
// inside `note_import_jobs.payload`.
type ImportItem struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

// Job represents a claimed row from `note_import_jobs` with its monotonic attempt lease.
type Job struct {
	ID      string
	OwnerID string
	Attempt int
	Payload []byte
}

// Options configures the Postgres Outbox worker pool.
type Options struct {
	Pool            *pgxpool.Pool
	Log             *slog.Logger
	Concurrency     int
	PollInterval    time.Duration
	StaleJobTimeout time.Duration
}

// Worker claims pending rows from `note_import_jobs` using `FOR UPDATE SKIP LOCKED`
// and bulk-inserts notes atomically using PostgreSQL COPY (`pgx.CopyFrom`).
//
// Call `Wake()` (wired to `POST /internal/imports/wake`) for immediate pickup with
// sub-5ms latency while keeping periodic DB polling as a durable fallback.
type Worker struct {
	pool            *pgxpool.Pool
	log             *slog.Logger
	concurrency     int
	pollInterval    time.Duration
	staleJobTimeout time.Duration
	wakeCh          chan struct{}
}

// NewWorker constructs a Go background worker pool backed by PostgreSQL.
func NewWorker(opts Options) *Worker {
	log := opts.Log
	if log == nil {
		log = slog.Default()
	}
	concurrency := opts.Concurrency
	if concurrency < 1 {
		concurrency = 1
	}
	pollInterval := opts.PollInterval
	if pollInterval <= 0 {
		pollInterval = 500 * time.Millisecond
	}
	staleTimeout := opts.StaleJobTimeout
	if staleTimeout <= 0 {
		staleTimeout = 5 * time.Minute
	}
	return &Worker{
		pool:            opts.Pool,
		log:             log,
		concurrency:     concurrency,
		pollInterval:    pollInterval,
		staleJobTimeout: staleTimeout,
		wakeCh:          make(chan struct{}, concurrency*2),
	}
}

// Wake nudges idle worker goroutines to check for pending jobs immediately.
// Non-blocking: safe to call from HTTP handlers under arbitrary concurrency.
func (w *Worker) Wake() {
	select {
	case w.wakeCh <- struct{}{}:
	default:
	}
}

// Run starts `concurrency` worker goroutines and blocks until ctx is canceled
// and every in-flight job finishes cleanly.
func (w *Worker) Run(ctx context.Context) {
	var wg sync.WaitGroup
	w.log.Info("import worker pool started", "concurrency", w.concurrency, "poll_interval", w.pollInterval.String())

	// Periodic stale-job reaper: rescues jobs left in `processing` if a replica crashed mid-flight.
	wg.Add(1)
	go func() {
		defer wg.Done()
		w.reaperLoop(ctx)
	}()

	for i := range w.concurrency {
		wg.Add(1)
		go func(workerID int) {
			defer wg.Done()
			w.workerLoop(ctx, workerID)
		}(i + 1)
	}

	wg.Wait()
	w.log.Info("import worker pool stopped")
}

func (w *Worker) reaperLoop(ctx context.Context) {
	reapEvery := w.staleJobTimeout / 2
	if reapEvery < 5*time.Second {
		reapEvery = 5 * time.Second
	}
	if reapEvery > time.Minute {
		reapEvery = time.Minute
	}

	ticker := time.NewTicker(reapEvery)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			recovered, err := w.RecoverStaleJobs(ctx)
			if err != nil && !errors.Is(err, context.Canceled) {
				w.log.Error("failed recovering stale import jobs", "err", err)
				continue
			}
			if recovered > 0 {
				w.log.Warn("recovered stale import jobs back to pending", "count", recovered)
				w.Wake()
			}
		}
	}
}

func (w *Worker) workerLoop(ctx context.Context, workerID int) {
	ticker := time.NewTicker(w.pollInterval)
	defer ticker.Stop()

	for {
		// Drain all available pending jobs before sleeping again.
		for {
			if ctx.Err() != nil {
				return
			}
			processed, err := w.ProcessNext(ctx)
			if err != nil {
				if errors.Is(err, context.Canceled) {
					return
				}
				w.log.Error("import worker iteration failed", "worker_id", workerID, "err", err)
				break
			}
			if !processed {
				break
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-w.wakeCh:
		case <-ticker.C:
		}
	}
}

// RecoverStaleJobs resets jobs stuck in `processing` past `staleJobTimeout` back to `pending`.
func (w *Worker) RecoverStaleJobs(ctx context.Context) (int64, error) {
	cutoff := time.Now().UTC().Add(-w.staleJobTimeout)
	tag, err := w.pool.Exec(
		ctx,
		`UPDATE note_import_jobs
		 SET status = 'pending', started_at = NULL, updated_at = NOW()
		 WHERE status = 'processing' AND started_at < $1`,
		cutoff,
	)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// ProcessNext atomically claims and executes at most one pending job.
// Returns (true, nil) if a job was claimed and finalized (completed or failed),
// or (false, nil) if the queue is currently empty.
func (w *Worker) ProcessNext(ctx context.Context) (bool, error) {
	job, found, err := w.claimNextJob(ctx)
	if err != nil || !found {
		return false, err
	}

	start := time.Now()
	items, parseErr := ParseAndValidateItems(job.Payload)
	if parseErr != nil {
		if markErr := w.markJobFailed(ctx, job.ID, job.Attempt, parseErr.Error()); markErr != nil {
			return true, fmt.Errorf("mark job %s failed: %w", job.ID, markErr)
		}
		w.log.Warn("import job rejected due to invalid payload", "job_id", job.ID, "owner_id", job.OwnerID, "attempt", job.Attempt, "err", parseErr)
		return true, nil
	}

	importedCount, execErr := w.executeCopyAndComplete(ctx, job, items)
	if execErr != nil {
		if errors.Is(execErr, context.Canceled) {
			return true, execErr
		}
		if errors.Is(execErr, errLostJobOwnership) {
			w.log.Warn("import job lost lease before commit; skipping stale failure write", "job_id", job.ID, "owner_id", job.OwnerID, "attempt", job.Attempt)
			return true, nil
		}
		w.log.Error("import job failed during bulk copy", "job_id", job.ID, "owner_id", job.OwnerID, "attempt", job.Attempt, "err", execErr)
		if markErr := w.markJobFailed(ctx, job.ID, job.Attempt, sanitizedExecutionErrorMessage); markErr != nil {
			return true, fmt.Errorf("import job %s failed (%w) and status update failed (%v)", job.ID, execErr, markErr)
		}
		return true, nil
	}

	w.log.Info(
		"import job completed",
		"job_id", job.ID,
		"owner_id", job.OwnerID,
		"attempt", job.Attempt,
		"imported_count", importedCount,
		"duration_ms", time.Since(start).Milliseconds(),
	)
	return true, nil
}

func (w *Worker) claimNextJob(ctx context.Context) (Job, bool, error) {
	var job Job
	err := w.pool.QueryRow(
		ctx,
		`WITH next_job AS (
			SELECT id
			FROM note_import_jobs
			WHERE status = 'pending'
			ORDER BY created_at ASC, id ASC
			FOR UPDATE SKIP LOCKED
			LIMIT 1
		)
		UPDATE note_import_jobs j
		SET status = 'processing', attempt = j.attempt + 1, started_at = NOW(), updated_at = NOW()
		FROM next_job
		WHERE j.id = next_job.id
		RETURNING j.id::text, j.owner_id, j.attempt, j.payload`,
	).Scan(&job.ID, &job.OwnerID, &job.Attempt, &job.Payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, false, nil
	}
	if err != nil {
		return Job{}, false, err
	}
	return job, true, nil
}

func (w *Worker) executeCopyAndComplete(ctx context.Context, job Job, items []ImportItem) (int, error) {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("begin tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	now := time.Now().UTC()
	copied, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"notes"},
		[]string{"id", "owner_id", "title", "body", "version", "created_at", "updated_at"},
		pgx.CopyFromSlice(len(items), func(i int) ([]any, error) {
			return []any{
				uuid.New(),
				job.OwnerID,
				items[i].Title,
				items[i].Body,
				int32(1),
				now,
				now,
			}, nil
		}),
	)
	if err != nil {
		return 0, fmt.Errorf("copy notes: %w", err)
	}

	var notif ImportFinishedNotification
	err = tx.QueryRow(
		ctx,
		`UPDATE note_import_jobs
		 SET status = 'completed',
		     imported_count = $2,
		     error_message = '',
		     completed_at = NOW(),
		     updated_at = NOW()
		 WHERE id = $1::uuid AND status = 'processing' AND attempt = $3
		 RETURNING
		     id::text,
		     owner_id,
		     status,
		     total_items,
		     imported_count,
		     error_message,
		     to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
		job.ID,
		int(copied),
		job.Attempt,
	).Scan(
		&notif.ID,
		&notif.OwnerID,
		&notif.Status,
		&notif.TotalItems,
		&notif.ImportedCount,
		&notif.ErrorMessage,
		&notif.CreatedAt,
		&notif.StartedAt,
		&notif.CompletedAt,
		&notif.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, errLostJobOwnership
	}
	if err != nil {
		return 0, fmt.Errorf("mark job completed: %w", err)
	}

	if err := notifyImportFinished(ctx, tx, notif); err != nil {
		return 0, fmt.Errorf("notify job completed: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, fmt.Errorf("commit tx: %w", err)
	}
	return int(copied), nil
}

func (w *Worker) markJobFailed(ctx context.Context, jobID string, attempt int, message string) error {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	var notif ImportFinishedNotification
	err = tx.QueryRow(
		ctx,
		`UPDATE note_import_jobs
		 SET status = 'failed',
		     error_message = $2,
		     completed_at = NOW(),
		     updated_at = NOW()
		 WHERE id = $1::uuid AND status = 'processing' AND attempt = $3
		 RETURNING
		     id::text,
		     owner_id,
		     status,
		     total_items,
		     imported_count,
		     error_message,
		     to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
		     to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
		jobID,
		message,
		attempt,
	).Scan(
		&notif.ID,
		&notif.OwnerID,
		&notif.Status,
		&notif.TotalItems,
		&notif.ImportedCount,
		&notif.ErrorMessage,
		&notif.CreatedAt,
		&notif.StartedAt,
		&notif.CompletedAt,
		&notif.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	if err := notifyImportFinished(ctx, tx, notif); err != nil {
		return fmt.Errorf("notify job failed: %w", err)
	}
	return tx.Commit(ctx)
}

func notifyImportFinished(ctx context.Context, tx pgx.Tx, notif ImportFinishedNotification) error {
	notif.ErrorMessage = truncateRunes(notif.ErrorMessage, maxNotifyErrorMessageRunes)
	payload, err := json.Marshal(notif)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `SELECT pg_notify($1, $2)`, NoteImportFinishedChannel, string(payload))
	return err
}

func truncateRunes(s string, max int) string {
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	count := 0
	for i := range s {
		if count == max {
			return s[:i]
		}
		count++
	}
	return s
}

// ParseAndValidateItems enforces the exact same domain invariants as NestJS `NoteService`
// (`MAX_NOTE_TITLE_RUNES`, `MAX_NOTE_BODY_RUNES`, trimmed title/body, bounded batch size) defensively inside Go.
func ParseAndValidateItems(raw []byte) ([]ImportItem, error) {
	var items []ImportItem
	if err := json.Unmarshal(raw, &items); err != nil {
		return nil, fmt.Errorf("invalid import payload JSON: %w", err)
	}
	if len(items) == 0 {
		return nil, errors.New("import payload must contain at least 1 note")
	}
	if len(items) > MaxImportItems {
		return nil, fmt.Errorf("import payload exceeds maximum of %d notes", MaxImportItems)
	}

	validated := make([]ImportItem, len(items))
	for i, item := range items {
		title := strings.TrimSpace(item.Title)
		titleRunes := utf8.RuneCountInString(title)
		if titleRunes < 1 || titleRunes > MaxNoteTitleRunes {
			return nil, fmt.Errorf("item[%d].title must be between 1 and %d characters", i, MaxNoteTitleRunes)
		}
		body := strings.TrimSpace(item.Body)
		if utf8.RuneCountInString(body) > MaxNoteBodyRunes {
			return nil, fmt.Errorf("item[%d].body must be at most %d characters", i, MaxNoteBodyRunes)
		}
		validated[i] = ImportItem{
			Title: title,
			Body:  body,
		}
	}
	return validated, nil
}
