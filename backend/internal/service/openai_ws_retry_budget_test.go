package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestOpenAIWSRetryWindowKeepsDeadlineAcrossAccountsAndRenewsForNewTurn(t *testing.T) {
	cfg := &config.Config{}
	cfg.Gateway.OpenAIWS.RetryTotalBudgetMS = 5000
	cfg.Gateway.Scheduling.CompositeAccountRetryBudget = 2 * time.Second
	s := &OpenAIGatewayService{cfg: cfg}
	now := time.Now()
	w := s.NewOpenAIWSIngressRetryWindow(true)
	w.startTurn(now.Add(-time.Second))
	first := w.preparationDeadline()
	require.Equal(t, now.Add(time.Second), first)
	w.BeginRetry()
	w.BeginRetry() // outer failover + nested account preparation
	require.Equal(t, first, w.preparationDeadline())
	require.False(t, w.CanRetryAfter(time.Second), "backoff must fit in the remaining window")
	ctx, cancel := w.PreparationContext(t.Context())
	d, ok := ctx.Deadline()
	require.True(t, ok)
	require.Equal(t, first, d)
	cancel()
	require.NoError(t, t.Context().Err(), "a short deadline must not become the generation context")

	w.startTurn(now.Add(-3 * time.Second))
	require.True(t, w.PreparationExpired())
	w.startTurn(now)
	require.False(t, w.PreparationExpired())
	require.Equal(t, now.Add(2*time.Second), w.preparationDeadline())

	plain := s.NewOpenAIWSIngressRetryWindow(false)
	plain.startTurn(now)
	require.True(t, plain.preparationDeadline().IsZero(), "non-composite first dial keeps the regular acquisition policy")
	plain.BeginRetry()
	require.Equal(t, now.Add(5*time.Second), plain.preparationDeadline())

	cfg.Gateway.Scheduling.CompositeAccountRetryBudget = 9 * time.Second
	long := s.NewOpenAIWSIngressRetryWindow(true)
	long.startTurn(now)
	require.Equal(t, now.Add(9*time.Second), long.preparationDeadline())
	long.BeginRetry()
	require.Equal(t, now.Add(5*time.Second), long.preparationDeadline(), "existing WS retry budget still caps nested reconnects")
}

type openAIWSRetryTestDialer func(context.Context) (openAIWSClientConn, int, http.Header, error)

func (d openAIWSRetryTestDialer) Dial(ctx context.Context, _ string, _ http.Header, _ string) (openAIWSClientConn, int, http.Header, error) {
	return d(ctx)
}

func TestOpenAIWSConnPoolLateDialReturnsLeaseToPool(t *testing.T) {
	cfg := &config.Config{}
	cfg.Gateway.OpenAIWS.MaxConnsPerAccount = 1
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	pool := newOpenAIWSConnPool(cfg)
	t.Cleanup(pool.Close)
	count := 0
	pool.setClientDialerForTest(openAIWSRetryTestDialer(func(context.Context) (openAIWSClientConn, int, http.Header, error) {
		count++
		// Model a dialer that races with the deadline and returns success
		// after cancellation instead of honoring its context.
		cancel()
		return &openAIWSFakeConn{}, http.StatusSwitchingProtocols, nil, nil
	}))
	req := openAIWSAcquireRequest{Account: &Account{ID: 19287, Platform: PlatformOpenAI, Type: AccountTypeAPIKey}, WSURL: "wss://example.com/v1/responses"}
	lease, err := pool.Acquire(ctx, req)
	require.ErrorIs(t, err, context.Canceled)
	require.Nil(t, lease)
	live, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	lease, err = pool.Acquire(live, req)
	require.NoError(t, err, "the late successful dial must not strand the account's only lease")
	defer lease.Release()
	require.Equal(t, 1, count, "the unused pooled connection can serve the next caller")
}

func TestForwardOpenAIWSV2_ClientCancelDuringDialDoesNotRetryOrWriteFallback(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	response := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(response)
	c.Request = httptest.NewRequestWithContext(ctx, http.MethodPost, "/v1/responses", nil)
	cfg := &config.Config{}
	cfg.Gateway.OpenAIWS.Enabled = true
	cfg.Gateway.OpenAIWS.APIKeyEnabled = true
	cfg.Gateway.OpenAIWS.ResponsesWebsocketsV2 = true
	cfg.Gateway.OpenAIWS.ModeRouterV2Enabled = true
	cfg.Gateway.OpenAIWS.IngressModeDefault = OpenAIWSIngressModeCtxPool
	cfg.Gateway.OpenAIWS.RetryTotalBudgetMS = 5000
	pool := newOpenAIWSConnPool(cfg)
	t.Cleanup(pool.Close)
	dialCount := 0
	pool.setClientDialerForTest(openAIWSRetryTestDialer(func(dialCtx context.Context) (openAIWSClientConn, int, http.Header, error) {
		dialCount++
		cancel()
		return nil, 0, nil, dialCtx.Err()
	}))
	upstream := &httpUpstreamRecorder{}
	s := &OpenAIGatewayService{cfg: cfg, httpUpstream: upstream, cache: &stubGatewayCache{}, openaiWSResolver: NewOpenAIWSProtocolResolver(cfg), toolCorrector: NewCodexToolCorrector(), openaiWSPool: pool}
	account := &Account{ID: 19288, Platform: PlatformOpenAI, Type: AccountTypeAPIKey, Status: StatusActive, Schedulable: true, Concurrency: 1,
		Credentials: map[string]any{"api_key": "fixture-key"}, Extra: map[string]any{"openai_apikey_responses_websockets_v2_mode": OpenAIWSIngressModeCtxPool}}
	result, err := s.Forward(ctx, c, account, []byte(`{"model":"gpt-5.4","stream":true,"input":"fixture"}`))
	require.ErrorIs(t, err, context.Canceled)
	require.Nil(t, result)
	require.Equal(t, 1, dialCount)
	require.Nil(t, upstream.lastReq, "do not downgrade a canceled call to HTTP")
	require.Empty(t, response.Body.String())
	require.False(t, c.Writer.Written(), "do not fabricate a fallback error for a disconnected client")
}
