//go:build integration

package repository

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
	coderws "github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

const (
	oa09WSBudget     = 650 * time.Millisecond
	oa09WSFirstFrame = `{"type":"response.create","model":"gpt-5.4","input":"same traffic","max_output_tokens":16}`
)

func oa09Wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
		return true
	case <-ctx.Done():
		return false
	}
}

// Claim discovery is isolated here: fixed ownership exercises the real resolver,
// OpenAI handler, selector and per-attempt policy.
func newOA09WSGateway(t *testing.T, upstream, mode string, budget time.Duration) (*oaReceiptHTTPFixture, string, <-chan struct{}, int64) {
	t.Helper()
	var backupID int64
	f := newOAReceiptHTTPFixture(t, config.OpenAISettlementEnabled, oaResponsesPath, false, integrationRedis, func(f *oaReceiptHTTPFixture) {
		configureOATestWebSocket(f.cfg)
		if mode == service.OpenAIWSIngressModeHTTPBridge {
			f.httpTransport = NewHTTPUpstream(f.cfg)
		}
		f.cfg.Gateway.OpenAIWS.RetryTotalBudgetMS = 2500
		f.cfg.Gateway.Scheduling.CompositeAccountRetryBudget = budget
		f.cfg.Gateway.MaxAccountSwitches = 2
		f.compositeResolver = service.NewCompositeRouteResolver(nil)
		f.compositeResolver.SetModelOwnershipResolver(func(_ context.Context, _ int64, _ string) (service.CompositeModelOwnership, error) {
			return service.CompositeModelOwnership{CandidatePlatforms: []string{service.PlatformOpenAI, service.PlatformGrok}}, nil
		})
		client := testEntClient(t)
		require.NoError(t, client.Group.UpdateOneID(f.group.ID).SetPlatform(service.PlatformComposite).Exec(t.Context()))
		f.account.Credentials["base_url"] = upstream + "/main"
		f.account.Credentials["model_mapping"] = map[string]any{oaGenericModel: oaGenericModel}
		f.account.Extra["openai_apikey_responses_websockets_v2_enabled"] = true
		f.account.Extra["openai_apikey_responses_websockets_v2_mode"] = mode
		require.NoError(t, client.Account.UpdateOneID(f.account.ID).SetPriority(1).SetCredentials(f.account.Credentials).SetExtra(f.account.Extra).Exec(t.Context()))
		backupCred := map[string]any{"api_key": "fixture-backup-key", "base_url": upstream + "/backup", "model_mapping": map[string]any{oaGenericModel: oaGenericModel}}
		backup := mustCreateAccount(t, client, &service.Account{Name: "oa09-backup-" + uuid.NewString(), Platform: service.PlatformOpenAI, Type: service.AccountTypeAPIKey, Concurrency: 1, Priority: 2, Credentials: backupCred, Extra: f.account.Extra})
		mustBindAccountToGroup(t, client, backup.ID, f.group.ID, 2)
		backupID = backup.ID
	})
	done := make(chan struct{}, 4)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { done <- struct{}{} }()
		f.router.ServeHTTP(w, r)
	}))
	t.Cleanup(gateway.Close)
	return f, "ws" + strings.TrimPrefix(gateway.URL, "http") + oaResponsesPath, done, backupID
}

func oa09OpenWS(t *testing.T, ctx context.Context, url string, f *oaReceiptHTTPFixture) *coderws.Conn {
	t.Helper()
	conn, _, err := coderws.Dial(ctx, url, &coderws.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + f.key.Key}}})
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.CloseNow() })
	return conn
}

func oa09AwaitWSRelease(t *testing.T, ctx context.Context, done <-chan struct{}, f *oaReceiptHTTPFixture, backup int64) {
	t.Helper()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("WebSocket handler did not return")
	}
	cache := NewConcurrencyCache(integrationRedis, 1, 60)
	users, err := cache.GetUserConcurrency(ctx, f.user.ID)
	require.NoError(t, err)
	require.Zero(t, users)
	for _, id := range []int64{f.account.ID, backup} {
		inUse, err := cache.GetAccountConcurrency(ctx, id)
		require.NoError(t, err)
		require.Zero(t, inUse)
	}
	zkey, _ := billingInflightKeys(f.user.ID)
	held, err := integrationRedis.ZCard(ctx, zkey).Result()
	require.NoError(t, err)
	require.Zero(t, held)
}

