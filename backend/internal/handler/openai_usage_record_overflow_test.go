//go:build unit

package handler

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/pkg/ctxkey"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/stretchr/testify/require"
)

func TestOpenAITextSettlementDoesNotDropOnOverflow(t *testing.T) {
	for _, policy := range []string{config.UsageRecordOverflowPolicyDrop, config.UsageRecordOverflowPolicySample, config.UsageRecordOverflowPolicySync} {
		t.Run(policy, func(t *testing.T) {
			pool := service.NewUsageRecordWorkerPoolWithOptions(service.UsageRecordWorkerPoolOptions{
				WorkerCount: 1, QueueSize: 1, TaskTimeout: time.Second,
				OverflowPolicy: policy, OverflowSamplePercent: 1,
			})
			defer pool.Stop()
			h := &OpenAIGatewayHandler{usageRecordWorkerPool: pool}
			started := make(chan struct{})
			release := make(chan struct{})
			defer close(release)
			require.Equal(t, service.UsageRecordSubmitModeEnqueued, pool.Submit(func(ctx context.Context) {
				close(started)
				<-release
			}))
			select {
			case <-started:
			case <-time.After(time.Second):
				t.Fatal("worker did not start")
			}
			require.Equal(t, service.UsageRecordSubmitModeEnqueued, pool.Submit(func(context.Context) {}))
			require.EqualValues(t, 1, pool.Stats().WaitingTasks)

			parent, cancel := context.WithCancel(context.WithValue(context.Background(), ctxkey.RequestID, "oa05-text"))
			cancel() // The downstream client already disconnected.
			var calls atomic.Int32
			for range 3 {
				h.submitUsageRecordTask(parent, func(ctx context.Context) {
					if ctx.Err() == nil && ctx.Value(ctxkey.RequestID) == "oa05-text" {
						calls.Add(1)
					}
				})
			}
			require.EqualValues(t, 3, calls.Load(), "accepted text generations must settle even when the configured overflow policy is lossy")
			require.EqualValues(t, 1, pool.Stats().WaitingTasks, "an overflow task must not also be queued")
			require.EqualValues(t, 0, pool.Stats().DroppedQueueFull)
			require.EqualValues(t, 3, pool.Stats().SyncFallbackTasks)
		})
	}
}
