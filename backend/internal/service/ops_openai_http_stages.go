package service

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

// OpenAIHTTPStage names the request-level timings; forwarding and settlement
// phases have their own outcome and are attributed to the attempt that ran.
type OpenAIHTTPStage uint8

const (
	OpenAIStageAuthentication OpenAIHTTPStage = iota
	openAIStageKeyBillingAdmission
	OpenAIStageBodyRead
	OpenAIStageUserSlot
	OpenAIStageBillingAdmission
	OpenAIStageBalanceReservation
	OpenAIStageAccountSelection
	OpenAIStageAccountSlot
	openAIStageTerminalToUserRelease
	openAIStageUpstreamExchange
	openAIStageUpstreamResponseHeaders
	openAIStageUpstreamFirstOutput
	openAIStageTerminalToAccountRelease
	openAIStageSettlement
	openAIHTTPStageCount
)

const openAIRequestPhaseCount = openAIStageUpstreamExchange

var openAIHTTPStageNames = [openAIHTTPStageCount]string{
	"authentication", "api_key_billing_admission", "body_read", "user_slot_acquire", "billing_admission", "balance_reservation",
	"account_selection", "account_slot_acquire", "terminal_to_user_release",
	"upstream_exchange", "upstream_response_headers", "upstream_first_effective_output", "terminal_to_account_release", "settlement",
}

const (
	openAIHTTPChat uint8 = iota
	openAIHTTPResponses
	openAIHTTPIngressCount
)

const (
	openAIWireUnknown uint8 = iota
	openAIWireChatHTTP
	openAIWireResponsesHTTP
	openAIWireResponsesWS
	openAIWireMessagesHTTP
	openAIWireOtherHTTP
	openAIWireCount
)

const (
	openAIHTTPModeUnknown uint8 = iota
	openAIHTTPModeBuffered
	openAIHTTPModeStream
	openAIHTTPModeCount
)

const (
	openAIHTTPBodyUnknown uint8 = iota
	openAIHTTPBodySmall
	openAIHTTPBodyMedium
	openAIHTTPBodyLarge
	openAIHTTPBodyXL
	openAIHTTPBodyCount
)

var (
	openAIHTTPIngressNames = [openAIHTTPIngressCount]string{"chat_completions", "responses"}
	openAIWireNames        = [openAIWireCount]string{"unknown", "chat_http", "responses_http", "responses_ws", "messages_http", "other_http"}
	openAIHTTPModeNames    = [openAIHTTPModeCount]string{"unknown", "buffered", "stream"}
	openAIHTTPBodyNames    = [openAIHTTPBodyCount]string{"unknown", "le_16_kib", "le_64_kib", "le_256_kib", "gt_256_kib"}
)

// Metrics are bounded, process-local counters. Only the admin read performs
// aggregation. Each observation increments one bucket; no locks or I/O.
var openAIHTTPStageUpperMs = [...]float64{0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000, 120000, 600000}

const openAIHTTPStageBuckets = len(openAIHTTPStageUpperMs) + 1

type openAIHTTPStageLabels struct{ ingress, wire, mode, size uint8 }

type openAIHTTPStageHistogram [openAIHTTPStageBuckets]atomic.Uint64
type openAIHTTPStageCollector [openAIHTTPIngressCount][openAIWireCount][openAIHTTPModeCount][openAIHTTPBodyCount][openAIHTTPStageCount][2]openAIHTTPStageHistogram

var openAIHTTPStageMetrics openAIHTTPStageCollector

func (m *openAIHTTPStageCollector) observe(labels openAIHTTPStageLabels, stage OpenAIHTTPStage, ok bool, duration time.Duration) {
	if duration < 0 {
		return
	}
	ms := float64(duration) / float64(time.Millisecond)
	bucket := sort.Search(len(openAIHTTPStageUpperMs), func(i int) bool { return openAIHTTPStageUpperMs[i] >= ms })
	var outcome uint8
	if !ok {
		outcome = 1
	}
	m[labels.ingress][labels.wire][labels.mode][labels.size][stage][outcome][bucket].Add(1)
}

type OpenAIHTTPStageSeries struct {
	Ingress          string                         `json:"ingress"`
	UpstreamProtocol string                         `json:"upstream_protocol"`
	ClientMode       string                         `json:"client_mode"`
	RequestBody      string                         `json:"request_body"`
	Stage            string                         `json:"stage"`
	Outcome          string                         `json:"outcome"`
	Count            uint64                         `json:"count"`
	Counts           [openAIHTTPStageBuckets]uint64 `json:"bucket_counts"`
	P95UpperMs       *float64                       `json:"p95_upper_ms"`
	P99UpperMs       *float64                       `json:"p99_upper_ms"`
}

