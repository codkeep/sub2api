//go:build unit

package service

import (
	"bytes"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/klauspost/compress/zstd"
)

// The final Codex request builder and compression guard run unchanged. Only
// the dial target is replaced by a local HTTP receiver; do not interpret this
// as a measurement of any proxy, TLS, or OpenAI service.
func BenchmarkCodexCompressionLoopbackAB(b *testing.B) {
	const size = 512 << 10
	repeat := append([]byte(`{"input":"`), bytes.Repeat([]byte("repeat prompt data "), size/19)...)
	repeat = append(repeat, []byte(`"}`)...)
	// Synthetic high-entropy bytes exercise the rejected trial, not the Codex
	// JSON parser. Both test arms send exactly the same original fixture.
	entropy := make([]byte, len(repeat))
	_, _ = rand.New(rand.NewSource(8)).Read(entropy)
	for _, fixture := range []struct {
		name   string
		body   []byte
		useful bool
	}{
		{"repeated_json", repeat, true}, {"entropy_control", entropy, false},
	} {
		b.Run(fixture.name, func(b *testing.B) {
			decoder, err := zstd.NewReader(nil, zstd.WithDecoderConcurrency(1))
			if err != nil {
				b.Fatal(err)
			}
			defer decoder.Close()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var got []byte
				var err error
				if r.Header.Get("Content-Encoding") == "zstd" {
					var encoded []byte
					encoded, err = io.ReadAll(r.Body)
					if err == nil {
						got, err = decoder.DecodeAll(encoded, make([]byte, 0, len(fixture.body)))
					}
				} else {
					got = make([]byte, len(fixture.body))
					_, err = io.ReadFull(r.Body, got)
				}
				if err != nil || !bytes.Equal(got, fixture.body) {
					http.Error(w, "body mismatch", 400)
					return
				}
				w.WriteHeader(http.StatusNoContent)
			}))
			defer srv.Close()
			target, err := url.Parse(srv.URL)
			if err != nil {
				b.Fatal(err)
			}
			client := srv.Client()
			for _, enabled := range []bool{false, true} {
				b.Run(fmt.Sprintf("enabled=%v", enabled), func(b *testing.B) {
					account := newCodexCompressionAccount(AccountTypeOAuth, map[string]any{codexRequestCompressionExtraKey: enabled})
					send := func() int64 {
						req, err := http.NewRequestWithContext(b.Context(), http.MethodPost, chatgptCodexURL, bytes.NewReader(fixture.body))
						if err != nil {
							b.Fatal(err)
						}
						if err := applyCodexRequestCompression(req, account); err != nil {
							b.Fatal(err)
						}
						if (req.Header.Get("Content-Encoding") == "zstd") != (fixture.useful && enabled) {
							b.Fatal("unexpected encoding")
						}
						req.URL.Scheme, req.URL.Host = target.Scheme, target.Host
						req.Host = target.Host
						res, err := client.Do(req)
						if err != nil {
							b.Fatal(err)
						}
						_ = res.Body.Close()
						if res.StatusCode != http.StatusNoContent {
							b.Fatal(res.StatusCode)
						}
						return req.ContentLength
					}
					wire := send() // connection and encoder warm-up, excluded from measurement
					b.ReportAllocs()
					for b.Loop() {
						send()
					}
					b.ReportMetric(float64(wire), "body-wire-B/op")
				})
			}
		})
	}
}
