package service

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"log/slog"
	"math/big"
	"net/http/httptest"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/Wei-Shaw/sub2api/internal/util/logredact"
	"github.com/gin-gonic/gin"
)

const accountQualitySinkKey = "account_quality_probe_sink"
const qualityOutputLimit = 128 << 10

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
		if e = s.finish(ctx, id, "failed", "", "执行中断或租期已过；为避免重复消耗额度，未自动重发"); e != nil {
			return e
		}
	}
	return nil
}

type qualityJob struct {
	id, account         int64
	prompt, model, code string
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
func qualityPrompt(template, code string) string {
	return strings.NewReplacer(qualityCodePlaceholder, code, "{{CODE}}", code).Replace(template)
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
	e = tx.QueryRowContext(ctx, `SELECT j.id,j.account_id,b.prompt,b.model FROM account_quality_jobs j JOIN account_quality_batches b ON b.id=j.batch_id WHERE j.status='queued' ORDER BY j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`).Scan(&job.id, &job.account, &job.prompt, &job.model)
	if errors.Is(e, sql.ErrNoRows) {
		return job, nil
	}
	if e != nil {
		return job, e
	}
	if strings.Contains(job.prompt, qualityCodePlaceholder) || strings.Contains(job.prompt, "{{CODE}}") {
		job.code, e = qualityCode()
		if e != nil {
			return job, e
		}
		job.prompt = qualityPrompt(job.prompt, job.code)
	}
	_, e = tx.ExecContext(ctx, `UPDATE account_quality_jobs SET status='running',started_at=now(),slot=$1,code=$2 WHERE id=$3`, slot, job.code, job.id)
	if e != nil {
		return job, e
	}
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
	status, output, note := "failed", "", "监测执行异常；未自动重试"
	defer func() {
		if recover() != nil {
			slog.Error("account quality probe interrupted", "job_id", j.id, "account_id", j.account)
		}
		finish, c := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer c()
		qualityLog(ctx, "finish", s.finish(finish, j.id, status, output, note))
	}()
	status, output, note = s.probe(probe, cancel, j)
}
func (s *AccountQualityService) finish(ctx context.Context, id int64, status, output, note string) error {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	var keep int
	if e = tx.QueryRowContext(ctx, `SELECT keep_count FROM account_quality_settings WHERE id=1 FOR SHARE`).Scan(&keep); e != nil {
		return e
	}
	var account int64
	e = tx.QueryRowContext(ctx, `UPDATE account_quality_jobs SET status=$2,output=$3,note=$4,finished_at=now(),slot=NULL WHERE id=$1 AND status='running' RETURNING account_id`, id, status, qualityClean(output, qualityOutputLimit), qualityClean(note, 2048)).Scan(&account)
	if errors.Is(e, sql.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	_, e = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs WHERE id IN (SELECT id FROM account_quality_jobs WHERE account_id=$1 AND `+qualityFinished+` ORDER BY id DESC OFFSET $2)`, account, keep)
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
func (s *AccountQualityService) probe(ctx context.Context, cancel context.CancelFunc, j qualityJob) (string, string, string) {
	a, e := s.probes.accountRepo.GetByID(ctx, j.account)
	if e != nil {
		return "failed", "", "无法读取指定账户"
	}
	if a == nil || !a.IsOpenAIOAuthLike() || a.IsSyntheticUITest() || !a.IsSchedulable() {
		return "skipped", "", "执行时账户已不可调度"
	}
	if reason := openAICompatibleAccountEligibilityFailureReasonBeforeProfit(ctx, a, PlatformOpenAI, j.model, false, OpenAIEndpointCapabilityResponses); reason != "" {
		return "skipped", "", "选定模型当前不可调度：" + reason
	}
	if isOpenAIImageModel(a.GetMappedModel(j.model)) {
		return "skipped", "", "此账户将选定模型映射到非文本模型"
	}
	if a.IsCredentialShadow() {
		parent, e := resolveCredentialAccount(ctx, s.probes.accountRepo, a)
		if e != nil || !parent.IsCredentialUsableForShadow() || parent.IsSyntheticUITest() {
			return "skipped", "", "母账户凭据暂不可用"
		}
	}
	slot, e := s.slots.AcquireAccountSlot(ctx, a.ID, a.Concurrency)
	if e != nil {
		return "failed", "", "无法获取账户并发槽"
	}
	if !slot.Acquired {
		return "skipped", "", "账户并发已满，优先保障业务请求"
	}
	defer slot.ReleaseFunc()
	sink := &qualityProbeSink{cancel: cancel}
	g, _ := gin.CreateTestContext(httptest.NewRecorder())
	g.Request = httptest.NewRequestWithContext(ctx, "POST", "/internal/account-quality", nil)
	g.Set(accountTestBackgroundKey, true)
	g.Set(accountQualitySinkKey, sink)
	initAccountTestLogger(g, a.ID, j.model, "quality")
	bindAccountTestPlatform(g, a)
	e = s.probes.testOpenAIAccountConnection(g, a, j.model, j.prompt, AccountTestModeDefault)
	out := sink.out.String()
	switch {
	case sink.overflow:
		return "failed", out, "输出超过 128 KiB；已中止并保留部分内容"
	case ctx.Err() != nil:
		return "failed", out, "请求超时或服务停止"
	case e != nil:
		return "failed", out, logredact.RedactText(e.Error(), "api_key", "authorization")
	case !sink.complete || strings.TrimSpace(out) == "":
		return "failed", out, "模型未返回完整的文本输出"
	}
	return "completed", out, ""
}
