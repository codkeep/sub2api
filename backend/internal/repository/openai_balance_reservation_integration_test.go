//go:build integration

package repository

import (
	"context"
	"fmt"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"
)

func TestInflightCachedBalanceWithRedis(t *testing.T) {
	ctx := t.Context()
	rdb := testRedis(t)
	cache := &billingCache{rdb: rdb}
	const uid int64 = 9106
	const ttl = time.Minute
	zkey, hkey := billingInflightKeys(uid)
	accept := func(id string, estimate, minimum float64, want service.InflightCachedBalanceDecision, expectedPending float64) {
		t.Helper()
		decision, pending, err := cache.ReserveInflightFromCachedBalance(ctx, uid, id, estimate, minimum, ttl)
		require.NoError(t, err)
		require.Equal(t, want, decision)
		require.InDelta(t, expectedPending, pending, 1e-12)
	}
	accept("missing", .50, 0, service.InflightCachedBalanceMissing, 0)
	require.NoError(t, cache.SetUserBalance(ctx, uid, 1))
	balance, err := cache.GetUserBalance(ctx, uid)
	require.NoError(t, err)
	require.EqualValues(t, 1, balance) // snapshot after the queue
	require.NoError(t, cache.DeductUserBalance(ctx, uid, 1))
	accept("race", .10, 0, service.InflightCachedBalanceDenied, 0)
	require.Zero(t, rdb.ZCard(ctx, zkey).Val())
	require.NoError(t, cache.SetUserBalance(ctx, uid, .20))
	accept("threshold", .10, .30, service.InflightCachedBalanceDenied, 0)
	require.NoError(t, cache.SetUserBalance(ctx, uid, 1))
	oldAccepted, _, err := cache.ReserveInflightBalance(ctx, uid, "old", .50, 1, ttl)
	require.NoError(t, err)
	require.True(t, oldAccepted)
	accept("new-denied", .51, 0, service.InflightCachedBalanceDenied, .50)
	accept("new", .50, 0, service.InflightCachedBalanceReserved, .50)
	accept("new", .50, 0, service.InflightCachedBalanceReserved, .50) // same script after a lost ack
	require.EqualValues(t, 2, rdb.ZCard(ctx, zkey).Val())
	require.NoError(t, cache.ReleaseInflightBalance(ctx, uid, "old"))
	require.NoError(t, cache.ReleaseInflightBalance(ctx, uid, "old"))
	renewed, err := cache.RenewInflightBalance(ctx, uid, "new", ttl)
	require.NoError(t, err)
	require.True(t, renewed)
	// Expiry without a wall-clock sleep; old and new writers use the same score.
	require.NoError(t, rdb.ZAdd(ctx, zkey, redis.Z{Score: float64(time.Now().Add(-time.Second).UnixMilli()), Member: "new"}).Err())
	renewed, err = cache.RenewInflightBalance(ctx, uid, "new", ttl)
	require.NoError(t, err)
	require.False(t, renewed)
	require.Zero(t, rdb.HLen(ctx, hkey).Val())

	var passed atomic.Int64
	var wg sync.WaitGroup
	for i := range 40 {
		wg.Go(func() {
			decision, _, err := cache.ReserveInflightFromCachedBalance(ctx, uid, fmt.Sprintf("race-%d", i), .125, 0, ttl)
			if err != nil {
				t.Error(err)
				return
			}
			if decision == service.InflightCachedBalanceReserved {
				passed.Add(1)
			}
		})
	}
	wg.Wait()
	require.EqualValues(t, 8, passed.Load())
	require.EqualValues(t, 8, rdb.ZCard(ctx, zkey).Val())
	require.EqualValues(t, 8, rdb.HLen(ctx, hkey).Val())
}

func BenchmarkInflightCachedBalanceRedisAB(b *testing.B) {
	ctx := b.Context()
	cache := &billingCache{rdb: integrationRedis}
	for _, active := range []int{0, 16, 512} {
		b.Run(fmt.Sprintf("active=%d", active), func(b *testing.B) {
			uid := int64(10600 + active)
			zkey, hkey := billingInflightKeys(uid)
			require.NoError(b, integrationRedis.Del(ctx, zkey, hkey).Err())
			require.NoError(b, cache.SetUserBalance(ctx, uid, 1024))
			for i := range active {
				ok, _, err := cache.ReserveInflightBalance(ctx, uid, fmt.Sprint(i), .125, 1024, time.Minute)
				require.NoError(b, err)
				require.True(b, ok)
			}
			for _, fused := range []bool{false, true} {
				b.Run(fmt.Sprintf("fused=%v", fused), func(b *testing.B) {
					run := func() {
						if fused {
							status, _, err := cache.ReserveInflightFromCachedBalance(ctx, uid, "test", .125, 0, time.Minute)
							if err != nil || status != service.InflightCachedBalanceReserved {
								b.Fatalf("result %v: %v", status, err)
							}
						} else {
							balance, err := cache.GetUserBalance(ctx, uid)
							if err != nil {
								b.Fatal(err)
							}
							ok, _, err := cache.ReserveInflightBalance(ctx, uid, "test", .125, balance, time.Minute)
							if err != nil || !ok {
								b.Fatalf("result %v: %v", ok, err)
							}
						}
					}
					run()
					b.ReportAllocs()
					for b.Loop() {
						run()
					}
				})
			}
		})
	}
}

// ProcessHook runs the command against real Redis, then hides its successful
// response from the reservation caller. Inspect with another connection so
// observation never goes through the fault hook.
type oaBalanceLostReply struct {
	redis.Hook
	observe        func(string) error
	writes, legacy atomic.Int64
}

