package service

import "github.com/tidwall/gjson"

// openAIChatSSEDoneFrame accepts only a blank-line-terminated event whose
// sole data field is [DONE]. A [DONE] line inside multiline data isn't an event.
type openAIChatSSEDoneFrame uint8

const (
	chatSSEFrameEmpty openAIChatSSEDoneFrame = iota
	chatSSEFrameDone
	chatSSEFrameOther
)

func (f *openAIChatSSEDoneFrame) observe(line, trimmedPayload string, isData bool) bool {
	if line == "" {
		done := *f == chatSSEFrameDone
		*f = chatSSEFrameEmpty
		return done
	}
	if isData || line == "data" {
		if *f == chatSSEFrameEmpty && trimmedPayload == "[DONE]" {
			*f = chatSSEFrameDone
		} else {
			*f = chatSSEFrameOther
		}
	}
	return false
}

// Only the first meaningful delta should influence TTFT/account scheduling.
// In particular, whitespace in real content counts; role/index/usage and
// empty tool skeletons do not. ForEach avoids allocating a slice of choices.
func openAIChatChunkHasEffectiveOutput(payload string) bool {
	seen := false
	choices := gjson.Get(payload, "choices")
	if !choices.IsArray() {
		return false
	}
	choices.ForEach(func(_, choice gjson.Result) bool {
		choice.Get("delta").ForEach(func(key, value gjson.Result) bool {
			switch key.Str {
			case "content", "refusal", "reasoning", "reasoning_content", "thinking":
				seen = nonemptyChatSSEString(value)
			case "audio":
				seen = nonemptyChatSSEString(value.Get("data")) || nonemptyChatSSEString(value.Get("transcript"))
			case "function_call":
				seen = chatSSEFunctionHasOutput(value)
			case "tool_calls":
				if value.IsArray() {
					value.ForEach(func(_, tool gjson.Result) bool {
						seen = nonemptyChatSSEString(tool.Get("id")) || chatSSEFunctionHasOutput(tool.Get("function")) ||
							nonemptyChatSSEString(tool.Get("custom.name")) || nonemptyChatSSEString(tool.Get("custom.input"))
						return !seen
					})
				}
			case "reasoning_details":
				if value.IsArray() {
					value.ForEach(func(_, detail gjson.Result) bool {
						seen = nonemptyChatSSEString(detail.Get("text")) || nonemptyChatSSEString(detail.Get("summary"))
						return !seen
					})
				}
			}
			return !seen
		})
		return !seen
	})
	return seen
}

func nonemptyChatSSEString(value gjson.Result) bool {
	return value.Type == gjson.String && value.Str != ""
}

func chatSSEFunctionHasOutput(value gjson.Result) bool {
	return nonemptyChatSSEString(value.Get("name")) || nonemptyChatSSEString(value.Get("arguments"))
}