func oa09Response(id string) string {
	return fmt.Sprintf(`{"type":"response.completed","response":{"id":%q,"object":"response","model":"gpt-5.4","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":11,"output_tokens":4}}}`, id)
}

func oa09LogPairs(t *testing.T, label string, duration [2][]time.Duration) {
	t.Helper()
	for i, values := range duration {
		sorted := slices.Clone(values)
		slices.Sort(sorted)
		median := (sorted[(len(sorted)-1)/2] + sorted[len(sorted)/2]) / 2
		t.Logf("%s budget_enabled=%t n=%d p50=%s range=[%s,%s] samples=%v", label, i == 1, len(values), median, sorted[0], sorted[len(sorted)-1], values)
	}
}

func TestOpenAIWSCompositeRetryWindowSameTrafficAB(t *testing.T) {
	for _, fault := range []bool{false, true} {
		t.Run(map[bool]string{false: "healthy", true: "delayed_429_and_slow_backup"}[fault], func(t *testing.T) {
			var durations [2][]time.Duration
			for i := 0; i < 6; i++ {
				// Interleave opposite order for each matched pair.
				for _, variant := range []int{i % 2, (i + 1) % 2} {
					t.Run(fmt.Sprintf("pair%d_budget%d", i+1, variant), func(t *testing.T) {
						ctx, cancel := context.WithTimeout(t.Context(), 9*time.Second)
						defer cancel()
						var main, backup, generation atomic.Int32
						var recovery atomic.Bool
						backupAt, backupCanceled := make(chan time.Time, 1), make(chan time.Time, 1)
						id := "resp_oa09_" + uuid.NewString()
						upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
							if strings.HasPrefix(r.URL.Path, "/main/") {
								main.Add(1)
								if fault && !recovery.Load() {
									if oa09Wait(r.Context(), 220*time.Millisecond) {
										w.Header().Set("Content-Type", "application/json")
										w.WriteHeader(http.StatusTooManyRequests)
										_, _ = io.WriteString(w, `{"error":{"type":"rate_limit_error","message":"fixture limit"}}`)
									}
									return
								}
							} else if strings.HasPrefix(r.URL.Path, "/backup/") {
								backup.Add(1)
								if !recovery.Load() {
									backupAt <- time.Now()
									if !oa09Wait(r.Context(), 600*time.Millisecond) {
										backupCanceled <- time.Now()
										return
									}
								}
							} else {
								http.Error(w, "unexpected fixture path", http.StatusBadRequest)
								return
							}
							conn, err := coderws.Accept(w, r, nil)
							if err != nil {
								return
							}
							defer conn.CloseNow()
							for {
								_, _, err = conn.Read(ctx)
								if err != nil {
									return
								}
								seq := generation.Add(1)
								if !fault && !oa09Wait(ctx, 700*time.Millisecond) {
									return
								}
								if conn.Write(ctx, coderws.MessageText, []byte(oa09Response(fmt.Sprintf("%s_%d", id, seq)))) != nil {
									return
								}
							}
						}))
						t.Cleanup(upstream.Close)
						f, url, done, backupID := newOA09WSGateway(t, upstream.URL, service.OpenAIWSIngressModeCtxPool, time.Duration(variant)*oa09WSBudget)
						conn := oa09OpenWS(t, ctx, url, f)
						before := time.Now()
						require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
						_, data, err := conn.Read(ctx)
						duration := time.Since(before)
						durations[variant] = append(durations[variant], duration)
						require.EqualValues(t, 1, main.Load())
						if fault && variant == 1 {
							require.Equal(t, coderws.StatusTryAgainLater, coderws.CloseStatus(err), "%v %s", err, data)
							require.Zero(t, generation.Load())
							select {
							case stopped := <-backupCanceled:
								require.Less(t, stopped.Sub(<-backupAt), 600*time.Millisecond, "the backup dial must inherit only the time remaining")
							case <-ctx.Done():
								t.Fatal("backup HTTP handshake did not observe deadline cancellation")
							}
						} else {
							require.NoError(t, err)
							require.Equal(t, id+"_1", gjson.GetBytes(data, "response.id").String(), string(data))
							require.EqualValues(t, 1, generation.Load())
							require.NoError(t, conn.Close(coderws.StatusNormalClosure, ""))
						}
						if !fault {
							require.Zero(t, backup.Load())
						} else {
							require.EqualValues(t, 1, backup.Load())
						}
						oa09AwaitWSRelease(t, ctx, done, f, backupID)
						f.assertLedger(t, int(generation.Load()), true)
						if fault && variant == 1 && i == 0 {
							recovery.Store(true)
							// Force recovery through the backup whose preparation timed out.
							cache := NewConcurrencyCache(integrationRedis, 1, 60)
							const hold = "oa09-force-backup"
							ok, err := cache.AcquireAccountSlot(ctx, f.account.ID, 1, hold)
							require.NoError(t, err)
							require.True(t, ok)
							defer cache.ReleaseAccountSlot(t.Context(), f.account.ID, hold)
							second := oa09OpenWS(t, ctx, url, f)
							require.NoError(t, second.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
							_, data, err = second.Read(ctx)
							require.NoError(t, err)
							require.Equal(t, "response.completed", gjson.GetBytes(data, "type").String())
							require.NoError(t, second.Close(coderws.StatusNormalClosure, ""))
							require.EqualValues(t, 2, backup.Load(), "a locally exhausted backup must remain selectable")
							require.NoError(t, cache.ReleaseAccountSlot(ctx, f.account.ID, hold))
							oa09AwaitWSRelease(t, ctx, done, f, backupID)
							f.assertLedger(t, int(generation.Load()), true)
						}
					})
					if t.Failed() {
						return
					}
				}
			}
			oa09LogPairs(t, "OA09 WS write-to-terminal-or-close", durations)
		})
	}
}

