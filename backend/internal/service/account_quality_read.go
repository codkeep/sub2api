package service

import (
	"context"
	"database/sql"
	"errors"
	"sort"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/openai"
)

const accountQualityEffortKey = "account_quality_reasoning_effort"

type QualityAccount struct {
	ID           int64      `json:"id"`
	Name         string     `json:"name"`
	Eligible     bool       `json:"eligible"`
	Available    bool       `json:"available"`
	DemotedUntil *time.Time `json:"demoted_until"`
}

const qualityAccountState = `coalesce(` + qualityScope + `,false),CASE WHEN ` + qualityScope + ` AND a.quality_demoted_until>now() THEN a.quality_demoted_until END`

func (s *AccountQualityService) qualityAccounts(ctx context.Context, query string, args ...any) ([]QualityAccount, error) {
	out := []QualityAccount{}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var a QualityAccount
		if err = rows.Scan(&a.ID, &a.Name, &a.Eligible, &a.Available, &a.DemotedUntil); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *AccountQualityService) Accounts(ctx context.Context) ([]QualityAccount, error) {
	return s.qualityAccounts(ctx, `SELECT a.id,a.name,true,`+qualityAccountState+` FROM accounts a WHERE `+qualityScope+` AND `+qualityEligible+` ORDER BY a.name,a.id`)
}

func (s *AccountQualityService) TaskAccounts(ctx context.Context, id int64) ([]QualityAccount, error) {
	var dynamic bool
	if err := s.db.QueryRowContext(ctx, `SELECT follow_eligible FROM account_quality_tasks WHERE id=$1`, id).Scan(&dynamic); errors.Is(err, sql.ErrNoRows) {
		return nil, qualityMissing()
	} else if err != nil {
		return nil, err
	}
	if dynamic {
		return s.Accounts(ctx)
	}
	return s.qualityAccounts(ctx, `SELECT m.account_id,coalesce(a.name,m.account_name),coalesce((`+qualityScope+`) AND `+qualityEligible+`,false),`+qualityAccountState+`
  FROM account_quality_task_accounts m LEFT JOIN accounts a ON a.id=m.account_id WHERE m.task_id=$1 ORDER BY 2,1`, id)
}

type QualityModel struct {
	ID      string   `json:"id"`
	Name    string   `json:"display_name"`
	Efforts []string `json:"reasoning_efforts"`
}

type QualityCatalog struct {
	Models   []QualityModel `json:"models"`
	Fallback bool           `json:"fallback"`
}

func qualityReasoningLevels(a *Account, model string) []string {
	upstream := normalizeOpenAIModelForUpstream(a, a.GetMappedModel(model))
	levels := []string{}
	switch {
	case openai.IsGPT61TerraModelSpelling(upstream):
		levels = append(levels, "none")
	case upstream == "gpt-5" || upstream == "gpt-5-mini" || upstream == "gpt-5-nano":
		levels = append(levels, "minimal")
	}
	if isOpenAICodexReasoningGPTModel(upstream) {
		for _, v := range configuredCodexGPTReasoningLevels(upstream) {
			if v.Effort == "ultra" && (openai.GPT62ModelID(upstream) != "" || openai.IsGPT61SolModelSpelling(upstream)) {
				continue
			}
			if v.Effort == "xhigh" && (upstream == "gpt-5" || upstream == "gpt-5-mini" || upstream == "gpt-5-nano") {
				continue
			}
			levels = append(levels, v.Effort)
		}
	}
	return levels
}

func qualitySupportsEffort(a *Account, model, effort string) bool {
	for _, v := range qualityReasoningLevels(a, model) {
		if v == effort {
			return true
		}
	}
	return false
}

