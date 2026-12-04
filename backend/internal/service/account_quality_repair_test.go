//go:build unit

package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"testing"
	"time"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/require"
)

type repairQualityRepo struct {
	AccountRepository
	account *Account
}

func (r repairQualityRepo) GetByID(_ context.Context, id int64) (*Account, error) {
	if id != r.account.ID {
		return nil, ErrAccountNotFound
	}
	return r.account, nil
}

func repairQualityService(t *testing.T, handler http.HandlerFunc) (*AccountQualityService, sqlmock.Sqlmock) {
	t.Helper()
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	a := &Account{ID: 101, Platform: PlatformGemini, Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true}
	s := &AccountQualityService{db: db, probes: &AccountTestService{accountRepo: repairQualityRepo{account: a}}}
	s.gateway.Store(&qualityGatewayBinding{handler: handler})
	mock.ExpectQuery(`SELECT k.key,g.platform,EXISTS`).WithArgs(int64(9), int64(5), int64(101)).
		WillReturnRows(sqlmock.NewRows([]string{"key", "platform", "member"}).AddRow("audit-mock-key", PlatformGemini, true))
	return s, mock
}

func TestQualityRepairImageOnlyDoesNotDemote(t *testing.T) {
	var img bytes.Buffer
	require.NoError(t, png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 2, 2))))
	encoded := base64.StdEncoding.EncodeToString(img.Bytes())
	s, mock := repairQualityService(t, func(w http.ResponseWriter, r *http.Request) {
		p := qualityGatewayProbeFrom(r.Context())
		p.selected = p.account
		_, _ = fmt.Fprintf(w, `{"candidates":[{"content":{"parts":[{"inlineData":{"mimeType":"image/png","data":"%s"}}]}}]}`, encoded)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	v := s.probe(ctx, cancel, qualityJob{account: 101, key: 9, group: 5, model: "audit-gemini", format: QualityResultFormat{
		Display: "auto", Fallback: qualityFallbackDemote,
		Rules: []QualityRule{{Tone: "pass", Match: "all", Label: "expected text", Keywords: []string{"quality-ok"}}},
	}})
	require.NoError(t, mock.ExpectationsWereMet())
	require.Equal(t, "completed", v.status)
	require.Empty(t, v.output)
	require.NotEmpty(t, v.raster.image)
	require.False(t, v.verdict.Demote)
}

func TestQualityRepairAmbiguousTimeoutDoesNotRetry(t *testing.T) {
	s, mock := repairQualityService(t, func(w http.ResponseWriter, r *http.Request) {
		p := qualityGatewayProbeFrom(r.Context())
		p.selected = p.account
		// Selection happened but the upstream outcome is unknown at the local deadline.
		<-r.Context().Done()
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	v := s.probe(ctx, cancel, qualityJob{account: 101, key: 9, group: 5, model: "audit-gemini", attempt: 1})
	require.NoError(t, mock.ExpectationsWereMet())
	require.Equal(t, "failed", v.status)
	require.NotEmpty(t, v.requestID)
	require.False(t, v.retryable)
	require.Empty(t, v.match)
}

func TestQualityRepairRetryNeedsKnownUpstreamFailure(t *testing.T) {
	for _, tc := range []struct {
		name     string
		upstream []int
		status   int
		retry    bool
	}{
		{"confirmed rejection", []int{429}, 429, true},
		{"local rejection", nil, 429, false},
		{"upstream request timeout", []int{408}, 408, false},
		{"gateway timeout", []int{504}, 504, false},
		{"transport failure after earlier rejection", []int{429, 0}, 502, false},
		{"gateway timeout after earlier rejection", []int{429}, 504, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, mock := repairQualityService(t, func(w http.ResponseWriter, r *http.Request) {
				p := qualityGatewayProbeFrom(r.Context())
				p.selected = p.account
				for _, status := range tc.upstream {
					recordQualityUpstreamError(r.Context(), status, http.StatusText(status))
				}
				w.WriteHeader(tc.status)
			})
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			v := s.probe(ctx, cancel, qualityJob{account: 101, key: 9, group: 5, model: "fixture", attempt: 1})
			require.NoError(t, mock.ExpectationsWereMet())
			require.Equal(t, "failed", v.status)
			require.Equal(t, tc.retry, v.retryable)
			if tc.retry {
				require.True(t, qualityRetryMatches(QualityRetrySettings{Enabled: true, Retries: 1, Keywords: []string{"Too Many Requests"}}, 1, v.match))
			}
		})
	}
}

func TestQualityRepairTextMismatchStillDemotes(t *testing.T) {
	s, mock := repairQualityService(t, func(w http.ResponseWriter, r *http.Request) {
		p := qualityGatewayProbeFrom(r.Context())
		p.selected = p.account
		_, _ = fmt.Fprint(w, `{"candidates":[{"content":{"parts":[{"text":"missing the expected marker"}]}}]}`)
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	v := s.probe(ctx, cancel, qualityJob{account: 101, key: 9, group: 5, model: "fixture", format: QualityResultFormat{
		Display: "auto", Fallback: qualityFallbackDemote, Rules: []QualityRule{{Tone: "pass", Match: "all", Label: "expected", Keywords: []string{"quality-ok"}}},
	}})
	require.NoError(t, mock.ExpectationsWereMet())
	require.Equal(t, "completed", v.status)
	require.True(t, v.verdict.Demote)
}

func TestQualityRepairDemotionWinsOverRetry(t *testing.T) {
	db, mock, err := sqlmock.New()
	require.NoError(t, err)
	defer db.Close()
	until := time.Now().Add(time.Hour)
	mock.ExpectBegin()
	mock.ExpectQuery(`SELECT t.keep_count,t.id,j.batch_id,j.account_id`).WillReturnRows(sqlmock.NewRows([]string{"keep", "task", "batch", "account"}).AddRow(5, 1, 2, 101))
	mock.ExpectQuery(`FROM account_quality_demotion_settings`).WithArgs(false).WillReturnRows(sqlmock.NewRows([]string{"revision", "default_minutes", "auto_enabled", "rules"}).AddRow(1, 60, true, []byte(`[{"keyword":"Too Many Requests"}]`)))
	mock.ExpectQuery(`SELECT id FROM accounts`).WithArgs(int64(101)).WillReturnRows(sqlmock.NewRows([]string{"id"}).AddRow(101))
	mock.ExpectQuery(`INSERT INTO account_quality_task_demotions`).WithArgs(int64(1), int64(101), 60).WillReturnRows(sqlmock.NewRows([]string{"until"}).AddRow(until))
	mock.ExpectExec(`INSERT INTO scheduler_outbox`).WithArgs("{101}", SchedulerOutboxEventAccountChanged).WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`UPDATE account_quality_jobs SET status=`).WithArgs(int64(1), 1, "failed", "", "Too Many Requests", "req_123", "", "", "", "", "", "", sqlmock.AnyArg(), nil, false, "本次失败已触发临时降级，未再重试", "Too Many Requests", until, "failed").WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectExec(`DELETE FROM account_quality_jobs`).WillReturnResult(sqlmock.NewResult(0, 0))
	mock.ExpectExec(`UPDATE account_quality_batches`).WithArgs(int64(2), "failed").WillReturnResult(sqlmock.NewResult(0, 1))
	mock.ExpectCommit()
	s := &AccountQualityService{db: db}
	require.NoError(t, s.finish(context.Background(), qualityJob{id: 1, attempt: 1}, qualityOutcome{status: "failed", note: "Too Many Requests", match: "Too Many Requests", requestID: "req_123"}, true, true))
	require.NoError(t, mock.ExpectationsWereMet())
}
