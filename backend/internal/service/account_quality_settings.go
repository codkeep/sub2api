package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	app "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/robfig/cron/v3"
)

// Monitor ChatGPT sign-in accounts using the OAuth/setup-token transport.
// API keys (including third-party compatible URLs) are intentionally out of scope.
const qualityScope = `a.deleted_at IS NULL AND a.platform='openai' AND a.type IN ('oauth','setup-token') AND (a.extra->'synthetic_ui_test') IS DISTINCT FROM 'true'::jsonb`

// A shadow uses its own scheduling flags, but may only borrow live parent credentials.
const qualityEligible = `(a.status='active' AND a.schedulable
 AND (NOT a.auto_pause_on_expired OR a.expires_at IS NULL OR a.expires_at>now())
 AND (a.overload_until IS NULL OR a.overload_until<=now())
 AND (a.rate_limit_reset_at IS NULL OR a.rate_limit_reset_at<=now())
 AND (a.temp_unschedulable_until IS NULL OR a.temp_unschedulable_until<=now())
 AND (a.parent_account_id IS NULL OR EXISTS (
   SELECT 1 FROM accounts p WHERE p.id=a.parent_account_id AND p.deleted_at IS NULL AND p.platform='openai'
    AND p.type='oauth' AND p.parent_account_id IS NULL AND p.status='active'
    AND (p.extra->'synthetic_ui_test') IS DISTINCT FROM 'true'::jsonb
    AND (NOT p.auto_pause_on_expired OR p.expires_at IS NULL OR p.expires_at>now())
    AND (p.temp_unschedulable_until IS NULL OR p.temp_unschedulable_until<=now()))))`
const qualityFinished = `status IN ('completed','failed','skipped')`
const qualityFields = `revision,enabled,daily_at,zone,model,active_template,templates,keep_count,next_at`
const qualityCodePlaceholder = "（每次随机生成8位英文大写字母）"

