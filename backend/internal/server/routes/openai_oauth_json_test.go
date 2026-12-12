package routes

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/handler"
	adminhandler "github.com/Wei-Shaw/sub2api/internal/handler/admin"
	"github.com/Wei-Shaw/sub2api/internal/pkg/adminaccess"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestOpenAIOAuthJSONRouteRequiresAdminWithoutStepUp(t *testing.T) {
	const path = "/api/v1/admin/openai/oauth-json"
	router := gin.New()
	handlers := &handler.Handlers{Admin: &handler.AdminHandlers{
		Account: &adminhandler.AccountHandler{}, OpenAIOAuth: &adminhandler.OpenAIOAuthHandler{},
	}}
	adminAuth := middleware.AdminAuthMiddleware(func(c *gin.Context) {
		switch c.GetHeader("Authorization") {
		case "Bearer admin-session":
			c.Next()
		case "Bearer user-session":
			c.AbortWithStatus(http.StatusForbidden)
		default:
			c.AbortWithStatus(http.StatusUnauthorized)
		}
	})
	var audited int
	audit := middleware.AuditLogMiddleware(func(c *gin.Context) {
		if c.FullPath() == path {
			audited++
		}
		c.Next()
	})
	stepUp := middleware.StepUpAuthMiddleware(func(c *gin.Context) {
		c.AbortWithStatus(http.StatusPreconditionRequired)
	})
	RegisterAdminRoutes(router.Group("/api/v1"), handlers, adminAuth, audit, stepUp, nil, nil)

	for _, tc := range []struct {
		authorization string
		want          int
	}{
		{"", http.StatusUnauthorized},
		{"Bearer user-session", http.StatusForbidden},
		{"Bearer admin-session", http.StatusServiceUnavailable},
	} {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"input":"fixture","result_format":"json"}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Authorization", tc.authorization)
		router.ServeHTTP(recorder, request)
		require.Equal(t, tc.want, recorder.Code)
		if tc.want == http.StatusServiceUnavailable {
			require.Equal(t, "no-store", recorder.Header().Get("Cache-Control"))
		}
	}
	require.Equal(t, 1, audited)
	require.False(t, adminaccess.RouteAllowed(adminaccess.Policy{}, http.MethodPost, path))
}
