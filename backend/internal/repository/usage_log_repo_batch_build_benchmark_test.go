//go:build unit

package repository

import (
	"strconv"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

func BenchmarkUsageLogBatchBuild(b *testing.B) {
	for _, size := range []int{16, 128} {
		keys := make([]string, 0, size)
		byKey := make(map[string]usageLogInsertPrepared, size)
		bestEffort := make([]usageLogInsertPrepared, 0, size)
		for i := 0; i < size; i++ {
			key := "req-" + strconv.Itoa(i)
			prepared := prepareUsageLogInsert(&service.UsageLog{
				UserID: 1, APIKeyID: 2, AccountID: 3, RequestID: key,
				Model: "gpt-5.4-mini", CreatedAt: time.Unix(1, 0),
			})
			keys = append(keys, key)
			byKey[key] = prepared
			bestEffort = append(bestEffort, prepared)
		}
		b.Run("Create/"+strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				buildUsageLogBatchInsertQuery(keys, byKey)
			}
		})
		b.Run("BestEffort/"+strconv.Itoa(size), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				buildUsageLogBestEffortInsertQuery(bestEffort)
			}
		})
	}
}
