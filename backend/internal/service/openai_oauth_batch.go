package service

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai"
	"github.com/google/uuid"
	"github.com/pquerna/otp/totp"
)

const (
	openAIBatchOAuthMaxEntries   = 50
	openAIBatchOAuthMaxInputSize = 256 * 1024
	openAIBatchOAuthMaxEmailSize = 320
	openAIBatchOAuthMaxFieldSize = 4096
	openAIHTTPLoginTimeout       = 2 * time.Minute
	openAIHTTPResponseLimit      = 2 * 1024 * 1024
	openAIAuthAPIBaseURL         = "https://auth.openai.com/api/accounts"
	openAISentinelFallbackToken  = `{"e":"k9d4s6v3b2"}`
)

var documentNavigationIDPattern = regexp.MustCompile(`(?i)documentNavigationId["':\\]+([0-9a-f-]{36})`)

// OpenAIBatchCredential is one transient HTTP-login input. Password and
// TOTPSecret exist only for the current request and are never persisted or returned.
type OpenAIBatchCredential struct {
	Line       int
	Email      string
	Password   string
	TOTPSecret string
}

// OpenAIOAuthExportPayload matches the administrator backup/import JSON format.
type OpenAIOAuthExportPayload struct {
	Type       string                     `json:"type"`
	Version    int                        `json:"version"`
	ExportedAt string                     `json:"exported_at"`
	Proxies    []any                      `json:"proxies"`
	Accounts   []OpenAIOAuthExportAccount `json:"accounts"`
}

type OpenAIOAuthExportAccount struct {
	Name           string         `json:"name"`
	Platform       string         `json:"platform"`
	Type           string         `json:"type"`
	Credentials    map[string]any `json:"credentials"`
	Concurrency    int            `json:"concurrency"`
	Priority       int            `json:"priority"`
	RateMultiplier float64        `json:"rate_multiplier"`
}

type OpenAIBatchOAuthSuccess struct {
	Line     int                       `json:"line"`
	Email    string                    `json:"email"`
	Filename string                    `json:"filename"`
	Data     *OpenAIOAuthExportPayload `json:"data"`
}

