package service

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/lib/pq"
)

const qualityMaxConcurrency = 32

type QualityDispatchSettings struct {
	Revision         int64 `json:"revision"`
	TotalConcurrency int   `json:"total_concurrency"`
	TaskConcurrency  int   `json:"task_concurrency"`
}

func (s *AccountQualityService) DispatchSettings(ctx context.Context) (v QualityDispatchSettings, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT revision,total_concurrency,task_concurrency FROM account_quality_dispatch_settings WHERE id=1`).Scan(&v.Revision, &v.TotalConcurrency, &v.TaskConcurrency)
	return
}

func (s *AccountQualityService) SaveDispatchSettings(ctx context.Context, v QualityDispatchSettings) (QualityDispatchSettings, error) {
	if v.TotalConcurrency < 1 || v.TotalConcurrency > qualityMaxConcurrency {
		return v, qualityBad("总并发必须为 1–32")
	}
	if v.TaskConcurrency < 1 || v.TaskConcurrency > v.TotalConcurrency {
		return v, qualityBad("单任务并发必须至少为 1，且不能超过总并发")
	}
	err := s.db.QueryRowContext(ctx, `UPDATE account_quality_dispatch_settings
 SET total_concurrency=$2,task_concurrency=$3,revision=revision+1 WHERE id=1 AND revision=$1 RETURNING revision`, v.Revision, v.TotalConcurrency, v.TaskConcurrency).Scan(&v.Revision)
	if errors.Is(err, sql.ErrNoRows) {
		return v, qualityConflict("并发设置已修改，请重新读取后再保存")
	}
	if err == nil {
		s.wake()
	}
	return v, err
}

// Cheap idle check ahead of the transaction. One dispatcher per process means
// that increasing concurrency does not multiply empty polls or lock attempts.
func (s *AccountQualityService) claim(ctx context.Context, localFree int) ([]qualityJob, bool, error) {
	if s.gateway.Load() == nil {
		return nil, false, nil
	}
	var ready bool
	err := s.db.QueryRowContext(ctx, `SELECT ready_at<=now() FROM account_quality_jobs WHERE status='queued' ORDER BY ready_at,id LIMIT 1`).Scan(&ready)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil || !ready {
		return nil, true, err
	}
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, true, err
	}
	defer tx.Rollback()
	var locked bool
	// Read occupancy in a separate statement AFTER acquiring the cluster lock.
	// Keep the existing lock and unique indexes so old and new runners cannot
	// claim the same account or slot during a rolling upgrade.
	if err = tx.QueryRowContext(ctx, `SELECT pg_try_advisory_xact_lock(208746503,257)`).Scan(&locked); err != nil || !locked {
		return nil, true, err
	}
	rows, err := tx.QueryContext(ctx, qualityClaimJobs, localFree)
	if err != nil {
		return nil, true, err
	}
	defer rows.Close()
	var jobs []qualityJob
	var ids, slots []int64
	var codes []string
	for rows.Next() {
		var j qualityJob
		var slot int64
		if err = rows.Scan(&j.id, &j.account, &j.batch, &j.prompt, &j.model, &j.effort, &j.legacyPrompt, &j.code, &j.attempt, &j.key, &j.group, &j.format, &slot); err != nil {
			return nil, true, err
		}
		if j.code == "" && (strings.Contains(j.prompt, qualityCodePlaceholder) || strings.Contains(j.prompt, "{{CODE}}") || (!j.legacyPrompt && strings.Contains(j.prompt, "{{code}}"))) {
			j.code, err = qualityCode()
			if err != nil {
				return nil, true, err
			}
		}
		j.attempt++
		jobs = append(jobs, j)
		ids, slots, codes = append(ids, j.id), append(slots, slot), append(codes, j.code)
	}
	if err = rows.Err(); err != nil || len(jobs) == 0 {
		return nil, true, err
	}
	// Claim every selected job and stamp newly started batches in one write.
	// Commit before rendering prompts or running any upstream requests.
	_, err = tx.ExecContext(ctx, `WITH started AS (
   UPDATE account_quality_jobs j SET status='running',started_at=statement_timestamp(),slot=p.slot,code=p.code,attempt_count=j.attempt_count+1
   FROM unnest($1::bigint[],$2::smallint[],$3::text[]) AS p(id,slot,code) WHERE j.id=p.id RETURNING j.batch_id
 )
 UPDATE account_quality_batches b SET started_at=statement_timestamp()
 WHERE b.started_at IS NULL AND b.id IN (SELECT batch_id FROM started)`, pq.Array(ids), pq.Array(slots), pq.Array(codes))
	if err != nil {
		return nil, true, err
	}
	if err = tx.Commit(); err != nil {
		return nil, true, err
	}
	return jobs, true, nil
}

// Limit each batch's index scan to its available capacity. Prefer less busy
// tasks, then the oldest ready jobs. Deduplicate across tasks before assigning
// slots; a follow-up claim can backfill gaps left by overlapping account lists.
const qualityClaimJobs = `WITH running AS MATERIALIZED (
 SELECT task_id,slot FROM account_quality_jobs WHERE slot IS NOT NULL
), limits AS MATERIALIZED (
 SELECT total_concurrency,task_concurrency,
   greatest(0,least($1::int,total_concurrency-(SELECT count(*)::int FROM running))) AS free
 FROM account_quality_dispatch_settings WHERE id=1 FOR SHARE
), ranked AS (
 SELECT q.id,q.account_id,q.ready_at,
   coalesce(r.active,0)+row_number() OVER (PARTITION BY b.id ORDER BY q.ready_at,q.id) AS turn
 FROM limits l CROSS JOIN account_quality_batches b
 LEFT JOIN (SELECT task_id,count(*)::int AS active FROM running GROUP BY task_id) r ON r.task_id=b.task_id
 CROSS JOIN LATERAL (
   SELECT j.id,j.account_id,j.ready_at FROM account_quality_jobs j
   WHERE j.batch_id=b.id AND j.status='queued' AND j.ready_at<=now()
     AND NOT EXISTS (SELECT 1 FROM account_quality_jobs a WHERE a.account_id=j.account_id AND a.status='running')
   ORDER BY j.ready_at,j.id LIMIT greatest(0,least(l.free,l.task_concurrency-coalesce(r.active,0)))
 ) q
 WHERE l.free>0 AND b.finished_at IS NULL
), distinct_accounts AS (
 SELECT DISTINCT ON (account_id) id,ready_at,turn FROM ranked ORDER BY account_id,turn,ready_at,id
), picked AS (
 SELECT j.id,c.ready_at,c.turn FROM distinct_accounts c JOIN account_quality_jobs j ON j.id=c.id
 ORDER BY c.turn,c.ready_at,j.id LIMIT (SELECT free FROM limits) FOR UPDATE OF j SKIP LOCKED
), slots AS (
 SELECT n AS slot,row_number() OVER (ORDER BY n) AS seq
 FROM limits l CROSS JOIN LATERAL generate_series(1,l.total_concurrency) g(n)
 WHERE NOT EXISTS (SELECT 1 FROM running r WHERE r.slot=n)
)
SELECT j.id,j.account_id,b.id,b.prompt,b.model,b.reasoning_effort,b.legacy_prompt,j.code,j.attempt_count,
   coalesce(b.api_key_id,0),coalesce(b.api_group_id,0),b.result_format,s.slot
 FROM (SELECT id,row_number() OVER (ORDER BY turn,ready_at,id) AS seq FROM picked) p
 JOIN slots s USING (seq)
 JOIN account_quality_jobs j ON j.id=p.id JOIN account_quality_batches b ON b.id=j.batch_id ORDER BY p.seq`

func (s *AccountQualityService) work(ctx context.Context) {
	defer s.wg.Done()
	var workers sync.WaitGroup
	defer workers.Wait()
	done := make(chan struct{}, qualityMaxConcurrency)
	active := 0
	// New batches, setting changes and finish events wake us immediately.
	// The fallback picks up ready retries and changes made on other replicas.
	timer := time.NewTimer(0)
	timer.Stop()
	defer timer.Stop()
	for ctx.Err() == nil {
		for len(done) > 0 {
			<-done
			active--
		}
		pollAfter := 15 * time.Second
		if active < qualityMaxConcurrency {
			step, cancel := context.WithTimeout(ctx, 5*time.Second)
			jobs, pending, err := s.claim(step, qualityMaxConcurrency-active)
			cancel()
			if pending {
				pollAfter = 5 * time.Second
			}
			qualityLog(ctx, "claim", err)
			for _, j := range jobs {
				active++
				workers.Add(1)
				go func() {
					defer workers.Done()
					// At most qualityMaxConcurrency claims may be unacknowledged,
					// even if the dispatcher has stopped reading during shutdown.
					defer func() { done <- struct{}{} }()
					j.prompt = qualityPrompt(j.prompt, j.code, j.model, j.account, j.legacyPrompt)
					s.execute(ctx, j)
				}()
			}
			if len(jobs) > 0 {
				continue
			}
		}
		timer.Reset(pollAfter)
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-s.signal:
		case <-done:
			active--
		}
		timer.Stop()
	}
}
