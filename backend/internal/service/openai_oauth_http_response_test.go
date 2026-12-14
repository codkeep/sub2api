package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestParseOpenAICurlHeaders(t *testing.T) {
	tests := []struct {
		name    string
		dump    string
		status  int
		want    string
		invalid bool
	}{
		{"single", "HTTP/1.1 403 Forbidden\r\nCf-Mitigated: challenge\r\n\r\n", 403, "challenge", false},
		{"connect interim redirect final", "HTTP/1.1 200 Connection established\r\n\r\nHTTP/1.1 103 Early Hints\r\nLink: </style>\r\n\r\nHTTP/1.1 302 Found\r\nCf-Mitigated: challenge\r\nLocation: /final\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n", 200, "", false},
		{"http2", "HTTP/2 429\r\ncf-mitigated: challenge\r\n\r\n", 429, "challenge", false},
		{"empty", "", 200, "", true},
		{"status mismatch", "HTTP/1.1 200 OK\r\n\r\n", 403, "", true},
		{"malformed status", "private-token-fixture\r\n\r\n", 200, "", true},
		{"malformed header", "HTTP/1.1 200 OK\r\nprivate-token-fixture\r\n\r\n", 200, "", true},
		{"oversized", strings.Repeat("x", openAIHTTPHeaderLimit+1), 200, "", true},
		{"too many blocks", strings.Repeat("HTTP/1.1 200 OK\r\n\r\n", 33), 200, "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			headers, err := parseOpenAICurlHeaders([]byte(tt.dump), tt.status)
			if tt.invalid {
				require.EqualError(t, err, "invalid_response")
				return
			}
			require.NoError(t, err)
			require.Equal(t, tt.want, headers.Get("Cf-Mitigated"))
			require.Empty(t, headers.Get("Location"))
			require.Empty(t, headers.Get("Link"))
		})
	}
}

func TestClassifyOpenAIHTTPResponse(t *testing.T) {
	tests := []struct {
		name        string
		status      int
		headers     http.Header
		body        string
		destination string
		want        string
	}{
		{"ordinary forbidden", 403, nil, `{"error":"access denied"}`, "", "http_error"},
		{"edge header is not challenge", 403, http.Header{"Server": {"cloudflare"}, "Cf-Ray": {"fixture"}}, "forbidden", "", "http_error"},
		{"ordinary html mentions provider", 403, http.Header{"Content-Type": {"text/html"}}, "<html>Cloudflare: no permission for this challenge</html>", "", "http_error"},
		{"ordinary phrase", 403, nil, "Just a moment", "", "http_error"},
		{"json mentions challenge", 403, http.Header{"Content-Type": {"application/json"}}, `{"message":"challenge-platform"}`, "", "http_error"},
		{"challenge header", 403, http.Header{"Cf-Mitigated": {"challenge"}}, "", "", "cloudflare_challenge"},
		{"challenge header case", 403, http.Header{"Cf-Mitigated": {" CHALLENGE "}}, "", "", "cloudflare_challenge"},
		{"challenge takes priority over rate limit", 429, http.Header{"Cf-Mitigated": {"challenge"}}, "", "", "cloudflare_challenge"},
		{"challenge with 200", 200, http.Header{"Cf-Mitigated": {"challenge"}}, "", "", "cloudflare_challenge"},
		{"html challenge script", 403, nil, "<!DOCTYPE html><script>window._cf_chl_opt = {}</script>", "", "cloudflare_challenge"},
		{"html challenge path", 403, http.Header{"Content-Type": {"text/html; charset=utf-8"}}, `<script src="/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1"></script>`, "", "cloudflare_challenge"},
		{"normal JS detection page", 200, http.Header{"Content-Type": {"text/html; charset=utf-8"}}, `<html><script id="bootstrap-inert-script" type="application/json">{}</script><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>`, "", ""},
		{"ordinary forbidden with JS detection", 403, http.Header{"Content-Type": {"text/html; charset=utf-8"}}, `<html><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>Access denied</html>`, "", "http_error"},
		{"rate limit", 429, nil, "", "", "rate_limited"},
		{"password rejected", 401, nil, "", openAIAuthAPIBaseURL + "/password/verify", "invalid_credentials"},
		{"totp rejected", 401, nil, "", openAIAuthAPIBaseURL + "/mfa/verify", "invalid_totp"},
		{"other unauthorized", 401, nil, "", "", "http_error"},
		{"success", 200, nil, "{}", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := classifyOpenAIHTTPResponse(&openAICurlResponse{Status: tt.status, Headers: tt.headers, Body: []byte(tt.body)}, tt.destination, "http_error")
			if tt.want == "" {
				require.NoError(t, err)
			} else {
				require.EqualError(t, err, tt.want)
			}
		})
	}
}

