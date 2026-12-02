package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

const accountQualityEffortKey = "account_quality_reasoning_effort"

type QualityAccount struct {
	ID                    int64      `json:"id"`
	Name                  string     `json:"name"`
	Platform              string     `json:"platform"`
	Type                  string     `json:"type"`
	AuthMode              string     `json:"auth_mode,omitempty"`
	PlanType              string     `json:"plan_type,omitempty"`
	SubscriptionExpiresAt string     `json:"subscription_expires_at,omitempty"`
	Status                string     `json:"status"`
	StatusUntil           *time.Time `json:"status_until"`
	Schedulable           bool       `json:"schedulable"`
	Concurrency           int        `json:"concurrency"`
	Eligible              bool       `json:"eligible"`
	Available             bool       `json:"available"`
	DemotedUntil          *time.Time `json:"demoted_until"`
}

// Reuse the production quota check with only its inputs, not the full extra document.
const qualityQuotaFields = `CASE WHEN a.extra ?| ARRAY['quota_limit','quota_daily_limit','quota_weekly_limit'] THEN jsonb_build_object(
   'quota_limit',a.extra->'quota_limit','quota_used',a.extra->'quota_used',
   'quota_daily_limit',a.extra->'quota_daily_limit','quota_daily_used',a.extra->'quota_daily_used','quota_daily_start',a.extra->'quota_daily_start',
   'quota_daily_reset_mode',a.extra->'quota_daily_reset_mode','quota_daily_reset_hour',a.extra->'quota_daily_reset_hour',
   'quota_weekly_limit',a.extra->'quota_weekly_limit','quota_weekly_used',a.extra->'quota_weekly_used','quota_weekly_start',a.extra->'quota_weekly_start',
   'quota_weekly_reset_mode',a.extra->'quota_weekly_reset_mode','quota_weekly_reset_day',a.extra->'quota_weekly_reset_day',
   'quota_weekly_reset_hour',a.extra->'quota_weekly_reset_hour','quota_reset_timezone',a.extra->'quota_reset_timezone') END`

// Return only the account fields used by the monitor; no raw credentials.
const qualityAccountState = `coalesce(a.id IS NOT NULL AND (` + qualityScope + `),false),CASE WHEN ` + qualityScope + ` AND a.quality_demoted_until>now() THEN a.quality_demoted_until END,
 coalesce(a.platform,''),coalesce(a.type,''),coalesce(a.concurrency,0),
 CASE WHEN a.platform='openai' AND a.type='oauth' THEN
   coalesce(nullif(p.credentials->>'auth_mode',''),nullif(p.credentials->>'openai_auth_mode',''),nullif(a.credentials->>'auth_mode',''),a.credentials->>'openai_auth_mode','') ELSE '' END,
 CASE WHEN a.deleted_at IS NULL THEN coalesce(
   nullif(btrim(a.credentials->>'plan_type'),''),nullif(btrim(p.credentials->>'plan_type'),''),'') ELSE '' END,
 CASE WHEN a.deleted_at IS NULL THEN coalesce(
   nullif(btrim(a.credentials->>'subscription_expires_at'),''),nullif(btrim(p.credentials->>'subscription_expires_at'),''),'') ELSE '' END,
 CASE WHEN a.id IS NULL OR a.deleted_at IS NOT NULL THEN 'deleted'
      WHEN a.rate_limit_reset_at>now() THEN 'rate_limited'
      WHEN a.overload_until>now() THEN 'overloaded'
      WHEN a.status='error' THEN a.status
      WHEN a.temp_unschedulable_until>now() THEN 'temp_unschedulable'
      WHEN a.status<>'active' THEN a.status
      WHEN a.auto_pause_on_expired AND a.expires_at<=now() THEN 'expired'
      WHEN NOT a.schedulable THEN 'unschedulable'
      ELSE 'active' END,
 CASE WHEN a.deleted_at IS NOT NULL THEN NULL
      WHEN a.rate_limit_reset_at>now() THEN a.rate_limit_reset_at
      WHEN a.overload_until>now() THEN a.overload_until
      WHEN a.status<>'error' AND a.temp_unschedulable_until>now() THEN a.temp_unschedulable_until END,
 coalesce((` + qualityScope + `) AND a.schedulable,false),` + qualityQuotaFields

func qualityQuotaExceeded(typ string, quota []byte) (bool, error) {
	if len(quota) == 0 || !AccountTypeSupportsQuota(typ) {
		return false, nil
	}
	a := Account{Type: typ}
	if err := json.Unmarshal(quota, &a.Extra); err != nil {
		return false, err
	}
	return a.IsQuotaExceeded(), nil
}

