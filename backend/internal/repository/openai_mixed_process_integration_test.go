//go:build integration

package repository

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

// Keep credentials in the environment, not in argv, readiness messages or
// artifacts. Only pass the integration harness's own service addresses.
func startOAAuditProcess(t *testing.T, prefix, binary string, args ...string) (message string, kill func()) {
	t.Helper()
	cmd := exec.Command(binary, args...)
	cmd.Env = append(os.Environ(), "OA_AUDIT_TEST_DSN="+integrationDSN, "OA_AUDIT_TEST_REDIS="+integrationRedis.Options().Addr)
	cmd.Stderr = os.Stderr
	stdout, err := cmd.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, cmd.Start())
	ready := make(chan string, 1)
	done := make(chan struct{})
	var exitErr error
	go func() {
		defer close(done)
		s := bufio.NewScanner(stdout)
		s.Buffer(make([]byte, 4096), 1<<20)
		for s.Scan() {
			if msg, ok := strings.CutPrefix(s.Text(), prefix); ok {
				select {
				case ready <- msg:
				default:
				}
			}
		}
		exitErr = cmd.Wait()
	}()
	kill = func() {
		select {
		case <-done:
		default:
			_ = cmd.Process.Kill()
			<-done
		}
	}
	t.Cleanup(kill)
	select {
	case message = <-ready:
		return message, kill
	case <-done:
		t.Fatalf("audit process exited before %q: %v", prefix, exitErr)
	case <-time.After(12 * time.Second):
		t.Fatalf("audit process did not announce %q", prefix)
	}
	return "", nil
}

func TestOpenAIHTTPContinuationMixedProcesses(t *testing.T) {
	oldBin, newBin := os.Getenv("OA03_BASELINE_NODE"), os.Getenv("OA03_PATCHED_NODE")
	if oldBin == "" || newBin == "" {
		if os.Getenv("OA03_REQUIRE_MIXED_NODE") != "" {
			t.Fatal("both revision-specific loopback nodes are required")
		}
		t.Skip("build testdata/openai_mixed_node against v0.2.69 and the working tree, then set OA03_BASELINE_NODE and OA03_PATCHED_NODE")
	}
	oldURL, _ := startOAAuditProcess(t, "OA_AUDIT_READY ", oldBin)
	newURL, _ := startOAAuditProcess(t, "OA_AUDIT_READY ", newBin)
	require.NotEqual(t, oldURL, newURL)
	calls := make(chan [2]string, 16)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/responses" || r.Method != http.MethodPost {
			http.Error(w, "unexpected fixture route", http.StatusBadRequest)
			return
		}
		p, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "fixture read failed", http.StatusBadRequest)
			return
		}
		calls <- [2]string{r.Header.Get("Authorization"), gjson.GetBytes(p, "previous_response_id").String()}
		w.Header().Set("Content-Type", "application/json")
		id := "resp_oa03_" + uuid.NewString()
		w.Header().Set("X-Request-ID", id)
		fmt.Fprintf(w, `{"id":%q,"object":"response","model":"gpt-5.4","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi"}]}],"usage":{"input_tokens":11,"output_tokens":4,"total_tokens":15}}`, id)
	}))
	t.Cleanup(upstream.Close)
	httpClient := &http.Client{Timeout: 8 * time.Second, Transport: &http.Transport{}}
	t.Cleanup(httpClient.CloseIdleConnections)
	for _, tc := range []struct{ name, first, next string }{
		{"baseline_to_patched", oldURL, newURL}, {"patched_to_baseline", newURL, oldURL},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := testEntClient(t)
			group := mustCreateGroup(t, c, &service.Group{Name: "oa03-mixed-" + uuid.NewString(), Platform: service.PlatformOpenAI})
			keyFor := func() *service.APIKey {
				u := mustCreateUser(t, c, &service.User{Balance: 10, Concurrency: 4})
				return mustCreateApiKey(t, c, &service.APIKey{Key: "sk-oa03-mixed-" + uuid.NewString(), UserID: u.ID, GroupID: &group.ID})
			}
			key, otherKey := keyFor(), keyFor()
			newAccount := func(label string, priority int) *service.Account {
				return mustCreateAccount(t, c, &service.Account{Name: label, Platform: service.PlatformOpenAI, Type: service.AccountTypeAPIKey,
					Concurrency: 4, Priority: priority, Credentials: map[string]any{"api_key": label, "base_url": upstream.URL},
					Extra: map[string]any{openai_compat.ExtraKeyResponsesSupported: true, "openai_passthrough": true}})
			}
			owner, preferred := newAccount("oa03-fixture-owner", 10), newAccount("oa03-fixture-preferred", 1)
			mustBindAccountToGroup(t, c, owner.ID, group.ID, 10)
			post := func(node string, k *service.APIKey, prev string) (int, string) {
				body := `{"model":"gpt-5.4","input":"hi","stream":false}`
				if prev != "" {
					body = fmt.Sprintf(`{"model":"gpt-5.4","input":"continue","stream":false,"previous_response_id":%q}`, prev)
				}
				ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
				defer cancel()
				r, err := http.NewRequestWithContext(ctx, http.MethodPost, node+"/v1/responses", strings.NewReader(body))
				require.NoError(t, err)
				r.Header.Set("Authorization", "Bearer "+k.Key)
				r.Header.Set("Content-Type", "application/json")
				r.Header.Set("Session-Id", uuid.NewString()) // distinguish previous-response affinity from normal session stickiness
				resp, err := httpClient.Do(r)
				require.NoError(t, err)
				defer resp.Body.Close()
				p, err := io.ReadAll(resp.Body)
				require.NoError(t, err)
				return resp.StatusCode, string(p)
			}
			status, body := post(tc.first, key, "")
			require.Equal(t, http.StatusOK, status, body)
			id := gjson.Get(body, "id").String()
			require.NotEmpty(t, id)
			require.Equal(t, [2]string{"Bearer oa03-fixture-owner", ""}, awaitOpenAIContinuation(t, calls))
			mustBindAccountToGroup(t, c, preferred.ID, group.ID, 1)
			status, body = post(tc.next, otherKey, id)
			require.Equal(t, http.StatusBadRequest, status, body)
			require.Empty(t, calls, "cross-user continuation must not reach the upstream")
			status, body = post(tc.next, key, id)
			require.Equal(t, http.StatusOK, status, body)
			require.Equal(t, [2]string{"Bearer oa03-fixture-owner", id}, awaitOpenAIContinuation(t, calls))
			// Control: without previous_response_id the higher priority account
			// is actually selected by the receiving revision.
			status, body = post(tc.next, key, "")
			require.Equal(t, http.StatusOK, status, body)
			require.Equal(t, [2]string{"Bearer oa03-fixture-preferred", ""}, awaitOpenAIContinuation(t, calls))
		})
	}
}
