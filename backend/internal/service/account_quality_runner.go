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
	s := &AccountQualityService{db: db, probes: probes, slots: slots, cancel: cancel, signal: make(chan struct{}, 2)}
	s.wg.Add(3)
	go s.maintain(ctx)
	for i := 0; i < 2; i++ {
		go s.work(ctx)
	}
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
		if time.Since(cleanup) > time.Minute {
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
		if e = s.finish(ctx, j, qualityOutcome{status: "failed", note: "执行中断或租期已过；为避免重复消耗额度，未自动重发"}, false); e != nil {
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
func (s *AccountQualityService) claim(ctx context.Context) (job qualityJob, err error) {
	if s.gateway.Load() == nil {
		return job, nil
	}
	var queued bool
	// Most of the time monitoring is idle. Avoid opening a transaction or taking a distributed lock then.
	if e := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account_quality_jobs WHERE status='queued' AND ready_at<=now())`).Scan(&queued); e != nil || !queued {
		return job, e
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return job, e
	}
	defer tx.Rollback()
	var locked bool
	// Very short transaction; never hold database connections or locks during inference.
	if e = tx.QueryRowContext(ctx, `SELECT pg_try_advisory_xact_lock(208746503,257)`).Scan(&locked); e != nil || !locked {
		return job, e
	}
	var slot int
	e = tx.QueryRowContext(ctx, `SELECT n FROM generate_series(1,2) AS slots(n) WHERE NOT EXISTS (SELECT 1 FROM account_quality_jobs WHERE slot=n) ORDER BY n LIMIT 1`).Scan(&slot)
	if errors.Is(e, sql.ErrNoRows) {
		return job, nil
	}
	if e != nil {
		return job, e
	}
	e = tx.QueryRowContext(ctx, `SELECT j.id,j.account_id,b.id,b.prompt,b.model,b.reasoning_effort,b.legacy_prompt,j.code,j.attempt_count,coalesce(b.api_key_id,0),coalesce(b.api_group_id,0),b.result_format FROM account_quality_jobs j
 JOIN account_quality_batches b ON b.id=j.batch_id WHERE j.status='queued' AND j.ready_at<=now()
 AND NOT EXISTS (SELECT 1 FROM account_quality_jobs r WHERE r.account_id=j.account_id AND r.status='running')
 ORDER BY j.ready_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`).Scan(&job.id, &job.account, &job.batch, &job.prompt, &job.model, &job.effort, &job.legacyPrompt, &job.code, &job.attempt, &job.key, &job.group, &job.format)
	if errors.Is(e, sql.ErrNoRows) {
		return job, nil
	}
	if e != nil {
		return job, e
	}
	if job.code == "" && (strings.Contains(job.prompt, qualityCodePlaceholder) || strings.Contains(job.prompt, "{{CODE}}") || (!job.legacyPrompt && strings.Contains(job.prompt, "{{code}}"))) {
		job.code, e = qualityCode()
		if e != nil {
			return job, e
		}
	}
	_, e = tx.ExecContext(ctx, `UPDATE account_quality_jobs SET status='running',started_at=now(),slot=$1,code=$2,attempt_count=attempt_count+1 WHERE id=$3`, slot, job.code, job.id)
	if e != nil {
		return job, e
	}
	if _, e = tx.ExecContext(ctx, `UPDATE account_quality_batches SET started_at=coalesce(started_at,now()) WHERE id=$1 AND started_at IS NULL`, job.batch); e != nil {
		return job, e
	}
	job.attempt++
	job.prompt = qualityPrompt(job.prompt, job.code, job.model, job.account, job.legacyPrompt)
	return job, tx.Commit()
}
func (s *AccountQualityService) work(ctx context.Context) {
	defer s.wg.Done()
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		step, c := context.WithTimeout(ctx, 5*time.Second)
		j, e := s.claim(step)
		c()
		if e != nil {
			qualityLog(ctx, "claim", e)
		} else if j.id != 0 {
			s.wake()
			s.execute(ctx, j)
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.signal:
		}
	}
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
		if ctx.Err() == nil && v.status == "failed" && v.match != "" && j.attempt <= 5 {
			settings, e := s.RetrySettings(finish)
			qualityLog(ctx, "retry settings", e)
			retry = e == nil && qualityRetryMatches(settings, j.attempt, v.match)
		}
		err := s.finish(finish, j, v, retry)
		if err != nil && v.match != "" {
			// Retry persistence without the demotion write; never dispatch another
			// inference unless the retry state was durably committed.
			qualityLog(ctx, "finish with demotion check", err)
			fallback, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer stop()
			v.match = ""
			err = s.finish(fallback, j, v, retry)
		}
		qualityLog(ctx, "finish", err)
	}()
	v = s.probe(probe, cancel, j)
}

func (s *AccountQualityService) finish(ctx context.Context, j qualityJob, v qualityOutcome, retry bool) error {
	var presentation QualityFormattedOutput
	if !retry && v.status != "skipped" {
		presentation = qualityFormatOutput(j.format, v.output, v.raster, j, v.status == "completed")
	}
	verdict, err := json.Marshal(presentation.Verdict)
	if err != nil {
		return err
	}
	thumb := ""
	if presentation.Kind == "image" {
		thumb = v.raster.thumb
	}
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var keep int
	var task, batch, account int64
	e = tx.QueryRowContext(ctx, `SELECT t.keep_count,t.id,j.batch_id,j.account_id FROM account_quality_jobs j
 JOIN account_quality_tasks t ON t.id=j.task_id WHERE j.id=$1 AND j.status='running' AND j.attempt_count=$2 FOR SHARE OF t`, j.id, j.attempt).Scan(&keep, &task, &batch, &account)
	if errors.Is(e, sql.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	status := v.status
	if retry {
		status = "queued"
	}
	// Preflight skips release the worker slot without counting a model attempt.
	// Retain any actual attempts that already ran before this retry.
	result, e := tx.ExecContext(ctx, `UPDATE account_quality_jobs SET status=$3,output=$4,note=$5,
    finished_at=CASE WHEN $3='queued' THEN NULL ELSE clock_timestamp() END,slot=NULL,
    ready_at=CASE WHEN $3='queued' THEN clock_timestamp()+($2::int*10)*interval '1 second' ELSE ready_at END,
    attempt_count=attempt_count-CASE WHEN $3='skipped' THEN 1 ELSE 0 END,
    started_at=CASE WHEN $3='skipped' AND $2=1 THEN NULL ELSE started_at END,
    code=CASE WHEN $3='skipped' AND $2=1 THEN '' ELSE code END,
    elapsed_ms=elapsed_ms+CASE WHEN $3='skipped' THEN 0 ELSE greatest(0,extract(epoch from (clock_timestamp()-started_at))*1000)::bigint END,
    request_id=coalesce(nullif($6,''),request_id),upstream_model=$7,upstream_effort=$8,has_svg=($9::text='svg'),
    preview_kind=$9,preview_image=$10,preview_thumb=$11,text_preview=$12,verdict=$13::jsonb
    WHERE id=$1 AND attempt_count=$2 AND status='running'`, j.id, j.attempt, status, v.output, qualityClean(v.note, 2048), v.requestID,
		qualityClean(v.model, 200), qualityClean(v.effort, 32), presentation.Kind, presentation.Image, thumb, presentation.Text, string(verdict))
	if e != nil {
		return e
	}
	n, e := result.RowsAffected()
	if e != nil || n == 0 {
		return e
	}
	keyword, until, e := qualityAutoDemote(ctx, tx, account, v.match)
	if e != nil {
		return e
	}
	if until != nil {
		if _, e = tx.ExecContext(ctx, `UPDATE account_quality_jobs SET demotion_keyword=$2,auto_demoted_until=$3 WHERE id=$1`, j.id, keyword, until); e != nil {
			return e
		}
	}
	if retry {
		return tx.Commit()
	}

	_, e = tx.ExecContext(ctx, `UPDATE account_quality_batches SET done_count=done_count+1,
   completed_count=completed_count+CASE WHEN $2='completed' THEN 1 ELSE 0 END,
   failed_count=failed_count+CASE WHEN $2='failed' THEN 1 ELSE 0 END,
   finished_at=CASE WHEN done_count+1=total_count THEN clock_timestamp() ELSE finished_at END WHERE id=$1`, batch, status)
	if e != nil {
		return e
	}
	_, e = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs WHERE id IN (SELECT id FROM account_quality_jobs WHERE task_id=$1 AND account_id=$2 AND `+qualityFinished+` ORDER BY id DESC OFFSET $3)`, task, account, keep)
	if e != nil {
		return e
	}

	return tx.Commit()
}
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

func qualityProbeAccountAvailable(a *Account) bool {
	return a != nil && !a.IsSyntheticUITest() && a.IsSchedulable()
}

func (s *AccountQualityService) qualityCredentialsAvailable(ctx context.Context, a *Account) bool {
	if !a.IsCredentialShadow() {
		return true
	}
	parent, err := resolveCredentialAccount(ctx, s.probes.accountRepo, a)
	return err == nil && parent.IsCredentialUsableForShadow() && !parent.IsSyntheticUITest()
}
