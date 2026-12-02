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

var qualityModel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$`)

type QualityTemplate struct {
	ID       string               `json:"id"`
	Revision int64                `json:"revision"`
	Name     string               `json:"name"`
	Prompt   string               `json:"prompt"`
	Format   *QualityResultFormat `json:"result_format"`
}

func (s *AccountQualityService) Templates(ctx context.Context) ([]QualityTemplate, error) {
	out := []QualityTemplate{}
	rows, err := s.db.QueryContext(ctx, `SELECT id,revision,name,prompt,result_format FROM account_quality_templates ORDER BY name,id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t QualityTemplate
		if err = rows.Scan(&t.ID, &t.Revision, &t.Name, &t.Prompt, &t.Format); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *AccountQualityService) SaveTemplate(ctx context.Context, t QualityTemplate) (QualityTemplate, error) {
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" || len(t.Name) > 160 || strings.TrimSpace(t.Prompt) == "" || len(t.Prompt) > 8192 || strings.ContainsRune(t.Name+t.Prompt, 0) {
		return t, qualityBad("请输入有效的模板名称和提示词（提示词最多 8192 字节）")
	}
	var format any
	if t.Format != nil {
		if err := t.Format.validate(); err != nil {
			return t, err
		}
		encoded, err := json.Marshal(t.Format)
		if err != nil {
			return t, err
		}
		format = string(encoded)
	}
	if t.ID != "" {
		err := s.db.QueryRowContext(ctx, `UPDATE account_quality_templates SET name=$1,prompt=$2,result_format=coalesce($3::jsonb,result_format),revision=revision+1 WHERE id=$4 AND revision=$5 RETURNING revision,result_format`, t.Name, t.Prompt, format, t.ID, t.Revision).Scan(&t.Revision, &t.Format)
		if errors.Is(err, sql.ErrNoRows) {
			return t, qualityConflict("模板已更新或不存在，请重新打开模板管理")
		}
		return t, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return t, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, `SELECT id FROM account_quality_settings WHERE id=1 FOR UPDATE`); err != nil {
		return t, err
	}
	err = tx.QueryRowContext(ctx, `INSERT INTO account_quality_templates(id,name,prompt,result_format)
 SELECT 't-'||gen_random_uuid()::text,$1,$2,coalesce($3::jsonb,'{}'::jsonb) WHERE (SELECT count(*) FROM account_quality_templates)<100 RETURNING id,revision,result_format`, t.Name, t.Prompt, format).Scan(&t.ID, &t.Revision, &t.Format)
	if errors.Is(err, sql.ErrNoRows) {
		return t, qualityBad("最多可保存 100 个模板")
	}
	if err != nil {
		return t, err
	}
	return t, tx.Commit()
}

type QualityTask struct {
	ID             int64      `json:"id"`
	Revision       int64      `json:"revision"`
	Name           string     `json:"name"`
	TemplateID     string     `json:"template_id"`
	Model          string     `json:"model"`
	Effort         string     `json:"reasoning_effort"`
	Enabled        bool       `json:"enabled"`
	Period         string     `json:"period"`
	Every          int        `json:"every"`
	DailyAt        string     `json:"daily_at"`
	Zone           string     `json:"zone"`
	Keep           int        `json:"keep_count"`
	Next           *time.Time `json:"next_at"`
	APIKeyID       int64      `json:"api_key_id"`
	APIGroupID     int64      `json:"api_group_id"`
	FollowEligible bool       `json:"follow_eligible"`
}

type QualityTaskInput struct {
	QualityTask
	AccountIDs []int64 `json:"account_ids"`
}

const qualityTaskCols = `t.id,t.revision,t.name,t.template_id,t.model,t.reasoning_effort,t.enabled,t.period,t.interval_count,t.daily_at,t.zone,t.keep_count,t.next_at,t.follow_eligible,coalesce(t.api_key_id,0),coalesce(t.api_group_id,0)`

func (t *QualityTask) args() []any {
	return []any{&t.ID, &t.Revision, &t.Name, &t.TemplateID, &t.Model, &t.Effort, &t.Enabled, &t.Period, &t.Every, &t.DailyAt, &t.Zone, &t.Keep, &t.Next, &t.FollowEligible, &t.APIKeyID, &t.APIGroupID}
}

