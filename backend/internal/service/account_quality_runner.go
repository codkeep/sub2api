package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"math/big"
	"net/http/httptest"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Wei-Shaw/sub2api/internal/util/logredact"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

const accountQualitySinkKey = "account_quality_probe_sink"
const (
	qualityOutputLimit    = 128 << 10
	qualityProbeBodyLimit = 2 << 20
	qualityProbeMaxTokens = 8192
)

// A cheap completeness hint for queries. The browser still isolates and decodes the SVG as an image.
var qualitySVGHint = regexp.MustCompile(`(?is)<svg([[:space:]]([^<>"']|"[^"]*"|'[^']*')*)?(/>|>.*</svg[[:space:]]*>)`)

type AccountQualityService struct {
	db     *sql.DB
	probes *AccountTestService
	slots  *ConcurrencyService
	signal chan struct{}
	cancel context.CancelFunc
	wg     sync.WaitGroup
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
	rows, e := s.db.QueryContext(ctx, `SELECT id FROM account_quality_jobs WHERE slot IS NOT NULL AND started_at<now()-interval '3 minutes'`)
	if e != nil {
		return e
	}
	ids := []int64{}
	for rows.Next() {
		var id int64
		if e = rows.Scan(&id); e != nil {
			rows.Close()
			return e
		}
		ids = append(ids, id)
	}
	e = rows.Err()
	rows.Close()
	if e != nil {
		return e
	}
	for _, id := range ids {
		if e = s.finish(ctx, id, "failed", "", "执行中断或租期已过；为避免重复消耗额度，未自动重发", ""); e != nil {
			return e
		}
	}
	return nil
}

