package handler

import (
	"bytes"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

var openAIChatDigestSink string

// These are isolated handler operations, not a gateway or upstream benchmark.
// The eager controls reproduce the computations before OA-07.
func BenchmarkOpenAITextNoConsumer(b *testing.B) {
	cfg := &config.Config{}
	cfg.Billing.InflightReservation.Enabled = true
	billing := service.NewBillingCacheService(nil, nil, nil, nil, nil, nil, cfg, nil)
	b.Cleanup(billing.Stop)
	key := &service.APIKey{User: &service.User{ID: 1}, Group: &service.Group{SubscriptionType: service.SubscriptionTypeSubscription}}
	subscription := &service.UserSubscription{}
	est := &countingEstimator{priced: true}
	for _, size := range []struct {
		name  string
		bytes int
	}{{"512B", 512}, {"512KiB", 512 << 10}, {"2MiB", 2 << 20}} {
		b.Run(size.name, func(b *testing.B) {
			const prefix, suffix = `{"model":"m","messages":[{"role":"user","content":"`, `"}]}`
			body := append([]byte(prefix), bytes.Repeat([]byte{'x'}, size.bytes-len(prefix)-len(suffix))...)
			body = append(body, suffix...)
			b.Run("reservation_eager", func(b *testing.B) {
				c := newInflightTestGinContext()
				original := c.Request
				b.ReportAllocs()
				for b.Loop() {
					c.Request = original
					done, err := reserveInflightBalance(c, billing, est, key, subscription, tokenInflightEstimate("m", body))
					if err != nil {
						b.Fatal(err)
					}
					done()
				}
			})
			b.Run("reservation_guarded", func(b *testing.B) {
				c := newInflightTestGinContext()
				original := c.Request
				b.ReportAllocs()
				for b.Loop() {
					c.Request = original
					done, err := reserveTextInflightBalance(c, billing, est, key, subscription, "m", body, 0)
					if err != nil {
						b.Fatal(err)
					}
					done()
				}
			})
			b.Run("digest_eager", func(b *testing.B) {
				b.ReportAllocs()
				for b.Loop() {
					openAIChatDigestSink = service.HashUsageRequestPayload(body)
				}
			})
			b.Run("digest_guarded", func(b *testing.B) {
				c := newInflightTestGinContext()
				b.ReportAllocs()
				for b.Loop() {
					if service.GetOpsCyberPolicy(c) != nil {
						openAIChatDigestSink = service.HashUsageRequestPayload(body)
					}
				}
			})
		})
	}
}
