//go:build unit

package service

import (
	"bytes"
	"context"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/pkg/tlsfingerprint"
	"github.com/gin-gonic/gin"
	"github.com/klauspost/compress/zstd"
	"github.com/stretchr/testify/require"
)

func newCodexCompressionAccount(accountType string, extra map[string]any) *Account {
	return &Account{ID: 41, Platform: PlatformOpenAI, Type: accountType, Extra: extra}
}

func codexCompressionEnabledAccount() *Account {
	return newCodexCompressionAccount(AccountTypeOAuth, map[string]any{"codex_request_compression": true})
}

func newCodexUpstreamTestRequest(t *testing.T, target string, body []byte) *http.Request {
	t.Helper()
	req, err := http.NewRequestWithContext(context.Background(), http.MethodPost, target, bytes.NewReader(body))
	require.NoError(t, err)
	req.Header.Set("content-type", "application/json")
	return req
}

func decodeZstd(t *testing.T, compressed []byte) []byte {
	t.Helper()
	decoder, err := zstd.NewReader(nil)
	require.NoError(t, err)
	defer decoder.Close()
	decoded, err := decoder.DecodeAll(compressed, nil)
	require.NoError(t, err)
	return decoded
}

func readRequestBody(t *testing.T, body io.Reader) []byte {
	t.Helper()
	data, err := io.ReadAll(body)
	require.NoError(t, err)
	return data
}

func codexCompressionTestBody() []byte {
	return []byte(`{"model":"gpt-5.4","input":[` +
		strings.Repeat(`{"type":"message","role":"user","content":[{"type":"input_text","text":"hello world"}]},`, 500) +
		`{"type":"message","role":"user","content":[{"type":"input_text","text":"done"}]}],"stream":true}`)
}

func TestApplyCodexRequestCompressionCompressesCodexResponses(t *testing.T) {
	body := codexCompressionTestBody()
	req := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)

	require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))

	require.Equal(t, "zstd", req.Header.Get("Content-Encoding"))
	require.Equal(t, "application/json", req.Header.Get("content-type"))
	wire := readRequestBody(t, req.Body)
	require.Less(t, len(wire), len(body)/4)
	require.Equal(t, int64(len(wire)), req.ContentLength)
	require.Equal(t, body, decodeZstd(t, wire))

	// Retries replay the compressed body, consistent with the header.
	replay, err := req.GetBody()
	require.NoError(t, err)
	require.Equal(t, wire, readRequestBody(t, replay))
}

func TestApplyCodexRequestCompressionSkipsWhenNotApplicable(t *testing.T) {
	body := codexCompressionTestBody()
	tests := []struct {
		name    string
		account *Account
		target  string
		prepare func(req *http.Request)
	}{
		{name: "nil account", account: nil, target: chatgptCodexURL},
		{name: "switch missing", account: newCodexCompressionAccount(AccountTypeOAuth, nil), target: chatgptCodexURL},
		{
			name:    "switch off",
			account: newCodexCompressionAccount(AccountTypeOAuth, map[string]any{"codex_request_compression": false}),
			target:  chatgptCodexURL,
		},
		{
			name:    "non-boolean switch",
			account: newCodexCompressionAccount(AccountTypeOAuth, map[string]any{"codex_request_compression": "true"}),
			target:  chatgptCodexURL,
		},
		{
			name:    "API key account",
			account: newCodexCompressionAccount(AccountTypeAPIKey, map[string]any{"codex_request_compression": true}),
			target:  chatgptCodexURL,
		},
		{name: "compact sub-path", account: codexCompressionEnabledAccount(), target: chatgptCodexURL + "/compact"},
		{name: "platform API", account: codexCompressionEnabledAccount(), target: openaiPlatformAPIURL},
		{name: "custom base URL", account: codexCompressionEnabledAccount(), target: "https://relay.example.com/backend-api/codex/responses"},
		{
			name:    "already encoded",
			account: codexCompressionEnabledAccount(),
			target:  chatgptCodexURL,
			prepare: func(req *http.Request) { req.Header.Set("Content-Encoding", "gzip") },
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := newCodexUpstreamTestRequest(t, tt.target, body)
			wantEncoding := ""
			if tt.prepare != nil {
				tt.prepare(req)
				wantEncoding = req.Header.Get("Content-Encoding")
			}

			require.NoError(t, applyCodexRequestCompression(req, tt.account))

			require.Equal(t, wantEncoding, req.Header.Get("Content-Encoding"))
			require.Equal(t, int64(len(body)), req.ContentLength)
			require.Equal(t, body, readRequestBody(t, req.Body))
		})
	}
}