func (s *AccountQualityService) qualityAccounts(ctx context.Context, query string, args ...any) ([]QualityAccount, error) {
	out := []QualityAccount{}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a QualityAccount
		var quota []byte
		if err = rows.Scan(
			&a.ID, &a.Name, &a.Eligible, &a.Available, &a.DemotedUntil, &a.Platform, &a.Type, &a.Concurrency,
			&a.AuthMode, &a.PlanType, &a.SubscriptionExpiresAt, &a.Status, &a.StatusUntil, &a.Schedulable, &quota,
		); err != nil {
			return nil, err
		}
		switch {
		case strings.EqualFold(strings.TrimSpace(a.AuthMode), OpenAIAuthModeAgentIdentity):
			a.AuthMode = "agent_identity"
		case isOpenAIPersonalAccessTokenAuthMode(a.AuthMode):
			a.AuthMode = "personal_access_token"
		default:
			a.AuthMode = ""
		}
		if a.Eligible {
			exceeded, err := qualityQuotaExceeded(a.Type, quota)
			if err != nil {
				return nil, err
			}
			if exceeded {
				a.Eligible, a.Status = false, "quota_exceeded"
			}
		}
		if a.Status == "active" && !a.Eligible {
			a.Status = "unavailable" // e.g. an otherwise active shadow with an unavailable parent.
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *AccountQualityService) listQualityAccounts(ctx context.Context, scope string, args ...any) ([]QualityAccount, error) {
	return s.qualityAccounts(ctx, `SELECT a.id,a.name,coalesce(`+qualityEligible+`,false),`+qualityAccountState+` FROM accounts a LEFT JOIN accounts p ON p.id=a.parent_account_id AND p.deleted_at IS NULL WHERE `+scope+` ORDER BY a.name,a.id`, args...)
}

func (s *AccountQualityService) TaskAccounts(ctx context.Context, id int64) ([]QualityAccount, error) {
	var dynamic bool
	if err := s.db.QueryRowContext(ctx, `SELECT follow_eligible FROM account_quality_tasks WHERE id=$1`, id).Scan(&dynamic); errors.Is(err, sql.ErrNoRows) {
		return nil, qualityMissing()
	} else if err != nil {
		return nil, err
	}
	if dynamic {
		return s.listQualityAccounts(ctx, qualityLegacyScope+` AND a.schedulable`)
	}
	return s.qualityAccounts(ctx, `SELECT m.account_id,coalesce(a.name,m.account_name),coalesce(a.id IS NOT NULL AND (`+qualityScope+`) AND `+qualityEligible+`,false),`+qualityAccountState+`
  FROM account_quality_task_accounts m LEFT JOIN accounts a ON a.id=m.account_id LEFT JOIN accounts p ON p.id=a.parent_account_id AND p.deleted_at IS NULL WHERE m.task_id=$1 ORDER BY 2,1`, id)
}

func (s *AccountQualityService) AccountCapacity(ctx context.Context, ids []int64) (map[int64]int, error) {
	return s.slots.GetAccountConcurrencyBatch(ctx, ids)
}

type QualityRun struct {
	ID        int64      `json:"id"`
	Source    string     `json:"source"`
	Template  string     `json:"template"`
	Model     string     `json:"model"`
	Effort    string     `json:"reasoning_effort"`
	Queued    *time.Time `json:"queued_at"`
	Started   *time.Time `json:"started_at"`
	Finished  *time.Time `json:"finished_at"`
	Total     int        `json:"total_count"`
	Done      int        `json:"done_count"`
	Completed int        `json:"completed_count"`
	Failed    int        `json:"failed_count"`
}

func (v *QualityRun) args() []any {
	return []any{&v.ID, &v.Source, &v.Template, &v.Model, &v.Effort, &v.Queued, &v.Started, &v.Finished, &v.Total, &v.Done, &v.Completed, &v.Failed}
}

const qualityRunCols = `b.id,b.source,b.name,b.model,b.reasoning_effort,b.queued_at,b.started_at,b.finished_at,b.total_count,b.done_count,b.completed_count,b.failed_count`
const qualityLatestCols = `coalesce(b.id,0),coalesce(b.source,''),coalesce(b.name,''),coalesce(b.model,''),coalesce(b.reasoning_effort,''),b.queued_at,b.started_at,b.finished_at,
 coalesce(b.total_count,0),coalesce(b.done_count,0),coalesce(b.completed_count,0),coalesce(b.failed_count,0)`
const qualityTaskListCols = `p.name,(SELECT count(*) FROM account_quality_task_accounts m WHERE m.task_id=t.id),
 EXISTS(SELECT 1 FROM account_quality_batches x WHERE x.task_id=t.id AND x.finished_at IS NULL),` + qualityLatestCols + `,coalesce(preview.id,0),preview.finished_at,coalesce(preview.kind,''),coalesce(preview.text_preview,''),coalesce(k.name,''),coalesce(g.name,''),
 coalesce(k.status='active' AND (k.expires_at IS NULL OR k.expires_at>now()) AND g.status='active' AND k.group_id=g.id,false), t.api_key_id IS NOT NULL AND k.id IS NULL`
const qualityTaskFrom = ` JOIN account_quality_templates p ON p.id=t.template_id
 LEFT JOIN api_keys k ON k.id=t.api_key_id AND k.user_id=$3 AND k.deleted_at IS NULL
 LEFT JOIN groups g ON k.id IS NOT NULL AND g.id=t.api_group_id AND g.deleted_at IS NULL
 LEFT JOIN LATERAL (SELECT ` + qualityRunCols + ` FROM account_quality_batches b WHERE b.task_id=t.id ORDER BY b.id DESC LIMIT 1) b ON true
 LEFT JOIN LATERAL (SELECT j.id,j.finished_at,j.text_preview,` + qualityPreviewKind + ` AS kind FROM account_quality_jobs j
   WHERE j.task_id=t.id AND (j.has_svg OR j.preview_kind<>'') AND j.finished_at IS NOT NULL
   ORDER BY j.finished_at DESC,j.id DESC LIMIT 1) preview ON true`

type QualityTaskRow struct {
	QualityTask
	APIKeyHidden bool       `json:"api_key_hidden"`
	APIKeyValid  bool       `json:"api_key_valid"`
	APIKeyName   string     `json:"api_key_name"`
	APIGroupName string     `json:"api_group_name"`
	TemplateName string     `json:"template_name"`
	AccountCount int        `json:"account_count"`
	Active       bool       `json:"active"`
	Latest       QualityRun `json:"latest"`
	PreviewID    int64      `json:"preview_id"`
	PreviewAt    *time.Time `json:"preview_finished_at"`
	PreviewKind  string     `json:"preview_kind,omitempty"`
	PreviewText  string     `json:"preview_text,omitempty"`
}

func (v *QualityTaskRow) args() []any {
	args := append(v.QualityTask.args(), &v.TemplateName, &v.AccountCount, &v.Active)
	return append(append(args, v.Latest.args()...), &v.PreviewID, &v.PreviewAt, &v.PreviewKind, &v.PreviewText, &v.APIKeyName, &v.APIGroupName, &v.APIKeyValid, &v.APIKeyHidden)
}

const QualityPageSize = 20
const QualityGalleryDefaultSize = 9

func (s *AccountQualityService) Tasks(ctx context.Context, userID int64, page int) ([]QualityTaskRow, int64, error) {
	out := []QualityTaskRow{}
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM account_quality_tasks`).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+qualityTaskCols+`,`+qualityTaskListCols+`
 FROM (SELECT * FROM account_quality_tasks ORDER BY id DESC LIMIT $1 OFFSET $2) t`+qualityTaskFrom+` ORDER BY t.id DESC`, QualityPageSize, (page-1)*QualityPageSize, userID)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityTaskRow
		if err = rows.Scan(v.args()...); err != nil {
			return nil, 0, err
		}
		if v.APIKeyHidden {
			v.APIKeyID, v.APIGroupID = 0, 0
		}
		out = append(out, v)
	}
	return out, total, rows.Err()
}

func (s *AccountQualityService) Runs(ctx context.Context, id int64, page int) ([]QualityRun, int64, error) {
	out := []QualityRun{}
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM account_quality_batches WHERE task_id=$1`, id).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+qualityRunCols+` FROM account_quality_batches b WHERE b.task_id=$1 ORDER BY b.id DESC LIMIT $2 OFFSET $3`, id, QualityPageSize, (page-1)*QualityPageSize)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityRun
		if err = rows.Scan(v.args()...); err != nil {
			return nil, 0, err
		}
		out = append(out, v)
	}
	return out, total, rows.Err()
}