func TestBatchOAuthHTTPFailureCodes(t *testing.T) {
	for _, phase := range []string{"login", "exchange"} {
		for _, code := range []string{"cloudflare_challenge", "rate_limited", "invalid_credentials", "invalid_totp", "network_error", "http_error", "session_init_failed", "invalid_response", "proxy_invalid", "curl_unavailable", "unsupported_step", "private-secret-fixture"} {
			t.Run(phase+"/"+code, func(t *testing.T) {
				svc := NewOpenAIOAuthService(nil, openAIBatchOAuthClientStub{})
				defer svc.Stop()
				failure := fmt.Errorf("private-secret-fixture: %w", &openAIHTTPProtocolError{Code: code})
				svc.httpLogin = func(_ context.Context, authURL, _, _, _, _ string) (string, string, error) {
					if phase == "login" {
						return "", "", failure
					}
					return "fixture-code", "fixture-state", nil
				}
				svc.batchExchange = func(context.Context, string, string, string, string) (*OpenAITokenInfo, error) { return nil, failure }
				result, err := svc.GenerateBatchOAuthJSON(context.Background(), "fixture@example.test----private-password-fixture----JBSWY3DPEHPK3PXP", nil)
				require.NoError(t, err)
				require.Empty(t, result.Successes)
				require.Equal(t, 1, result.Failed)
				require.Len(t, result.Failures, 1)
				want := "OPENAI_BATCH_OAUTH_" + strings.ToUpper(code)
				if code == "private-secret-fixture" {
					want = "OPENAI_BATCH_OAUTH_" + strings.ToUpper(phase) + "_FAILED"
				}
				require.Equal(t, want, result.Failures[0].Code)
				require.NotContains(t, result.Failures[0].Message, "private-")
				require.NotContains(t, result.Failures[0].Message, "JBSWY3DPEHPK3PXP")
			})
		}
	}
	code, message := publicOpenAIHTTPFailure(errors.New("private-secret-fixture"), "FALLBACK", "fixed message")
	require.Equal(t, "FALLBACK", code)
	require.Equal(t, "fixed message", message)
}

func TestOpenAIHTTPGetAndPostClassificationWithCurl(t *testing.T) {
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("curl unavailable")
	}
	t.Setenv("OPENAI_OAUTH_CURL_PATH", curl)
	for _, key := range []string{"OPENAI_OAUTH_HTTP_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"} {
		t.Setenv(key, "")
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/challenge":
			w.Header().Set("Cf-Mitigated", "challenge")
			w.WriteHeader(403)
		case "/forbidden":
			w.Header().Set("Server", "cloudflare")
			w.WriteHeader(403)
		case "/rate":
			w.WriteHeader(429)
		case "/redirect":
			w.Header().Set("Cf-Mitigated", "challenge")
			http.Redirect(w, r, "/ok", http.StatusFound)
		default:
			_, _ = w.Write([]byte(`{"continue_url":"https://auth.openai.com/next"}`))
		}
	}))
	defer upstream.Close()
	client, err := newOpenAICurlClient("")
	require.NoError(t, err)
	defer client.Close()
	for _, path := range []string{"/challenge", "/forbidden", "/rate", "/redirect"} {
		t.Run(path, func(t *testing.T) {
			_, _, getErr := openAIHTTPGet(context.Background(), client, upstream.URL+path)
			_, postErr := openAIHTTPPostJSON(context.Background(), client, upstream.URL+path, "", "fixture", "", map[string]string{"fixture": "value"})
			switch path {
			case "/challenge":
				require.EqualError(t, getErr, "cloudflare_challenge")
				require.EqualError(t, postErr, "cloudflare_challenge")
			case "/forbidden":
				require.EqualError(t, getErr, "session_init_failed")
				require.EqualError(t, postErr, "http_error")
			case "/rate":
				require.EqualError(t, getErr, "rate_limited")
				require.EqualError(t, postErr, "rate_limited")
			case "/redirect":
				require.NoError(t, getErr)
				require.EqualError(t, postErr, "cloudflare_challenge")
			}
		})
	}
}