func (h *oaBalanceLostReply) DialHook(next redis.DialHook) redis.DialHook { return next }
func (h *oaBalanceLostReply) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}
func (h *oaBalanceLostReply) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		err := next(ctx, cmd)
		args := cmd.Args()
		if err != nil || len(args) < 9 || (cmd.Name() != "eval" && cmd.Name() != "evalsha") {
			return err
		}
		script, _ := args[1].(string)
		switch {
		case script == reserveInflightFromCachedBalanceScript.Hash() || strings.Contains(script, `redis.call('GET', KEYS[3])`):
			h.writes.Add(1)
			if err := h.observe(fmt.Sprint(args[8])); err != nil {
				return err
			}
			return io.ErrUnexpectedEOF
		case script == reserveInflightBalanceScript.Hash() || strings.Contains(script, "local balance = tonumber(ARGV[5])"):
			h.legacy.Add(1)
		}
		return nil
	}
}

type oaBalanceLegacyOnly struct {
	service.BillingCache
	service.InflightBalanceReservationCache
}

func TestInflightCachedBalanceServicePostgresMissAndDecisionParity(t *testing.T) {
	ctx := t.Context()
	c := testEntClient(t)
	coldUser := mustCreateUser(t, c, &service.User{Balance: 1})
	cache := NewBillingCache(integrationRedis).(*billingCache)
	cfg := &config.Config{RunMode: config.RunModeStandard}
	cfg.Billing.InflightReservation.Enabled = true
	users := NewUserRepository(c, integrationDB)
	fused := service.NewBillingCacheService(cache, users, nil, nil, nil, nil, cfg, nil)
	t.Cleanup(fused.Stop)
	legacy := service.NewBillingCacheService(oaBalanceLegacyOnly{cache, cache}, users, nil, nil, nil, nil, cfg, nil)
	t.Cleanup(legacy.Stop)
	coldZKey, _ := billingInflightKeys(coldUser.ID)
	require.Equal(t, int64(0), integrationRedis.Exists(ctx, billingBalanceKey(coldUser.ID)).Val())
	cold, err := fused.ReserveInflight(ctx, coldUser, nil, nil, .125)
	require.NoError(t, err)
	require.NotNil(t, cold, "cache MISS uses the committed PostgreSQL balance")
	require.EqualValues(t, 1, integrationRedis.ZCard(ctx, coldZKey).Val())
	cold.HandlerDone()
	require.Zero(t, integrationRedis.ZCard(ctx, coldZKey).Val())
	// The cold read enqueues an asynchronous cache fill. Give the warm
	// decision cases their own key so a delayed fill cannot overwrite a
	// test balance, regardless of how quickly the Redis host responds.
	u := mustCreateUser(t, c, &service.User{Balance: 1})
	zkey, _ := billingInflightKeys(u.ID)
	for _, tc := range []struct {
		balance, held, want float64
		denied              bool
	}{
		{0, 0, .01, true}, {.125, 0, .5, false}, {1, .5, .5, false}, {1, .5, .625, true}, {1, .99, .05, true},
	} {
		for _, svc := range []*service.BillingCacheService{legacy, fused} {
			require.NoError(t, cache.SetUserBalance(ctx, u.ID, tc.balance))
			if tc.held > 0 {
				ok, _, err := cache.ReserveInflightBalance(ctx, u.ID, "existing-old-writer", tc.held, tc.balance, time.Minute)
				require.NoError(t, err)
				require.True(t, ok)
			}
			r, err := svc.ReserveInflight(ctx, u, nil, nil, tc.want)
			if tc.denied {
				require.ErrorIs(t, err, service.ErrInsufficientBalance)
				require.Nil(t, r)
			} else {
				require.NoError(t, err)
				require.NotNil(t, r)
				r.HandlerDone()
			}
			require.NoError(t, cache.ReleaseInflightBalance(ctx, u.ID, "existing-old-writer"))
			require.Zero(t, integrationRedis.ZCard(ctx, zkey).Val())
		}
	}
}

func TestInflightCachedBalanceServiceLostRedisReply(t *testing.T) {
	ctx := t.Context()
	u := mustCreateUser(t, testEntClient(t), &service.User{Balance: 1})
	zkey, hkey := billingInflightKeys(u.ID)
	require.NoError(t, NewBillingCache(integrationRedis).SetUserBalance(ctx, u.ID, u.Balance))
	opts := *integrationRedis.Options()
	rdb := redis.NewClient(&opts)
	t.Cleanup(func() { _ = rdb.Close() })
	var observed string
	h := &oaBalanceLostReply{observe: func(id string) error {
		observed = id
		return integrationRedis.ZScore(ctx, zkey, id).Err()
	}}
	rdb.AddHook(h)
	cfg := &config.Config{RunMode: config.RunModeStandard}
	cfg.Billing.InflightReservation.Enabled = true
	svc := service.NewBillingCacheService(NewBillingCache(rdb), nil, nil, nil, nil, nil, cfg, nil)
	t.Cleanup(svc.Stop)
	r, err := svc.ReserveInflight(ctx, u, nil, nil, .125)
	require.NoError(t, err, "settlement off preserves the old fail-open policy")
	require.Nil(t, r)
	require.NotEmpty(t, observed)
	require.EqualValues(t, 1, h.writes.Load())
	require.Zero(t, h.legacy.Load(), "ambiguous script execution must not fall back and reserve a second time")
	require.Zero(t, integrationRedis.ZCard(ctx, zkey).Val())
	require.Zero(t, integrationRedis.HLen(ctx, hkey).Val())
}