func TestOpenAICompositeHTTPWaitBudgetSameTrafficAB(t *testing.T) {
	var durations [2][]time.Duration
	for i := 0; i < 6; i++ {
		for _, variant := range []int{i % 2, (i + 1) % 2} {
			t.Run(fmt.Sprintf("pair%d_budget%d", i+1, variant), func(t *testing.T) {
				ctx, cancel := context.WithTimeout(t.Context(), 7*time.Second)
				defer cancel()
				var generated atomic.Int32
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path != "/native/v1/chat/completions" {
						http.Error(w, "unexpected bridge", 400)
						return
					}
					seq := generated.Add(1)
					w.Header().Set("Content-Type", "application/json")
					fmt.Fprintf(w, `{"id":%q,"model":"gpt-5.4","choices":[{"index":0,"message":{"role":"assistant","content":"one"},"finish_reason":"stop"},{"index":1,"message":{"role":"assistant","content":"two"},"finish_reason":"stop"}],"usage":{"prompt_tokens":11,"completion_tokens":9}}`, fmt.Sprintf("chatcmpl_oa09_%d", seq))
				}))
				t.Cleanup(upstream.Close)
				f, account := newOAGenericChatFixture(t, upstream.URL, oaGenericChatOptions{retryBudget: time.Duration(variant) * 220 * time.Millisecond})
				cache := NewConcurrencyCache(integrationRedis, 1, 60)
				const occupied = "oa09-fixture-occupation"
				acquired, err := cache.AcquireAccountSlot(ctx, account.ID, 1, occupied)
				require.NoError(t, err)
				require.True(t, acquired)
				release := make(chan error, 1)
				go func() {
					if !oa09Wait(ctx, 470*time.Millisecond) {
						release <- ctx.Err()
						return
					}
					release <- cache.ReleaseAccountSlot(ctx, account.ID, occupied)
				}()
				result := httptest.NewRecorder()
				before := time.Now()
				f.request(ctx, oaChatPath, oaGenericBody+"}", "oa09-first-"+uuid.NewString(), result)
				durations[variant] = append(durations[variant], time.Since(before))
				if variant == 1 {
					require.Equal(t, http.StatusServiceUnavailable, result.Code, result.Body.String())
					require.Equal(t, "account_retry_budget_exhausted", gjson.Get(result.Body.String(), "error.code").String(), result.Body.String())
					require.Zero(t, generated.Load())
				} else {
					require.Equal(t, http.StatusOK, result.Code, result.Body.String())
					require.EqualValues(t, 1, generated.Load())
				}
				f.assertLedger(t, int(generated.Load()), true)
				waiting, err := cache.GetAccountWaitingCount(ctx, account.ID)
				require.NoError(t, err)
				require.Zero(t, waiting, "account waiting counter must be returned")
				users, err := cache.GetUserConcurrency(ctx, f.user.ID)
				require.NoError(t, err)
				require.Zero(t, users)
				zkey, _ := billingInflightKeys(f.user.ID)
				held, err := integrationRedis.ZCard(ctx, zkey).Result()
				require.NoError(t, err)
				require.Zero(t, held)
				require.NoError(t, <-release)
				recovered := httptest.NewRecorder()
				f.request(ctx, oaChatPath, oaGenericBody+"}", "oa09-next-"+uuid.NewString(), recovered)
				require.Equal(t, http.StatusOK, recovered.Code, recovered.Body.String())
				require.EqualValues(t, 2-variant, generated.Load())
				f.assertLedger(t, 2-variant, true)
			})
			if t.Failed() {
				return
			}
		}
	}
	oa09LogPairs(t, "OA09 HTTP queued handler return", durations)
}