func TestOpenAIHTTPNavigationRequestContractWithCurl(t *testing.T) {
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("curl unavailable")
	}
	t.Setenv("OPENAI_OAUTH_CURL_PATH", curl)
	for _, key := range []string{"OPENAI_OAUTH_HTTP_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"} {
		t.Setenv(key, "")
	}

	type capturedRequest struct {
		method  string
		headers http.Header
		body    string
	}
	requests := make(chan capturedRequest, 2)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, readErr := io.ReadAll(r.Body)
		if readErr != nil {
			http.Error(w, "fixture body read failed", http.StatusBadRequest)
			return
		}
		requests <- capturedRequest{method: r.Method, headers: r.Header.Clone(), body: string(body)}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"continue_url":"https://auth.openai.com/next"}`))
	}))
	defer upstream.Close()
	client, err := newOpenAICurlClient("")
	require.NoError(t, err)
	defer client.Close()

	const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
	_, _, err = openAIHTTPGet(context.Background(), client, upstream.URL)
	require.NoError(t, err)
	get := <-requests
	require.Equal(t, http.MethodGet, get.method)
	require.Empty(t, get.body)
	require.Equal(t, "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8", get.headers.Get("Accept"))
	require.Equal(t, "en-US,en;q=0.9", get.headers.Get("Accept-Language"))
	require.Equal(t, userAgent, get.headers.Get("User-Agent"))
	require.Equal(t, "1", get.headers.Get("Upgrade-Insecure-Requests"))
	fetchHeaders := 0
	for name := range get.headers {
		if strings.HasPrefix(strings.ToLower(name), "sec-fetch-") {
			fetchHeaders++
			t.Errorf("plain curl GET must not send browser navigation metadata: %s", name)
		}
	}
	t.Logf("GET_SEC_FETCH_COUNT=%d", fetchHeaders)

	_, err = openAIHTTPPostJSON(context.Background(), client, upstream.URL, "https://auth.openai.com/log-in", "fixture-navigation-id", "fixture-sentinel", map[string]string{"fixture": "value"})
	require.NoError(t, err)
	post := <-requests
	require.Equal(t, http.MethodPost, post.method)
	require.JSONEq(t, `{"fixture":"value"}`, post.body)
	for name, want := range map[string]string{
		"Accept":                          "application/json",
		"Content-Type":                    "application/json",
		"Accept-Language":                 "en-US,en;q=0.9",
		"User-Agent":                      userAgent,
		"Origin":                          "https://auth.openai.com",
		"Referer":                         "https://auth.openai.com/log-in",
		"Sec-Fetch-Dest":                  "empty",
		"Sec-Fetch-Mode":                  "cors",
		"Sec-Fetch-Site":                  "same-origin",
		"x-openai-document-navigation-id": "fixture-navigation-id",
		"OpenAI-Sentinel-Token":           "fixture-sentinel",
	} {
		require.Equal(t, want, post.headers.Get(name), "POST header %s", name)
	}
	require.NotEmpty(t, post.headers.Get("x-access-flow-invocation-id"))
	require.Empty(t, post.headers.Get("Sec-Fetch-User"))
	t.Log("POST_REQUEST_CONTRACT=unchanged")
}

func TestOpenAICurlExplicitProxyOverridesNoProxy(t *testing.T) {
	curl, err := exec.LookPath("curl")
	if err != nil {
		t.Skip("curl unavailable")
	}
	t.Setenv("OPENAI_OAUTH_CURL_PATH", curl)
	t.Setenv("NO_PROXY", "*")
	t.Setenv("no_proxy", "*")
	requests := make(chan string, 2)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests <- r.URL.String()
		_, _ = w.Write([]byte("proxy response"))
	}))
	defer proxy.Close()
	client, err := newOpenAICurlClient(proxy.URL)
	require.NoError(t, err)
	defer client.Close()
	resp, err := client.do(context.Background(), http.MethodGet, "http://oauth-fixture.invalid/", nil, nil, false)
	require.NoError(t, err)
	require.Equal(t, "proxy response", string(resp.Body))
	require.Len(t, requests, 1)
	require.Equal(t, "http://oauth-fixture.invalid/", <-requests)
}