type OpenAIHTTPStageSnapshot struct {
	Scope         string                               `json:"scope"`
	BucketUpperMs [len(openAIHTTPStageUpperMs)]float64 `json:"bucket_upper_ms"`
	Series        []OpenAIHTTPStageSeries              `json:"series"`
}

func SnapshotOpenAIHTTPStages() OpenAIHTTPStageSnapshot { return openAIHTTPStageMetrics.snapshot() }

func (m *openAIHTTPStageCollector) snapshot() OpenAIHTTPStageSnapshot {
	out := OpenAIHTTPStageSnapshot{Scope: "process_lifetime", BucketUpperMs: openAIHTTPStageUpperMs, Series: make([]OpenAIHTTPStageSeries, 0)}
	for ingress := range m {
		for wire := range m[ingress] {
			for mode := range m[ingress][wire] {
				for size := range m[ingress][wire][mode] {
					for stage := range m[ingress][wire][mode][size] {
						for outcome := range m[ingress][wire][mode][size][stage] {
							h := &m[ingress][wire][mode][size][stage][outcome]
							var series OpenAIHTTPStageSeries
							for bucket := range h {
								series.Counts[bucket] = h[bucket].Load()
								series.Count += series.Counts[bucket]
							}
							if series.Count == 0 {
								continue
							}
							series.Ingress = openAIHTTPIngressNames[ingress]
							series.UpstreamProtocol = openAIWireNames[wire]
							series.ClientMode = openAIHTTPModeNames[mode]
							series.RequestBody = openAIHTTPBodyNames[size]
							series.Stage = openAIHTTPStageNames[stage]
							series.Outcome = "success"
							if outcome != 0 {
								series.Outcome = "failure"
							}
							series.P95UpperMs = series.quantileUpper(95)
							series.P99UpperMs = series.quantileUpper(99)
							out.Series = append(out.Series, series)
						}
					}
				}
			}
		}
	}
	return out
}

func (s *OpenAIHTTPStageSeries) quantileUpper(pct uint64) *float64 {
	rank := s.Count/100*pct + (s.Count%100*pct+99)/100
	var n uint64
	for i, upper := range openAIHTTPStageUpperMs {
		n += s.Counts[i]
		if n >= rank {
			return &upper
		}
	}
	return nil // overflow bucket, not a reliable finite percentile upper bound
}

type openAIHTTPStagesKey struct{}

type openAIHTTPAttemptStageTimes struct {
	receivedHeaders                               bool
	protocol                                      uint8
	sentAt, returnedAt, firstOutputAt, terminalAt time.Time
}

// OpenAIHTTPStages is used only from the HTTP request goroutine. Workers get
// a settlement observation by value, not this object or the Gin context.
type OpenAIHTTPStages struct {
	metrics           *openAIHTTPStageCollector
	labels            openAIHTTPStageLabels
	authStarted       time.Time
	keyBillingStarted time.Time
	seen              uint16
	request           [openAIRequestPhaseCount]time.Duration
	forwarding        bool
	forwardOK         bool
	attempt           openAIHTTPAttemptStageTimes
}

func BeginOpenAIHTTPStages(c *gin.Context) *OpenAIHTTPStages {
	if c == nil || c.Request == nil || c.Request.URL == nil || c.Request.Method != http.MethodPost {
		return nil
	}
	var ingress uint8
	switch c.Request.URL.Path {
	case "/v1/chat/completions", "/chat/completions":
		ingress = openAIHTTPChat
	case "/v1/responses", "/responses", "/backend-api/codex/responses",
		"/v1/responses/compact", "/responses/compact", "/backend-api/codex/responses/compact":
		ingress = openAIHTTPResponses
	default:
		return nil
	}
	m := &OpenAIHTTPStages{metrics: &openAIHTTPStageMetrics, labels: openAIHTTPStageLabels{ingress: ingress}, authStarted: time.Now(), forwardOK: true}
	c.Request = c.Request.WithContext(context.WithValue(c.Request.Context(), openAIHTTPStagesKey{}, m))
	return m
}

func openAIHTTPStagesFromContext(ctx context.Context) *OpenAIHTTPStages {
	if ctx == nil {
		return nil
	}
	m, _ := ctx.Value(openAIHTTPStagesKey{}).(*OpenAIHTTPStages)
	return m
}

func OpenAIHTTPStagesFromGin(c *gin.Context) *OpenAIHTTPStages {
	if c == nil || c.Request == nil {
		return nil
	}
	return openAIHTTPStagesFromContext(c.Request.Context())
}

func (m *OpenAIHTTPStages) Start() time.Time {
	if m == nil {
		return time.Time{}
	}
	return time.Now()
}