func (s *AccountQualityService) Models(ctx context.Context, id int64) (QualityCatalog, error) {
	out := QualityCatalog{Models: []QualityModel{}}
	var ok bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM accounts a WHERE a.id=$1 AND `+qualityScope+` AND `+qualityEligible+`)`, id).Scan(&ok); err != nil {
		return out, err
	}
	if !ok {
		return out, qualityConflict("此账号当前不可调度")
	}
	a, err := s.probes.accountRepo.GetByID(ctx, id)
	if err != nil {
		return out, err
	}
	if !a.IsOpenAIOAuthLike() || a.IsSyntheticUITest() || !a.IsSchedulable() {
		return out, qualityConflict("此账号当前不可调度")
	}
	models, err := s.probes.FetchOpenAIAccountModels(ctx, a)
	if err != nil {
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
		out.Fallback = true
		models = openai.DefaultModels
		if mapping := a.GetModelMapping(); len(mapping) > 0 && !a.IsOpenAIPassthroughEnabled() {
			models = make([]openai.Model, 0, len(mapping))
			for id := range mapping {
				models = append(models, openai.Model{ID: id, DisplayName: openaiCodexDisplayName(id)})
			}
		}
	}
	seen := map[string]bool{}
	for _, m := range models {
		mapped := a.GetMappedModel(m.ID)
		if seen[m.ID] || !qualityModel.MatchString(m.ID) || !a.IsModelSupported(m.ID) || isOpenAIImageModel(m.ID) || isOpenAIImageModel(mapped) || isCodexDedicatedMediaModel(mapped) {
			continue
		}
		seen[m.ID] = true
		name := m.DisplayName
		if name == "" {
			name = m.ID
		}
		out.Models = append(out.Models, QualityModel{ID: m.ID, Name: name, Efforts: qualityReasoningLevels(a, m.ID)})
	}
	sort.Slice(out.Models, func(i, j int) bool { return out.Models[i].ID < out.Models[j].ID })
	return out, nil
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
 EXISTS(SELECT 1 FROM account_quality_batches x WHERE x.task_id=t.id AND x.finished_at IS NULL),` + qualityLatestCols + `,coalesce(preview.id,0),preview.finished_at`
const qualityTaskFrom = ` JOIN account_quality_templates p ON p.id=t.template_id
 LEFT JOIN LATERAL (SELECT ` + qualityRunCols + ` FROM account_quality_batches b WHERE b.task_id=t.id ORDER BY b.id DESC LIMIT 1) b ON true
 LEFT JOIN LATERAL (SELECT j.id,j.finished_at FROM account_quality_jobs j WHERE j.task_id=t.id AND j.has_svg AND j.finished_at IS NOT NULL
   ORDER BY j.finished_at DESC,j.id DESC LIMIT 1) preview ON true`

type QualityTaskRow struct {
	QualityTask
	TemplateName string     `json:"template_name"`
	AccountCount int        `json:"account_count"`
	Active       bool       `json:"active"`
	Latest       QualityRun `json:"latest"`
	PreviewID    int64      `json:"preview_id"`
	PreviewAt    *time.Time `json:"preview_finished_at"`
}

func (v *QualityTaskRow) args() []any {
	args := append(v.QualityTask.args(), &v.TemplateName, &v.AccountCount, &v.Active)
	return append(append(args, v.Latest.args()...), &v.PreviewID, &v.PreviewAt)
}

const QualityPageSize = 20
const QualityGallerySize = 9

