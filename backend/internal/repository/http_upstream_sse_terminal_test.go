package repository

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestUpstreamSSETerminatorDrainHTTP1(t *testing.T) {
	for _, keepOpen := range []bool{false, true} {
		name := "normal-chunked-keepalive"
		if keepOpen {
			name = "bounded-when-upstream-never-ends"
		}
		t.Run(name, func(t *testing.T) {
			permitEOF := make(chan struct{})
			closedByTransport := make(chan struct{})
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/next" {
					_, _ = io.WriteString(w, "next")
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "data: [DONE]\n\n")
				w.(http.Flusher).Flush()
				if keepOpen {
					select {
					case <-r.Context().Done():
						close(closedByTransport)
					case <-permitEOF:
					}
				} else {
					// The terminating HTTP chunk is sent separately, after DONE.
					<-permitEOF
				}
			}))
			defer srv.Close()
			eofPermitted := false
			defer func() {
				if !eofPermitted {
					close(permitEOF)
				}
			}()
			svc, do := lifecycleClient(t, srv, false)
			req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, srv.URL+"/stream", nil)
			require.NoError(t, err)
			resp, err := do(req)
			require.NoError(t, err)
			require.Equal(t, 1, resp.ProtoMajor)
			firstFrame := make([]byte, len("data: [DONE]\n\n"))
			_, err = io.ReadFull(resp.Body, firstFrame)
			require.NoError(t, err)
			require.Equal(t, "data: [DONE]\n\n", string(firstFrame))
			body, ok := resp.Body.(*trackedBody)
			require.True(t, ok)
			body.CloseAfterSSETerminator()
			if !keepOpen {
				close(permitEOF)
				eofPermitted = true
			} else {
				select {
				case <-closedByTransport:
				case <-time.After(time.Second):
					t.Fatal("post-DONE read was not canceled")
				}
			}

			var reused bool
			ctx := httptrace.WithClientTrace(t.Context(), &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) { reused = info.Reused }})
			next, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/next", nil)
			require.NoError(t, err)
			resp, err = do(next)
			require.NoError(t, err)
			b, err := io.ReadAll(resp.Body)
			require.NoError(t, err)
			require.NoError(t, resp.Body.Close())
			require.Equal(t, "next", string(b))
			require.Equal(t, !keepOpen, reused)
			require.Eventually(t, func() bool {
				svc.mu.RLock()
				defer svc.mu.RUnlock()
				for _, entry := range svc.clients {
					if atomic.LoadInt64(&entry.inFlight) != 0 {
						return false
					}
				}
				return true
			}, time.Second, time.Millisecond)
		})
	}
}