func (m *OpenAIHTTPStages) add(stage OpenAIHTTPStage, duration time.Duration) {
	m.request[stage] += duration
	m.seen |= 1 << stage
}

func (m *OpenAIHTTPStages) AddSince(stage OpenAIHTTPStage, start time.Time) {
	if m != nil && !start.IsZero() {
		m.add(stage, time.Since(start))
	}
}

func (m *OpenAIHTTPStages) FinishAuthentication() {
	if m != nil && m.seen&(1<<OpenAIStageAuthentication) == 0 {
		m.AddSince(OpenAIStageAuthentication, m.authStarted)
	}
}

func (m *OpenAIHTTPStages) BeginKeyBillingAdmission() {
	if m != nil {
		m.keyBillingStarted = m.Start()
	}
}

func (m *OpenAIHTTPStages) FinishKeyBillingAdmission() {
	if m != nil && !m.keyBillingStarted.IsZero() {
		m.AddSince(openAIStageKeyBillingAdmission, m.keyBillingStarted)
		m.keyBillingStarted = time.Time{}
	}
}

// BeginBodyRead is set by the first reader, typically a route middleware.
// Subsequent access to the pre-read body isn't another upload.
func (m *OpenAIHTTPStages) BeginBodyRead() time.Time {
	if m == nil || m.seen&(1<<OpenAIStageBodyRead) != 0 {
		return time.Time{}
	}
	return time.Now()
}

func (m *OpenAIHTTPStages) FinishBodyRead(start time.Time, n int, err error) {
	if start.IsZero() {
		return
	}
	m.AddSince(OpenAIStageBodyRead, start)
	if err == nil {
		m.setClientBodyBytes(n)
	}
}

func (m *OpenAIHTTPStages) setClientBodyBytes(n int) {
	if m == nil {
		return
	}
	switch {
	case n <= 16<<10:
		m.labels.size = openAIHTTPBodySmall
	case n <= 64<<10:
		m.labels.size = openAIHTTPBodyMedium
	case n <= 256<<10:
		m.labels.size = openAIHTTPBodyLarge
	default:
		m.labels.size = openAIHTTPBodyXL
	}
}

func (m *OpenAIHTTPStages) SetClientStream(stream bool) {
	if m != nil {
		m.labels.mode = openAIHTTPModeBuffered
		if stream {
			m.labels.mode = openAIHTTPModeStream
		}
	}
}

func (m *OpenAIHTTPStages) BeginAccountSelection() (time.Time, time.Duration) {
	if m == nil {
		return time.Time{}, 0
	}
	return time.Now(), m.request[OpenAIStageAccountSlot]
}

func (m *OpenAIHTTPStages) EndAccountSelection(start time.Time, slotBaseline time.Duration) {
	if m != nil {
		// Exclude concurrent-slot probes already charged to account_slot_acquire.
		m.add(OpenAIStageAccountSelection, time.Since(start)-(m.request[OpenAIStageAccountSlot]-slotBaseline))
	}
}

// OpenAI handlers can write queue pings before returning an admission error.
// At that point HTTP status 200 doesn't mean a generation succeeded.
func (m *OpenAIHTTPStages) EnterGenerationHandler() {
	if m != nil {
		m.forwardOK = false
	}
}

func (m *OpenAIHTTPStages) BeginForward() {
	if m != nil {
		m.forwarding = true
		m.attempt = openAIHTTPAttemptStageTimes{}
	}
}

func openAIHTTPWireProtocol(path string) uint8 {
	switch {
	case strings.HasSuffix(path, "/chat/completions"):
		return openAIWireChatHTTP
	case strings.HasSuffix(path, "/responses"), strings.HasSuffix(path, "/responses/compact"):
		return openAIWireResponsesHTTP
	case strings.HasSuffix(path, "/messages"):
		return openAIWireMessagesHTTP
	default:
		return openAIWireOtherHTTP
	}
}

func (m *OpenAIHTTPStages) beginUpstream(protocol uint8, sentAt time.Time) {
	if m == nil || !m.forwarding {
		return
	}
	if !m.attempt.sentAt.IsZero() {
		// A resend within one forwarding call supersedes the previous attempt.
		end := m.attempt.returnedAt
		if end.IsZero() {
			end = sentAt
		}
		m.publishAttempt(end, time.Time{}, false)
	}
	m.labels.wire = protocol
	m.attempt = openAIHTTPAttemptStageTimes{protocol: protocol, sentAt: sentAt}
}