type qualityJob struct {
	id, account, batch          int64
	prompt, model, code, effort string
	legacyPrompt                bool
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
	var queued bool
	// Most of the time monitoring is idle. Avoid opening a transaction or taking a distributed lock then.
	if e := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account_quality_jobs WHERE status='queued')`).Scan(&queued); e != nil || !queued {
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
	e = tx.QueryRowContext(ctx, `SELECT j.id,j.account_id,b.id,b.prompt,b.model,b.reasoning_effort,b.legacy_prompt FROM account_quality_jobs j
 JOIN account_quality_batches b ON b.id=j.batch_id WHERE j.status='queued'
 AND NOT EXISTS (SELECT 1 FROM account_quality_jobs r WHERE r.account_id=j.account_id AND r.status='running')
 ORDER BY j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`).Scan(&job.id, &job.account, &job.batch, &job.prompt, &job.model, &job.effort, &job.legacyPrompt)
	if errors.Is(e, sql.ErrNoRows) {
		return job, nil
	}
	if e != nil {
		return job, e
	}
	if strings.Contains(job.prompt, qualityCodePlaceholder) || strings.Contains(job.prompt, "{{CODE}}") || (!job.legacyPrompt && strings.Contains(job.prompt, "{{code}}")) {
		job.code, e = qualityCode()
		if e != nil {
			return job, e
		}
	}
	_, e = tx.ExecContext(ctx, `UPDATE account_quality_jobs SET status='running',started_at=now(),slot=$1,code=$2 WHERE id=$3`, slot, job.code, job.id)
	if e != nil {
		return job, e
	}
	if _, e = tx.ExecContext(ctx, `UPDATE account_quality_batches SET started_at=coalesce(started_at,now()) WHERE id=$1 AND started_at IS NULL`, job.batch); e != nil {
		return job, e
	}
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
	status, output, note, matchText := "failed", "", "监测执行异常；未自动重试", ""
	defer func() {
		if recover() != nil {
			slog.Error("account quality probe interrupted", "job_id", j.id, "account_id", j.account)
		}
		finish, c := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer c()
		err := s.finish(finish, j.id, status, output, note, matchText)
		if err != nil && matchText != "" {
			// A demotion write must not discard a probe response. Retry persistence only, never the probe.
			qualityLog(ctx, "finish with demotion check", err)
			fallback, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer stop()
			err = s.finish(fallback, j.id, status, output, note, "")
		}
		qualityLog(ctx, "finish", err)
	}()
	status, output, note, matchText = s.probe(probe, cancel, j)
}
func (s *AccountQualityService) finish(ctx context.Context, id int64, status, output, note, matchText string) error {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var keep int
	var task, batch, account int64
	e = tx.QueryRowContext(ctx, `SELECT t.keep_count,t.id,j.batch_id,j.account_id FROM account_quality_jobs j
   JOIN account_quality_tasks t ON t.id=j.task_id WHERE j.id=$1 AND j.status='running' FOR SHARE OF t`, id).Scan(&keep, &task, &batch, &account)
	if errors.Is(e, sql.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	output = qualityClean(output, qualityOutputLimit)
	result, e := tx.ExecContext(ctx, `UPDATE account_quality_jobs SET status=$2,output=$3,note=$4,finished_at=clock_timestamp(),slot=NULL,has_svg=$5 WHERE id=$1 AND status='running'`, id, status, output, qualityClean(note, 2048), qualitySVGHint.MatchString(output))
	if e != nil {
		return e
	}
	n, e := result.RowsAffected()
	if e != nil || n == 0 {
		return e
	}
	keyword, until, e := qualityAutoDemote(ctx, tx, account, matchText)
	if e != nil {
		return e
	}
	if until != nil {
		if _, e = tx.ExecContext(ctx, `UPDATE account_quality_jobs SET demotion_keyword=$2,auto_demoted_until=$3 WHERE id=$1`, id, keyword, until); e != nil {
			return e
		}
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

func (s *AccountQualityService) probe(ctx context.Context, cancel context.CancelFunc, j qualityJob) (string, string, string, string) {
	a, e := s.probes.accountRepo.GetByID(ctx, j.account)
	if errors.Is(e, ErrAccountNotFound) {
		return "skipped", "", "指定账户已删除或不存在", ""
	}
	if e != nil {
		return "failed", "", "无法读取指定账户", ""
	}
	if !qualityProbeAccountAvailable(a) {
		return "skipped", "", "执行时账户已不可调度", ""
	}
	if !s.qualityCredentialsAvailable(ctx, a) {
		return "skipped", "", "母账户凭据暂不可用", ""
	}
	if !qualityModelAllowed(a, j.model) {
		return "skipped", "", "此账户不支持选定模型的质量监测", ""
	}
	if a.IsOpenAI() || a.IsGrok() {
		capability := OpenAIEndpointCapabilityChatCompletions
		if qualityOpenAIUsesResponses(a) {
			capability = OpenAIEndpointCapabilityResponses
		}
		if reason := openAICompatibleAccountEligibilityFailureReasonBeforeProfit(ctx, a, a.Platform, j.model, false, capability); reason != "" {
			return "skipped", "", "选定模型当前不可调度：" + reason, ""
		}
	} else if !a.IsSchedulableForModelWithContext(ctx, j.model) {
		return "skipped", "", "选定模型当前不可调度", ""
	}
	if j.effort != "" && !qualitySupportsEffort(a, j.model, j.effort) {
		return "skipped", "", "选定模型不支持配置的思考等级", ""
	}
	slot, e := s.slots.AcquireAccountSlot(ctx, a.ID, a.Concurrency)
	if e != nil {
		return "failed", "", "无法获取账户并发槽", ""
	}
	if !slot.Acquired {
		return "skipped", "", "账户并发已满，优先保障业务请求", ""
	}
	defer slot.ReleaseFunc()
	sink := &qualityProbeSink{cancel: cancel, prompt: j.prompt}
	g, _ := gin.CreateTestContext(httptest.NewRecorder())
	g.Request = httptest.NewRequestWithContext(ctx, "POST", "/internal/account-quality", nil)
	g.Set(accountTestBackgroundKey, true)
	g.Set(accountQualitySinkKey, sink)
	g.Set(accountQualityEffortKey, j.effort)
	initAccountTestLogger(g, a.ID, j.model, "quality")
	bindAccountTestPlatform(g, a)
	e = s.probes.routeAccountTest(g, a, j.model, j.prompt, AccountTestModeDefault, AccountTestOptions{})
	out := sink.out.String()
	switch {
	case sink.overflow:
		return "failed", out, "输出超过 128 KiB；已中止并保留部分内容", ""
	case ctx.Err() != nil:
		return "failed", out, "请求超时或服务停止", ""
	case e != nil:
		return "failed", out, logredact.RedactText(e.Error(), "api_key", "authorization"), sink.upstreamError
	case !sink.complete || strings.TrimSpace(out) == "":
		return "failed", out, "模型未返回完整的文本输出", ""
	}
	return "completed", out, "", out
}