type OpenAIBatchOAuthFailure struct {
	Line    int    `json:"line"`
	Email   string `json:"email,omitempty"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type OpenAIBatchOAuthResult struct {
	Total     int                       `json:"total"`
	Succeeded int                       `json:"succeeded"`
	Failed    int                       `json:"failed"`
	Successes []OpenAIBatchOAuthSuccess `json:"successes"`
	Failures  []OpenAIBatchOAuthFailure `json:"failures"`
}

type openAIHTTPLoginFunc func(ctx context.Context, authURL, email, password, totpSecret, proxyURL string) (code, state string, err error)
type openAIBatchExchangeFunc func(ctx context.Context, sessionID, code, state, proxyURL string) (*OpenAITokenInfo, error)

// ParseOpenAIBatchCredentials parses one email----password----TOTP-secret record per line.
func ParseOpenAIBatchCredentials(input string) ([]OpenAIBatchCredential, error) {
	if len(input) > openAIBatchOAuthMaxInputSize {
		return nil, infraerrors.Newf(http.StatusRequestEntityTooLarge, "OPENAI_BATCH_OAUTH_INPUT_TOO_LARGE", "input must not exceed %d bytes", openAIBatchOAuthMaxInputSize)
	}
	lines := strings.Split(strings.ReplaceAll(input, "\r\n", "\n"), "\n")
	entries := make([]OpenAIBatchCredential, 0, len(lines))
	for index, raw := range lines {
		lineNumber := index + 1
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		parts := strings.Split(line, "----")
		if len(parts) != 3 {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_INVALID_LINE", "line %d must contain exactly three fields separated by ----", lineNumber)
		}
		entry := OpenAIBatchCredential{
			Line:       lineNumber,
			Email:      strings.TrimSpace(parts[0]),
			Password:   parts[1],
			TOTPSecret: strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(parts[2]), " ", "")),
		}
		if len(entry.Email) > openAIBatchOAuthMaxEmailSize {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_EMAIL_TOO_LONG", "line %d email is too long", lineNumber)
		}
		if len(entry.Password) > openAIBatchOAuthMaxFieldSize {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_PASSWORD_TOO_LONG", "line %d password is too long", lineNumber)
		}
		if len(entry.TOTPSecret) > openAIBatchOAuthMaxFieldSize {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_TOTP_TOO_LONG", "line %d TOTP secret is too long", lineNumber)
		}
		if entry.Email == "" || !strings.Contains(entry.Email, "@") {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_INVALID_EMAIL", "line %d has an invalid email address", lineNumber)
		}
		if entry.Password == "" {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_PASSWORD_REQUIRED", "line %d password is required", lineNumber)
		}
		if entry.TOTPSecret == "" {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_TOTP_REQUIRED", "line %d TOTP secret is required", lineNumber)
		}
		if _, err := totp.GenerateCode(entry.TOTPSecret, time.Unix(0, 0)); err != nil {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_INVALID_TOTP", "line %d has an invalid TOTP secret", lineNumber)
		}
		entries = append(entries, entry)
		if len(entries) > openAIBatchOAuthMaxEntries {
			return nil, infraerrors.Newf(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_TOO_MANY_ENTRIES", "at most %d accounts can be processed in one batch", openAIBatchOAuthMaxEntries)
		}
	}
	if len(entries) == 0 {
		return nil, infraerrors.New(http.StatusBadRequest, "OPENAI_BATCH_OAUTH_EMPTY", "at least one account line is required")
	}
	return entries, nil
}

// GenerateBatchOAuthJSON performs the complete login with HTTP requests only.
// It never launches or controls a browser.
func (s *OpenAIOAuthService) GenerateBatchOAuthJSON(ctx context.Context, rawInput string, proxyID *int64) (*OpenAIBatchOAuthResult, error) {
	entries, err := ParseOpenAIBatchCredentials(rawInput)
	rawInput = ""
	if err != nil {
		return nil, err
	}
	if s == nil || s.oauthClient == nil {
		return nil, infraerrors.New(http.StatusServiceUnavailable, "OPENAI_BATCH_OAUTH_UNAVAILABLE", "OpenAI OAuth service is unavailable")
	}
	result := &OpenAIBatchOAuthResult{Total: len(entries), Successes: make([]OpenAIBatchOAuthSuccess, 0, len(entries)), Failures: make([]OpenAIBatchOAuthFailure, 0)}
	login := s.httpLogin
	if login == nil {
		login = runOpenAIHTTPLogin
	}
	for index := range entries {
		entry := entries[index]
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		itemCtx, cancel := context.WithTimeout(ctx, openAIHTTPLoginTimeout)
		success, failure := s.generateOAuthJSONForCredential(itemCtx, login, entry, proxyID)
		cancel()
		entries[index].Password = ""
		entries[index].TOTPSecret = ""
		entry.Password = ""
		entry.TOTPSecret = ""
		if failure != nil {
			result.Failures = append(result.Failures, *failure)
		} else {
			result.Successes = append(result.Successes, *success)
		}
	}
	result.Succeeded = len(result.Successes)
	result.Failed = len(result.Failures)
	return result, nil
}

func (s *OpenAIOAuthService) generateOAuthJSONForCredential(ctx context.Context, login openAIHTTPLoginFunc, entry OpenAIBatchCredential, proxyID *int64) (*OpenAIBatchOAuthSuccess, *OpenAIBatchOAuthFailure) {
	failure := func(code, message string) (*OpenAIBatchOAuthSuccess, *OpenAIBatchOAuthFailure) {
		return nil, &OpenAIBatchOAuthFailure{Line: entry.Line, Email: entry.Email, Code: code, Message: message}
	}
	auth, err := s.GenerateAuthURL(ctx, proxyID, openai.DefaultRedirectURI, openai.OAuthPlatformOpenAI)
	if err != nil {
		return failure("OPENAI_BATCH_OAUTH_AUTH_URL_FAILED", "failed to initialize OAuth")
	}
	defer s.sessionStore.Delete(auth.SessionID)
	proxyURL, err := s.batchOAuthProxyURL(ctx, proxyID, entry.Email)
	if err != nil {
		return failure("OPENAI_BATCH_OAUTH_PROXY_FAILED", "selected proxy is unavailable")
	}
	code, state, err := login(ctx, auth.AuthURL, entry.Email, entry.Password, entry.TOTPSecret, proxyURL)
	if err != nil {
		code, message := publicOpenAIHTTPFailure(err, "OPENAI_BATCH_OAUTH_LOGIN_FAILED", publicOpenAIHTTPLoginError(err))
		return failure(code, message)
	}
	exchange := s.batchExchange
	if exchange == nil {
		exchange = s.exchangeBatchCodeWithCurl
	}
	tokenInfo, err := exchange(ctx, auth.SessionID, code, state, proxyURL)
	if err != nil {
		code, message := publicOpenAIHTTPFailure(err, "OPENAI_BATCH_OAUTH_EXCHANGE_FAILED", "OAuth token exchange failed")
		return failure(code, message)
	}
	if tokenInfo.Email != "" && !strings.EqualFold(strings.TrimSpace(tokenInfo.Email), entry.Email) {
		return failure("OPENAI_BATCH_OAUTH_EMAIL_MISMATCH", "authenticated account does not match the requested email")
	}
	if tokenInfo.Email == "" {
		tokenInfo.Email = entry.Email
	}
	payload := &OpenAIOAuthExportPayload{
		Type: "sub2api-data", Version: 1, ExportedAt: time.Now().UTC().Format(time.RFC3339Nano), Proxies: []any{},
		Accounts: []OpenAIOAuthExportAccount{{Name: entry.Email, Platform: PlatformOpenAI, Type: AccountTypeOAuth, Credentials: s.BuildAccountCredentials(tokenInfo), Concurrency: 1, Priority: 50, RateMultiplier: 1}},
	}
	return &OpenAIBatchOAuthSuccess{Line: entry.Line, Email: entry.Email, Filename: safeOAuthJSONFilename(entry.Email), Data: payload}, nil
}

func (s *OpenAIOAuthService) exchangeBatchCodeWithCurl(ctx context.Context, sessionID, code, state, proxyURL string) (*OpenAITokenInfo, error) {
	session, ok := s.sessionStore.Get(sessionID)
	if !ok {
		return nil, &openAIHTTPProtocolError{Code: "session_expired"}
	}
	if state == "" || subtle.ConstantTimeCompare([]byte(state), []byte(session.State)) != 1 {
		return nil, &openAIHTTPProtocolError{Code: "invalid_state"}
	}
	clientID := strings.TrimSpace(session.ClientID)
	if clientID == "" {
		clientID = openai.ClientID
	}
	client, err := newOpenAICurlClient(proxyURL)
	if err != nil {
		return nil, err
	}
	defer client.Close()
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", clientID)
	form.Set("code", code)
	form.Set("redirect_uri", session.RedirectURI)
	form.Set("code_verifier", session.CodeVerifier)
	authUA, authOriginator := CodexCanonicalAuthIdentity()
	resp, err := client.do(ctx, http.MethodPost, openai.TokenURL, map[string]string{
		"Accept":       "application/json",
		"Content-Type": "application/x-www-form-urlencoded",
		"User-Agent":   authUA,
		"originator":   authOriginator,
	}, []byte(form.Encode()), false)
	if err != nil {
		return nil, err
	}
	if err := classifyOpenAIHTTPResponse(resp, "", "token_exchange_failed"); err != nil {
		return nil, err
	}
	var tokenResponse openai.TokenResponse
	if err := json.Unmarshal(resp.Body, &tokenResponse); err != nil || strings.TrimSpace(tokenResponse.AccessToken) == "" {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	s.sessionStore.Delete(sessionID)
	tokenInfo := &OpenAITokenInfo{
		AccessToken: tokenResponse.AccessToken, RefreshToken: tokenResponse.RefreshToken, IDToken: tokenResponse.IDToken,
		ExpiresIn: tokenResponse.ExpiresIn, ExpiresAt: time.Now().Unix() + tokenResponse.ExpiresIn, ClientID: clientID,
	}
	if tokenResponse.IDToken != "" {
		claims, parseErr := openai.ParseIDToken(tokenResponse.IDToken)
		if parseErr != nil {
			slog.Warn("openai_batch_oauth_id_token_parse_failed", "error", parseErr)
		} else if userInfo := claims.GetUserInfo(); userInfo != nil {
			tokenInfo.Email = userInfo.Email
			tokenInfo.ChatGPTAccountID = userInfo.ChatGPTAccountID
			tokenInfo.ChatGPTUserID = userInfo.ChatGPTUserID
			tokenInfo.OrganizationID = userInfo.OrganizationID
			tokenInfo.PlanType = userInfo.PlanType
		}
	}
	s.enrichTokenInfo(ctx, tokenInfo, proxyURL)
	return tokenInfo, nil
}

func (s *OpenAIOAuthService) batchOAuthProxyURL(ctx context.Context, proxyID *int64, accountName string) (string, error) {
	if proxyID == nil {
		for _, key := range []string{"OPENAI_OAUTH_HTTP_PROXY", "HTTPS_PROXY", "HTTP_PROXY"} {
			if value := strings.TrimSpace(os.Getenv(key)); value != "" {
				return value, nil
			}
		}
		return "", nil
	}
	if s.proxyRepo == nil {
		return "", errors.New("proxy repository is unavailable")
	}
	proxy, err := s.proxyRepo.GetByID(ctx, *proxyID)
	if err != nil || proxy == nil {
		return "", errors.New("proxy not found")
	}
	return proxy.URLForAccountName(accountName), nil
}

// publicOpenAIHTTPFailure only exposes known protocol categories. Never derive
// a public code or message from arbitrary upstream text, URLs, or curl stderr.
func publicOpenAIHTTPFailure(err error, fallbackCode, fallbackMessage string) (string, string) {
	var protocolErr *openAIHTTPProtocolError
	if errors.As(err, &protocolErr) {
		switch protocolErr.Code {
		case "cloudflare_challenge", "rate_limited", "invalid_credentials", "invalid_totp",
			"network_error", "http_error", "session_init_failed", "invalid_response",
			"proxy_invalid", "curl_unavailable", "unsupported_step":
			return "OPENAI_BATCH_OAUTH_" + strings.ToUpper(protocolErr.Code), publicOpenAIHTTPLoginError(err)
		}
	}
	return fallbackCode, fallbackMessage
}

func publicOpenAIHTTPLoginError(err error) string {
	var protocolErr *openAIHTTPProtocolError
	if errors.As(err, &protocolErr) {
		switch protocolErr.Code {
		case "invalid_credentials":
			return "email or password is incorrect"
		case "invalid_totp":
			return "2FA code was rejected"
		case "rate_limited":
			return "OpenAI login is rate limited; retry later"
		case "unsupported_step":
			return "OpenAI requested an unsupported login step"
		case "session_init_failed":
			return "failed to initialize OpenAI HTTP session"
		case "network_error":
			return "OpenAI HTTP request failed"
		case "http_error":
			return "OpenAI HTTP endpoint rejected the request"
		case "invalid_response":
			return "OpenAI returned an invalid HTTP response"
		case "proxy_invalid":
			return "selected proxy URL is invalid"
		case "cloudflare_challenge":
			return "OpenAI HTTP session was challenged by Cloudflare"
		case "curl_unavailable":
			return "curl is required for OpenAI HTTP login"
		}
	}
	return "OpenAI HTTP login failed"
}

func safeOAuthJSONFilename(email string) string {
	name := strings.TrimSpace(email)
	replacer := strings.NewReplacer("/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_", "<", "_", ">", "_", "|", "_")
	name = strings.Trim(replacer.Replace(name), " ._")
	for strings.Contains(name, "__") {
		name = strings.ReplaceAll(name, "__", "_")
	}
	if name == "" {
		name = "openai-oauth"
	}
	return name + ".json"
}

type openAIHTTPProtocolError struct{ Code string }

func (e *openAIHTTPProtocolError) Error() string { return e.Code }

type openAIContinuation struct {
	ContinueURL string `json:"continue_url"`
	Page        struct {
		Type    string `json:"type"`
		Payload struct {
			FactorID string            `json:"factor_id"`
			Factors  []openAIMFAFactor `json:"factors"`
			Errors   json.RawMessage   `json:"errors"`
		} `json:"payload"`
	} `json:"page"`
	Session struct {
		CurrentWorkspaceID string            `json:"current_workspace_id"`
		Workspaces         []openAIWorkspace `json:"workspaces"`
		MFAFactors         []openAIMFAFactor `json:"mfa_factors"`
	} `json:"oai-client-auth-session"`
}

type openAIMFAFactor struct {
	ID         string `json:"id"`
	FactorType string `json:"factor_type"`
}

type openAIWorkspace struct {
	ID string `json:"id"`
}

type openAICurlClient struct {
	executable string
	workDir    string
	cookieFile string
	proxyURL   string
}

type openAICurlResponse struct {
	Status   int
	FinalURL string
	Headers  http.Header
	Body     []byte
}

func newOpenAICurlClient(proxyURL string) (*openAICurlClient, error) {
	if strings.TrimSpace(proxyURL) == "" {
		for _, key := range []string{"OPENAI_OAUTH_HTTP_PROXY", "HTTPS_PROXY", "HTTP_PROXY"} {
			if value := strings.TrimSpace(os.Getenv(key)); value != "" {
				proxyURL = value
				break
			}
		}
	}
	executable := strings.TrimSpace(os.Getenv("OPENAI_OAUTH_CURL_PATH"))
	if executable == "" {
		var err error
		executable, err = exec.LookPath("curl")
		if err != nil {
			return nil, &openAIHTTPProtocolError{Code: "curl_unavailable"}
		}
	}
	if strings.TrimSpace(proxyURL) != "" {
		parsedProxy, err := url.Parse(proxyURL)
		if err != nil || parsedProxy.Scheme == "" || parsedProxy.Host == "" {
			return nil, &openAIHTTPProtocolError{Code: "proxy_invalid"}
		}
	}
	workDir, err := os.MkdirTemp("", "sub2api-openai-http-*")
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(workDir, 0o700); err != nil {
		_ = os.RemoveAll(workDir)
		return nil, err
	}
	return &openAICurlClient{executable: executable, workDir: workDir, cookieFile: filepath.Join(workDir, "cookies.txt"), proxyURL: strings.TrimSpace(proxyURL)}, nil
}

func (c *openAICurlClient) Close() { _ = os.RemoveAll(c.workDir) }

func (c *openAICurlClient) do(ctx context.Context, method, destination string, headers map[string]string, body []byte, followRedirects bool) (*openAICurlResponse, error) {
	headerFile := filepath.Join(c.workDir, "headers-"+uuid.NewString()+".txt")
	bodyFile := filepath.Join(c.workDir, "body-"+uuid.NewString()+".bin")
	defer os.Remove(headerFile)
	defer os.Remove(bodyFile)
	args := []string{
		"--disable", "--silent", "--show-error", "--http1.1", "--max-time", "120", "--max-filesize", fmt.Sprintf("%d", openAIHTTPResponseLimit),
		"--cookie", c.cookieFile, "--cookie-jar", c.cookieFile,
		"--dump-header", headerFile, "--output", bodyFile,
		"--write-out", "%{http_code}\n%{url_effective}",
		"--request", method,
	}
	if followRedirects {
		args = append(args, "--location", "--max-redirs", "12")
	}
	if c.proxyURL != "" {
		args = append(args, "--proxy", c.proxyURL, "--noproxy", "")
	}
	for name, value := range headers {
		args = append(args, "--header", name+": "+value)
	}
	if body != nil {
		args = append(args, "--data-binary", "@-")
	}
	args = append(args, destination)
	cmd := exec.CommandContext(ctx, c.executable, args...)
	if body != nil {
		cmd.Stdin = strings.NewReader(string(body))
	}
	output, err := cmd.Output()
	if err != nil {
		return nil, &openAIHTTPProtocolError{Code: "network_error"}
	}
	parts := strings.SplitN(strings.TrimSpace(string(output)), "\n", 2)
	if len(parts) != 2 {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	status, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	data, err := os.ReadFile(bodyFile)
	if err != nil || len(data) > openAIHTTPResponseLimit {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	headerDump, err := os.Open(headerFile)
	if err != nil {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	headerData, readErr := io.ReadAll(io.LimitReader(headerDump, openAIHTTPHeaderLimit+1))
	_ = headerDump.Close()
	if readErr != nil {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	responseHeaders, err := parseOpenAICurlHeaders(headerData, status)
	if err != nil {
		return nil, err
	}
	return &openAICurlResponse{Status: status, FinalURL: strings.TrimSpace(parts[1]), Headers: responseHeaders, Body: data}, nil
}

const openAIHTTPHeaderLimit = 128 * 1024

// curl dumps CONNECT, interim and redirect headers together. Only the final
// response belongs to the returned body; merging blocks leaks stale metadata.
func parseOpenAICurlHeaders(data []byte, expectedStatus int) (http.Header, error) {
	invalid := func() (http.Header, error) {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	if len(data) > openAIHTTPHeaderLimit {
		return invalid()
	}
	reader := textproto.NewReader(bufio.NewReader(bytes.NewReader(data)))
	var finalHeaders http.Header
	finalStatus := 0
	for blocks := 0; ; blocks++ {
		statusLine, err := reader.ReadLine()
		if err == io.EOF {
			break
		}
		if err != nil || blocks >= 32 {
			return invalid()
		}
		fields := strings.Fields(statusLine)
		if len(fields) < 2 {
			return invalid()
		}
		switch fields[0] {
		case "HTTP/1.0", "HTTP/1.1", "HTTP/2", "HTTP/2.0", "HTTP/3", "HTTP/3.0":
		default:
			return invalid()
		}
		status, err := strconv.Atoi(fields[1])
		if err != nil || len(fields[1]) != 3 || status < 100 || status > 599 {
			return invalid()
		}
		headers, err := reader.ReadMIMEHeader()
		if err != nil {
			return invalid()
		}
		finalStatus, finalHeaders = status, http.Header(headers)
	}
	if finalHeaders == nil || finalStatus != expectedStatus {
		return invalid()
	}
	return finalHeaders, nil
}

// A 403, Server: cloudflare, or cf-ray alone is not proof of a challenge.
// Keep detection local to OAuth so other gateway classifications stay unchanged.
func classifyOpenAIHTTPResponse(resp *openAICurlResponse, destination, fallback string) error {
	if strings.EqualFold(strings.TrimSpace(resp.Headers.Get("cf-mitigated")), "challenge") {
		return &openAIHTTPProtocolError{Code: "cloudflare_challenge"}
	}
	preview := strings.ToLower(string(resp.Body[:min(len(resp.Body), 8192)]))
	isHTML := strings.Contains(strings.ToLower(resp.Headers.Get("Content-Type")), "text/html") ||
		strings.HasPrefix(strings.TrimSpace(preview), "<!doctype html") || strings.HasPrefix(strings.TrimSpace(preview), "<html")
	// Cloudflare also injects /challenge-platform/scripts/jsd/main.js into
	// ordinary application pages. That passive JS Detection script is not a
	// challenge interstitial and must not turn a successful page into failure.
	if isHTML && (strings.Contains(preview, "window._cf_chl_opt") ||
		strings.Contains(preview, "/orchestrate/chl_page/") || strings.Contains(preview, "__cf_chl_")) {
		return &openAIHTTPProtocolError{Code: "cloudflare_challenge"}
	}
	if resp.Status == http.StatusTooManyRequests {
		return &openAIHTTPProtocolError{Code: "rate_limited"}
	}
	if resp.Status == http.StatusUnauthorized {
		if strings.HasSuffix(destination, "/password/verify") {
			return &openAIHTTPProtocolError{Code: "invalid_credentials"}
		}
		if strings.HasSuffix(destination, "/mfa/verify") {
			return &openAIHTTPProtocolError{Code: "invalid_totp"}
		}
	}
	if resp.Status < 200 || resp.Status >= 300 {
		return &openAIHTTPProtocolError{Code: fallback}
	}
	return nil
}

func runOpenAIHTTPLogin(ctx context.Context, authURL, email, password, totpSecret, proxyURL string) (string, string, error) {
	client, err := newOpenAICurlClient(proxyURL)
	if err != nil {
		return "", "", err
	}
	defer client.Close()

	html, finalURL, err := openAIHTTPGet(ctx, client, authURL)
	if err != nil {
		var protocolErr *openAIHTTPProtocolError
		if errors.As(err, &protocolErr) {
			return "", "", protocolErr
		}
		return "", "", &openAIHTTPProtocolError{Code: "network_error"}
	}
	documentNavigationID := uuid.NewString()
	if match := documentNavigationIDPattern.FindStringSubmatch(html); len(match) == 2 {
		documentNavigationID = match[1]
	}

	continuation, err := openAIHTTPPostJSON(ctx, client, openAIAuthAPIBaseURL+"/authorize/continue", finalURL, documentNavigationID, openAISentinelFallbackToken, map[string]any{"username": map[string]string{"kind": "email", "value": email}})
	if err != nil {
		return "", "", err
	}
	continuation, err = openAIHTTPPostJSON(ctx, client, openAIAuthAPIBaseURL+"/password/verify", continuation.ContinueURL, documentNavigationID, openAISentinelFallbackToken, map[string]string{"password": password})
	if err != nil {
		return "", "", err
	}
	factorID := continuation.Page.Payload.FactorID
	factors := append([]openAIMFAFactor(nil), continuation.Page.Payload.Factors...)
	factors = append(factors, continuation.Session.MFAFactors...)
	if factorID == "" {
		for _, factor := range factors {
			if factor.FactorType == "totp" {
				factorID = factor.ID
				break
			}
		}
	}
	if factorID == "" {
		return "", "", &openAIHTTPProtocolError{Code: "unsupported_step"}
	}
	mfaReferer := "https://auth.openai.com/mfa-challenge/" + url.PathEscape(factorID)
	_, err = openAIHTTPPostJSON(ctx, client, openAIAuthAPIBaseURL+"/mfa/issue_challenge", mfaReferer, documentNavigationID, "", map[string]any{"id": factorID, "type": "totp", "force_fresh_challenge": false})
	if err != nil {
		return "", "", err
	}
	if remaining := 30 - time.Now().Unix()%30; remaining < 5 {
		select {
		case <-ctx.Done():
			return "", "", ctx.Err()
		case <-time.After(time.Duration(remaining+1) * time.Second):
		}
	}
	code, err := totp.GenerateCode(totpSecret, time.Now())
	if err != nil {
		return "", "", &openAIHTTPProtocolError{Code: "invalid_totp"}
	}
	continuation, err = openAIHTTPPostJSON(ctx, client, openAIAuthAPIBaseURL+"/mfa/verify", mfaReferer, documentNavigationID, "", map[string]string{"id": factorID, "type": "totp", "code": code})
	if err != nil {
		return "", "", err
	}

	for attempts := 0; attempts < 4; attempts++ {
		if callbackCode, callbackState, ok := parseOpenAICallback(continuation.ContinueURL); ok {
			return callbackCode, callbackState, nil
		}
		if continuation.Page.Type == "sign_in_with_chatgpt_codex_consent" {
			workspaceID := continuation.Session.CurrentWorkspaceID
			if workspaceID == "" && len(continuation.Session.Workspaces) > 0 {
				workspaceID = continuation.Session.Workspaces[0].ID
			}
			if workspaceID == "" {
				return "", "", &openAIHTTPProtocolError{Code: "unsupported_step"}
			}
			continuation, err = openAIHTTPPostJSON(ctx, client, openAIAuthAPIBaseURL+"/workspace/select", "https://auth.openai.com/sign-in-with-chatgpt/codex/consent", documentNavigationID, "", map[string]string{"workspace_id": workspaceID})
			if err != nil {
				return "", "", err
			}
			continue
		}
		return "", "", &openAIHTTPProtocolError{Code: "unsupported_step"}
	}
	return "", "", &openAIHTTPProtocolError{Code: "unsupported_step"}
}

func openAIHTTPGet(ctx context.Context, client *openAICurlClient, destination string) (body string, finalURL string, err error) {
	headers := map[string]string{
		"Accept":                    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
		"Accept-Language":           "en-US,en;q=0.9",
		"User-Agent":                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
		"Sec-Fetch-Dest":            "document",
		"Sec-Fetch-Mode":            "navigate",
		"Sec-Fetch-Site":            "none",
		"Sec-Fetch-User":            "?1",
		"Upgrade-Insecure-Requests": "1",
	}
	resp, err := client.do(ctx, http.MethodGet, destination, headers, nil, true)
	if err != nil {
		return "", "", err
	}
	if err := classifyOpenAIHTTPResponse(resp, destination, "session_init_failed"); err != nil {
		return "", "", err
	}
	return string(resp.Body), resp.FinalURL, nil
}

func openAIHTTPPostJSON(ctx context.Context, client *openAICurlClient, destination, referer, documentNavigationID, sentinelToken string, body any) (*openAIContinuation, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{
		"Accept":                          "application/json",
		"Content-Type":                    "application/json",
		"Origin":                          "https://auth.openai.com",
		"Referer":                         referer,
		"Accept-Language":                 "en-US,en;q=0.9",
		"User-Agent":                      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36",
		"Sec-Fetch-Dest":                  "empty",
		"Sec-Fetch-Mode":                  "cors",
		"Sec-Fetch-Site":                  "same-origin",
		"x-access-flow-invocation-id":     uuid.NewString(),
		"x-openai-document-navigation-id": documentNavigationID,
	}
	if sentinelToken != "" {
		headers["OpenAI-Sentinel-Token"] = sentinelToken
	}
	resp, err := client.do(ctx, http.MethodPost, destination, headers, payload, false)
	if err != nil {
		return nil, err
	}
	if err := classifyOpenAIHTTPResponse(resp, destination, "http_error"); err != nil {
		return nil, err
	}
	var continuation openAIContinuation
	if err := json.Unmarshal(resp.Body, &continuation); err != nil {
		return nil, &openAIHTTPProtocolError{Code: "invalid_response"}
	}
	return &continuation, nil
}

func parseOpenAICallback(rawURL string) (code, state string, ok bool) {
	parsed, err := url.Parse(rawURL)
	if err != nil || (parsed.Hostname() != "localhost" && parsed.Hostname() != "127.0.0.1") || parsed.Path != "/auth/callback" {
		return "", "", false
	}
	code = strings.TrimSpace(parsed.Query().Get("code"))
	state = strings.TrimSpace(parsed.Query().Get("state"))
	return code, state, code != "" && state != ""
}
