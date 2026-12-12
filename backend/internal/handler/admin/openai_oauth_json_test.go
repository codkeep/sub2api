package admin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestOpenAIBatchOAuthJSONResultFormats(t *testing.T) {
	result := &service.OpenAIBatchOAuthResult{
		Total: 1, Succeeded: 1,
		Successes: []service.OpenAIBatchOAuthSuccess{{
			Line: 1, Filename: "fixture.json",
			Data: &service.OpenAIOAuthExportPayload{Type: "sub2api-data", Version: 1},
		}},
		Failures: []service.OpenAIBatchOAuthFailure{},
	}

	t.Run("structured", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		writeOpenAIBatchOAuthJSON(c, result, true)

		require.Equal(t, http.StatusOK, recorder.Code)
		require.Empty(t, recorder.Header().Get("Content-Disposition"))
		var envelope struct {
			Code int                            `json:"code"`
			Data service.OpenAIBatchOAuthResult `json:"data"`
		}
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &envelope))
		require.Zero(t, envelope.Code)
		require.Equal(t, *result, envelope.Data)
	})

	t.Run("attachment", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		writeOpenAIBatchOAuthJSON(c, result, false)

		require.Equal(t, http.StatusOK, recorder.Code)
		require.Equal(t, `attachment; filename="fixture.json"`, recorder.Header().Get("Content-Disposition"))
		var payload service.OpenAIOAuthExportPayload
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &payload))
		require.Equal(t, *result.Successes[0].Data, payload)
	})
}