type QualityAttempt struct {
	Number     int       `json:"attempt"`
	Status     string    `json:"status"`
	Note       string    `json:"note,omitempty"`
	RequestID  string    `json:"request_id,omitempty"`
	RecordedAt time.Time `json:"recorded_at"`
}

type QualityResult struct {
	ID                  int64               `json:"id"`
	RunID               int64               `json:"run_id"`
	AccountID           int64               `json:"account_id"`
	AccountName         string              `json:"account_name"`
	Status              string              `json:"status"`
	Source              string              `json:"source"`
	Template            string              `json:"template"`
	Model               string              `json:"model"`
	Effort              string              `json:"reasoning_effort"`
	Queued              time.Time           `json:"queued_at"`
	Started             *time.Time          `json:"started_at"`
	Finished            *time.Time          `json:"finished_at"`
	Code                string              `json:"code,omitempty"`
	Note                string              `json:"note,omitempty"`
	SkipContext         *QualitySkipContext `json:"skip_context,omitempty"`
	RetryStopNote       string              `json:"retry_stop_note,omitempty"`
	Attempts            []QualityAttempt    `json:"attempt_history,omitempty"`
	Output              string              `json:"output,omitempty"`
	Prompt              string              `json:"prompt,omitempty"`
	UpstreamModel       string              `json:"upstream_model,omitempty"`
	UpstreamEffort      string              `json:"upstream_effort,omitempty"`
	RequestID           string              `json:"request_id,omitempty"`
	ElapsedMS           int64               `json:"elapsed_ms"`
	AttemptCount        int                 `json:"attempt_count"`
	AccountAvailable    bool                `json:"account_available"`
	AccountDemotedUntil *time.Time          `json:"account_demoted_until"`
	HasSVG              bool                `json:"has_svg"`
	PreviewKind         string              `json:"preview_kind,omitempty"`
	DisplayMode         string              `json:"display_mode"`
	TextPreview         string              `json:"text_preview,omitempty"`
	Image               string              `json:"image,omitempty"`
	Verdict             QualityVerdict      `json:"verdict"`
	Keyword             string              `json:"demotion_keyword,omitempty"`
	DemotedUntil        *time.Time          `json:"auto_demoted_until,omitempty"`
}

