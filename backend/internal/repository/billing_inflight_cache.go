package repository

import (
	"context"
	"fmt"
	"strconv"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/redis/go-redis/v9"
)

// 余额在途预留：
//   - billing:inflight:{uid}      ZSET  member=requestID score=过期时间(ms)
//   - billing:inflight_amt:{uid}  HASH  field=requestID value=预留金额(USD)
//
// 两个 key 使用同一 hash tag，保证 Redis Cluster 下 Lua 可同时访问。
const (
	billingInflightKeyPrefix    = "billing:inflight:"
	billingInflightAmtKeyPrefix = "billing:inflight_amt:"
)

func billingInflightKeys(userID int64) (string, string) {
	return fmt.Sprintf("%s{%d}", billingInflightKeyPrefix, userID),
		fmt.Sprintf("%s{%d}", billingInflightAmtKeyPrefix, userID)
}

// 订阅 / API Key 维度在途预留（确定金额费用）：
//   - billing:inflight_scope:{scope}      ZSET  member=requestID score=过期时间(ms)
//   - billing:inflight_scope_amt:{scope}  HASH  field=requestID value=预留金额(USD)
//
// 过期清理与释放语义与余额维度相同，不续期。
const (
	billingInflightScopeKeyPrefix    = "billing:inflight_scope:"
	billingInflightScopeAmtKeyPrefix = "billing:inflight_scope_amt:"
)

func billingInflightScopeKeys(scope string) (string, string) {
	return billingInflightScopeKeyPrefix + "{" + scope + "}", billingInflightScopeAmtKeyPrefix + "{" + scope + "}"
}

// Limit arguments per HDEL to stay below the Lua stack limit. Remove amounts
// before expiry entries: Redis does not roll back writes on a script error.
const inflightCleanupExpiredScript = `
		local now = tonumber(ARGV[1])
		local expired = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now)
		if #expired > 0 then
			for i = 1, #expired, 512 do
				redis.call('HDEL', KEYS[2], unpack(expired, i, math.min(i + 511, #expired)))
			end
			redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
		end
`

// Keep the authoritative sum on the original ZSET/HASH during a mixed-version
// rollout. Exclude this request on Redis command replay instead of self-denial.
const inflightReserveWithBalanceScript = inflightCleanupExpiredScript + `
 local vals = redis.call('HVALS', KEYS[2])
 local sum = 0
 for i = 1, #vals do
  sum = sum + (tonumber(vals[i]) or 0)
 end
 local count = redis.call('ZCARD', KEYS[1])
 if redis.call('ZSCORE', KEYS[1], ARGV[3]) then
  count = count - 1
  sum = sum - (tonumber(redis.call('HGET', KEYS[2], ARGV[3])) or 0)
 end
 local amount = tonumber(ARGV[4])
 if balance and count > 0 and (balance - sum) < amount then
  return {0, tostring(sum), count}
 end
 redis.call('ZADD', KEYS[1], tonumber(ARGV[2]), ARGV[3])
 redis.call('HSET', KEYS[2], ARGV[3], ARGV[4])
 redis.call('PEXPIRE', KEYS[1], ARGV[6])
 redis.call('PEXPIRE', KEYS[2], ARGV[6])
 return {1, tostring(sum), count}
`

