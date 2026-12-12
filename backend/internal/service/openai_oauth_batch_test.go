package service

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/pkg/openai"
	"github.com/stretchr/testify/require"
)

type openAIBatchOAuthClientStub struct{}

func (openAIBatchOAuthClientStub) ExchangeCode(context.Context, string, string, string, string, string) (*openai.TokenResponse, error) {
	return &openai.TokenResponse{
		AccessToken:  "access-token-fixture",
		RefreshToken: "refresh-token-fixture",
		IDToken:      "",
		ExpiresIn:    3600,
	}, nil
}
func (openAIBatchOAuthClientStub) RefreshToken(context.Context, string, string) (*openai.TokenResponse, error) {
	return nil, nil
}
func (openAIBatchOAuthClientStub) RefreshTokenWithClientID(context.Context, string, string, string) (*openai.TokenResponse, error) {
	return nil, nil
}

func TestParseOpenAIBatchCredentials(t *testing.T) {
	entries, err := ParseOpenAIBatchCredentials("  first@example.com----p@ss-word----JBSWY3DPEHPK3PXP  \r\n\r\nsecond@example.com----second-pass----JBSWY3DPEHPK3PXP")
	require.NoError(t, err)
	require.Len(t, entries, 2)
	require.Equal(t, 1, entries[0].Line)
	require.Equal(t, "first@example.com", entries[0].Email)
	require.Equal(t, "p@ss-word", entries[0].Password)
	require.Equal(t, 3, entries[1].Line)
}

func TestParseOpenAIBatchCredentialsRejectsMalformedLineWithoutEchoingSecret(t *testing.T) {
	const secret = "secret-that-must-not-be-echoed"
	_, err := ParseOpenAIBatchCredentials("invalid-line-" + secret)
	require.Error(t, err)
	require.NotContains(t, err.Error(), secret)
}

func TestParseOpenAIBatchCredentialsRejectsExtraDelimiter(t *testing.T) {
	_, err := ParseOpenAIBatchCredentials("user@example.com----pass----with-delimiter----JBSWY3DPEHPK3PXP")
	require.Error(t, err)
	require.Contains(t, err.Error(), "exactly three fields")
}

func TestSafeOAuthJSONFilename(t *testing.T) {
	require.Equal(t, "user_example.com.json", safeOAuthJSONFilename(`../user\\example.com`))
}

type openAIBatchProxyRepoStub struct {
	ProxyRepository
	getByID func(context.Context, int64) (*Proxy, error)
}

func (s *openAIBatchProxyRepoStub) GetByID(ctx context.Context, id int64) (*Proxy, error) {
	return s.getByID(ctx, id)
}

func TestBatchOAuthProxyURLUsesAccountName(t *testing.T) {
	proxyID := int64(7)
	repo := &openAIBatchProxyRepoStub{getByID: func(_ context.Context, id int64) (*Proxy, error) {
		require.Equal(t, proxyID, id)
		return &Proxy{
			ID: proxyID, Protocol: "http", Host: "proxy.example.test", Port: 8080,
			Username: "proxy-user", Password: "stored-password", PasswordFromAccountName: true,
		}, nil
	}}
	svc := NewOpenAIOAuthService(repo, openAIBatchOAuthClientStub{})
	defer svc.Stop()

	proxyURL, err := svc.batchOAuthProxyURL(context.Background(), &proxyID, "account-name@example.test")
	require.NoError(t, err)
	parsed, err := url.Parse(proxyURL)
	require.NoError(t, err)
	password, ok := parsed.User.Password()
	require.True(t, ok)
	require.Equal(t, "account-name@example.test", password)
	require.NotEqual(t, "stored-password", password)
}

func TestGenerateBatchOAuthJSONBuildsImportCompatiblePayloadWithoutLoginSecrets(t *testing.T) {
	t.Setenv("OPENAI_OAUTH_HTTP_PROXY", "")
	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("HTTP_PROXY", "")
	svc := NewOpenAIOAuthService(nil, openAIBatchOAuthClientStub{})
	defer svc.Stop()
	svc.httpLogin = func(_ context.Context, authURL, email, password, totpSecret, _ string) (string, string, error) {
		require.Equal(t, "fixture@example.com", email)
		require.Equal(t, "temporary-password", password)
		require.Equal(t, "JBSWY3DPEHPK3PXP", totpSecret)
		parsed, err := url.Parse(authURL)
		require.NoError(t, err)
		return "authorization-code", parsed.Query().Get("state"), nil
	}
	svc.batchExchange = func(ctx context.Context, sessionID, code, state, _ string) (*OpenAITokenInfo, error) {
		return svc.ExchangeCode(ctx, &OpenAIExchangeCodeInput{SessionID: sessionID, Code: code, State: state})
	}

	result, err := svc.GenerateBatchOAuthJSON(context.Background(), "fixture@example.com----temporary-password----JBSWY3DPEHPK3PXP", nil)
	require.NoError(t, err)
	require.Equal(t, 1, result.Total)
	require.Equal(t, 1, result.Succeeded)
	require.Zero(t, result.Failed)
	require.Len(t, result.Successes, 1)

	payload := result.Successes[0].Data
	require.Equal(t, "sub2api-data", payload.Type)
	require.Equal(t, 1, payload.Version)
	require.NotNil(t, payload.Proxies)
	require.Len(t, payload.Accounts, 1)
	account := payload.Accounts[0]
	require.Equal(t, "fixture@example.com", account.Name)
	require.Equal(t, PlatformOpenAI, account.Platform)
	require.Equal(t, AccountTypeOAuth, account.Type)
	require.Equal(t, 1, account.Concurrency)
	require.Equal(t, 50, account.Priority)
	require.Equal(t, float64(1), account.RateMultiplier)
	require.Equal(t, "access-token-fixture", account.Credentials["access_token"])
	require.Equal(t, "refresh-token-fixture", account.Credentials["refresh_token"])
	require.Equal(t, openai.ClientID, account.Credentials["client_id"])
	require.Equal(t, "fixture@example.com", account.Credentials["email"])

	encoded, err := json.Marshal(result)
	require.NoError(t, err)
	text := string(encoded)
	require.False(t, strings.Contains(text, "temporary-password"))
	require.False(t, strings.Contains(text, "JBSWY3DPEHPK3PXP"))
}
