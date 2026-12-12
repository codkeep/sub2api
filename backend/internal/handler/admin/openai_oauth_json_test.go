package admin

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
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

func TestOpenAIBatchOAuthJSONFailureFormats(t *testing.T) {
	for _, structured := range []bool{true, false} {
		t.Run(map[bool]string{true: "structured", false: "zip"}[structured], func(t *testing.T) {
			result := &service.OpenAIBatchOAuthResult{
				Total: 1, Failed: 1,
				Successes: []service.OpenAIBatchOAuthSuccess{},
				Failures: []service.OpenAIBatchOAuthFailure{{
					Line: 1, Email: "fixture@example.test",
					Code:    "OPENAI_BATCH_OAUTH_CLOUDFLARE_CHALLENGE",
					Message: "OpenAI HTTP session was challenged by Cloudflare",
				}},
			}
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			writeOpenAIBatchOAuthJSON(c, result, structured)
			require.Equal(t, http.StatusOK, recorder.Code)
			var actual service.OpenAIBatchOAuthResult
			if structured {
				var envelope struct {
					Data service.OpenAIBatchOAuthResult `json:"data"`
				}
				require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &envelope))
				actual = envelope.Data
			} else {
				archive, err := zip.NewReader(bytes.NewReader(recorder.Body.Bytes()), int64(recorder.Body.Len()))
				require.NoError(t, err)
				require.Len(t, archive.File, 1)
				require.Equal(t, "manifest.json", archive.File[0].Name)
				reader, err := archive.File[0].Open()
				require.NoError(t, err)
				data, err := io.ReadAll(reader)
				require.NoError(t, err)
				require.NoError(t, reader.Close())
				require.NoError(t, json.Unmarshal(data, &actual))
			}
			require.Equal(t, *result, actual)
			require.Zero(t, actual.Succeeded)
		})
	}
}
