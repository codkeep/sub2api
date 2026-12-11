//go:build integration

package repository

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http/httptest"
	"os"
	"slices"
	"testing"
	"time"

	"context"
	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const oaSettlementCrashRunArg = "-test.run=^TestOpenAIDurableSettlementCrashChild$"

// The test child connects only to the disposable parent's stores and must
// not launch containers, migrate, or run the rest of the integration suite.
func runOASettlementCrashChild(m *testing.M) bool {
	if !slices.Contains(os.Args, oaSettlementCrashRunArg) || len(os.Args) < 3 || !slices.Contains(os.Args, "-test.v=false") {
		return false
	}
	dsn, redisAddr := os.Getenv("OA_AUDIT_TEST_DSN"), os.Getenv("OA_AUDIT_TEST_REDIS")
	if dsn == "" || redisAddr == "" {
		log.Fatal("crash child requires the parent integration harness")
	}
	var err error
	integrationDB, err = sql.Open("postgres", dsn)
	if err != nil {
		log.Fatal("cannot open isolated PostgreSQL")
	}
	integrationEntClient = dbent.NewClient(dbent.Driver(entsql.OpenDB(dialect.Postgres, integrationDB)))
	integrationRedis = redis.NewClient(&redis.Options{Addr: redisAddr})
	os.Exit(m.Run())
	return true
}

func TestOpenAIDurableSettlementCrashChild(t *testing.T) {
	if !slices.Contains(os.Args, oaSettlementCrashRunArg) || !slices.Contains(os.Args, "-test.v=false") {
		t.Skip("test process entrypoint")
	}
	f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaChatPath, false, integrationRedis)
	checkpoint := func(phase string, e service.OpenAISettlementEvent) {
		data, err := json.Marshal(e.Command)
		require.NoError(t, err)
		fmt.Printf("OA_AUDIT_CRASH_%s %s\n", phase, data)
		// Parent deliberately kills this process. No deferred cache/hold release.
		select {}
	}
	// Subtest selector carries no connection info; child chooses one boundary.
	switch {
	case slices.Contains(os.Args, "-test.count=3"):
		var event service.OpenAISettlementEvent
		f.store.afterStage = func(_ context.Context, e service.OpenAISettlementEvent) error {
			event = e
			return nil
		}
		f.store.finish = func(_ context.Context, id string) error {
			// The inline handler already released the Redis hold. The DELETE
			// has not run; recovery must be safe on this applied receipt.
			require.Equal(t, event.Command.RequestID, id)
			checkpoint("cleanup", event)
			return nil
		}
	case slices.Contains(os.Args, "-test.count=2"):
		f.store.afterStage = func(_ context.Context, e service.OpenAISettlementEvent) error {
			checkpoint("staged", e)
			return nil
		}
	default:
		f.store.afterApply = func(w *service.OpenAISettlementWork) {
			require.NotNil(t, w.Result)
			require.True(t, w.Result.Applied)
			checkpoint("applied", w.Event)
		}
	}
	f.request(t.Context(), oaChatPath, oaChatBody, "crash-fixture", httptest.NewRecorder())
	t.Fatal("did not hit the crash barrier")
}

func TestOpenAIDurableSettlementProcessDeath(t *testing.T) {
	self, err := os.Executable()
	require.NoError(t, err)
	for _, phase := range []string{"staged", "applied", "cleanup"} {
		t.Run(phase, func(t *testing.T) {
			ctx := t.Context()
			counter := "-test.count=1"
			switch phase {
			case "staged":
				counter = "-test.count=2"
			case "cleanup":
				counter = "-test.count=3"
			}
			msg, kill := startOAAuditProcess(t, "OA_AUDIT_CRASH_"+phase+" ", self, oaSettlementCrashRunArg, "-test.v=false", counter)
			kill()
			var e service.UsageBillingCommand
			require.NoError(t, json.Unmarshal([]byte(msg), &e))
			require.NotEmpty(t, e.RequestID)
			var committed, due bool
			require.NoError(t, integrationDB.QueryRowContext(ctx, `SELECT applied_at IS NOT NULL, next_attempt_at <= now()
				FROM openai_settlement_outbox WHERE event_id=$1`, e.RequestID).Scan(&committed, &due))
			require.Equal(t, phase != "staged", committed)
			require.Equal(t, phase == "staged", due)
			ledger := &oaReceiptHTTPFixture{user: &service.User{ID: e.UserID}, key: &service.APIKey{ID: e.APIKeyID}}
			if committed {
				ledger.assertLedger(t, 1, true)
			} else {
				ledger.assertLedger(t, 0, true)
			}
			zkey, _ := billingInflightKeys(e.UserID)
			if phase == "cleanup" {
				require.Zero(t, integrationRedis.ZCard(ctx, zkey).Val(), "the balance hold was already released by the child")
			} else {
				require.EqualValues(t, 1, integrationRedis.ZCard(ctx, zkey).Val())
			}
			// Fresh service in the surviving process, no fault wrappers and no
			// SQL edits to force expiry. In the two applied phases the 15s lease elapses.
			f := newOAReceiptHTTPFixture(t, config.OpenAISettlementDrain, oaChatPath, false, integrationRedis)
			started := time.Now()
			f.drain(t)
			require.EventuallyWithT(t, func(c *assert.CollectT) {
				var rows int
				assert.NoError(c, integrationDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM openai_settlement_outbox WHERE event_id=$1`, e.RequestID).Scan(&rows))
				assert.Zero(c, rows)
				assert.Zero(c, integrationRedis.ZCard(ctx, zkey).Val())
			}, 24*time.Second, 100*time.Millisecond)
			ledger.assertLedger(t, 1, true)
			require.Zero(t, f.upstream.calls, "recovery cannot reissue generation")
			t.Logf("process terminated at %s; recovered after %v without modifying lease", phase, time.Since(started))
		})
	}
}