func (s *AccountQualityService) Tasks(ctx context.Context, page int) ([]QualityTaskRow, int64, error) {
	out := []QualityTaskRow{}
	var total int64
	if err := s.db.QueryRowContext(ctx, `SELECT count(*) FROM account_quality_tasks`).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+qualityTaskCols+`,`+qualityTaskListCols+`
 FROM (SELECT * FROM account_quality_tasks ORDER BY id DESC LIMIT $1 OFFSET $2) t`+qualityTaskFrom+` ORDER BY t.id DESC`, QualityPageSize, (page-1)*QualityPageSize)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityTaskRow
		if err = rows.Scan(v.args()...); err != nil {
			return nil, 0, err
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

type QualityResult struct {
	ID           int64      `json:"id"`
	RunID        int64      `json:"run_id"`
	AccountID    int64      `json:"account_id"`
	AccountName  string     `json:"account_name"`
	Status       string     `json:"status"`
	Source       string     `json:"source"`
	Template     string     `json:"template"`
	Model        string     `json:"model"`
	Effort       string     `json:"reasoning_effort"`
	Queued       time.Time  `json:"queued_at"`
	Started      *time.Time `json:"started_at"`
	Finished     *time.Time `json:"finished_at"`
	Code         string     `json:"code,omitempty"`
	Note         string     `json:"note,omitempty"`
	Output       string     `json:"output,omitempty"`
	Prompt       string     `json:"prompt,omitempty"`
	HasSVG       bool       `json:"has_svg"`
	Keyword      string     `json:"demotion_keyword,omitempty"`
	DemotedUntil *time.Time `json:"auto_demoted_until,omitempty"`
}

const qualitySummaryCols = `j.id,j.batch_id,j.account_id,j.account_name,j.status,b.source,b.name,b.model,b.reasoning_effort,j.queued_at,j.started_at,j.finished_at,j.has_svg,j.demotion_keyword,j.auto_demoted_until`
const qualityResultFrom = ` FROM account_quality_jobs j JOIN account_quality_batches b ON b.id=j.batch_id WHERE j.task_id=$1`

func (v *QualityResult) args() []any {
	return []any{&v.ID, &v.RunID, &v.AccountID, &v.AccountName, &v.Status, &v.Source, &v.Template, &v.Model, &v.Effort, &v.Queued, &v.Started, &v.Finished, &v.HasSVG, &v.Keyword, &v.DemotedUntil}
}
func (s *AccountQualityService) qualityResults(ctx context.Context, filter, order string, id int64, page int, keys ...any) ([]QualityResult, error) {
	out := []QualityResult{}
	args := append([]any{id, QualityGallerySize, (page - 1) * QualityGallerySize}, keys...)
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

func (s *AccountQualityService) RunResults(ctx context.Context, id, run int64, page int) (v QualityRunResults, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT `+qualityRunCols+`,(SELECT count(*) FROM account_quality_jobs j WHERE j.batch_id=b.id)
 FROM account_quality_batches b WHERE b.task_id=$1 AND b.id=$2`, id, run).Scan(append(v.Run.args(), &v.Total)...)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityMissing()
	}
	if err != nil {
		return v, err
	}
	v.PageSize = QualityGallerySize
	v.Items, err = s.qualityResults(ctx, ` AND j.batch_id=$4`, ` ORDER BY j.id DESC`, id, page, run)
	return
}
func (s *AccountQualityService) History(ctx context.Context, id, account int64, page int) ([]QualityResult, int64, error) {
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
	rows, err := s.qualityResults(ctx, filter, order, id, page, keys...)
	return rows, total, err
}

func (s *AccountQualityService) Preview(ctx context.Context, id, job int64) (output string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT output FROM account_quality_jobs WHERE task_id=$1 AND id=$2 AND has_svg`, id, job).Scan(&output)
	if errors.Is(err, sql.ErrNoRows) {
		err = qualityMissing()
	}
	return
}
func (s *AccountQualityService) Result(ctx context.Context, id, job int64) (v QualityResult, err error) {
	var legacy bool
	err = s.db.QueryRowContext(ctx, `SELECT `+qualitySummaryCols+`,j.code,j.note,j.output,b.prompt,b.legacy_prompt`+qualityResultFrom+` AND j.id=$2`, id, job).Scan(append(v.args(), &v.Code, &v.Note, &v.Output, &v.Prompt, &legacy)...)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityMissing()
	}
	if err == nil && v.Started != nil {
		v.Prompt = qualityPrompt(v.Prompt, v.Code, v.Model, v.AccountID, legacy)
	}
	return
}
