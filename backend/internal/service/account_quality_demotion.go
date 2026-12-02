package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lib/pq"
)

const qualityMaxDemotionMinutes = 43200

// A nil duration inherits the default. Explicit durations have priority over inherited durations.
type QualityDemotionRule struct {
	Keyword string `json:"keyword"`
	Minutes *int   `json:"minutes"`
}

type QualityDemotionSettings struct {
	Revision int64                 `json:"revision"`
	Minutes  int                   `json:"default_minutes"`
	Auto     bool                  `json:"auto_enabled"`
	Rules    []QualityDemotionRule `json:"rules"`
}

const qualityDemotionCols = `revision,default_minutes,auto_enabled,rules`

func readQualityDemotion(row *sql.Row) (v QualityDemotionSettings, err error) {
	var raw []byte
	if err = row.Scan(&v.Revision, &v.Minutes, &v.Auto, &raw); err == nil {
		err = json.Unmarshal(raw, &v.Rules)
	}
	return
}

func (s *AccountQualityService) DemotionSettings(ctx context.Context) (QualityDemotionSettings, error) {
	return readQualityDemotion(s.db.QueryRowContext(ctx, `SELECT `+qualityDemotionCols+` FROM account_quality_demotion_settings WHERE id=1`))
}

func (s *AccountQualityService) SaveDemotionSettings(ctx context.Context, v QualityDemotionSettings) (QualityDemotionSettings, error) {
	if v.Minutes < 1 || v.Minutes > qualityMaxDemotionMinutes {
		return v, qualityBad("默认降级时长须在 1 分钟至 30 天之间")
	}
	if len(v.Rules) > 50 || v.Auto && len(v.Rules) == 0 {
		return v, qualityBad("最多允许 50 条规则；启用自动降级时至少需要一条规则")
	}
	if v.Rules == nil {
		v.Rules = []QualityDemotionRule{}
	}
	seen := make(map[string]bool, len(v.Rules))
	for i := range v.Rules {
		r := &v.Rules[i]
		r.Keyword = strings.TrimSpace(r.Keyword)
		key := strings.ToLower(r.Keyword)
		if key == "" || utf8.RuneCountInString(key) > 240 || strings.ContainsAny(key, "\x00\r\n") || seen[key] {
			return v, qualityBad("每条规则须使用不重复的单行关键词（1–240 字符）")
		}
		if r.Minutes != nil && (*r.Minutes < 1 || *r.Minutes > qualityMaxDemotionMinutes) {
			return v, qualityBad("规则降级时长须在 1 分钟至 30 天之间，留空沿用默认时长")
		}
		seen[key] = true
	}
	raw, err := json.Marshal(v.Rules)
	if err != nil {
		return v, err
	}
	v, err = readQualityDemotion(s.db.QueryRowContext(ctx, `UPDATE account_quality_demotion_settings
 SET default_minutes=$2,auto_enabled=$3,rules=$4::jsonb,revision=revision+1 WHERE id=1 AND revision=$1 RETURNING `+qualityDemotionCols,
		v.Revision, v.Minutes, v.Auto, string(raw)))
	if errors.Is(err, sql.ErrNoRows) {
		err = qualityConflict("降级设置已更改，请重新读取")
	}
	return v, err
}

// Lock the account before changing any source. Serialize manual restores,
// competing tasks and task deletion; refresh in a separate SQL statement to
// see all source changes committed before taking the lock.
func qualityLockDemotionAccount(ctx context.Context, tx *sql.Tx, id int64) error {
	return tx.QueryRowContext(ctx, `SELECT id FROM accounts a WHERE a.id=$1 AND `+qualityScope+` FOR NO KEY UPDATE`, id).Scan(&id)
}

// The value consumed by the hot scheduler stays on the account. Publish the
// outbox event only for a genuinely changed effective deadline.
const qualityRefreshDemotionSQL = `WITH effective AS (
 SELECT a.id,greatest(
     CASE WHEN a.quality_manual_demoted_until>statement_timestamp() THEN a.quality_manual_demoted_until END,
     (SELECT max(s.demoted_until) FROM account_quality_task_demotions s
      WHERE s.account_id=a.id AND s.demoted_until>statement_timestamp())
   ) AS until
 FROM accounts a WHERE a.id=ANY($1::bigint[]) AND a.deleted_at IS NULL
), changed AS (
 UPDATE accounts a SET quality_demoted_until=e.until,updated_at=now()
 FROM effective e WHERE a.id=e.id AND a.quality_demoted_until IS DISTINCT FROM e.until RETURNING a.id
)
INSERT INTO scheduler_outbox(event_type,account_id) SELECT $2,id FROM changed`

