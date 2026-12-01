package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

type QualityRetrySettings struct {
	Revision int64    `json:"revision"`
	Enabled  bool     `json:"enabled"`
	Retries  int      `json:"retries"`
	Keywords []string `json:"keywords"`
}

func (s *AccountQualityService) RetrySettings(ctx context.Context) (v QualityRetrySettings, err error) {
	var raw []byte
	err = s.db.QueryRowContext(ctx, `SELECT revision,enabled,retries,keywords FROM account_quality_retry_settings WHERE id=1`).Scan(&v.Revision, &v.Enabled, &v.Retries, &raw)
	if err == nil {
		err = json.Unmarshal(raw, &v.Keywords)
	}
	return
}

func (s *AccountQualityService) SaveRetrySettings(ctx context.Context, v QualityRetrySettings) (QualityRetrySettings, error) {
	if v.Retries < 1 || v.Retries > 5 || len(v.Keywords) > 50 || (v.Enabled && len(v.Keywords) == 0) {
		return v, qualityBad("设置 1–5 次额外重试；启用时至少填写 1 个关键词（最多 50 个）")
	}
	keywords := make([]string, 0, len(v.Keywords))
	seen := map[string]bool{}
	for _, keyword := range v.Keywords {
		keyword = strings.TrimSpace(keyword)
		lower := strings.ToLower(keyword)
		if keyword == "" || len(keyword) > 512 || strings.ContainsRune(keyword, 0) || seen[lower] {
			return v, qualityBad("重试关键词不可为空、重复或超过 512 字节")
		}
		seen[lower] = true
		keywords = append(keywords, keyword)
	}
	raw, _ := json.Marshal(keywords)
	err := s.db.QueryRowContext(ctx, `UPDATE account_quality_retry_settings SET enabled=$2,retries=$3,keywords=$4,revision=revision+1 WHERE id=1 AND revision=$1 RETURNING revision`, v.Revision, v.Enabled, v.Retries, string(raw)).Scan(&v.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityConflict("重试设置已修改，请重新打开设置")
	}
	v.Keywords = keywords
	return v, err
}

func qualityRetryMatches(v QualityRetrySettings, attempt int, reason string) bool {
	if !v.Enabled || attempt > v.Retries || reason == "" {
		return false
	}
	reason = strings.ToLower(reason)
	for _, keyword := range v.Keywords {
		if keyword != "" && strings.Contains(reason, strings.ToLower(keyword)) {
			return true
		}
	}
	return false
}

type QualityAPIKey struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	GroupID   int64  `json:"group_id"`
	GroupName string `json:"group_name"`
}

// Do not select secret material for the administrator-facing selector.
const qualityKeyFrom = ` FROM api_keys k JOIN groups g ON g.id=k.group_id AND g.deleted_at IS NULL WHERE k.deleted_at IS NULL AND k.status='active' AND (k.expires_at IS NULL OR k.expires_at>now()) AND g.status='active'`

func (s *AccountQualityService) APIKeys(ctx context.Context, userID int64, search string, page int) ([]QualityAPIKey, int64, error) {
	const size = QualityPageSize
	search = qualityClean(strings.TrimSpace(search), 160)
	id, _ := strconv.ParseInt(search, 10, 64)
	from := qualityKeyFrom + ` AND k.user_id=$1 AND ($2='' OR k.id=$3 OR strpos(lower(k.name),lower($2))>0 OR strpos(lower(g.name),lower($2))>0)`
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT count(*)`+from, userID, search, id).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, e := s.db.QueryContext(ctx, `SELECT k.id,k.name,g.id,g.name`+from+` ORDER BY k.id DESC LIMIT $4 OFFSET $5`, userID, search, id, size, (page-1)*size)
	if e != nil {
		return nil, 0, e
	}
	defer rows.Close()
	out := []QualityAPIKey{}
	for rows.Next() {
		var k QualityAPIKey
		if e = rows.Scan(&k.ID, &k.Name, &k.GroupID, &k.GroupName); e != nil {
			return nil, 0, e
		}
		out = append(out, k)
	}
	return out, total, rows.Err()
}

type qualityQueryRower interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func qualityKeyGroup(ctx context.Context, db qualityQueryRower, id int64) (group int64, err error) {
	err = db.QueryRowContext(ctx, `SELECT g.id`+qualityKeyFrom+` AND k.id=$1`, id).Scan(&group)
	if errors.Is(err, sql.ErrNoRows) {
		err = qualityBad("请选择有效且已分组的 API 密钥")
	}
	return
}

func qualityCheckOwnedKey(ctx context.Context, db qualityQueryRower, userID, keyID, expectedGroup int64) error {
	var group int64
	err := db.QueryRowContext(ctx, `SELECT g.id`+qualityKeyFrom+` AND k.id=$1 AND k.user_id=$2`, keyID, userID).Scan(&group)
	if errors.Is(err, sql.ErrNoRows) {
		return qualityBad("请选择你自己的有效且已分组的 API 密钥")
	}
	if err == nil && group != expectedGroup {
		return qualityConflict("密钥分组已改变，请重新搜索并选择密钥")
	}
	return err
}

const qualityGroupAccounts = `EXISTS (SELECT 1 FROM account_groups ag WHERE ag.group_id=$1 AND ag.account_id=a.id)`

type QualityModelSource struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Platform string `json:"platform"`
	Type     string `json:"type"`
}

type QualityKeyAccounts struct {
	Accounts     []QualityAccount     `json:"accounts"`
	ModelSources []QualityModelSource `json:"model_sources"`
}

func (s *AccountQualityService) APIKeyAccounts(ctx context.Context, userID, id, group, task int64) (QualityKeyAccounts, error) {
	var out QualityKeyAccounts
	if err := qualityCheckOwnedKey(ctx, s.db, userID, id, group); err != nil {
		return out, err
	}
	scope := qualityScope + ` AND ` + qualityGroupAccounts
	var err error
	if task == 0 {
		out.Accounts, err = s.listQualityAccounts(ctx, scope, true, group)
	} else {
		out.Accounts, err = s.listQualityAccounts(ctx, scope+` AND ((`+qualityEligible+`) OR EXISTS (
          SELECT 1 FROM account_quality_task_accounts m JOIN account_quality_tasks t ON t.id=m.task_id
          WHERE t.id=$2 AND t.api_key_id=$3 AND t.api_group_id=$1 AND m.account_id=a.id
        ))`, false, group, task, id)
	}
	if err != nil {
		return out, err
	}
	// Catalog sources only need a healthy account in the group, not a schedulable target.
	rows, err := s.db.QueryContext(ctx, `SELECT a.id,a.name,a.platform,a.type FROM accounts a WHERE `+scope+` AND a.status='active' ORDER BY a.name,a.id`, group)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	out.ModelSources = []QualityModelSource{}
	for rows.Next() {
		var source QualityModelSource
		if err = rows.Scan(&source.ID, &source.Name, &source.Platform, &source.Type); err != nil {
			return out, err
		}
		out.ModelSources = append(out.ModelSources, source)
	}
	return out, rows.Err()
}