const qualityPreviewKind = `CASE WHEN j.preview_kind<>'' THEN j.preview_kind WHEN j.has_svg THEN 'svg' ELSE '' END`

const qualitySummaryCols = `j.id,j.batch_id,j.account_id,j.account_name,j.status,b.source,b.name,b.model,b.reasoning_effort,j.queued_at,j.started_at,j.finished_at,j.has_svg,j.demotion_keyword,j.auto_demoted_until,j.upstream_model,j.upstream_effort,j.request_id,j.elapsed_ms,j.attempt_count,
 coalesce((` + qualityScope + `) AND a.id IS NOT NULL,false),CASE WHEN ` + qualityScope + ` AND a.quality_demoted_until>now() THEN a.quality_demoted_until END,j.note,` + qualityPreviewKind + `,coalesce(b.result_format->>'display','auto'),j.text_preview,j.verdict,j.skip_context`
const qualityResultFrom = ` FROM account_quality_jobs j JOIN account_quality_batches b ON b.id=j.batch_id LEFT JOIN accounts a ON a.id=j.account_id WHERE j.task_id=$1`

func (v *QualityResult) args() []any {
	return []any{&v.ID, &v.RunID, &v.AccountID, &v.AccountName, &v.Status, &v.Source, &v.Template, &v.Model, &v.Effort, &v.Queued, &v.Started, &v.Finished, &v.HasSVG, &v.Keyword, &v.DemotedUntil, &v.UpstreamModel, &v.UpstreamEffort, &v.RequestID, &v.ElapsedMS, &v.AttemptCount, &v.AccountAvailable, &v.AccountDemotedUntil, &v.Note, &v.PreviewKind, &v.DisplayMode, &v.TextPreview, &v.Verdict, &v.SkipContext}
}
func (s *AccountQualityService) qualityResults(ctx context.Context, filter, order string, id int64, page, pageSize int, keys ...any) ([]QualityResult, error) {
	out := []QualityResult{}
	args := append([]any{id, pageSize, (page - 1) * pageSize}, keys...)
	rows, err := s.db.QueryContext(ctx, `SELECT `+qualitySummaryCols+qualityResultFrom+filter+order+` LIMIT $2 OFFSET $3`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityResult
		if err = rows.Scan(v.args()...); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

type QualityRunResults struct {
	Run      QualityRun      `json:"run"`
	Items    []QualityResult `json:"items"`
	Total    int64           `json:"total"`
	PageSize int             `json:"page_size"`
}

func (s *AccountQualityService) RunResults(ctx context.Context, id, run int64, page, pageSize int) (v QualityRunResults, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT `+qualityRunCols+`,(SELECT count(*) FROM account_quality_jobs j WHERE j.batch_id=b.id)
 FROM account_quality_batches b WHERE b.task_id=$1 AND b.id=$2`, id, run).Scan(append(v.Run.args(), &v.Total)...)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityMissing()
	}
	if err != nil {
		return v, err
	}
	v.PageSize = pageSize
	v.Items, err = s.qualityResults(ctx, ` AND j.batch_id=$4`, ` ORDER BY j.id DESC`, id, page, pageSize, run)
	return
}
func (s *AccountQualityService) History(ctx context.Context, id, account int64, page, pageSize int) ([]QualityResult, int64, error) {
	var total int64
	var filter, order string
	var err error
	var keys []any
	if account != 0 {
		filter, order = ` AND j.account_id=$4 AND j.finished_at IS NOT NULL`, ` ORDER BY j.id DESC`
		keys = []any{account}
		err = s.db.QueryRowContext(ctx, `SELECT count(*) FROM account_quality_jobs WHERE task_id=$1 AND account_id=$2 AND finished_at IS NOT NULL`, id, account).Scan(&total)
	} else {
		filter, order = ` AND j.finished_at IS NOT NULL`, ` ORDER BY j.finished_at DESC,j.id DESC`
		err = s.db.QueryRowContext(ctx, `SELECT count(*) FROM account_quality_jobs WHERE task_id=$1 AND finished_at IS NOT NULL`, id).Scan(&total)
	}
	if err != nil {
		return nil, 0, err
	}
	rows, err := s.qualityResults(ctx, filter, order, id, page, pageSize, keys...)
	return rows, total, err
}

// Latest returns one terminal result per account, including failures. Page IDs
// before joining result metadata so SVG payloads never enter the gallery query.
func (s *AccountQualityService) Latest(ctx context.Context, id int64, page, pageSize int) ([]QualityResult, int64, error) {
	const recent = `SELECT DISTINCT ON (account_id) id,finished_at FROM account_quality_jobs WHERE task_id=$1 AND finished_at IS NOT NULL ORDER BY account_id,id DESC`
	var total int64
	if e := s.db.QueryRowContext(ctx, `SELECT count(*) FROM (`+recent+`) AS recent`, id).Scan(&total); e != nil {
		return nil, 0, e
	}
	rows, e := s.db.QueryContext(ctx, `WITH page AS (SELECT id FROM (`+recent+`) AS recent ORDER BY finished_at DESC,id DESC LIMIT $2 OFFSET $3)
 SELECT `+qualitySummaryCols+` FROM page JOIN account_quality_jobs j ON j.id=page.id JOIN account_quality_batches b ON b.id=j.batch_id
 LEFT JOIN accounts a ON a.id=j.account_id ORDER BY j.finished_at DESC,j.id DESC`, id, pageSize, (page-1)*pageSize)
	if e != nil {
		return nil, 0, e
	}
	defer rows.Close()
	out := []QualityResult{}
	for rows.Next() {
		var v QualityResult
		if e = rows.Scan(v.args()...); e != nil {
			return nil, 0, e
		}
		out = append(out, v)
	}
	return out, total, rows.Err()
}

type QualityImagePreview struct {
	Kind   string `json:"kind"`
	Output string `json:"output"`
}

func (s *AccountQualityService) Preview(ctx context.Context, id, job int64) (v QualityImagePreview, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT `+qualityPreviewKind+`,CASE WHEN j.preview_kind='image' THEN j.preview_thumb ELSE j.output END
 FROM account_quality_jobs j WHERE j.task_id=$1 AND j.id=$2 AND (j.has_svg OR j.preview_kind='image')`, id, job).Scan(&v.Kind, &v.Output)
	if errors.Is(err, sql.ErrNoRows) {
		err = qualityMissing()
	}
	return
}
func (s *AccountQualityService) Result(ctx context.Context, id, job int64) (v QualityResult, err error) {
	var legacy bool
	var attempts []byte
	err = s.db.QueryRowContext(ctx, `SELECT `+qualitySummaryCols+`,j.code,j.output,b.prompt,b.legacy_prompt,j.preview_image,j.retry_stop_note,j.attempt_history`+qualityResultFrom+` AND j.id=$2`, id, job).Scan(append(v.args(), &v.Code, &v.Output, &v.Prompt, &legacy, &v.Image, &v.RetryStopNote, &attempts)...)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityMissing()
	}
	if err == nil {
		if err = json.Unmarshal(attempts, &v.Attempts); err != nil {
			return v, err
		}
		if v.Status == "skipped" && v.AttemptCount == 0 {
			v.Prompt = ""
		} else if v.Started != nil {
			v.Prompt = qualityPrompt(v.Prompt, v.Code, v.Model, v.AccountID, legacy)
		}
	}
	return
}
