package service

import (
	"bytes"
	"testing"

	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

func aiStudioOpenAIAccount() *Account {
	return &Account{
		Platform: PlatformOpenAI,
		Type:     AccountTypeAPIKey,
		Credentials: map[string]any{
			"api_key":  "sk-test",
			"base_url": "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
		},
	}
}

// Codex history comes back through the Responses bridge without Gemini's
// extra_content.google.thought_signature, and AI Studio rejects any replayed
// function call that has none with 400 "Function call is missing a
// thought_signature in functionCall parts".
func TestEnsureGeminiChatThoughtSignatures_FillsMissing(t *testing.T) {
	body := []byte(`{"model":"gemini-4-neon","messages":[` +
		`{"role":"user","content":"run"},` +
		`{"role":"assistant","tool_calls":[` +
		`{"id":"call_a","type":"function","function":{"name":"exec_command","arguments":"{}"}},` +
		`{"id":"call_b","type":"function","function":{"name":"exec_command","arguments":"{}"}}]},` +
		`{"role":"tool","tool_call_id":"call_a","content":"ok"},` +
		`{"role":"tool","tool_call_id":"call_b","content":"ok"}]}`)

	out := ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), body)

	calls := gjson.GetBytes(out, "messages.1.tool_calls")
	require.Len(t, calls.Array(), 2)
	for _, call := range calls.Array() {
		require.Equal(t, geminiDummyThoughtSignature, call.Get("extra_content.google.thought_signature").String())
	}
	require.Equal(t, "call_a", calls.Get("0.id").String())
	require.Equal(t, "call_a", gjson.GetBytes(out, "messages.2.tool_call_id").String())
}

// Unity's LiteLLM carries a signature in the call id, but it was issued by a
// different Google backend: AI Studio rejects it with 400 "Corrupted thought
// signature" (INVALID_THOUGHT_SIGNATURE). Such a call gets the placeholder and
// keeps the id it was answered under.
func TestEnsureGeminiChatThoughtSignatures_IgnoresLiteLLMIDSuffix(t *testing.T) {
	body := []byte(`{"model":"gemini-4-neon","messages":[` +
		`{"role":"assistant","tool_calls":[{"id":"call_a__thought__REALSIG","type":"function","function":{"name":"x","arguments":"{}"}}]},` +
		`{"role":"tool","tool_call_id":"call_a__thought__REALSIG","content":"ok"}]}`)

	out := ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), body)

	require.Equal(t, geminiDummyThoughtSignature, gjson.GetBytes(out, "messages.0.tool_calls.0.extra_content.google.thought_signature").String())
	require.Equal(t, "call_a__thought__REALSIG", gjson.GetBytes(out, "messages.0.tool_calls.0.id").String())
}

func TestEnsureGeminiChatThoughtSignatures_KeepsExistingAndOtherUpstreams(t *testing.T) {
	withSig := []byte(`{"model":"gemini-4-neon","messages":[{"role":"assistant","tool_calls":[{"id":"call_a","type":"function","function":{"name":"x","arguments":"{}"},"extra_content":{"google":{"thought_signature":"REAL"}}}]}]}`)
	require.Equal(t, string(withSig), string(ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), withSig)))

	noCalls := []byte(`{"model":"gemini-4-neon","messages":[{"role":"user","content":"hi"}]}`)
	require.Equal(t, string(noCalls), string(ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), noCalls)))

	other := &Account{Platform: PlatformOpenAI, Type: AccountTypeAPIKey, Credentials: map[string]any{
		"api_key": "sk-test", "base_url": "https://uai-litellm.internal.unity.com:8443",
	}}
	missing := []byte(`{"model":"gemini-4-neon","messages":[{"role":"assistant","tool_calls":[{"id":"call_a","type":"function","function":{"name":"x","arguments":"{}"}}]}]}`)
	require.Equal(t, string(missing), string(ensureGeminiChatThoughtSignatures(other, missing)))
}

func TestEnsureGeminiChatThoughtSignatures_PreservesHistoryAndInput(t *testing.T) {
	// Multiple messages and calls exercise absolute offsets after nested Get and
	// ForEach. Existing provider metadata and large tool results must survive.
	body := []byte(` {"custom":{"preserve":true},"messages":[
		{"role":"user","content":"quoted \\\"text\\\""},
		{"role":"assistant","tool_calls":[
			{"id":"a","function":{"name":"first","arguments":"{}"},"extra_content":{"google":{"keep":1},"other":true}},
			{"id":"b","extra_content":{"google":{"thought_signature":"REAL"}}}]},
		{"role":"tool","tool_call_id":"a","content":"RESULT"},
		{"role":"assistant","tool_calls":[{"id":"c","extra_content":{"google":{"thought_signature":null}}}]},
		{"role":"tool","tool_call_id":"c","content":"done"}],"stream":true} `)
	body = bytes.ReplaceAll(body, []byte("RESULT"), bytes.Repeat([]byte("x"), 1<<20))
	original := bytes.Clone(body)
	out := ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), body)

	require.Equal(t, original, body, "must not mutate the input shared by other request stages")
	require.True(t, gjson.ValidBytes(out))
	require.Equal(t, geminiDummyThoughtSignature, gjson.GetBytes(out, "messages.1.tool_calls.0.extra_content.google.thought_signature").String())
	require.Equal(t, "REAL", gjson.GetBytes(out, "messages.1.tool_calls.1.extra_content.google.thought_signature").String())
	require.Equal(t, geminiDummyThoughtSignature, gjson.GetBytes(out, "messages.3.tool_calls.0.extra_content.google.thought_signature").String())
	require.Equal(t, int64(1), gjson.GetBytes(out, "messages.1.tool_calls.0.extra_content.google.keep").Int())
	require.True(t, gjson.GetBytes(out, "messages.1.tool_calls.0.extra_content.other").Bool())
	require.Equal(t, gjson.GetBytes(body, "messages.0").Raw, gjson.GetBytes(out, "messages.0").Raw)
	require.Equal(t, gjson.GetBytes(body, "messages.2").Raw, gjson.GetBytes(out, "messages.2").Raw)
	require.Equal(t, gjson.GetBytes(body, "custom").Raw, gjson.GetBytes(out, "custom").Raw)
	require.True(t, gjson.GetBytes(out, "stream").Bool())
	require.Equal(t, out, ensureGeminiChatThoughtSignatures(aiStudioOpenAIAccount(), out), "repeated processing is idempotent")
}