var (
	reservePendingInflightBalanceScript = redis.NewScript(`local balance = nil` + inflightReserveWithBalanceScript)
	reserveInflightBalanceScript        = redis.NewScript(`local balance = tonumber(ARGV[5])` + inflightReserveWithBalanceScript)

	// This repository uses single-endpoint redis.Client. The old balance key
	// is untagged, unlike both hold keys. A Cluster client must not implement
	// this optional operation until all three keys are migrated to one slot.
	// ARGV[5] is the minimum balance, KEYS[3] is the original balance cache key.
	reserveInflightFromCachedBalanceScript = redis.NewScript(`
  local balance = tonumber(redis.call('GET', KEYS[3]))
  if not balance or balance ~= balance or balance == math.huge or balance == -math.huge then
   return {-1, '0', 0}
  end
  if balance <= 0 or balance < tonumber(ARGV[5]) then
   return {0, '0', 0}
  end
 ` + inflightReserveWithBalanceScript)

	// KEYS: [1]=zset [2]=hash  ARGV: [1]=member [2]=expire_at_ms [3]=key_ttl_ms [4]=now_ms
	// 仅当成员仍存在且尚未过期（score > now）时续期（XX），并把两个 key 的 TTL 至少延长到 key_ttl_ms。
	// 已过期但尚未被惰性清理的成员不得被复活：顺手清掉并返回 0。
	renewInflightBalanceScript = redis.NewScript(`
		local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
		if not score then
			return 0
		end
		if tonumber(score) <= tonumber(ARGV[4]) then
			redis.call('ZREM', KEYS[1], ARGV[1])
			redis.call('HDEL', KEYS[2], ARGV[1])
			return 0
		end
		redis.call('ZADD', KEYS[1], 'XX', tonumber(ARGV[2]), ARGV[1])
		local ttl = tonumber(ARGV[3])
		if redis.call('PTTL', KEYS[1]) < ttl then
			redis.call('PEXPIRE', KEYS[1], ttl)
		end
		if redis.call('PTTL', KEYS[2]) < ttl then
			redis.call('PEXPIRE', KEYS[2], ttl)
		end
		return 1
	`)

	releaseInflightBalanceScript = redis.NewScript(`
		redis.call('ZREM', KEYS[1], ARGV[1])
		redis.call('HDEL', KEYS[2], ARGV[1])
		return 1
	`)

	// KEYS: [1]=zset [2]=hash
	// ARGV: [1]=now_ms [2]=expire_at_ms [3]=member [4]=amount [5]=key_ttl_ms
	// 先清理已过期成员，再登记本次预留；返回登记前其他在途预留的合计（string），是否放行由调用方按权威用量判定。
	reserveInflightScopeScript = redis.NewScript(inflightCleanupExpiredScript + `
		local vals = redis.call('HVALS', KEYS[2])
		local sum = 0
		for i = 1, #vals do
			sum = sum + (tonumber(vals[i]) or 0)
		end
		redis.call('ZADD', KEYS[1], tonumber(ARGV[2]), ARGV[3])
		redis.call('HSET', KEYS[2], ARGV[3], ARGV[4])
		redis.call('PEXPIRE', KEYS[1], ARGV[5])
		redis.call('PEXPIRE', KEYS[2], ARGV[5])
		return tostring(sum)
	`)
)

// ReserveInflightBalance 实现 service.InflightBalanceReservationCache。
func (c *billingCache) ReserveInflightBalance(ctx context.Context, userID int64, requestID string, amount, balance float64, ttl time.Duration) (bool, float64, error) {
	zkey, hkey := billingInflightKeys(userID)
	now := time.Now().UnixMilli()
	ttlMs := ttl.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = 1
	}
	res, err := reserveInflightBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey},
		now,
		now+ttlMs,
		requestID,
		strconv.FormatFloat(amount, 'f', -1, 64),
		strconv.FormatFloat(balance, 'f', -1, 64),
		ttlMs,
	).Slice()
	if err != nil {
		return false, 0, err
	}
	if len(res) < 2 {
		return false, 0, fmt.Errorf("unexpected inflight reservation reply: %v", res)
	}
	allowed, _ := res[0].(int64)
	var sum float64
	if s, ok := res[1].(string); ok {
		sum, _ = strconv.ParseFloat(s, 64)
	}
	return allowed == 1, sum, nil
}

func (c *billingCache) ReservePendingInflightBalance(ctx context.Context, userID int64, requestID string, amount float64, ttl time.Duration) (float64, int64, error) {
	zkey, hkey := billingInflightKeys(userID)
	now := time.Now().UnixMilli()
	ttlMs := max(int64(1), ttl.Milliseconds())
	reply, err := reservePendingInflightBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey},
		now, now+ttlMs, requestID, strconv.FormatFloat(amount, 'f', -1, 64), "", ttlMs,
	).Slice()
	if err != nil {
		return 0, 0, err
	}
	if len(reply) == 3 && reply[0] == int64(1) {
		count, countOK := reply[2].(int64)
		sum, sumOK := reply[1].(string)
		if countOK && sumOK {
			pending, err := strconv.ParseFloat(sum, 64)
			return pending, count, err
		}
	}
	return 0, 0, fmt.Errorf("unexpected pending balance reservation reply: %v", reply)
}