func (t QualityTask) next(now time.Time, previous *time.Time) (time.Time, error) {
	if t.Period != "daily" {
		unit := time.Minute
		if t.Period == "hourly" {
			unit = time.Hour
		}
		step := time.Duration(t.Every) * unit
		if previous != nil {
			// Stay aligned to the task's cadence; no burst of missed runs after downtime.
			return previous.Add((now.Sub(*previous)/step + 1) * step), nil
		}
		return now.Add(step), nil
	}
	loc, err := time.LoadLocation(t.Zone)
	if err != nil || t.Zone == "" || t.Zone == "Local" {
		return time.Time{}, qualityBad("请选择有效的 IANA 时区")
	}
	at, err := time.Parse("15:04", t.DailyAt)
	if err != nil || at.Format("15:04") != t.DailyAt {
		return time.Time{}, qualityBad("每日时间格式为 HH:mm")
	}
	spec, err := cron.ParseStandard(fmt.Sprintf("%d %d * * *", at.Minute(), at.Hour()))
	if err != nil {
		return time.Time{}, err
	}
	next := spec.Next(now.In(loc))
	if previous != nil && previous.In(loc).Format(time.DateOnly) == next.Format(time.DateOnly) {
		next = spec.Next(next)
	}
	return next, nil
}

func (t *QualityTaskInput) validate() error {
	t.Name = strings.TrimSpace(t.Name)
	if t.Name == "" || len(t.Name) > 160 || strings.ContainsRune(t.Name, 0) || t.TemplateID == "" || len(t.TemplateID) > 100 || strings.ContainsRune(t.TemplateID, 0) || !qualityModel.MatchString(t.Model) || qualityMediaModel(t.Model) || t.Keep < 1 || t.Keep > 100 {
		return qualityBad("请输入名称、选择模板和文本模型，并保留 1–100 条历史")
	}
	switch t.Effort {
	case "", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra":
	default:
		return qualityBad("无效的思考等级")
	}
	switch t.Period {
	case "daily":
		t.Every = 1
	case "hourly":
		if t.Every < 1 || t.Every > 24 {
			return qualityBad("小时周期须为 1–24 小时")
		}
	case "minutely":
		if t.Every < 1 || t.Every > 60 {
			return qualityBad("分钟周期须为 1–60 分钟")
		}
	default:
		return qualityBad("无效的监测周期")
	}
	if t.Period != "daily" {
		t.DailyAt, t.Zone = "", ""
	}
	if t.APIKeyID < 1 {
		return qualityBad("请选择有效且已分组的 API 密钥")
	}
	if len(t.Zone) > 128 || len(t.AccountIDs) == 0 || len(t.AccountIDs) > 50000 {
		return qualityBad("请选择账号（单任务最多 50000 个）并填写有效时区")
	}
	for _, id := range t.AccountIDs {
		if id < 1 {
			return qualityBad("无效的账号编号")
		}
	}
	return nil
}