// beginOpenAIHTTPExchange is called at the actual HTTP transport boundary,
// not while constructing, rewriting or compressing the upstream request.
func beginOpenAIHTTPExchange(req *http.Request) *OpenAIHTTPStages {
	m := openAIHTTPStagesFromContext(req.Context())
	if m == nil || !m.forwarding {
		return nil
	}
	m.beginUpstream(openAIHTTPWireProtocol(req.URL.Path), time.Now())
	return m
}

func (m *OpenAIHTTPStages) upstreamReturned(receivedHeaders bool) {
	if m != nil {
		m.attempt.returnedAt = time.Now()
		m.attempt.receivedHeaders = receivedHeaders
	}
}

func (m *OpenAIHTTPStages) markWSForward() {
	if m != nil && m.forwarding {
		// WS has its own metrics. Do not emit samples using the HTTP clocks.
		m.labels.wire = openAIWireResponsesWS
	}
}

func (m *OpenAIHTTPStages) wantsFirstOutput() bool {
	return m != nil && m.forwarding && !m.attempt.sentAt.IsZero() && m.attempt.firstOutputAt.IsZero()
}

func (m *OpenAIHTTPStages) firstOutput() {
	if m.wantsFirstOutput() {
		m.attempt.firstOutputAt = time.Now()
	}
}

func (m *OpenAIHTTPStages) observeResponsesOutput(payload, eventType string) {
	if m.wantsFirstOutput() && openAIStreamDataStartsVisibleOutput(payload, eventType) {
		m.firstOutput()
	}
}

func (m *OpenAIHTTPStages) terminal() {
	if m != nil && m.forwarding && !m.attempt.sentAt.IsZero() && m.attempt.terminalAt.IsZero() {
		m.attempt.terminalAt = time.Now()
	}
}

func (m *OpenAIHTTPStages) FinishForward(forwardEnd time.Time, ok, releasedAccountSlot bool) {
	if m == nil || !m.forwarding {
		return
	}
	var releasedAt time.Time
	if releasedAccountSlot && !m.attempt.terminalAt.IsZero() {
		releasedAt = time.Now()
	}
	m.publishAttempt(forwardEnd, releasedAt, ok)
	m.forwarding = false
	m.forwardOK = ok
}

func (m *OpenAIHTTPStages) publishAttempt(end, releasedAt time.Time, ok bool) {
	a := m.attempt
	if a.sentAt.IsZero() {
		return
	}
	l := m.labels
	l.wire = a.protocol
	exchangeEnd := end
	if !a.returnedAt.IsZero() {
		if a.receivedHeaders {
			m.metrics.observe(l, openAIStageUpstreamResponseHeaders, ok, a.returnedAt.Sub(a.sentAt))
		} else {
			exchangeEnd = a.returnedAt
		}
	}
	if !a.terminalAt.IsZero() {
		exchangeEnd = a.terminalAt
		if !releasedAt.IsZero() {
			m.metrics.observe(l, openAIStageTerminalToAccountRelease, ok, releasedAt.Sub(a.terminalAt))
		}
	}
	m.metrics.observe(l, openAIStageUpstreamExchange, ok, exchangeEnd.Sub(a.sentAt))
	if !a.firstOutputAt.IsZero() {
		m.metrics.observe(l, openAIStageUpstreamFirstOutput, ok, a.firstOutputAt.Sub(a.sentAt))
	}
}

func (m *OpenAIHTTPStages) UserSlotReleased() {
	if m != nil && !m.attempt.terminalAt.IsZero() {
		m.AddSince(openAIStageTerminalToUserRelease, m.attempt.terminalAt)
	}
}

func (m *OpenAIHTTPStages) FinishRequest(ok bool) {
	if m == nil {
		return
	}
	m.FinishAuthentication()
	m.FinishKeyBillingAdmission()
	for stage, duration := range m.request {
		if m.seen&(1<<stage) != 0 {
			m.metrics.observe(m.labels, OpenAIHTTPStage(stage), ok && m.forwardOK, duration)
		}
	}
}

// OpenAIHTTPSettlementObservation snapshots only fixed labels and timing.
// Its sample is published after RecordUsage returns, never at submission.
type OpenAIHTTPSettlementObservation struct {
	metrics  *openAIHTTPStageCollector
	labels   openAIHTTPStageLabels
	queuedAt time.Time
}

func (m *OpenAIHTTPStages) BeginSettlement() OpenAIHTTPSettlementObservation {
	if m == nil {
		return OpenAIHTTPSettlementObservation{}
	}
	return OpenAIHTTPSettlementObservation{metrics: m.metrics, labels: m.labels, queuedAt: time.Now()}
}

func (o OpenAIHTTPSettlementObservation) Finish(err error) {
	if o.metrics != nil {
		o.metrics.observe(o.labels, openAIStageSettlement, err == nil, time.Since(o.queuedAt))
	}
}