var qualityID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
var qualityModel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$`)

type QualityTemplate struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Prompt string `json:"prompt"`
}
type QualitySettings struct {
	Revision       int64             `json:"revision"`
	Enabled        bool              `json:"enabled"`
	DailyAt        string            `json:"daily_at"`
	Zone           string            `json:"zone"`
	Model          string            `json:"model"`
	ActiveTemplate string            `json:"active_template"`
	Templates      []QualityTemplate `json:"templates"`
	Keep           int               `json:"keep_count"`
	Next           *time.Time        `json:"next_at"`
}

func (v *QualitySettings) selected() (QualityTemplate, bool) {
	for _, t := range v.Templates {
		if t.ID == v.ActiveTemplate {
			return t, true
		}
	}
	return QualityTemplate{}, false
}
func qualityBad(msg string) error      { return app.BadRequest("QUALITY_INVALID", msg) }
func qualityConflict(msg string) error { return app.Conflict("QUALITY_CONFLICT", msg) }
func qualityMissing() error {
	return app.NotFound("QUALITY_NOT_FOUND", "未找到对应的账户或监测记录")
}
func qualityNext(v *QualitySettings, now time.Time, lastScheduled *time.Time) (time.Time, error) {
	loc, err := time.LoadLocation(v.Zone)
	if err != nil || v.Zone == "" || v.Zone == "Local" {
		return time.Time{}, qualityBad("请选择有效的 IANA 时区")
	}
	t, e := time.Parse("15:04", v.DailyAt)
	if e != nil || t.Format("15:04") != v.DailyAt {
		return time.Time{}, qualityBad("每日时间格式为 HH:mm")
	}
	spec, err := cron.ParseStandard(fmt.Sprintf("%d %d * * *", t.Minute(), t.Hour()))
	if err != nil {
		return time.Time{}, err
	}
	next := spec.Next(now.In(loc))
	// During fall-back the same local time can occur twice. Charge at most once for that scheduled day.
	if lastScheduled != nil && lastScheduled.In(loc).Format(time.DateOnly) == next.Format(time.DateOnly) {
		next = spec.Next(next)
	}
	return next, nil
}
func (v *QualitySettings) validate() error {
	if len(v.Templates) < 1 || len(v.Templates) > 32 || v.Keep < 1 || v.Keep > 100 || !qualityModel.MatchString(v.Model) || isOpenAIImageModel(v.Model) {
		return qualityBad("请设置文本模型、1–32 个模板及 1–100 条历史记录")
	}
	seen := map[string]bool{}
	for i := range v.Templates {
		t := &v.Templates[i]
		t.Name = strings.TrimSpace(t.Name)
		if !qualityID.MatchString(t.ID) || seen[t.ID] || t.Name == "" || len(t.Name) > 160 || strings.TrimSpace(t.Prompt) == "" || len(t.Prompt) > 8192 || strings.ContainsRune(t.Prompt+t.Name, 0) {
			return qualityBad("模板名称或提示词无效（提示词最多 8192 字节），或模板标识重复")
		}
		seen[t.ID] = true
	}
	if !seen[v.ActiveTemplate] {
		return qualityBad("请选择已保存的模板")
	}
	return nil
}
func readQualitySettings(row *sql.Row) (v QualitySettings, err error) {
	var raw []byte
	err = row.Scan(&v.Revision, &v.Enabled, &v.DailyAt, &v.Zone, &v.Model, &v.ActiveTemplate, &raw, &v.Keep, &v.Next)
	if err == nil {
		err = json.Unmarshal(raw, &v.Templates)
	}
	return
}
func (s *AccountQualityService) Settings(ctx context.Context) (QualitySettings, error) {
	return readQualitySettings(s.db.QueryRowContext(ctx, `SELECT `+qualityFields+` FROM account_quality_settings WHERE id=1`))
}
func (s *AccountQualityService) Save(ctx context.Context, v QualitySettings) (QualitySettings, error) {
	if err := v.validate(); err != nil {
		return v, err
	}
	next, err := qualityNext(&v, time.Now(), nil)
	if err != nil {
		return v, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return v, err
	}
	defer tx.Rollback()
	old, err := readQualitySettings(tx.QueryRowContext(ctx, `SELECT `+qualityFields+` FROM account_quality_settings WHERE id=1 FOR UPDATE`))
	if err != nil {
		return v, err
	}
	if old.Revision != v.Revision {
		return v, qualityConflict("设置已被其他管理员修改，请重新加载后再保存")
	}
	v.Next = nil
	if v.Enabled {
		v.Next = &next
		if old.Enabled && old.Zone == v.Zone && old.DailyAt == v.DailyAt && old.Next != nil {
			v.Next = old.Next
		}
	}
	raw, err := json.Marshal(v.Templates)
	if err != nil {
		return v, err
	}
	v.Revision++
	_, err = tx.ExecContext(ctx, `UPDATE account_quality_settings SET revision=$1,enabled=$2,daily_at=$3,zone=$4,model=$5,active_template=$6,templates=$7,keep_count=$8,next_at=$9 WHERE id=1`, v.Revision, v.Enabled, v.DailyAt, v.Zone, v.Model, v.ActiveTemplate, string(raw), v.Keep, v.Next)
	if err != nil {
		return v, err
	}
	if old.Enabled && !v.Enabled {
		_, err = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs j USING account_quality_batches b WHERE j.batch_id=b.id AND j.status='queued' AND b.source='scheduled'`)
		if err != nil {
			return v, err
		}
	}
	if old.Keep > v.Keep {
		_, err = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs j USING (SELECT id,row_number() OVER(PARTITION BY account_id ORDER BY id DESC) AS n FROM account_quality_jobs WHERE `+qualityFinished+`) r WHERE r.n>$1 AND j.id=r.id`, v.Keep)
		if err != nil {
			return v, err
		}
	}
	return v, tx.Commit()
}
func (s *AccountQualityService) Demote(ctx context.Context, id int64, minutes int) error {
	if minutes < 0 || minutes > 43200 {
		return qualityBad("降级时长须在 1 分钟至 30 天之间，0 表示恢复")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE accounts a SET quality_demoted_until=CASE WHEN $2::int=0 THEN NULL ELSE now()+$2*interval '1 minute' END,updated_at=now() WHERE a.id=$1 AND `+qualityScope, id, minutes)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return qualityMissing()
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO scheduler_outbox(event_type,account_id) VALUES($1,$2)`, SchedulerOutboxEventAccountChanged, id)
	if err != nil {
		return err
	}
	return tx.Commit()
}
func qualityEnqueue(ctx context.Context, tx *sql.Tx, v QualitySettings, id int64, source string) (int64, error) {
	t, ok := v.selected()
	if !ok {
		return 0, qualityBad("监控模板不存在")
	}
	var batch int64
	err := tx.QueryRowContext(ctx, `INSERT INTO account_quality_batches(name,prompt,model,source) VALUES($1,$2,$3,$4) RETURNING id`, t.Name, t.Prompt, v.Model, source).Scan(&batch)
	if err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO account_quality_jobs(account_id,batch_id) SELECT a.id,$1 FROM accounts a WHERE `+qualityScope+` AND `+qualityEligible+` AND ($2::bigint=0 OR a.id=$2) ORDER BY a.id ON CONFLICT (account_id) WHERE status IN ('queued','running') DO NOTHING`, batch, id)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
func (s *AccountQualityService) Queue(ctx context.Context, id int64) error {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	v, e := readQualitySettings(tx.QueryRowContext(ctx, `SELECT `+qualityFields+` FROM account_quality_settings WHERE id=1 FOR SHARE`))
	if e != nil {
		return e
	}
	n, e := qualityEnqueue(ctx, tx, v, id, "manual")
	if e != nil {
		return e
	}
	if n == 0 {
		return qualityConflict("账户当前不可调度，或已有监测在队列中")
	}
	if e = tx.Commit(); e == nil {
		s.wake()
	}
	return e
}
func (s *AccountQualityService) schedule(ctx context.Context) error {
	tx, e := s.db.BeginTx(ctx, nil)
	if e != nil {
		return e
	}
	defer tx.Rollback()
	v, e := readQualitySettings(tx.QueryRowContext(ctx, `SELECT `+qualityFields+` FROM account_quality_settings WHERE id=1 AND enabled AND next_at<=now() FOR UPDATE SKIP LOCKED`))
	if errors.Is(e, sql.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	var dbNow time.Time
	if e = tx.QueryRowContext(ctx, `SELECT now()`).Scan(&dbNow); e != nil {
		return e
	}
	next, e := qualityNext(&v, dbNow, v.Next)
	if e != nil {
		return e
	}
	if _, e = qualityEnqueue(ctx, tx, v, 0, "scheduled"); e != nil {
		return e
	}
	if _, e = tx.ExecContext(ctx, `UPDATE account_quality_settings SET next_at=$1 WHERE id=1`, next); e != nil {
		return e
	}
	if e = tx.Commit(); e == nil {
		s.wake()
	}
	return e
}