func (c *billingCache) ReserveInflightFromCachedBalance(ctx context.Context, userID int64, requestID string, amount, minimumBalance float64, ttl time.Duration) (service.InflightCachedBalanceDecision, float64, error) {
	zkey, hkey := billingInflightKeys(userID)
	now := time.Now().UnixMilli()
	ttlMs := max(int64(1), ttl.Milliseconds())
	res, err := reserveInflightFromCachedBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey, billingBalanceKey(userID)},
		now, now+ttlMs, requestID, strconv.FormatFloat(amount, 'f', -1, 64), strconv.FormatFloat(minimumBalance, 'f', -1, 64), ttlMs,
	).Slice()
	if redis.HasErrorPrefix(err, "CROSSSLOT") {
		// The server rejected the script before executing it. A cluster proxy
		// can still use the legacy two-key hold on the original hash tag.
		return service.InflightCachedBalanceMissing, 0, nil
	}
	if err != nil {
		// Unknown execution status: do not try a second reservation path.
		return service.InflightCachedBalanceMissing, 0, err
	}
	if len(res) < 2 {
		return service.InflightCachedBalanceMissing, 0, fmt.Errorf("unexpected inflight reservation reply: %v", res)
	}
	status, ok := res[0].(int64)
	if !ok || status < -1 || status > 1 {
		return service.InflightCachedBalanceMissing, 0, fmt.Errorf("unexpected inflight reservation status: %v", res[0])
	}
	var sum float64
	if s, ok := res[1].(string); ok {
		sum, _ = strconv.ParseFloat(s, 64)
	}
	return service.InflightCachedBalanceDecision(status), sum, nil
}

// ReleaseInflightBalance 实现 service.InflightBalanceReservationCache。
func (c *billingCache) ReleaseInflightBalance(ctx context.Context, userID int64, requestID string) error {
	zkey, hkey := billingInflightKeys(userID)
	return releaseInflightBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey}, requestID).Err()
}

// RenewInflightBalance 实现 service.InflightBalanceReservationRenewer。
func (c *billingCache) RenewInflightBalance(ctx context.Context, userID int64, requestID string, ttl time.Duration) (bool, error) {
	zkey, hkey := billingInflightKeys(userID)
	ttlMs := ttl.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = 1
	}
	now := time.Now().UnixMilli()
	n, err := renewInflightBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey}, requestID, now+ttlMs, ttlMs, now).Int64()
	if err != nil {
		return false, err
	}
	return n == 1, nil
}

// ReserveInflightScope 实现 service.InflightScopeReservationCache。
func (c *billingCache) ReserveInflightScope(ctx context.Context, scope, requestID string, amount float64, ttl time.Duration) (float64, error) {
	zkey, hkey := billingInflightScopeKeys(scope)
	now := time.Now().UnixMilli()
	ttlMs := ttl.Milliseconds()
	if ttlMs <= 0 {
		ttlMs = 1
	}
	res, err := reserveInflightScopeScript.Run(ctx, c.rdb, []string{zkey, hkey},
		now,
		now+ttlMs,
		requestID,
		strconv.FormatFloat(amount, 'f', -1, 64),
		ttlMs,
	).Text()
	if err != nil {
		return 0, err
	}
	return strconv.ParseFloat(res, 64)
}

// ReleaseInflightScope 实现 service.InflightScopeReservationCache。
func (c *billingCache) ReleaseInflightScope(ctx context.Context, scope, requestID string) error {
	zkey, hkey := billingInflightScopeKeys(scope)
	return releaseInflightBalanceScript.Run(ctx, c.rdb, []string{zkey, hkey}, requestID).Err()
}

var (
	_ service.InflightBalanceReservationCache   = (*billingCache)(nil)
	_ service.InflightBalanceReservationRenewer = (*billingCache)(nil)
	_ service.InflightScopeReservationCache     = (*billingCache)(nil)
)
