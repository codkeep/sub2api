package middleware

import (
	"net/http"

	pkghttputil "github.com/Wei-Shaw/sub2api/internal/pkg/httputil"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// ObserveOpenAIHTTPStages wraps API key authentication without changing the
// middleware order or the old dashboard timing fields. IsMonitoringEnabled
// reads the existing atomic runtime settings, not the settings repository.
func ObserveOpenAIHTTPStages(next gin.HandlerFunc, ops *service.OpsService) gin.HandlerFunc {
	if ops == nil {
		return next
	}
	return func(c *gin.Context) {
		if c.Request.Method == http.MethodPost && ops.IsMonitoringEnabled(c.Request.Context()) {
			if stages := service.BeginOpenAIHTTPStages(c); stages != nil {
				returned := false
				defer func() {
					stages.FinishRequest(returned && c.Writer.Status() < http.StatusBadRequest && c.Request.Context().Err() == nil)
				}()
				next(c)
				returned = true
				return
			}
		}
		next(c)
	}
}

// ReadGatewayBody observes the first body read, including reads before the
// gateway handler. It does not buffer, inspect or copy the returned bytes.
func ReadGatewayBody(c *gin.Context) ([]byte, error) {
	stages := service.OpenAIHTTPStagesFromGin(c)
	start := stages.BeginBodyRead()
	body, err := pkghttputil.ReadRequestBodyWithPrealloc(c.Request)
	stages.FinishBodyRead(start, len(body), err)
	return body, err
}
