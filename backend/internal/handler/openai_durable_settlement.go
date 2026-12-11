package handler

import (
	"context"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// In durable mode price and stage the event before returning, never in the
// volatile worker queue. Once staged it can be applied by this instance or
// recovered by another. The client may already have received a response;
// failure is operationally logged, not a signal to replay generation.
func submitOpenAITextUsage(parent context.Context, gateway *service.OpenAIGatewayService, result *service.OpenAIForwardResult, webSocket bool, legacy func(context.Context, service.UsageRecordTask), task service.UsageRecordTask) {
	ctx, durable := gateway.PrepareDurableTextSettlement(parent, result, webSocket)
	if !durable {
		legacy(parent, task)
		return
	}
	settlementCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	task(settlementCtx)
}
