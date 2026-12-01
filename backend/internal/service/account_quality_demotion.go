package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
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

// Call in the same transaction as the account change, so the scheduler observes no partial change.
func qualityNotifyDemotion(ctx context.Context, tx *sql.Tx, id int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO scheduler_outbox(event_type,account_id) VALUES($1,$2)`, SchedulerOutboxEventAccountChanged, id)
	return err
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
	var until *time.Time
	err = tx.QueryRowContext(ctx, `UPDATE accounts a SET quality_demoted_until=CASE WHEN $2::int=0 THEN NULL
   ELSE greatest(a.quality_demoted_until,statement_timestamp()+$2*interval '1 minute') END,updated_at=now()
   WHERE a.id=$1 AND `+qualityScope+` RETURNING a.quality_demoted_until`, id, minutes).Scan(&until)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, qualityMissing()
	}
	if err != nil {
		return nil, err
	}
	if err = qualityNotifyDemotion(ctx, tx, id); err != nil {
		return nil, err
	}
	return until, tx.Commit()
}

func qualityAutoDemote(ctx context.Context, tx *sql.Tx, id int64, text string, templateFallback bool) (keyword string, until *time.Time, err error) {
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
	// Never shorten a longer downgrade (including a concurrent manual downgrade).
	err = tx.QueryRowContext(ctx, `UPDATE accounts a SET quality_demoted_until=statement_timestamp()+$2::int*interval '1 minute',updated_at=now()
  WHERE a.id=$1 AND `+qualityScope+` AND (a.quality_demoted_until IS NULL OR a.quality_demoted_until<statement_timestamp()+$2::int*interval '1 minute')
  RETURNING a.quality_demoted_until`, id, minutes).Scan(&until)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	return keyword, until, qualityNotifyDemotion(ctx, tx, id)
}
