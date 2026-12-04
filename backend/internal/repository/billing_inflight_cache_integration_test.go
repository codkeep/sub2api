//go:build integration

package repository

import (
	"context"
	"strconv"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"
)

func TestInflightReservationCleansLargeExpiredBatch(t *testing.T) {
	const expiredCount = 12_000 // exceeds Redis Lua's maximum number of unpack results
	for _, tc := range []struct {
		name string
		keys func() (string, string)
		run  func(*testing.T, context.Context, *billingCache, time.Duration)
		want map[string]string
	}{
		{
			name: "balance",
			keys: func() (string, string) { return billingInflightKeys(42) },
			run: func(t *testing.T, ctx context.Context, cache *billingCache, ttl time.Duration) {
				allowed, pending, err := cache.ReserveInflightBalance(ctx, 42, "new", 0.50, 1.00, ttl)
				require.NoError(t, err)
				require.False(t, allowed, "the unexpired hold still limits admission")
				require.Equal(t, 0.75, pending)
			},
			want: map[string]string{"live": "0.75"},
		},
		{
			name: "scope",
			keys: func() (string, string) { return billingInflightScopeKeys("apikey:42") },
			run: func(t *testing.T, ctx context.Context, cache *billingCache, ttl time.Duration) {
				pending, err := cache.ReserveInflightScope(ctx, "apikey:42", "new", 0.50, ttl)
				require.NoError(t, err)
				require.Equal(t, 0.75, pending)
			},
			want: map[string]string{"live": "0.75", "new": "0.5"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			rdb := testRedis(t)
			cache := &billingCache{rdb: rdb}
			zkey, hkey := tc.keys()
			const ttl = time.Minute
			now := time.Now()
			members := make([]redis.Z, 0, expiredCount+1)
			amounts := make(map[string]string, expiredCount+1)
			for i := range expiredCount {
				id := "expired-" + strconv.Itoa(i)
				members = append(members, redis.Z{Score: float64(now.Add(-time.Second).UnixMilli()), Member: id})
				amounts[id] = "0.125"
			}
			members = append(members, redis.Z{Score: float64(now.Add(ttl).UnixMilli()), Member: "live"})
			amounts["live"] = "0.75"
			require.NoError(t, rdb.ZAdd(ctx, zkey, members...).Err())
			require.NoError(t, rdb.HSet(ctx, hkey, amounts).Err())
			require.NoError(t, rdb.PExpire(ctx, zkey, ttl).Err())
			require.NoError(t, rdb.PExpire(ctx, hkey, ttl).Err())

			tc.run(t, ctx, cache, ttl)

			actual, err := rdb.HGetAll(ctx, hkey).Result()
			require.NoError(t, err)
			require.Equal(t, tc.want, actual)
			active, err := rdb.ZRange(ctx, zkey, 0, -1).Result()
			require.NoError(t, err)
			require.Len(t, active, len(tc.want))
			for _, id := range active {
				require.Contains(t, tc.want, id)
			}
		})
	}
}