func TestApplyCodexRequestCompressionSkipsEmptyBody(t *testing.T) {
	req := newCodexUpstreamTestRequest(t, chatgptCodexURL, nil)
	require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))
	require.Empty(t, req.Header.Get("Content-Encoding"))
}

func TestApplyCodexRequestCompressionSupportsSetupTokenAccounts(t *testing.T) {
	account := newCodexCompressionAccount(AccountTypeSetupToken, map[string]any{"codex_request_compression": true})
	require.True(t, account.IsCodexRequestCompressionEnabled())

	req := newCodexUpstreamTestRequest(t, chatgptCodexURL, codexCompressionTestBody())
	require.NoError(t, applyCodexRequestCompression(req, account))
	require.Equal(t, "zstd", req.Header.Get("Content-Encoding"))
}

// codexCompressionCaptureUpstream records the last request it receives.
type codexCompressionCaptureUpstream struct {
	header http.Header
	body   []byte
	length int64
}

func (u *codexCompressionCaptureUpstream) Do(req *http.Request, _ string, _ int64, _ int) (*http.Response, error) {
	u.header = req.Header.Clone()
	u.length = req.ContentLength
	body, err := io.ReadAll(req.Body)
	if err != nil {
		return nil, err
	}
	u.body = body
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(""))}, nil
}

func (u *codexCompressionCaptureUpstream) DoWithTLS(req *http.Request, proxyURL string, accountID int64, accountConcurrency int, _ *tlsfingerprint.Profile) (*http.Response, error) {
	return u.Do(req, proxyURL, accountID, accountConcurrency)
}

func TestDoOpenAIUpstreamSendsCompressedCodexPassthroughBody(t *testing.T) {
	gin.SetMode(gin.TestMode)
	account := codexCompressionEnabledAccount()
	account.Credentials = map[string]any{"chatgpt_account_id": "account-compression"}
	body := codexCompressionTestBody()
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", bytes.NewReader(body))

	upstream := &codexCompressionCaptureUpstream{}
	svc := &OpenAIGatewayService{httpUpstream: upstream}

	req, err := svc.buildUpstreamRequestOpenAIPassthrough(context.Background(), c, account, body, "oauth-token")
	require.NoError(t, err)
	// The builder leaves the body untouched; compression happens on send.
	require.Empty(t, req.Header.Get("Content-Encoding"))

	resp, err := svc.doOpenAIUpstream(req, "", account)
	require.NoError(t, err)
	_ = resp.Body.Close()

	require.Equal(t, "zstd", upstream.header.Get("Content-Encoding"))
	require.Equal(t, int64(len(upstream.body)), upstream.length)
	require.Equal(t, body, decodeZstd(t, upstream.body))
}

func TestDoOpenAIUpstreamKeepsCodexBodyWhenAccountSwitchOff(t *testing.T) {
	account := newCodexCompressionAccount(AccountTypeOAuth, nil)
	body := codexCompressionTestBody()
	upstream := &codexCompressionCaptureUpstream{}
	svc := &OpenAIGatewayService{httpUpstream: upstream}

	resp, err := svc.doOpenAIUpstream(newCodexUpstreamTestRequest(t, chatgptCodexURL, body), "", account)
	require.NoError(t, err)
	_ = resp.Body.Close()

	require.Empty(t, upstream.header.Get("Content-Encoding"))
	require.Equal(t, body, upstream.body)
}

func TestDoOpenAIUpstreamCodexCompressionRespectsPluginBinding(t *testing.T) {
	for _, tc := range []struct {
		name        string
		accountType string
		rollout     int
		owned       bool
	}{
		{name: "oauth_plugin_owned", accountType: AccountTypeOAuth, rollout: 100, owned: true},
		{name: "oauth_core_transport", accountType: AccountTypeOAuth},
		{name: "setup_token_core_transport", accountType: AccountTypeSetupToken, rollout: 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := codexCompressionTestBody()
			account := newCodexCompressionAccount(tc.accountType, map[string]any{codexRequestCompressionExtraKey: true})
			request := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)
			defer request.Body.Close()
			manager := &PluginManager{}
			manager.route.Store(&pluginRoute{pluginID: 1, rolloutPercent: tc.rollout, unavailable: "compression test plugin unavailable"})
			upstream := &codexCompressionCaptureUpstream{}
			svc := &OpenAIGatewayService{pluginManager: manager, httpUpstream: upstream}

			resp, err := svc.doOpenAIUpstream(request, "", account)
			if tc.owned {
				require.ErrorContains(t, err, "compression test plugin unavailable")
				require.Nil(t, resp)
				require.Empty(t, upstream.body, "failed plugin request must not fall back to the core transport")
				require.Empty(t, request.Header.Get("Content-Encoding"), "the core encoder must not run before plugin routing")
				require.EqualValues(t, len(body), request.ContentLength)
				unmodified, err := io.ReadAll(request.Body)
				require.NoError(t, err)
				require.Equal(t, body, unmodified)
				return
			}

			require.NoError(t, err)
			require.NotNil(t, resp)
			require.NoError(t, resp.Body.Close())
			require.Equal(t, "zstd", upstream.header.Get("Content-Encoding"))
			require.EqualValues(t, len(upstream.body), upstream.length)
			require.Equal(t, body, decodeZstd(t, upstream.body))
		})
	}
}

