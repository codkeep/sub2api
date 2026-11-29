package service

import (
	"fmt"
	"runtime"
	"strings"
	"testing"
)

func BenchmarkEnsureGeminiChatThoughtSignatures(b *testing.B) {
	for _, turns := range []int{1, 32} {
		var history strings.Builder
		_, _ = history.WriteString(`{"model":"gemini-4-neon","messages":[`)
		for i := 0; i < turns; i++ {
			if i > 0 {
				_ = history.WriteByte(',')
			}
			fmt.Fprintf(&history, `{"role":"assistant","tool_calls":[{"id":"call_%d","type":"function","function":{"name":"shell","arguments":"{}"}}]},{"role":"tool","tool_call_id":"call_%d","content":"%s"}`, i, i, strings.Repeat("x", 32<<10))
		}
		_, _ = history.WriteString(`]}`)
		body := []byte(history.String())
		for _, aiStudio := range []bool{false, true} {
			account := aiStudioOpenAIAccount()
			if !aiStudio {
				account.Credentials["base_url"] = "https://api.openai.com/v1"
			}
			b.Run(fmt.Sprintf("turns_%d/aistudio_%t", turns, aiStudio), func(b *testing.B) {
				b.ReportAllocs()
				b.SetBytes(int64(len(body)))
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					runtime.KeepAlive(ensureGeminiChatThoughtSignatures(account, body))
				}
			})
		}
	}
}
