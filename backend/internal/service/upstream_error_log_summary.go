package service

import "strconv"

// summarizeUpstreamErrorBodyForLog never includes arbitrary text supplied by the
// upstream, which may echo prompts, instructions, or credentials even on error.
func summarizeUpstreamErrorBodyForLog(body []byte, maxBytes int) string {
	if len(body) == 0 {
		return ""
	}
	summary := "body_bytes=" + strconv.Itoa(len(body))
	// Bound the work done for diagnostic classification, independent of the
	// body read limit or deployment configuration.
	root := parseRawJSONView(body[:min(len(body), 8*1024)])
classify:
	for _, path := range [...]string{"error.code", "error.type", "error.status", "type"} {
		switch kind := root.Get(path).Str; kind {
		case "context_length_exceeded", "missing_required_parameter", "invalid_request_error",
			"authentication_error", "invalid_api_key", "permission_error", "not_found_error", "model_not_found",
			"rate_limit_exceeded", "rate_limit_error", "insufficient_quota", "overloaded_error", "server_error", "api_error",
			"INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND", "RESOURCE_EXHAUSTED", "UNAVAILABLE", "DEADLINE_EXCEEDED", "INTERNAL":
			summary += " category=" + kind
			break classify
		}
	}
	if maxBytes > 0 && len(summary) > maxBytes {
		summary = summary[:maxBytes]
	}
	return summary
}