func qualityRefreshDemotion(ctx context.Context, tx *sql.Tx, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, qualityRefreshDemotionSQL, pq.Array(ids), SchedulerOutboxEventAccountChanged)
	return err
}

// Lock in stable order before deleting a task's sources (by FK cascade).
func qualityLockTaskDemotions(ctx context.Context, tx *sql.Tx, task int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT a.id FROM account_quality_task_demotions d
 JOIN accounts a ON a.id=d.account_id WHERE d.task_id=$1 ORDER BY a.id FOR NO KEY UPDATE OF a`, task)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (s *AccountQualityService) Demote(ctx context.Context, id, revision int64, restore bool) (*time.Time, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	minutes := 0
	if !restore {
		var current int64
		err = tx.QueryRowContext(ctx, `SELECT revision,default_minutes FROM account_quality_demotion_settings WHERE id=1 FOR SHARE`).Scan(&current, &minutes)
		if err != nil {
			return nil, err
		}
		if current != revision {
			return nil, qualityConflict("默认降级时长可能已更改，请重新确认")
		}
	}
	err = qualityLockDemotionAccount(ctx, tx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, qualityMissing()
	}
	if err != nil {
		return nil, err
	}
	if restore {
		if _, err = tx.ExecContext(ctx, `DELETE FROM account_quality_task_demotions WHERE account_id=$1`, id); err != nil {
			return nil, err
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE accounts SET quality_manual_demoted_until=CASE WHEN $2::int=0 THEN NULL
 ELSE greatest(quality_manual_demoted_until,statement_timestamp()+$2*interval '1 minute') END WHERE id=$1`, id, minutes); err != nil {
		return nil, err
	}
	if err = qualityRefreshDemotion(ctx, tx, []int64{id}); err != nil {
		return nil, err
	}
	var until *time.Time
	if err = tx.QueryRowContext(ctx, `SELECT quality_demoted_until FROM accounts WHERE id=$1`, id).Scan(&until); err != nil {
		return nil, err
	}
	return until, tx.Commit()
}

func qualityAutoDemote(ctx context.Context, tx *sql.Tx, task, id int64, text string, templateFallback bool) (keyword string, until *time.Time, err error) {
	if text == "" && !templateFallback {
		return
	}
	v, err := readQualityDemotion(tx.QueryRowContext(ctx, `SELECT `+qualityDemotionCols+` FROM account_quality_demotion_settings WHERE id=1 AND (auto_enabled OR $1::boolean) FOR SHARE`, templateFallback))
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	var matched *QualityDemotionRule
	if v.Auto && text != "" {
		text = strings.ToLower(text)
		for i := range v.Rules {
			r := &v.Rules[i]
			if !strings.Contains(text, strings.ToLower(r.Keyword)) {
				continue
			}
			if r.Minutes != nil {
				matched = r
				break
			}
			if matched == nil {
				matched = r
			}
		}
	}
	if matched == nil && !templateFallback {
		return "", nil, nil
	}
	minutes := v.Minutes
	if matched != nil {
		keyword = matched.Keyword
		if matched.Minutes != nil {
			minutes = *matched.Minutes
		}
	}
	err = qualityLockDemotionAccount(ctx, tx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	// Retain a task's deadline independently, even under a longer manual or
	// other-task demotion. Deleting either source must reveal the remaining one.
	err = tx.QueryRowContext(ctx, `INSERT INTO account_quality_task_demotions AS d(task_id,account_id,demoted_until)
 VALUES($1,$2,statement_timestamp()+$3::int*interval '1 minute')
 ON CONFLICT(task_id,account_id) DO UPDATE SET demoted_until=greatest(d.demoted_until,excluded.demoted_until)
 RETURNING demoted_until`, task, id, minutes).Scan(&until)
	if err != nil {
		return "", nil, err
	}
	return keyword, until, qualityRefreshDemotion(ctx, tx, []int64{id})
}