func TestOpenAIWSCompositeMainHandshakeConsumesBudgetWithoutDialingBackup(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	var primary, backup atomic.Int32
	primaryCanceled := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/main/") {
			primary.Add(1)
			<-r.Context().Done()
			primaryCanceled <- struct{}{}
			return
		}
		backup.Add(1)
		http.Error(w, "backup must not be attempted", http.StatusBadGateway)
	}))
	t.Cleanup(upstream.Close)
	f, url, done, backupID := newOA09WSGateway(t, upstream.URL, service.OpenAIWSIngressModeCtxPool, 400*time.Millisecond)
	conn := oa09OpenWS(t, ctx, url, f)
	require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
	_, _, err := conn.Read(ctx)
	require.Equal(t, coderws.StatusTryAgainLater, coderws.CloseStatus(err), "%v", err)
	select {
	case <-primaryCanceled:
	case <-ctx.Done():
		t.Fatal("primary did not observe the preparation deadline")
	}
	oa09AwaitWSRelease(t, ctx, done, f, backupID)
	require.EqualValues(t, 1, primary.Load())
	require.Zero(t, backup.Load())
	f.assertLedger(t, 0, true)
}

func TestOpenAIWSCompositeDoesNotRetryAfterDownstreamOutput(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	var primary, backup, generated atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/main/") {
			backup.Add(1)
			http.Error(w, "backup must not be attempted", http.StatusBadGateway)
			return
		}
		primary.Add(1)
		conn, err := coderws.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		if _, _, err := conn.Read(ctx); err != nil {
			return
		}
		generated.Add(1)
		delta := `{"type":"response.output_text.delta","response_id":"resp_oa09_partial","item_id":"msg_1","delta":"partial","output_index":0,"content_index":0}`
		if conn.Write(ctx, coderws.MessageText, []byte(delta)) == nil {
			_ = conn.Close(coderws.StatusInternalError, "fixture fault after output")
		}
	}))
	t.Cleanup(upstream.Close)
	f, url, done, backupID := newOA09WSGateway(t, upstream.URL, service.OpenAIWSIngressModeCtxPool, 2*time.Second)
	conn := oa09OpenWS(t, ctx, url, f)
	require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
	_, payload, err := conn.Read(ctx)
	require.NoError(t, err)
	require.Equal(t, "partial", gjson.GetBytes(payload, "delta").String(), string(payload))
	_, _, err = conn.Read(ctx)
	require.NotEqual(t, coderws.StatusCode(-1), coderws.CloseStatus(err), "%v", err)
	oa09AwaitWSRelease(t, ctx, done, f, backupID)
	require.EqualValues(t, 1, primary.Load())
	require.Zero(t, backup.Load())
	require.EqualValues(t, 1, generated.Load())
}

