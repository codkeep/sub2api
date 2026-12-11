package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
)

// OpenAIChatFields contains the lossless routing requirements of n and stop.
// It never holds the original body or the stop sequences.
type OpenAIChatFields struct {
	outputChoices int64
	stopSequences bool
}

// OutputChoices returns the requested number of choices for token reservation.
// Zero is the omitted/null default (one choice).
func (f OpenAIChatFields) OutputChoices() int64 { return f.outputChoices }

// RequiresNativeProtocol is true only for non-default n/stop semantics.
func (f OpenAIChatFields) RequiresNativeProtocol() bool {
	return f.outputChoices > 1 || f.stopSequences
}

func (f OpenAIChatFields) nativeParam() string {
	if f.outputChoices > 1 {
		return "n"
	}
	if f.stopSequences {
		return "stop"
	}
	return ""
}

func (f OpenAIChatFields) unsupportedError() *OpenAIChatFieldError {
	return &OpenAIChatFieldError{Param: f.nativeParam(), Code: "unsupported_parameter", Message: "This parameter requires a native Chat Completions route for the requested model. The configured protocol bridge cannot preserve it."}
}

type OpenAIChatFieldError struct {
	Param   string `json:"param"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *OpenAIChatFieldError) Error() string { return e.Param + ": " + e.Message }

// ParseOpenAIChatFields reads only top-level keys from the validated request.
// Absent/null/default-valued fields don't restrict ordinary bridge routing.
func ParseOpenAIChatFields(body []byte) (OpenAIChatFields, *OpenAIChatFieldError) {
	var fields OpenAIChatFields
	// Fast path for ordinary requests. Escaped keys still go through the
	// parsed path; neither path copies the entire body.
	if !bytes.Contains(body, []byte(`"n"`)) && !bytes.Contains(body, []byte(`"stop"`)) && !bytes.Contains(body, []byte(`\u`)) {
		return fields, nil
	}
	var fieldErr *OpenAIChatFieldError
	invalid := func(param, message string) bool {
		fieldErr = &OpenAIChatFieldError{Param: param, Code: "invalid_value", Message: message}
		return false
	}
	var seenN, seenStop, messages, input bool
	gjson.Parse(unsafe.String(unsafe.SliceData(body), len(body))).ForEach(func(key, v gjson.Result) bool {
		switch key.Str {
		case "messages":
			messages = true
		case "input":
			input = true
		case "n":
			if seenN {
				return invalid("n", "Declare n only once.")
			}
			seenN = true
			if v.Type != gjson.Null {
				n, err := strconv.ParseInt(v.Raw, 10, 64)
				if v.Type != gjson.Number || err != nil || n < 1 {
					return invalid("n", "n must be a positive integer or null.")
				}
				fields.outputChoices = n
			}
		case "stop":
			if seenStop {
				return invalid("stop", "Declare stop only once.")
			}
			seenStop = true
			switch {
			case v.Type == gjson.Null:
			case v.Type == gjson.String && v.Str != "":
				fields.stopSequences = true
			case v.IsArray():
				v.ForEach(func(_, item gjson.Result) bool {
					if item.Type != gjson.String || item.Str == "" {
						return invalid("stop", "stop must contain non-empty strings.")
					}
					fields.stopSequences = true
					return true
				})
				if fieldErr != nil {
					return false
				}
			default:
				return invalid("stop", "stop must be a non-empty string, an array of non-empty strings, or null.")
			}
		}
		return true
	})
	if fieldErr == nil && !messages && input && fields.nativeParam() != "" {
		fieldErr = &OpenAIChatFieldError{Param: fields.nativeParam(), Code: "unsupported_parameter", Message: "Use a Chat Completions request with messages for this parameter, not a Responses-shaped input."}
	}
	return fields, fieldErr
}

func WriteOpenAIChatFieldError(c *gin.Context, field *OpenAIChatFieldError) {
	MarkOpsClientBusinessLimited(c, OpsClientBusinessLimitedReasonLocalPolicyDenied)
	payload := gin.H{"error": gin.H{
		"type": "invalid_request_error", "param": field.Param, "code": field.Code, "message": field.Message,
	}}
	if !c.Writer.Written() {
		MarkResponseCommitted(c)
		c.JSON(http.StatusBadRequest, payload)
		return
	}
	// A concurrency wait may have committed SSE headers before selection.
	MarkOpsStreamErrorValue(c, OpsStreamError{ErrType: "invalid_request_error", Code: field.Code,
		Message: field.Message, IntendedStatus: http.StatusBadRequest, RequestScoped: true})
	if wire, err := json.Marshal(payload); err == nil {
		MarkResponseCommitted(c)
		_, _ = c.Writer.WriteString("event: error\ndata: " + string(wire) + "\n\n")
		c.Writer.Flush()
	}
}

// ErrOpenAIChatFieldsRouteChanged never represents an upstream attempt. A
// cold model directory, or a protocol change during selection, can invalidate
// the selected account. The handler may then choose another account.
var ErrOpenAIChatFieldsRouteChanged = errors.New("selected route cannot preserve native Chat fields")

type openAIChatFieldRequirementsKey struct{}

type openAIChatFieldRequirements struct {
	gateway *OpenAIGatewayService
	groupID *int64
}

func (s *OpenAIGatewayService) WithOpenAIChatFieldRequirements(ctx context.Context, groupID *int64, fields OpenAIChatFields) context.Context {
	if !fields.RequiresNativeProtocol() {
		return ctx
	}
	return context.WithValue(ctx, openAIChatFieldRequirementsKey{}, openAIChatFieldRequirements{gateway: s, groupID: groupID})
}

func openAIChatAccountFieldsBlocked(ctx context.Context, account *Account, requestedModel string) bool {
	req, ok := ctx.Value(openAIChatFieldRequirementsKey{}).(openAIChatFieldRequirements)
	if !ok {
		return false
	}
	native, known := req.gateway.openAIChatFieldsRoute(ctx, req.groupID, account, requestedModel)
	return known && !native
}

func (s *OpenAIGatewayService) openAIChatFieldsRoute(ctx context.Context, groupID *int64, account *Account, requestedModel string) (native, known bool) {
	if account.Platform == PlatformGrok {
		// Real n/stop demands keep Grok on the native fallback, not its
		// optional Responses bridge.
		return true, true
	}
	var routingModel string
	if account.routesByModel() {
		if openAICompositePoolActive(ctx) {
			attemptCtx := WithResolvedTargetPlatform(ctx, account.Platform)
			if mapping := s.CompositePoolAttemptChannelMapping(attemptCtx, groupID, requestedModel); mapping.Mapped {
				requestedModel = mapping.MappedModel
			}
		}
		routingModel = normalizeOpenAIModelForUpstream(account, resolveOpenAIForwardModel(account, strings.TrimSpace(requestedModel), ""))
	}
	base := s.modelProtocolCatalogBaseURL(account, routingModel)
	var catalog []string
	if base != "" {
		// Never initiate or wait for a catalog request in the candidate loop.
		// Let the selected account resolve a cold catalog as it normally did.
		var ready bool
		catalog, ready = upstreamModelProtocols.peekFresh(modelProtocolCatalogKey(account, buildOpenAIModelsURL(base)), routingModel, time.Now())
		if !ready {
			if rules, configured := account.configuredProtocolRules(); configured {
				if set, matched := matchProtocolRuleSet(routingModel, rules); matched {
					for _, protocol := range set {
						if protocol == APIProtocolChatCompletions {
							return true, true
						}
					}
					return false, true
				}
			}
			return false, false
		}
	}
	return resolveUpstreamProtocol(account, APIProtocolChatCompletions, routingModel, catalog) == APIProtocolChatCompletions, true
}

// DiagnoseOpenAIChatAvailability shares the persistent candidate query with
// the existing no-account diagnosis. Only a proven bridge-only pool is a
// parameter error; an unresolved or cooling native route is not.
func (s *OpenAIGatewayService) DiagnoseOpenAIChatAvailability(ctx context.Context, groupID *int64, requestedModel, platform string, fields OpenAIChatFields) (ModelAvailabilityDiagnosis, *OpenAIChatFieldError) {
	diagnosis := s.diagnoseModelAvailabilityForPlatform(ctx, groupID, requestedModel, platform, fields.RequiresNativeProtocol())
	if diagnosis.chatBridgeOnly {
		return diagnosis, fields.unsupportedError()
	}
	return diagnosis, nil
}
