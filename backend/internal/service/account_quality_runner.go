package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

const accountQualitySinkKey = "account_quality_probe_sink"
const (
	qualityOutputLimit    = 128 << 10
	qualityProbeBodyLimit = 2 << 20
	qualityProbeMaxTokens = 8192
)

type AccountQualityService struct {
	db      *sql.DB
	gateway atomic.Pointer[qualityGatewayBinding]
	probes  *AccountTestService
	slots   *ConcurrencyService
	signal  chan struct{}
	cancel  context.CancelFunc
	wg      sync.WaitGroup
}

func ProvideAccountQualityService(db *sql.DB, probes *AccountTestService, slots *ConcurrencyService) *AccountQualityService {
	ctx, cancel := context.WithCancel(context.Background())
	s := &AccountQualityService{db: db, probes: probes, slots: slots, cancel: cancel, signal: make(chan struct{}, 1)}
	s.wg.Add(2)
	go s.maintain(ctx)
	go s.work(ctx)
	return s
}
func (s *AccountQualityService) Stop() { s.cancel(); s.wg.Wait() }
func (s *AccountQualityService) wake() {
	select {
	case s.signal <- struct{}{}:
	default:
	}
}
func qualityLog(ctx context.Context, op string, err error) {
	if err != nil && ctx.Err() == nil {
		slog.Error("account quality monitor", "operation", op, "error", err)
	}
}
func (s *AccountQualityService) maintain(ctx context.Context) {
	defer s.wg.Done()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	var cleanup time.Time
	var cleanupCursor int64
	for ctx.Err() == nil {
		step, c := context.WithTimeout(ctx, 30*time.Second)
		qualityLog(ctx, "schedule", s.schedule(step))
		qualityLog(ctx, "recover", s.recoverExpired(step))
		_, err := s.db.ExecContext(step, qualityRepairBatches)
		qualityLog(ctx, "close inactive batches", err)
		if time.Since(cleanup) > time.Minute {
			_, err := s.db.ExecContext(step, `WITH expired AS (
 SELECT task_id,account_id FROM account_quality_task_demotions WHERE demoted_until<=now()
 ORDER BY demoted_until LIMIT 512 FOR UPDATE SKIP LOCKED
)
DELETE FROM account_quality_task_demotions d USING expired e WHERE d.task_id=e.task_id AND d.account_id=e.account_id AND d.demoted_until<=now()`)
			qualityLog(ctx, "prune expired demotions", err)
			// Advance through bounded index pages, even when every inspected batch is still in use.
			var nextCursor int64
			e := s.db.QueryRowContext(step, `WITH page AS (
     SELECT id FROM account_quality_batches WHERE id>$1 ORDER BY id LIMIT 512
   ), pruned AS (
     DELETE FROM account_quality_batches b USING page p WHERE b.id=p.id
       AND b.total_count>0 AND b.finished_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM account_quality_jobs j WHERE j.batch_id=b.id)
   ) SELECT coalesce(max(id),0) FROM page`, cleanupCursor).Scan(&nextCursor)
			qualityLog(ctx, "cleanup", e)
			if e == nil {
				cleanupCursor = nextCursor
			}
			cleanup = time.Now()
		}
		c()
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// Enqueue and finish commit their job and batch changes together. An open
// batch with no active jobs can be closed without reissuing any gateway call.
const qualityRepairBatches = `WITH stalled AS (
 SELECT b.id FROM account_quality_batches b
 WHERE b.finished_at IS NULL AND NOT EXISTS (
   SELECT 1 FROM account_quality_jobs j WHERE j.batch_id=b.id AND j.status IN ('queued','running')
 ) ORDER BY b.id LIMIT 100 FOR UPDATE OF b SKIP LOCKED
)
UPDATE account_quality_batches b SET finished_at=now(),done_count=b.total_count FROM stalled WHERE b.id=stalled.id`

func (s *AccountQualityService) recoverExpired(ctx context.Context) error {
	rows, e := s.db.QueryContext(ctx, `SELECT id,attempt_count FROM account_quality_jobs WHERE slot IS NOT NULL AND started_at<now()-interval '3 minutes'`)
	if e != nil {
		return e
	}
	expired := []qualityJob{}
	for rows.Next() {
		var j qualityJob
		if e = rows.Scan(&j.id, &j.attempt); e != nil {
			rows.Close()
			return e
		}
		expired = append(expired, j)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return e
	}
	for _, j := range expired {
		if e = s.finish(ctx, j, qualityOutcome{status: "failed", note: "执行中断或租期已过；为避免重复消耗额度，未自动重发"}, false, false); e != nil {
			return e
		}
	}
	return nil
}

type qualityJob struct {
	id, account, batch, key, group int64
	attempt                        int
	prompt, model, code, effort    string
	legacyPrompt                   bool
	format                         QualityResultFormat
}

func qualityCode() (string, error) {
	var code [8]byte
	for i := range code {
		v, e := rand.Int(rand.Reader, big.NewInt(26))
		if e != nil {
			return "", e
		}
		code[i] = 'A' + byte(v.Int64())
	}
	return string(code[:]), nil
}
func qualityPrompt(template, code, model string, account int64, legacy bool) string {
	pairs := []string{qualityCodePlaceholder, code, "{{CODE}}", code}
	if !legacy {
		pairs = append(pairs, "{{code}}", code, "{{model}}", model, "{{account_id}}", strconv.FormatInt(account, 10))
	}
	return strings.NewReplacer(pairs...).Replace(template)
}
func (s *AccountQualityService) execute(ctx context.Context, j qualityJob) {
	probe, cancel := context.WithTimeout(ctx, 110*time.Second)
	defer cancel()
	v := qualityOutcome{status: "failed", note: "监测执行异常；未自动重试"}
	defer func() {
		if recover() != nil {
			slog.Error("account quality probe interrupted", "job_id", j.id, "account_id", j.account)
		}
		finish, c := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer c()
		retry := false
		if ctx.Err() == nil && v.retryable && v.status == "failed" && v.match != "" && j.attempt <= 5 {
			settings, e := s.RetrySettings(finish)
			qualityLog(ctx, "retry settings", e)
			retry = e == nil && qualityRetryMatches(settings, j.attempt, v.match)
		}
		err := s.finish(finish, j, v, retry, true)
		if err != nil && (v.match != "" || v.verdict.Demote) {
			// Retry persistence without the demotion write; never dispatch another
			// inference unless the retry state was durably committed.
			qualityLog(ctx, "finish with demotion check", err)
			fallback, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer stop()
			err = s.finish(fallback, j, v, false, false)
		}
		qualityLog(ctx, "finish", err)
	}()
	v = s.probe(probe, cancel, j)
}

func (s *AccountQualityService) finish(ctx context.Context, j qualityJob, v qualityOutcome, retry, allowDemotion bool) error {
	var skipContext any
	if v.skipContext != nil && v.status == "skipped" {
		encoded, err := json.Marshal(v.skipContext)
		if err != nil {
			return err
		}
		skipContext = string(encoded)
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var keep int
	var task, batch, account int64
	e = tx.QueryRowContext(ctx, `SELECT t.keep_count,t.id,j.batch_id,j.account_id FROM account_quality_jobs j
 JOIN account_quality_tasks t ON t.id=j.task_id WHERE j.id=$1 AND j.status='running' AND j.attempt_count=$2
 FOR UPDATE OF j FOR SHARE OF t`, j.id, j.attempt).Scan(&keep, &task, &batch, &account)
	if errors.Is(e, sql.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}

	status := v.status
	preflightSkip := status == "skipped"
	var retryStop, keyword string
	var until *time.Time
	if allowDemotion && !preflightSkip {
		keyword, until, e = qualityAutoDemote(ctx, tx, task, account, v.match, v.verdict.Demote)
		if e != nil {
			return e
		}
		if until != nil && retry {
			// Demotion wins over an otherwise eligible retry. Finalize the
			// actual failure now rather than enqueueing a guaranteed skip.
			retry, retryStop = false, "本次失败已触发临时降级，未再重试"
		}
	}
	if retry {
		status = "queued"
	} else if preflightSkip && j.attempt > 1 {
		status, retryStop = "failed", qualityClean(v.note, 2048)
	}

	var presentation QualityFormattedOutput
	if !retry && !preflightSkip {
		presentation = qualityFormatOutput(j.format, v.output, v.raster)
	}
	verdict, err := json.Marshal(v.verdict)
	if err != nil {
		return err
	}
	thumb := ""
	if presentation.Kind == "image" {
		thumb = v.raster.thumb
	}
	_, e = tx.ExecContext(ctx, qualityFinishJob, j.id, j.attempt, status, v.output, qualityClean(v.note, 2048),
		qualityClean(v.requestID, 256), qualityClean(v.model, 200), qualityClean(v.effort, 32), presentation.Kind,
		presentation.Image, thumb, presentation.Text, string(verdict), skipContext, preflightSkip, retryStop, keyword, until, v.status)
	if e != nil {
		return e
	}
	if retry {
		return tx.Commit()
	}

	_, e = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs WHERE id IN (SELECT id FROM account_quality_jobs WHERE task_id=$1 AND account_id=$2 AND `+qualityFinished+` ORDER BY id DESC OFFSET $3)`, task, account, keep)
	if e != nil {
		return e
	}
	// Update shared progress last so concurrent completions hold the batch
	// counter lock only until commit, not while pruning account history.
	_, e = tx.ExecContext(ctx, `UPDATE account_quality_batches SET done_count=done_count+1,
   completed_count=completed_count+CASE WHEN $2='completed' THEN 1 ELSE 0 END,
   failed_count=failed_count+CASE WHEN $2='failed' THEN 1 ELSE 0 END,
   finished_at=CASE WHEN done_count+1=total_count THEN clock_timestamp() ELSE finished_at END WHERE id=$1`, batch, status)
	if e != nil {
		return e
	}

	return tx.Commit()
}

// A preflight stop on a retry is not another request. Keep the previous
// failure and its metadata, and record why the new dispatch never took place.
const qualityFinishJob = `UPDATE account_quality_jobs SET status=$3,
    output=CASE WHEN $15 AND $2>1 THEN output ELSE $4 END,
    note=CASE WHEN $15 AND $2>1 THEN note ELSE $5 END,
    finished_at=CASE WHEN $3='queued' THEN NULL ELSE clock_timestamp() END,slot=NULL,
    ready_at=CASE WHEN $3='queued' THEN clock_timestamp()+($2::int*10)*interval '1 second' ELSE ready_at END,
    attempt_count=attempt_count-CASE WHEN $15 THEN 1 ELSE 0 END,
    started_at=CASE WHEN $15 AND $2=1 THEN NULL ELSE started_at END,
    code=CASE WHEN $15 AND $2=1 THEN '' ELSE code END,
    elapsed_ms=elapsed_ms+CASE WHEN $15 THEN 0 ELSE greatest(0,extract(epoch from (clock_timestamp()-started_at))*1000)::bigint END,
    request_id=coalesce(nullif($6,''),request_id),
    upstream_model=CASE WHEN $15 AND $2>1 THEN upstream_model ELSE $7 END,
    upstream_effort=CASE WHEN $15 AND $2>1 THEN upstream_effort ELSE $8 END,
    has_svg=CASE WHEN $15 AND $2>1 THEN has_svg ELSE $9::text='svg' END,
    preview_kind=CASE WHEN $15 AND $2>1 THEN preview_kind ELSE $9 END,
    preview_image=CASE WHEN $15 AND $2>1 THEN preview_image ELSE $10 END,
    preview_thumb=CASE WHEN $15 AND $2>1 THEN preview_thumb ELSE $11 END,
    text_preview=CASE WHEN $15 AND $2>1 THEN text_preview ELSE $12 END,
    verdict=CASE WHEN $15 AND $2>1 THEN verdict ELSE $13::jsonb END,skip_context=$14::jsonb,
    retry_stop_note=$16,
    demotion_keyword=CASE WHEN $18::timestamptz IS NOT NULL THEN $17 ELSE demotion_keyword END,
    auto_demoted_until=coalesce($18,auto_demoted_until),
    attempt_history=CASE WHEN $15 OR $2=0 THEN attempt_history ELSE attempt_history||jsonb_build_array(jsonb_build_object(
        'attempt',$2::int,'status',$19::text,'note',$5::text,'request_id',$6::text,'recorded_at',clock_timestamp()
    )) END
    WHERE id=$1 AND attempt_count=$2 AND status='running'`

func qualityClean(text string, n int) string {
	text = strings.ToValidUTF8(strings.ReplaceAll(text, "\x00", "�"), "�")
	if len(text) <= n {
		return text
	}
	for n > 0 && !utf8.RuneStart(text[n]) {
		n--
	}
	return text[:n]
}

type qualityProbeSink struct {
	out                strings.Builder
	prompt             string
	upstreamError      string
	overflow, complete bool
	cancel             context.CancelFunc
}

func (q *qualityProbeSink) accept(e TestEvent) {
	switch e.Type {
	case "content":
		if q.overflow {
			return
		}
		left := qualityOutputLimit - q.out.Len()
		if len(e.Text) > left {
			q.out.WriteString(qualityClean(e.Text, left))
			q.overflow = true
			q.cancel()
			return
		}
		q.out.WriteString(e.Text)
	case "test_complete":
		q.complete = e.Success
	}
}

// Only capture an error returned by the upstream HTTP response or SSE stream, not internal probe failures.
func captureQualityUpstreamError(c *gin.Context, message string) {
	if sink, ok := c.Get(accountQualitySinkKey); ok {
		sink.(*qualityProbeSink).upstreamError = qualityClean(message, 8<<10)
	}
}

func isQualityProbe(c *gin.Context) bool {
	_, ok := c.Get(accountQualitySinkKey)
	return ok
}

func qualityProbePrompt(c *gin.Context) string {
	if sink, ok := c.Get(accountQualitySinkKey); ok {
		return sink.(*qualityProbeSink).prompt
	}
	return ""
}

func readAccountTestError(c *gin.Context, body io.Reader) []byte {
	if !isQualityProbe(c) {
		b, _ := io.ReadAll(body)
		return b
	}
	b, _ := io.ReadAll(io.LimitReader(body, 8<<10))
	message := gjson.GetBytes(b, "error.message").String()
	if message == "" {
		message = string(b)
	}
	captureQualityUpstreamError(c, message)
	return b
}

func (s *AccountQualityService) qualityCredentialsAvailable(ctx context.Context, a *Account) bool {
	_, ready := s.qualityCredentialPreflight(ctx, a)
	return ready
}
