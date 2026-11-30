package service

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

type QualityAccount struct {
	ID           int64      `json:"id"`
	Name         string     `json:"name"`
	Priority     int        `json:"priority"`
	Eligible     bool       `json:"eligible"`
	DemotedUntil *time.Time `json:"demoted_until"`
	LatestID     int64      `json:"latest_id"`
	LatestStatus string     `json:"latest_status"`
	LatestAt     *time.Time `json:"latest_at"`
}

func (s *AccountQualityService) Accounts(ctx context.Context, page int, includeInactive bool, search string) ([]QualityAccount, int, error) {
	out := []QualityAccount{}
	total := 0
	search = strings.TrimSpace(search)
	if len(search) > 128 {
		return out, 0, qualityBad("搜索词过长")
	}
	filter := ` FROM accounts a WHERE ` + qualityScope + ` AND ($1 OR ` + qualityEligible + `) AND ($2='' OR strpos(lower(a.name),lower($2))>0 OR a.id::text=$2)`
	if e := s.db.QueryRowContext(ctx, `SELECT count(*)`+filter, includeInactive, search).Scan(&total); e != nil {
		return out, 0, e
	}
	// Apply pagination before the indexed last-result lookup; never load output in a list.
	rows, e := s.db.QueryContext(ctx, `SELECT a.id,a.name,a.priority,a.eligible,
 CASE WHEN a.quality_demoted_until>now() THEN a.quality_demoted_until END,
 coalesce(j.id,0),coalesce(j.status,''),coalesce(j.finished_at,j.started_at,j.queued_at)
 FROM (SELECT a.id,a.name,a.priority,a.quality_demoted_until,`+qualityEligible+` AS eligible`+filter+`
       ORDER BY a.id LIMIT 25 OFFSET $3) a
 LEFT JOIN LATERAL (SELECT id,status,queued_at,started_at,finished_at FROM account_quality_jobs
       WHERE account_id=a.id ORDER BY id DESC LIMIT 1) j ON true ORDER BY a.id`, includeInactive, search, (page-1)*25)
	if e != nil {
		return out, 0, e
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityAccount
		if e = rows.Scan(&v.ID, &v.Name, &v.Priority, &v.Eligible, &v.DemotedUntil, &v.LatestID, &v.LatestStatus, &v.LatestAt); e != nil {
			return out, 0, e
		}
		out = append(out, v)
	}
	return out, total, rows.Err()
}

type QualityResult struct {
	ID        int64      `json:"id"`
	AccountID int64      `json:"account_id"`
	Status    string     `json:"status"`
	Source    string     `json:"source"`
	Template  string     `json:"template"`
	Model     string     `json:"model"`
	Queued    time.Time  `json:"queued_at"`
	Started   *time.Time `json:"started_at"`
	Finished  *time.Time `json:"finished_at"`
	Code      string     `json:"code,omitempty"`
	Note      string     `json:"note,omitempty"`
	Output    string     `json:"output,omitempty"`
	Prompt    string     `json:"prompt,omitempty"`
}

const qualitySummaryCols = `j.id,j.account_id,j.status,b.source,b.name,b.model,j.queued_at,j.started_at,j.finished_at`
const qualityHistoryFrom = ` FROM account_quality_jobs j JOIN account_quality_batches b ON b.id=j.batch_id JOIN accounts a ON a.id=j.account_id WHERE ` + qualityScope + ` AND j.account_id=$1`

func (v *QualityResult) summaryArgs() []any {
	return []any{&v.ID, &v.AccountID, &v.Status, &v.Source, &v.Template, &v.Model, &v.Queued, &v.Started, &v.Finished}
}
func (s *AccountQualityService) History(ctx context.Context, id int64) ([]QualityResult, error) {
	out := []QualityResult{}
	rows, e := s.db.QueryContext(ctx, `SELECT `+qualitySummaryCols+qualityHistoryFrom+` ORDER BY j.id DESC LIMIT 101`, id)
	if e != nil {
		return out, e
	}
	defer rows.Close()
	for rows.Next() {
		var v QualityResult
		if e = rows.Scan(v.summaryArgs()...); e != nil {
			return out, e
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (s *AccountQualityService) Result(ctx context.Context, id, job int64) (v QualityResult, e error) {
	e = s.db.QueryRowContext(ctx, `SELECT `+qualitySummaryCols+`,j.code,j.note,j.output,b.prompt`+qualityHistoryFrom+` AND j.id=$2`, id, job).Scan(append(v.summaryArgs(), &v.Code, &v.Note, &v.Output, &v.Prompt)...)
	if errors.Is(e, sql.ErrNoRows) {
		return v, qualityMissing()
	}
	if v.Code != "" {
		v.Prompt = qualityPrompt(v.Prompt, v.Code)
	}
	return
}
