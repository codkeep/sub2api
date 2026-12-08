package service

import (
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestAccountProxyPasswordFromAccountName(t *testing.T) {
	// Use a local HTTP proxy that reports the header without forwarding traffic.
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, r.Header.Get("Proxy-Authorization"))
	}))
	t.Cleanup(server.Close)
	host, portString, err := net.SplitHostPort(server.Listener.Addr().String())
	require.NoError(t, err)
	port, err := strconv.Atoi(portString)
	require.NoError(t, err)

	proxy := &Proxy{
		ID: 9, Protocol: "http", Host: host, Port: port, Username: "proxy-user",
		Password: "fixed-secret", PasswordFromAccountName: true,
	}
	first := &Account{ID: 1, Name: "alpha+tag@example.test: /@%#?", ProxyID: &proxy.ID, Proxy: proxy}
	second := &Account{ID: 2, Name: "\u6d4b\u8bd5@example.test", ProxyID: &proxy.ID, Proxy: proxy}

	checkPassword := func(rawURL, want string) {
		t.Helper()
		parsed, err := url.Parse(rawURL)
		require.NoError(t, err)
		transport := &http.Transport{Proxy: http.ProxyURL(parsed)}
		t.Cleanup(transport.CloseIdleConnections)
		client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
		res, err := client.Get("http://upstream.invalid/")
		require.NoError(t, err)
		defer res.Body.Close()
		body, err := io.ReadAll(res.Body)
		require.NoError(t, err)
		wantAuth := "Basic " + base64.StdEncoding.EncodeToString([]byte("proxy-user:"+want))
		require.Equal(t, wantAuth, string(body))
	}

	checkPassword(first.ProxyURL(), first.Name)
	checkPassword(second.ProxyURL(), second.Name)
	first.Name = "renamed@example.test"
	checkPassword(first.ProxyURL(), first.Name)
	checkPassword(proxy.URL(), "fixed-secret") // Standalone proxy check.
	proxy.PasswordFromAccountName = false
	checkPassword(first.ProxyURL(), "fixed-secret")
	require.Equal(t, "fixed-secret", proxy.Password)
	require.Empty(t, (&Account{Name: first.Name}).ProxyURL())
}
