package service

import (
	"context"

	"github.com/Wei-Shaw/sub2api/internal/pkg/ctxkey"
)

type genericOpenAIChatRequirementsKey struct{}

// WithGenericOpenAIChatFieldRequirements leaves ordinary requests untagged.
// The candidate loop uses the effective group installed by the generic
// scheduler after Claude Code fallback resolution, not the authenticated group.
func (s *OpenAIGatewayService) WithGenericOpenAIChatFieldRequirements(ctx context.Context, fields OpenAIChatFields) context.Context {
	if s == nil || !fields.RequiresNativeProtocol() {
		return ctx
	}
	return context.WithValue(ctx, genericOpenAIChatRequirementsKey{}, s)
}

// GenericChatDelegatesOpenAI is shared by account selection and the actual
// generic Chat handler. Other protocol bridges cannot preserve native n/stop.
func GenericChatDelegatesOpenAI(ctx context.Context, group *Group, account *Account) bool {
	return (GenericCompositePoolActive(ctx) || (group != nil && group.Platform == PlatformComposite)) &&
		account != nil && account.IsOpenAICompatible() && !account.IsAnthropicProtocol()
}

func (s *GatewayService) genericOpenAIChatFieldsRoute(ctx context.Context, gateway *OpenAIGatewayService, account *Account, model string) (native, known bool) {
	group, _ := ctx.Value(ctxkey.Group).(*Group)
	if group == nil {
		return false, false
	}
	if !GenericChatDelegatesOpenAI(ctx, group, account) {
		return false, true
	}
	groupID := group.ID
	var mapping ChannelMappingResult
	if GenericCompositePoolActive(ctx) {
		ctx = WithResolvedTargetPlatform(ctx, account.Platform)
		mapping = gateway.CompositePoolAttemptChannelMapping(ctx, &groupID, model)
	} else {
		mapping, _ = s.ResolveChannelMappingAndRestrict(ctx, &groupID, model)
	}
	if mapping.Mapped {
		model = mapping.MappedModel
	}
	return gateway.openAIChatFieldsRoute(ctx, &groupID, account, model)
}

// DiagnoseGenericOpenAIChatAvailability mirrors the selector's group fallback.
// It never reports a field error based on the authenticated group's old pool
// or on a missing/cold upstream model catalog.
func (s *GatewayService) DiagnoseGenericOpenAIChatAvailability(ctx context.Context, groupID *int64, model string, fields OpenAIChatFields) (ModelAvailabilityDiagnosis, *OpenAIChatFieldError) {
	unknown := ModelAvailabilityDiagnosis{HasAccountsInPool: true, HasModelSupport: true}
	if s == nil || !fields.RequiresNativeProtocol() {
		return unknown, nil
	}
	origGroupID := derefGroupID(groupID)
	group, groupID, err := s.checkClaudeCodeRestriction(ctx, groupID)
	if err != nil || group == nil {
		return unknown, nil
	}
	if derefGroupID(groupID) != origGroupID {
		ctx = WithoutCompositeRouteContext(ctx)
	}
	ctx = s.withGroupContext(ctx, group)
	ctx, platform, _, err := s.resolvePlatform(ctx, groupID, group, model)
	if err != nil {
		return unknown, nil
	}
	if derefGroupID(groupID) != origGroupID {
		if mapped, ok := ResolvedUpstreamModelFromContext(ctx); ok && mapped != "" {
			model = mapped
		}
	}
	if s.checkChannelPricingRestriction(ctx, groupID, model) {
		return unknown, nil
	}
	diagnosis := s.diagnoseModelAvailabilityForPlatform(ctx, groupID, model, platform, true)
	if diagnosis.chatBridgeOnly {
		return diagnosis, fields.unsupportedError()
	}
	return diagnosis, nil
}
