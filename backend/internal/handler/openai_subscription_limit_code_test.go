//go:build unit

package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func TestOpenAISubscriptionLimitRecheckPreservesMachineCode(t *testing.T) {
	for _, err := range []error{service.ErrDailyLimitExceeded, service.ErrWeeklyLimitExceeded, service.ErrMonthlyLimitExceeded} {
		for _, tc := range []struct {
			name, path, event, errorPath string
			stream                       bool
		}{
			{"JSON", "/v1/chat/completions", "", "error", false},
			{"Chat SSE", "/v1/chat/completions", "error", "error", true},
			{"Responses SSE", "/v1/responses", "response.failed", "response.error", true},
		} {
			t.Run(err.Error()+"/"+tc.name, func(t *testing.T) {
				rec := httptest.NewRecorder()
				router := gin.New()
				router.POST(tc.path, func(c *gin.Context) {
					status, typ, msg, _ := mappedBillingErrorDetails(c, err)
					require.Equal(t, http.StatusTooManyRequests, status)
					if tc.stream {
						c.Writer.Flush()
					}
					(&OpenAIGatewayHandler{}).writeOpenAIBillingError(c, status, typ, msg, tc.stream)
				})
				router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, tc.path, nil))
				payload := rec.Body.String()
				if tc.stream {
					require.Equal(t, http.StatusOK, rec.Code)
					require.True(t, strings.HasPrefix(payload, "event: "+tc.event+"\ndata: "))
					payload = strings.SplitN(payload, "\ndata: ", 2)[1]
				} else {
					require.Equal(t, http.StatusTooManyRequests, rec.Code)
				}
				require.Equal(t, "USAGE_LIMIT_EXCEEDED", gjson.Get(payload, tc.errorPath+".code").String())
				if tc.errorPath == "error" {
					require.Equal(t, "subscription_error", gjson.Get(payload, "error.type").String())
				}
			})
		}
	}
}