func (s *AccountQualityService) SaveTask(ctx context.Context, userID, id int64, in QualityTaskInput) (QualityTask, error) {
	t := &in.QualityTask
	t.ID = id
	t.FollowEligible = false
	if err := in.validate(); err != nil {
		return *t, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return *t, err
	}
	defer tx.Rollback()
	if err = qualityCheckOwnedKey(ctx, tx, userID, t.APIKeyID, t.APIGroupID); err != nil {
		return *t, err
	}
	var now time.Time
	var templateExists bool
	if err = tx.QueryRowContext(ctx, `SELECT now(),EXISTS(SELECT 1 FROM account_quality_templates WHERE id=$1)`, t.TemplateID).Scan(&now, &templateExists); err != nil {
		return *t, err
	}
	if !templateExists {
		return *t, qualityBad("请选择已保存的模板")
	}
	next, err := t.next(now, nil)
	if err != nil {
		return *t, err
	}
	t.Next = nil
	if t.Enabled {
		t.Next = &next
	}
	var old QualityTask
	if id != 0 {
		err = tx.QueryRowContext(ctx, `SELECT `+qualityTaskCols+` FROM account_quality_tasks t WHERE t.id=$1 FOR UPDATE`, id).Scan(old.args()...)
		if errors.Is(err, sql.ErrNoRows) {
			return *t, qualityMissing()
		}
		if err != nil {
			return *t, err
		}
		if t.Revision != old.Revision {
			return *t, qualityConflict("任务已被修改，请重新打开后再保存")
		}
		if t.Enabled && old.Enabled && old.Period == t.Period && old.Every == t.Every && old.DailyAt == t.DailyAt && old.Zone == t.Zone && old.Next != nil {
			t.Next = old.Next
		}
	}
	args := []any{t.Name, t.TemplateID, t.Model, t.Effort, t.Enabled, t.Period, t.Every, t.DailyAt, t.Zone, t.Keep, t.Next, t.APIKeyID, t.APIGroupID}
	if id == 0 {
		err = tx.QueryRowContext(ctx, `INSERT INTO account_quality_tasks(name,template_id,model,reasoning_effort,enabled,period,interval_count,daily_at,zone,keep_count,next_at,api_key_id,api_group_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id,revision`, args...).Scan(&t.ID, &t.Revision)
	} else {
		err = tx.QueryRowContext(ctx, `UPDATE account_quality_tasks SET name=$1,template_id=$2,model=$3,reasoning_effort=$4,enabled=$5,period=$6,interval_count=$7,daily_at=$8,zone=$9,keep_count=$10,next_at=$11,api_key_id=$12,api_group_id=$13,follow_eligible=false,revision=revision+1
    WHERE id=$14 RETURNING revision`, append(args, id)...).Scan(&t.Revision)
	}
	if err != nil {
		return *t, err
	}
	// Allow temporarily unavailable accounts in the configuration; the runner still checks health before sending.
	ids, _ := json.Marshal(in.AccountIDs)
	var want, got int
	// A paused association remains configured on a same-key edit: its checkbox is intentionally hidden.
	err = tx.QueryRowContext(ctx, `WITH requested AS (
    SELECT DISTINCT value::bigint AS id FROM jsonb_array_elements_text($2::jsonb)
 ), saved AS (
    INSERT INTO account_quality_task_accounts(task_id,account_id,account_name)
    SELECT $1,r.id,a.name FROM requested r JOIN accounts a ON a.id=r.id
    WHERE `+qualityScope+` AND a.schedulable
     AND EXISTS (SELECT 1 FROM account_groups ag WHERE ag.account_id=r.id AND ag.group_id=$3)
    ON CONFLICT (task_id,account_id) DO UPDATE SET account_name=excluded.account_name RETURNING account_id
 ), removed AS (
    DELETE FROM account_quality_task_accounts m WHERE m.task_id=$1 AND NOT EXISTS (SELECT 1 FROM requested r WHERE r.id=m.account_id)
    AND NOT ($4::boolean AND EXISTS (SELECT 1 FROM accounts a WHERE a.id=m.account_id AND `+qualityScope+` AND NOT a.schedulable
      AND EXISTS (SELECT 1 FROM account_groups ag WHERE ag.account_id=a.id AND ag.group_id=$3)))
 ) SELECT (SELECT count(*) FROM requested),(SELECT count(*) FROM saved)`, t.ID, string(ids), t.APIGroupID, old.APIKeyID == t.APIKeyID && old.APIGroupID == t.APIGroupID).Scan(&want, &got)
	if err != nil {
		return *t, err
	}
	if want != got {
		return *t, qualityConflict("部分账号的调度已关闭或已不属于密钥分组，请重新选择")
	}
	if id != 0 && old.Keep > t.Keep {
		_, err = tx.ExecContext(ctx, `DELETE FROM account_quality_jobs j USING (
    SELECT id,row_number() OVER (PARTITION BY account_id ORDER BY id DESC) AS n FROM account_quality_jobs WHERE task_id=$1 AND `+qualityFinished+`
   ) r WHERE j.id=r.id AND r.n>$2`, id, t.Keep)
		if err != nil {
			return *t, err
		}
		if err = qualityTrimEmpty(ctx, tx, id, t.Keep); err != nil {
			return *t, err
		}
	}
	return *t, tx.Commit()
}