func TestOpenAIWSCompositeFollowUpAdmissionHasFreshDeadline(t *testing.T) {
	for _, mode := range []string{service.OpenAIWSIngressModeCtxPool, service.OpenAIWSIngressModePassthrough, service.OpenAIWSIngressModeHTTPBridge} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
			defer cancel()
			const budget = 450 * time.Millisecond
			var generated, backup atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !strings.HasPrefix(r.URL.Path, "/main/") {
					backup.Add(1)
					http.Error(w, "unexpected backup", http.StatusBadGateway)
					return
				}
				prepareResult := func() (string, bool) {
					seq := generated.Add(1)
					return oa09Response(fmt.Sprintf("resp_oa09_followup_%d", seq)), seq != 2 || oa09Wait(ctx, budget+80*time.Millisecond)
				}
				if mode == service.OpenAIWSIngressModeHTTPBridge {
					if r.Method != http.MethodPost || r.URL.Path != "/main/v1/responses" {
						http.Error(w, "unexpected bridge request", http.StatusBadRequest)
						return
					}
					_, _ = io.Copy(io.Discard, r.Body)
					if result, ok := prepareResult(); ok {
						w.Header().Set("Content-Type", "text/event-stream")
						_, _ = fmt.Fprintf(w, "data: %s\n\n", result)
					}
					return
				}
				conn, err := coderws.Accept(w, r, nil)
				if err != nil {
					return
				}
				defer conn.CloseNow()
				for {
					if _, _, err := conn.Read(ctx); err != nil {
						return
					}
					if result, ok := prepareResult(); !ok || conn.Write(ctx, coderws.MessageText, []byte(result)) != nil {
						return
					}
				}
			}))
			t.Cleanup(upstream.Close)
			f, url, done, backupID := newOA09WSGateway(t, upstream.URL, mode, budget)
			conn := oa09OpenWS(t, ctx, url, f)
			cache := NewConcurrencyCache(integrationRedis, 1, 60)
			for turn := 1; turn <= 2; turn++ {
				require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
				_, payload, err := conn.Read(ctx)
				require.NoError(t, err)
				require.Equal(t, fmt.Sprintf("resp_oa09_followup_%d", turn), gjson.GetBytes(payload, "response.id").String(), string(payload))
				if turn == 1 {
					require.True(t, oa09Wait(ctx, budget+80*time.Millisecond), "second turn arrives after the old deadline")
				}
			}
			const hold = "oa09-followup-user-busy"
			require.Eventually(t, func() bool {
				acquired, err := cache.AcquireUserSlot(ctx, f.user.ID, 1, hold)
				return err == nil && acquired
			}, time.Second, 10*time.Millisecond)
			defer cache.ReleaseUserSlot(t.Context(), f.user.ID, hold)
			require.NoError(t, conn.Write(ctx, coderws.MessageText, []byte(oa09WSFirstFrame)))
			waitKey := fmt.Sprintf("%s%d", waitQueueKeyPrefix, f.user.ID)
			require.Eventually(t, func() bool { return integrationRedis.Get(ctx, waitKey).Val() == "1" }, 300*time.Millisecond, 5*time.Millisecond, "the follow-up must actually wait for a user slot")
			readCtx, cancelRead := context.WithTimeout(ctx, 1500*time.Millisecond)
			defer cancelRead()
			_, _, err := conn.Read(readCtx)
			require.Equal(t, coderws.StatusTryAgainLater, coderws.CloseStatus(err), "%v", err)
			require.NoError(t, cache.ReleaseUserSlot(ctx, f.user.ID, hold))
			oa09AwaitWSRelease(t, ctx, done, f, backupID)
			waiting, err := integrationRedis.Get(ctx, waitKey).Int()
			require.NoError(t, err)
			require.Zero(t, waiting, "the timed-out waiter must be decremented; Redis retains the zero counter until TTL")
			require.EqualValues(t, 2, generated.Load())
			require.Zero(t, backup.Load())
			f.assertLedger(t, 2, true)
		})
	}
}
