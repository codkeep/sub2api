package handler

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/ip"
	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/Wei-Shaw/sub2api/internal/pkg/openai_compat"
	middleware2 "github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"go.uber.org/zap"
)

// ChatCompletions handles OpenAI Chat Completions API requests.
// POST /v1/chat/completions
func (h *OpenAIGatewayHandler) ChatCompletions(c *gin.Context) {
	streamStarted := false
	defer h.recoverResponsesPanic(c, &streamStarted)

	requestStart := time.Now()
	stages := service.OpenAIHTTPStagesFromGin(c)
	stages.EnterGenerationHandler()

	apiKey, ok := middleware2.GetAPIKeyFromContext(c)
	if !ok {
		h.errorResponse(c, http.StatusUnauthorized, "authentication_error", "Invalid API key")
		return
	}

	subject, ok := middleware2.GetAuthSubjectFromContext(c)
	if !ok {
		h.errorResponse(c, http.StatusInternalServerError, "api_error", "User context not found")
		return
	}
	reqLog := requestLogger(
		c,
		"handler.openai_gateway.chat_completions",
		zap.Int64("user_id", subject.UserID),
		zap.Int64("api_key_id", apiKey.ID),
		zap.Any("group_id", apiKey.GroupID),
	)

	if !h.ensureResponsesDependencies(c, reqLog) {
		return
	}

	bodyReadStarted := stages.BeginBodyRead()
	body, err := readLenientJSONRequestBodyWithPrealloc(c.Request, h.cfg)
	stages.FinishBodyRead(bodyReadStarted, len(body), err)
	if err != nil {
		if handleRequestBodyReadError(c, reqLog, err) {
			return
		}
		status, message := requestBodyReadFailure(reqLog, c.Request, err)
		h.errorResponse(c, status, "invalid_request_error", message)
		return
	}
	if len(body) == 0 {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", "Request body is empty")
		return
	}

	if !gjson.ValidBytes(body) {
		logRequestBodyParseFailure(reqLog, body, nil)
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", "Failed to parse request body")
		return
	}

	modelResult := gjson.GetBytes(body, "model")
	if !modelResult.Exists() || modelResult.Type != gjson.String || modelResult.String() == "" {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", "model is required")
		return
	}
	reqModel := modelResult.String()
	if h.gatewayService != nil {
		if enrichedBody, skillErr := h.gatewayService.ApplyGroupDefaultSkills(c.Request.Context(), apiKey.Group, "chat_completions", reqModel, body); skillErr != nil {
			if skillErr == service.ErrModelSkillsBudgetExceeded {
				h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", skillErr.Error())
				return
			}
			reqLog.Warn("openai.chat_completions_default_skills_injection_failed", zap.Error(skillErr))
		} else {
			body = enrichedBody
		}
	}
	ensureCompositeTargetPlatform(c, apiKey, reqModel)
	if !openAICompatibleTextTargetAllowed(c, apiKey, reqModel) {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", "Model is not supported by this OpenAI-compatible endpoint for composite groups")
		return
	}
	if cappedBody, changed, err := applyOpenAIReasoningEffortPolicyForRequest(c, apiKey, body); err != nil {
		respondOpenAIReasoningEffortPolicyError(c, err, h.errorResponse)
		return
	} else if changed {
		body = cappedBody
	}
	reqStream, ok := parseOpenAICompatibleStream(body)
	if !ok {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", invalidStreamFieldTypeMessage)
		return
	}
	stages.SetClientStream(reqStream)
	if _, err := service.ValidateOpenAIServiceTierField(body); err != nil {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", err.Error())
		return
	}
	var chatFields service.OpenAIChatFields
	// The ingress hint survives lenient string normalization, composite model
	// mapping, Skills injection into messages, and reasoning-effort rewriting:
	// none can add a top-level n or stop. If present or not checked at ingress,
	// parse here so existing validation order and Responses-shape detection stay intact.
	if !middleware2.OpenAIChatFieldsAbsentAtIngress(c) {
		var fieldErr *service.OpenAIChatFieldError
		chatFields, fieldErr = service.ParseOpenAIChatFields(body)
		if fieldErr != nil {
			service.WriteOpenAIChatFieldError(c, fieldErr)
			return
		}
	}
	if service.IsGPTImageGenerationModel(reqModel) {
		h.errorResponse(c, http.StatusBadRequest, "invalid_request_error", "This model is not supported on the Chat Completions endpoint")
		return
	}

	reqLog = reqLog.With(zap.String("model", reqModel), zap.Bool("stream", reqStream))

	setOpsRequestContext(c, reqModel, reqStream)
	setOpsEndpointContext(c, "", int16(service.RequestTypeFromLegacy(reqStream, false)))

	if decision := h.checkSecurityAudit(c, reqLog, apiKey, subject, service.ContentModerationProtocolOpenAIChat, reqModel, body); decision != nil && !decision.AllowNextStage {
		h.openAISecurityAuditError(c, decision)
		return
	}
	if h.rejectIfCyberSessionBlocked(c, apiKey, body, reqModel, cyberBlockFormatChat) {
		return
	}

	// 解析渠道级模型映射
	channelMapping, _ := h.gatewayService.ResolveChannelMappingAndRestrict(c.Request.Context(), apiKey.GroupID, reqModel)
	// composite 账号池请求：composite 作用域的渠道查找会跨平台行匹配（无 resolved
	// 平台），映射/限制不可靠。canonical body 保持公开模型、选号也用公开模型；
	// 平台作用域映射/限制在账号选定后按选中平台解析，非池请求保持原语义。
	if compositePoolAttemptPolicyApplies(c, apiKey) {
		channelMapping = service.ChannelMappingResult{MappedModel: reqModel}
	}
	forwardModel := openAIChannelForwardModel(channelMapping, reqModel)

	if h.errorPassthroughService != nil {
		service.BindErrorPassthroughService(c, h.errorPassthroughService)
	}

	subscription, _ := middleware2.GetSubscriptionFromContext(c)
	requestPlatform := openAICompatibleRequestPlatform(c.Request.Context(), apiKey)

	service.SetOpsLatencyMs(c, service.OpsAuthLatencyMsKey, time.Since(requestStart).Milliseconds())
	routingStart := time.Now()

	stageStarted := stages.Start()
	userReleaseFunc, acquired := h.acquireResponsesUserSlot(c, subject.UserID, subject.Concurrency, reqStream, &streamStarted, reqLog)
	stages.AddSince(service.OpenAIStageUserSlot, stageStarted)
	if !acquired {
		return
	}
	if userReleaseFunc != nil {
		defer func() {
			userReleaseFunc()
			// Cancellation may already have released the slot via AfterFunc.
			if stages != nil && c.Request.Context().Err() == nil {
				stages.UserSlotReleased()
			}
		}()
	}

	stageStarted = stages.Start()
	billingErr := h.billingCacheService.CheckBillingEligibility(c.Request.Context(), apiKey.User, apiKey, apiKey.Group, subscription, service.QuotaPlatform(c.Request.Context(), apiKey))
	stages.AddSince(service.OpenAIStageBillingAdmission, stageStarted)
	if err := billingErr; err != nil {
		reqLog.Info("openai_chat_completions.billing_eligibility_check_failed", zap.Error(err))
		status, code, message, retryAfter := mappedBillingErrorDetails(c, err)
		if retryAfter > 0 {
			c.Header("Retry-After", strconv.Itoa(retryAfter))
		}
		h.writeOpenAIBillingError(c, status, code, message, streamStarted)
		return
	}

	// 余额模式在途预留：防止并发请求在预检时看到同一份余额而集体透支。
	stageStarted = stages.Start()
	inflightRelease, err := reserveTextInflightBalance(c, h.billingCacheService, h.gatewayService, apiKey, subscription, reqModel, body, chatFields.OutputChoices())
	stages.AddSince(service.OpenAIStageBalanceReservation, stageStarted)
	if err != nil {
		reqLog.Info("openai_chat_completions.inflight_reservation_rejected", zap.Error(err))
		status, code, message, retryAfter := mappedBillingErrorDetails(c, err)
		if retryAfter > 0 {
			c.Header("Retry-After", strconv.Itoa(retryAfter))
		}
		h.writeOpenAIBillingError(c, status, code, message, streamStarted)
		return
	}
	defer inflightRelease()

	sessionHash := h.gatewayService.GenerateSessionHash(c, body)
	promptCacheKey := h.gatewayService.ExtractSessionID(c, body)

	maxAccountSwitches := h.maxAccountSwitches
	switchCount := 0
	profitVetoCount := 0
	chatRouteVetoes := 0
	failedAccountIDs := make(map[int64]struct{})
	sameAccountRetryCount := make(map[int64]int)
	var lastFailoverErr *service.UpstreamFailoverError
	var oauth429FailoverState service.OpenAIOAuth429FailoverState

	// 分组利润控制：chat completions 文本入口请求级装门并固定 pricingAt。
	ccPricingCtx, pricingAt := h.gatewayService.WithOpenAIRequestPricingContext(c.Request.Context(), apiKey.GroupID)
	ccPricingCtx = h.gatewayService.WithOpenAIChatFieldRequirements(ccPricingCtx, apiKey.GroupID, chatFields)
	c.Request = c.Request.WithContext(ccPricingCtx)

	// composite 账号池 per-attempt 平台策略状态：被配额/渠道限制拒绝的平台记入
	// deniedPlatforms，重选时以 filtered candidate ctx 传 selector 做整平台 mask；
	// 原请求 ctx 的候选池 immutable，不把选中账号写回。非池请求恒不生效。
	poolDenials := newCompositePoolPlatformDenials()
	var lastPolicyFailure compositePoolAttemptPolicyFailure
	selectionCtx := c.Request.Context()
	startCompositeAccountRetryBudget(c, h.cfg, compositePoolAttemptPolicyApplies(c, apiKey))

	writeNoAccount := func(selectionErr error) {
		switch {
		case lastFailoverErr != nil:
			h.handleFailoverExhausted(c, lastFailoverErr, streamStarted)
			return
		case lastPolicyFailure.denied():
			respondCompositePoolAttemptPolicyFailure(c, lastPolicyFailure, func(cc *gin.Context, status int, code, message string) {
				h.handleStreamingAwareError(cc, status, code, message, streamStarted)
			})
			return
		case chatRouteVetoes > 0:
			markOpsRoutingCapacityLimited(c)
			h.handleStreamingAwareError(c, http.StatusServiceUnavailable, "api_error", "No compatible Chat Completions route is available right now", streamStarted)
			return
		case len(failedAccountIDs) > 0:
			h.handleStreamingAwareError(c, http.StatusBadGateway, "api_error", "Upstream request failed", streamStarted)
			return
		}
		var cls noAccountErrorClassification
		if chatFields.RequiresNativeProtocol() && (selectionErr == nil || errors.Is(selectionErr, service.ErrNoAvailableAccounts)) {
			diagnosis, field := h.gatewayService.DiagnoseOpenAIChatAvailability(selectionCtx, apiKey.GroupID, forwardModel, requestPlatform, chatFields)
			if field != nil {
				service.WriteOpenAIChatFieldError(c, field)
				return
			}
			cls = markNoAccountClassification(c, classifyModelAvailability(diagnosis, reqModel))
		} else {
			cls = classifyOpenAICompatibleNoAccountErrorFromGin(c, h.gatewayService, apiKey, forwardModel, reqModel)
		}
		cls = classifySelectionFailureError(selectionErr, cls)
		if !cls.ModelNotFound {
			if selectionErr == nil {
				markOpsRoutingCapacityLimited(c)
			} else {
				markOpsRoutingCapacityLimitedIfNoAvailable(c, selectionErr)
			}
		}
		h.handleStreamingAwareError(c, cls.Status, cls.ErrType, cls.Message, streamStarted)
	}

	writeBudgetExhausted := func(lastErr *service.UpstreamFailoverError) {
		if failoverClientGone(c) {
			return
		}
		markOpsRoutingCapacityLimited(c)
		if lastErr != nil {
			h.handleFailoverExhausted(c, lastErr, streamStarted)
			return
		}
		h.handleStreamingAwareErrorWithCode(c, http.StatusServiceUnavailable, "api_error", compositeAccountRetryBudgetCode, compositeAccountRetryBudgetMessage, streamStarted, false)
	}

	for {
		if compositeAccountRetryExpired(c) {
			writeBudgetExhausted(lastFailoverErr)
			return
		}
		if failoverClientGone(c) {
			return
		}
		reqLog.Debug("openai_chat_completions.account_selecting", zap.Int("excluded_account_count", len(failedAccountIDs)))
		selectStarted, slotBaseline := stages.BeginAccountSelection()
		boundedCtx, cancelSelection := compositeAccountRetryContext(c, selectionCtx)
		selection, scheduleDecision, err := h.gatewayService.SelectAccountWithSchedulerForCapability(
			boundedCtx,
			apiKey.GroupID,
			"",
			sessionHash,
			forwardModel,
			failedAccountIDs,
			service.OpenAIUpstreamTransportAny,
			service.OpenAIEndpointCapabilityChatCompletions,
			false,
			false,
			true,
			requestPlatform,
		)
		cancelSelection()
		if compositeAccountRetryExpired(c) {
			if release := selectionReleaseFunc(selection); release != nil {
				release()
			}
			writeBudgetExhausted(lastFailoverErr)
			return
		}
		stages.EndAccountSelection(selectStarted, slotBaseline)
		if err != nil {
			if failoverClientGone(c) {
				reqLog.Info("openai_chat_completions.account_select_aborted_client_disconnected", zap.Error(err))
				return
			}
			reqLog.Warn("openai_chat_completions.account_select_failed",
				zap.Error(openAICompatibleSelectionErrorForLog(err, requestPlatform)),
				zap.Int("excluded_account_count", len(failedAccountIDs)),
			)
			writeNoAccount(err)
			return
		}
		if selection == nil || selection.Account == nil {
			writeNoAccount(nil)
			return
		}
		account := selection.Account
		if rejectSelectedAccountIfModerated(c, account.ID, selectionReleaseFunc(selection), h.openAISecurityAuditError) {
			return
		}
		sessionHash = ensureOpenAIPoolModeSessionHash(sessionHash, account)
		reqLog.Debug("openai_chat_completions.account_selected", zap.Int64("account_id", account.ID), zap.String("account_name", account.Name))
		_ = scheduleDecision
		if !checkAccountQualitySelection(c, selection, account.ID) {
			return
		}
		setOpsSelectedAccount(c, account.ID, account.Platform)

		// composite 账号池请求的组 effort 策略在账号选定后按账号平台补齐；
		// 放在槽位获取前，deny/over-limit 可直接终止而不占槽。
		poolPolicyBody := body
		if cappedBody, changed, err := applyCompositePoolReasoningEffortPolicyForSelectedAccount(c, apiKey, account, body); err != nil {
			releaseCompositePoolSelection(selection)
			respondOpenAIReasoningEffortPolicyError(c, err, func(cc *gin.Context, status int, code, message string) {
				h.handleStreamingAwareError(cc, status, code, message, streamStarted)
			})
			return
		} else if changed {
			poolPolicyBody = cappedBody
		}

		// composite 账号池 per-attempt 平台策略：对实际选中平台补做 user×platform
		// 配额预检与渠道映射/限制（准入 CheckBillingEligibility 时池没有 resolved
		// 平台、这两个维度被跳过；不得只后扣不预检）。检查为纯读，不写 RPM/计数，
		// 不得以重复调用 CheckBillingEligibility 代替。deny 不占并发槽：无状态
		// 请求记 deniedPlatforms 后按 masked 候选池整平台重选；候选全部被业务
		// 限制时按原语义终止，不误报 model unsupported。（chat 无 prevID 状态，
		// 无 pinned 分支。）
		attemptPolicy := compositePoolAttemptPolicy{AttemptCtx: c.Request.Context(), Mapping: channelMapping}
		isPoolAttempt := false
		if compositePoolAttemptPolicyApplies(c, apiKey) {
			attemptPolicy = evaluateCompositePoolAttemptPolicy(
				c.Request.Context(), h.billingCacheService, h.gatewayService, apiKey, subscription, account, reqModel, false)
			isPoolAttempt = true
			if attemptPolicy.Failure.denied() {
				releaseCompositePoolSelection(selection)
				// streaming-aware writer：并发排队心跳可能已开始流，终止时不能拼 JSON。
				streamAwareWrite := func(cc *gin.Context, status int, code, message string) {
					h.handleStreamingAwareError(cc, status, code, message, streamStarted)
				}
				if attemptPolicy.Failure.deniesPlatform() {
					poolDenials.deny(account.Platform)
				}
				lastPolicyFailure = attemptPolicy.Failure
				// 同时排除该账号：下一轮 masked ctx 下 sticky 层对 excluded 账号
				// 提前返回（不 clear），不会把原 sticky 账号当 platform mismatch
				// 清掉粘性绑定；其它平台成功后按用户目标正常改绑。
				failedAccountIDs[account.ID] = struct{}{}
				retryCtx, ok := compositePoolSelectionRetryContext(c.Request.Context(), poolDenials)
				if !ok {
					respondCompositePoolAttemptPolicyFailure(c, attemptPolicy.Failure, streamAwareWrite)
					return
				}
				selectionCtx = retryCtx
				continue
			}
		}

		accountReleaseFunc, slotResult := h.acquireResponsesAccountSlot(c, apiKey.GroupID, sessionHash, selection, reqStream, &streamStarted, reqLog)
		if slotResult == openAISlotAcquireProfitVetoed {
			// 利润终检否决：排除该账号重新选号；否决次数达上限则按无可用账号终止。
			if !recordOpenAIProfitVeto(failedAccountIDs, account.ID, &profitVetoCount) {
				h.handleOpenAIProfitVetoExhausted(c, streamStarted, reqLog, profitVetoCount)
				return
			}
			continue
		}
		if slotResult != openAISlotAcquireOK {
			return
		}
		if compositeAccountRetryExpired(c) {
			if accountReleaseFunc != nil {
				accountReleaseFunc()
			}
			writeBudgetExhausted(lastFailoverErr)
			return
		}

		service.SetOpsLatencyMs(c, service.OpsRoutingLatencyMsKey, time.Since(routingStart).Milliseconds())
		forwardStart := time.Now()

		forwardBody := poolPolicyBody
		if channelMapping.Mapped {
			forwardBody = h.gatewayService.ReplaceModelInBody(poolPolicyBody, channelMapping.MappedModel)
		}
		// 池请求按选中平台的渠道映射从 poolPolicyBody 派生本次 attempt 的 body：
		// 公开模型 → 选中平台渠道映射 → 账号 model_mapping（forward 服务内应用）。
		if isPoolAttempt {
			forwardBody = openAIModelMappedBody(poolPolicyBody, attemptPolicy.Mapping.Mapped, attemptPolicy.Mapping.MappedModel, h.gatewayService.ReplaceModelInBody)
		}
		writerSizeBeforeForward := c.Writer.Size()
		result, err := func() (result *service.OpenAIForwardResult, err error) {
			stages.BeginForward()
			defer func() {
				forwardEnd := stages.Start()
				if accountReleaseFunc != nil {
					accountReleaseFunc()
				}
				// The cancellation callback doesn't write to the recorder.
				live := stages != nil && c.Request.Context().Err() == nil
				stages.FinishForward(forwardEnd, live && err == nil && result != nil && !result.ClientDisconnect, live && accountReleaseFunc != nil)
			}()
			// 池请求的 attempt 局部 ctx 携带选中平台：forward 内渠道定价作用域与
			// 计费 QuotaPlatform 跟随实际平台，不写回 c.Request。
			forwardCtx := c.Request.Context()
			if isPoolAttempt {
				forwardCtx = attemptPolicy.AttemptCtx
			}
			return h.gatewayService.ForwardAsChatCompletionsWithFields(forwardCtx, c, account, forwardBody, promptCacheKey, "", chatFields)
		}()
		if errors.Is(err, service.ErrOpenAIChatFieldsRouteChanged) {
			// No generation request, client output, schedule failure or usage.
			// The account slot has already been released by the forward scope.
			failedAccountIDs[account.ID] = struct{}{}
			chatRouteVetoes++
			reqLog.Debug("openai_chat_completions.native_route_changed", zap.Int64("account_id", account.ID), zap.Int("route_vetoes", chatRouteVetoes))
			if chatRouteVetoes > maxAccountSwitches || service.IsAccountQualityGatewayProbe(c.Request.Context()) {
				writeNoAccount(nil)
				return
			}
			continue
		}
		service.CaptureAccountQualityOpenAIResult(c.Request.Context(), result)
		if service.GetOpsCyberPolicy(c) != nil {
			h.recordCyberPolicyIfMarked(c, apiKey, account, subscription, reqModel, err != nil, body, clientRequestedUsageFields(c, attemptPolicy.Mapping, reqModel, ""), service.HashUsageRequestPayload(body))
		}

		forwardDurationMs := time.Since(forwardStart).Milliseconds()
		upstreamLatencyMs, _ := getContextInt64(c, service.OpsUpstreamLatencyMsKey)
		responseLatencyMs := forwardDurationMs
		if upstreamLatencyMs > 0 && forwardDurationMs > upstreamLatencyMs {
			responseLatencyMs = forwardDurationMs - upstreamLatencyMs
		}
		service.SetOpsLatencyMs(c, service.OpsResponseLatencyMsKey, responseLatencyMs)
		if err == nil && result != nil && result.FirstTokenMs != nil {
			service.SetOpsLatencyMs(c, service.OpsTimeToFirstTokenMsKey, int64(*result.FirstTokenMs))
		}
		// #5148 对齐：错误返回携带的部分 result（流中断前上游已计量的 usage）照常
		// 入账；failover 错误恒定 result=nil，不会重复计费。
		submitChatUsage := func(res *service.OpenAIForwardResult) {
			if res == nil {
				return
			}
			stampOpenAIRequestedReasoningEffort(res, c)
			userAgent := c.GetHeader("User-Agent")
			clientIP := ip.GetClientIP(c)
			inboundEndpoint := GetInboundEndpoint(c)
			upstreamEndpoint := resolveOpenAIUpstreamEndpoint(c, account, res)
			// 池请求按选中平台计量 user×platform 配额（尝试 ctx 携带 resolved 平台）；
			// 非池保持准入语义不变。
			quotaPlatform := service.QuotaPlatform(c.Request.Context(), apiKey)
			if isPoolAttempt {
				quotaPlatform = service.QuotaPlatform(attemptPolicy.AttemptCtx, apiKey)
			}
			sessionID := service.ExtractClientSessionID(c)
			cyberBlocked := service.GetOpsCyberPolicy(c) != nil
			channelUsageFields := clientRequestedUsageFields(c, attemptPolicy.Mapping, reqModel, res.UpstreamModel)
			settlement := stages.BeginSettlement()
			submitOpenAITextUsage(c.Request.Context(), h.gatewayService, res, false, h.submitUsageRecordTask, func(ctx context.Context) {
				err := h.gatewayService.RecordUsage(ctx, &service.OpenAIRecordUsageInput{
					Result:             res,
					APIKey:             apiKey,
					User:               apiKey.User,
					Account:            account,
					Subscription:       subscription,
					InboundEndpoint:    inboundEndpoint,
					UpstreamEndpoint:   upstreamEndpoint,
					UserAgent:          userAgent,
					IPAddress:          clientIP,
					APIKeyService:      h.apiKeyService,
					QuotaPlatform:      quotaPlatform,
					SessionID:          sessionID,
					ChannelUsageFields: channelUsageFields,
					PricingAt:          pricingAt,
					CyberBlocked:       cyberBlocked,
				})
				settlement.Finish(err)
				if err != nil {
					logger.L().With(
						zap.String("component", "handler.openai_gateway.chat_completions"),
						zap.Int64("user_id", subject.UserID),
						zap.Int64("api_key_id", apiKey.ID),
						zap.Any("group_id", apiKey.GroupID),
						zap.String("model", reqModel),
						zap.Int64("account_id", account.ID),
					).Error("openai_chat_completions.record_usage_failed", zap.Error(err))
				}
			})
		}
		if err != nil {
			if result != nil && result.ImageCount > 0 {
				reqLog.Warn("openai_chat_completions.forward_partial_error_with_image_result",
					zap.Int64("account_id", account.ID),
					zap.Int("image_count", result.ImageCount),
					zap.Error(err),
				)
			} else {
				var failoverErr *service.UpstreamFailoverError
				if errors.As(err, &failoverErr) {
					if failoverClientGone(c) {
						reqLog.Info("openai_chat_completions.failover_aborted_client_disconnected",
							zap.Int64("account_id", account.ID),
							zap.Int("upstream_status", failoverErr.StatusCode),
						)
						return
					}
					if c.Writer.Size() != writerSizeBeforeForward {
						h.gatewayService.ObserveOpenAIAccountHealthFailure(c.Request.Context(), account, err)
						h.handleFailoverExhausted(c, failoverErr, true)
						return
					}
					if failoverErr.ShouldReportAccountScheduleFailure() {
						h.gatewayService.ReportOpenAIAccountScheduleResult(account, openAIAccountScheduleModel(c, account, reqModel, false, nil), false, nil, err)
					}
					if !failoverErr.ShouldRetryNextAccount() {
						h.handleFailoverExhausted(c, failoverErr, streamStarted)
						return
					}
					// Pool mode: retry on the same account
					if service.IsAccountQualityGatewayProbe(c.Request.Context()) {
						h.handleFailoverExhausted(c, failoverErr, streamStarted)
						return
					}
					if failoverErr.RetryableOnSameAccount {
						retryLimit := effectiveSameAccountRetryLimit(failoverErr, account)
						if sameAccountRetryAllowed(failoverErr, sameAccountRetryCount[account.ID], retryLimit) {
							sameAccountRetryCount[account.ID]++
							lastFailoverErr = failoverErr
							retryDelay := sameAccountRetryDelayFor(failoverErr, sameAccountRetryCount[account.ID])
							retryFields := appendUpstreamRetryAfterField([]zap.Field{
								zap.Int64("account_id", account.ID),
								zap.Int("upstream_status", failoverErr.StatusCode),
								zap.Int("retry_limit", sameAccountRetryLogLimit(failoverErr, retryLimit)),
								zap.Int("retry_count", sameAccountRetryCount[account.ID]),
								zap.Duration("retry_delay", retryDelay),
								zap.Duration("retry_budget_remaining", sameAccountRetryBudgetRemaining(failoverErr)),
							}, failoverErr)
							reqLog.Warn("openai_chat_completions.pool_mode_same_account_retry", retryFields...)
							if !sleepBeforeCompositeAccountRetry(c, retryDelay) {
								writeBudgetExhausted(failoverErr)
								return
							}
							continue
						}
					}
					h.gatewayService.RecordOpenAIAccountSwitch()
					failedAccountIDs[account.ID] = struct{}{}
					lastFailoverErr = failoverErr
					if switchCount >= maxAccountSwitches {
						h.handleFailoverExhausted(c, failoverErr, streamStarted)
						return
					}
					switchCount++
					if h.gatewayService.ShouldStopOpenAIOAuth429Failover(account, failoverErr.StatusCode, switchCount, &oauth429FailoverState) {
						h.handleFailoverExhausted(c, failoverErr, streamStarted)
						return
					}
					switchFields := appendUpstreamRetryAfterField([]zap.Field{
						zap.Int64("account_id", account.ID),
						zap.Int("upstream_status", failoverErr.StatusCode),
						zap.Int("switch_count", switchCount),
						zap.Int("max_switches", maxAccountSwitches),
					}, failoverErr)
					reqLog.Warn("openai_chat_completions.upstream_failover_switching", switchFields...)
					continue
				}
				h.gatewayService.ReportOpenAIAccountScheduleResult(account, openAIAccountScheduleModel(c, account, reqModel, false, nil), false, nil, err)
				upstreamErrorAlreadyCommunicated := openAIForwardErrorAlreadyCommunicated(c, writerSizeBeforeForward, err)
				wroteFallback := false
				if !upstreamErrorAlreadyCommunicated {
					wroteFallback = h.ensureOpenAIStreamReadErrorResponse(c, err, streamStarted)
					if !wroteFallback {
						wroteFallback = h.ensureForwardErrorResponse(c, streamStarted)
					}
				}
				reqLog.Warn("openai_chat_completions.forward_failed",
					zap.Int64("account_id", account.ID),
					zap.Bool("fallback_error_response_written", wroteFallback),
					zap.Bool("upstream_error_response_already_written", upstreamErrorAlreadyCommunicated),
					zap.Error(err),
				)
				submitChatUsage(result)
				return
			}
		}
		if result != nil {
			h.gatewayService.ReportOpenAIAccountScheduleResult(account, openAIAccountScheduleModel(c, account, reqModel, false, result), true, result.FirstTokenMs)
		} else {
			h.gatewayService.ReportOpenAIAccountScheduleResult(account, openAIAccountScheduleModel(c, account, reqModel, false, result), true, nil)
		}

		submitChatUsage(result)
		reqLog.Debug("openai_chat_completions.request_completed",
			zap.Int64("account_id", account.ID),
			zap.Int("switch_count", switchCount),
		)
		return
	}
}

// resolveOpenAIUpstreamEndpoint returns the actual upstream endpoint for an
// OpenAI-compatible account. A forwarding result is authoritative because a
// single inbound route may choose raw Chat or a Responses bridge at runtime.
// The account-based derivation remains as a fallback for existing callers and
// forwarding paths that do not report their endpoint yet.
func resolveOpenAIUpstreamEndpoint(c *gin.Context, account *service.Account, result *service.OpenAIForwardResult) string {
	if result != nil {
		if endpoint := strings.TrimSpace(result.UpstreamEndpoint); endpoint != "" {
			return endpoint
		}
	}
	if endpoint := service.GetActualOpenAIUpstreamEndpoint(c); endpoint != "" {
		return endpoint
	}
	if account != nil && account.Type == service.AccountTypeAPIKey &&
		!openai_compat.ShouldUseResponsesAPI(account.Extra) {
		return EndpointChatCompletions
	}
	return GetUpstreamEndpoint(c, account.Platform)
}
