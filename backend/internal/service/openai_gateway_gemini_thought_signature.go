package service

import (
	"net/url"
	"strings"

	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

const geminiAIStudioHost = "generativelanguage.googleapis.com"

// targetsGeminiAIStudio reports whether the account's Chat Completions
// upstream is Google AI Studio's OpenAI-compatible endpoint.
func targetsGeminiAIStudio(account *Account) bool {
	if account == nil {
		return false
	}
	u, err := url.Parse(strings.TrimSpace(account.GetOpenAIBaseURL()))
	if err != nil {
		return false
	}
	return strings.EqualFold(u.Hostname(), geminiAIStudioHost)
}

// ensureGeminiChatThoughtSignatures gives every replayed assistant tool call a
// Gemini thought signature before the request goes to AI Studio.
//
// Gemini returns the signature in tool_calls[].extra_content.google, but the
// Responses items Codex keeps have no place for it, so history comes back
// without one and AI Studio answers 400 "Function call is missing a
// thought_signature in functionCall parts". Missing signatures get the
// documented skip_thought_signature_validator value, the same one the native
// Gemini path uses. The "__thought__<signature>" suffix that Unity's LiteLLM
// puts in call ids is deliberately not reused: it comes from a different
// Google backend and AI Studio rejects it as "Corrupted thought signature".
// Existing signatures are kept, and other upstreams get the body unchanged.
func ensureGeminiChatThoughtSignatures(account *Account, body []byte) []byte {
	if !targetsGeminiAIStudio(account) {
		return body
	}
	messages := gjson.GetBytes(body, "messages")
	if !messages.IsArray() {
		return body
	}
	// Patch each tool call locally, then copy the request once. Rewriting the
	// complete history for every missing signature grows with body size * calls.
	type callPatch struct {
		start, end int
		body       []byte
	}
	var patches []callPatch
	size := len(body)
	failed := false
	messages.ForEach(func(_, msg gjson.Result) bool {
		if msg.Get("role").String() != "assistant" {
			return true
		}
		calls := msg.Get("tool_calls")
		if !calls.IsArray() {
			return true
		}
		calls.ForEach(func(_, call gjson.Result) bool {
			if call.Get("extra_content.google.thought_signature").String() != "" {
				return true
			}
			next, err := sjson.SetBytes([]byte(call.Raw), "extra_content.google.thought_signature", geminiDummyThoughtSignature)
			if err != nil {
				failed = true
				return false
			}
			patches = append(patches, callPatch{start: call.Index, end: call.Index + len(call.Raw), body: next})
			size += len(next) - len(call.Raw)
			return true
		})
		return !failed
	})
	if failed || len(patches) == 0 {
		return body
	}
	updated := make([]byte, 0, size)
	pos := 0
	for _, patch := range patches {
		updated = append(updated, body[pos:patch.start]...)
		updated = append(updated, patch.body...)
		pos = patch.end
	}
	return append(updated, body[pos:]...)
}