func qualityTrimEmpty(ctx context.Context, tx *sql.Tx, id int64, keep int) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM account_quality_batches WHERE id IN (SELECT id FROM account_quality_batches WHERE task_id=$1 AND total_count=0 ORDER BY id DESC OFFSET $2)`, id, keep)
	return err
}

func qualityHasActive(ctx context.Context, tx *sql.Tx, id int64) (active bool, err error) {
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM account_quality_batches WHERE task_id=$1 AND finished_at IS NULL)`, id).Scan(&active)
	return
}

func (s *AccountQualityService) DeleteTask(ctx context.Context, id int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = tx.QueryRowContext(ctx, `SELECT id FROM account_quality_tasks WHERE id=$1 FOR UPDATE`, id).Scan(&id); errors.Is(err, sql.ErrNoRows) {
		return qualityMissing()
	} else if err != nil {
		return err
	}
	active, err := qualityHasActive(ctx, tx, id)
	if err != nil {
		return err
	}
	if active {
		return qualityConflict("请等本轮监测结束后再删除任务")
	}
	// Release only automatic demotions owned by this task. Shared templates,
	// manual/legacy demotions and gateway usage records are not task-owned.
	accounts, err := qualityLockTaskDemotions(ctx, tx, id)
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM account_quality_tasks WHERE id=$1`, id); err != nil {
		return err
	}
	if err = qualityRefreshDemotion(ctx, tx, accounts); err != nil {
		return err
	}
	return tx.Commit()
}

// Retire invalid selections, not historical jobs or temporarily paused accounts.
const qualityPruneSelections = `WITH pruned AS (
 DELETE FROM account_quality_task_accounts m WHERE m.task_id=$1 AND (
   NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id=m.account_id AND a.deleted_at IS NULL)
   OR NOT EXISTS (SELECT 1 FROM account_groups ag WHERE ag.account_id=m.account_id AND ag.group_id=$2)
 ) RETURNING task_id
)
UPDATE account_quality_tasks SET revision=revision+1 WHERE id=$1 AND EXISTS (SELECT 1 FROM pruned)`

func qualityEnqueue(ctx context.Context, tx *sql.Tx, t QualityTask, source string) (int64, error) {
	if _, err := tx.ExecContext(ctx, qualityPruneSelections, t.ID, t.APIGroupID); err != nil {
		return 0, err
	}
	var batch int64
	err := tx.QueryRowContext(ctx, `INSERT INTO account_quality_batches(task_id,name,prompt,model,reasoning_effort,source,api_key_id,api_group_id,result_format)
    SELECT $1,name,prompt,$2,$3,$4,$6,$7,result_format FROM account_quality_templates WHERE id=$5 RETURNING id`, t.ID, t.Model, t.Effort, source, t.TemplateID, t.APIKeyID, t.APIGroupID).Scan(&batch)
	if err != nil {
		return 0, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO account_quality_jobs(batch_id,task_id,account_id,account_name)
 SELECT $1,$2,m.account_id,a.name FROM account_quality_task_accounts m
 JOIN accounts a ON a.id=m.account_id AND a.deleted_at IS NULL
 WHERE m.task_id=$2 AND EXISTS (SELECT 1 FROM account_groups ag WHERE ag.account_id=m.account_id AND ag.group_id=$3)
 ORDER BY m.account_id`, batch, t.ID, t.APIGroupID)
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return 0, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE account_quality_batches SET total_count=$2,finished_at=CASE WHEN $2::int=0 THEN now() END WHERE id=$1`, batch, n)
	if err == nil && n == 0 {
		err = qualityTrimEmpty(ctx, tx, t.ID, t.Keep)
	}
	return n, err
}

func (s *AccountQualityService) QueueTask(ctx context.Context, userID, id int64) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var t QualityTask
	err = tx.QueryRowContext(ctx, `SELECT `+qualityTaskCols+` FROM account_quality_tasks t WHERE t.id=$1 FOR UPDATE`, id).Scan(t.args()...)
	if errors.Is(err, sql.ErrNoRows) {
		return qualityMissing()
	}
	if err != nil {
		return err
	}
	active, err := qualityHasActive(ctx, tx, id)
	if err != nil {
		return err
	}
	if active {
		return qualityConflict("该任务已有一轮监测排队或执行中")
	}
	if err = qualityCheckOwnedKey(ctx, tx, userID, t.APIKeyID, t.APIGroupID); err != nil {
		return err
	}
	n, err := qualityEnqueue(ctx, tx, t, "manual")
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if n == 0 {
		return qualityConflict("没有仍在绑定分组内的监测账号，请重新选择")
	}
	s.wake()
	return nil
}

func (s *AccountQualityService) schedule(ctx context.Context) error {
	for i := 0; i < 20; i++ {
		more, err := s.scheduleOne(ctx)
		if err != nil || !more {
			return err
		}
	}
	return nil
}

func (s *AccountQualityService) scheduleOne(ctx context.Context) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var t QualityTask
	var now time.Time
	err = tx.QueryRowContext(ctx, `SELECT `+qualityTaskCols+`,now() FROM account_quality_tasks t WHERE t.enabled AND t.api_key_id IS NOT NULL AND t.next_at<=now()
   ORDER BY t.next_at,t.id LIMIT 1 FOR UPDATE SKIP LOCKED`).Scan(append(t.args(), &now)...)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	next, err := t.next(now, t.Next)
	if err != nil {
		return false, err
	}
	active, err := qualityHasActive(ctx, tx, t.ID)
	if err != nil {
		return false, err
	}
	var n int64
	if !active {
		if err = qualityCheckTaskKey(ctx, tx, t); err != nil {
			switch app.Reason(err) {
			case "QUALITY_INVALID", "QUALITY_CONFLICT":
				if _, err = tx.ExecContext(ctx, `UPDATE account_quality_tasks SET enabled=false,next_at=NULL,revision=revision+1 WHERE id=$1`, t.ID); err != nil {
					return false, err
				}
				return true, tx.Commit()
			default:
				return false, err
			}
		}
		n, err = qualityEnqueue(ctx, tx, t, "scheduled")
		if err != nil {
			return false, err
		}
		if n == 0 {
			if _, err = tx.ExecContext(ctx, `UPDATE account_quality_tasks SET enabled=false,next_at=NULL,revision=revision+1 WHERE id=$1`, t.ID); err != nil {
				return false, err
			}
			return true, tx.Commit()
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE account_quality_tasks SET next_at=$1 WHERE id=$2`, next, t.ID); err != nil {
		return false, err
	}
	if err = tx.Commit(); err == nil && n > 0 {
		s.wake()
	}
	return true, err
}
func (s *AccountQualityService) SetTaskEnabled(ctx context.Context, userID, id, revision int64, enabled bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var t QualityTask
	var now time.Time
	err = tx.QueryRowContext(ctx, `SELECT `+qualityTaskCols+`,now() FROM account_quality_tasks t WHERE t.id=$1 FOR UPDATE`, id).Scan(append(t.args(), &now)...)
	if errors.Is(err, sql.ErrNoRows) {
		return qualityMissing()
	}
	if err != nil {
		return err
	}
	if t.Revision != revision {
		return qualityConflict("任务已被其他管理员修改，请刷新后重试")
	}
	if t.Enabled == enabled {
		return nil
	}
	var next *time.Time
	if enabled {
		if err = qualityCheckOwnedKey(ctx, tx, userID, t.APIKeyID, t.APIGroupID); err != nil {
			return err
		}
		n, e := t.next(now, nil)
		if e != nil {
			return e
		}
		next = &n
	}
	if _, err = tx.ExecContext(ctx, `UPDATE account_quality_tasks SET enabled=$2,next_at=$3,revision=revision+1 WHERE id=$1`, id, enabled, next); err != nil {
		return err
	}
	return tx.Commit()
}

func qualityCheckTaskKey(ctx context.Context, db qualityQueryRower, t QualityTask) error {
	group, e := qualityKeyGroup(ctx, db, t.APIKeyID)
	if e != nil {
		return e
	}
	if group != t.APIGroupID {
		return qualityConflict("密钥分组已改变，请重新编辑任务并选择账号")
	}
	return nil
}