func TestApplyCodexRequestCompressionBounds(t *testing.T) {
	body := codexCompressionTestBody()
	for _, tc := range []struct {
		name   string
		length int64
	}{
		{name: "unknown", length: -1},
		{name: "small", length: codexRequestCompressionMinBody - 1},
		{name: "large", length: codexRequestCompressionMaxBody + 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)
			req.ContentLength = tc.length
			req.GetBody = func() (io.ReadCloser, error) { t.Fatal("body must not be inspected"); return nil, nil }
			require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))
			require.Empty(t, req.Header.Get("Content-Encoding"))
			require.Equal(t, body, readRequestBody(t, req.Body))
		})
	}
	for _, delta := range []int64{-1, 1} {
		req := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)
		req.ContentLength += delta
		require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))
		require.Empty(t, req.Header.Get("Content-Encoding"))
		require.Equal(t, body, readRequestBody(t, req.Body))
	}
}

func TestApplyCodexRequestCompressionBusyAndCanceledDoNotCopy(t *testing.T) {
	body := codexCompressionTestBody()
	for _, name := range []string{"busy", "canceled"} {
		t.Run(name, func(t *testing.T) {
			req := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)
			if name == "busy" {
				for range codexRequestCompressionWorkers {
					codexRequestCompressionSlots <- struct{}{}
				}
				defer func() {
					for range codexRequestCompressionWorkers {
						<-codexRequestCompressionSlots
					}
				}()
			} else {
				ctx, cancel := context.WithCancel(req.Context())
				cancel()
				req = req.WithContext(ctx)
			}
			req.GetBody = func() (io.ReadCloser, error) { t.Fatal("body must not be inspected"); return nil, nil }
			require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))
			require.Empty(t, req.Header.Get("Content-Encoding"))
			require.Equal(t, body, readRequestBody(t, req.Body))
		})
	}
}

func TestApplyCodexRequestCompressionInsufficientSavingsKeepsOriginal(t *testing.T) {
	body := make([]byte, 128<<10)
	_, err := rand.New(rand.NewSource(42)).Read(body)
	require.NoError(t, err)
	req := newCodexUpstreamTestRequest(t, chatgptCodexURL, body)
	require.NoError(t, applyCodexRequestCompression(req, codexCompressionEnabledAccount()))
	require.Empty(t, req.Header.Get("Content-Encoding"))
	require.Equal(t, int64(len(body)), req.ContentLength)
	require.Equal(t, body, readRequestBody(t, req.Body))
	replay, err := req.GetBody()
	require.NoError(t, err)
	defer replay.Close()
	require.Equal(t, body, readRequestBody(t, replay))
}

func TestAdminAccountCodexCompressionRejectsNonBooleanBeforeWrite(t *testing.T) {
	svc := &adminServiceImpl{} // No repository; invalid writes must not reach it.
	ctx := context.Background()
	for _, bad := range []any{"true", float64(1), nil} {
		extra := map[string]any{codexRequestCompressionExtraKey: bad}
		_, err := svc.CreateAccount(ctx, &CreateAccountInput{Extra: extra})
		require.ErrorContains(t, err, "must be a boolean")
		_, err = svc.UpdateAccount(ctx, 1, &UpdateAccountInput{Extra: extra})
		require.ErrorContains(t, err, "must be a boolean")
		_, err = svc.BulkUpdateAccounts(ctx, &BulkUpdateAccountsInput{AccountIDs: []int64{1}, Extra: extra})
		require.ErrorContains(t, err, "must be a boolean")
		require.ErrorContains(t, svc.UpdateAccountExtra(ctx, 1, extra), "must be a boolean")
	}
	for _, extra := range []map[string]any{nil, {codexRequestCompressionExtraKey: true}, {codexRequestCompressionExtraKey: false}} {
		require.NoError(t, validateCodexRequestCompressionExtra(extra))
	}
}
