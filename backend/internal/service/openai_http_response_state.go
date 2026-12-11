package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/gin-gonic/gin"
	"go.uber.org/zap"
)

// OpenAIHTTPResponseBinding ties a Responses ID to the downstream owner and
// its upstream account. The original downstream key is not an auth constraint
// when a different key belongs to the same user in the same group.
type OpenAIHTTPResponseBinding struct {
	AccountID int64
	UserID    int64
	APIKeyID  int64
}

// OpenAIHTTPResponseBindingCache uses the existing account, user and key
// session keys, in that order, so mixed-version instances can read new writes.
// Redis-backed implementations must publish and read the three together.
type OpenAIHTTPResponseBindingCache interface {
	SetHTTPResponseBinding(context.Context, int64, [3]string, OpenAIHTTPResponseBinding, time.Duration) error
	GetHTTPResponseBinding(context.Context, int64, [3]string) (OpenAIHTTPResponseBinding, error)
}

func openAIHTTPResponseBindingKeys(responseID string) [3]string {
	sum := sha256.Sum256([]byte(responseID))
	suffix := hex.EncodeToString(sum[:])
	return [3]string{
		openAIWSResponseAccountCachePrefix + suffix,
		openAIHTTPResponseOwnerUserPrefix + suffix,
		openAIHTTPResponseOwnerKeyPrefix + suffix,
	}
}

var errOpenAIHTTPResponseBindingCacheUnavailable = errors.New("atomic HTTP Responses state cache unavailable")

func (s *defaultOpenAIWSStateStore) BindHTTPResponse(ctx context.Context, groupID int64, responseID string, binding OpenAIHTTPResponseBinding, ttl time.Duration) error {
	id := normalizeOpenAIWSResponseID(responseID)
	if id == "" || binding.AccountID <= 0 || binding.UserID <= 0 || binding.APIKeyID <= 0 {
		return errors.New("invalid HTTP Responses state binding")
	}
	ttl = normalizeOpenAIWSTTL(ttl)
	if s.cache != nil {
		cache, ok := s.cache.(OpenAIHTTPResponseBindingCache)
		if !ok {
			return errOpenAIHTTPResponseBindingCacheUnavailable
		}
		cacheCtx, cancel := withOpenAIWSStateStoreRedisTimeout(ctx)
		defer cancel()
		return cache.SetHTTPResponseBinding(cacheCtx, groupID, openAIHTTPResponseBindingKeys(id), binding, ttl)
	}

	// A cache-less gateway is process-local. Make the pair visible to local
	// readers together; do not fall back to local state when Redis is configured.
	s.maybeCleanup()
	key := openAIWSResponseAccountMapKey(groupID, id)
	expiresAt := time.Now().Add(ttl)
	s.responseToAccountMu.Lock()
	s.responseOwnerMu.Lock()
	ensureBindingCapacity(s.responseToAccount, key, openAIWSStateStoreMaxEntriesPerMap)
	ensureBindingCapacity(s.responseOwners, key, openAIWSStateStoreMaxEntriesPerMap)
	s.responseToAccount[key] = openAIWSAccountBinding{accountID: binding.AccountID, expiresAt: expiresAt}
	s.responseOwners[key] = openAIHTTPResponseOwnerBinding{userID: binding.UserID, apiKeyID: binding.APIKeyID, expiresAt: expiresAt}
	s.responseOwnerMu.Unlock()
	s.responseToAccountMu.Unlock()
	return nil
}

func (s *defaultOpenAIWSStateStore) GetHTTPResponse(ctx context.Context, groupID int64, responseID string) (OpenAIHTTPResponseBinding, error) {
	id := normalizeOpenAIWSResponseID(responseID)
	if id == "" {
		return OpenAIHTTPResponseBinding{}, nil
	}
	if s.cache != nil {
		cache, ok := s.cache.(OpenAIHTTPResponseBindingCache)
		if !ok {
			return OpenAIHTTPResponseBinding{}, errOpenAIHTTPResponseBindingCacheUnavailable
		}
		cacheCtx, cancel := withOpenAIWSStateStoreRedisTimeout(ctx)
		defer cancel()
		return cache.GetHTTPResponseBinding(cacheCtx, groupID, openAIHTTPResponseBindingKeys(id))
	}

	key := openAIWSResponseAccountMapKey(groupID, id)
	s.responseToAccountMu.RLock()
	s.responseOwnerMu.RLock()
	account := s.responseToAccount[key]
	owner := s.responseOwners[key]
	s.responseOwnerMu.RUnlock()
	s.responseToAccountMu.RUnlock()
	now := time.Now()
	var binding OpenAIHTTPResponseBinding
	if now.Before(account.expiresAt) {
		binding.AccountID = account.accountID
	}
	if now.Before(owner.expiresAt) {
		binding.UserID, binding.APIKeyID = owner.userID, owner.apiKeyID
	}
	return binding, nil
}

// ResolveOpenAIHTTPContinuation returns one snapshot for both authorization
// and routing. An owned legacy record missing its account is distinguishable
// from an unknown ID or a different owner's record.
func (s *OpenAIGatewayService) ResolveOpenAIHTTPContinuation(ctx context.Context, groupID int64, responseID string, userID int64) (accountID int64, owned bool, err error) {
	if s == nil || userID <= 0 {
		return 0, false, nil
	}
	binding, err := s.getOpenAIWSStateStore().GetHTTPResponse(ctx, groupID, responseID)
	if err != nil || binding.UserID != userID || binding.APIKeyID <= 0 {
		return 0, false, err
	}
	return binding.AccountID, true, nil
}

type openAIHTTPResponseAccountContextKey struct{}

type openAIHTTPResponseAccount struct {
	groupID, accountID int64
	responseID         string
}

// WithOpenAIHTTPResponseAccount pins an already authorized HTTP continuation.
// The scheduler must still apply the normal eligibility and slot checks.
func WithOpenAIHTTPResponseAccount(ctx context.Context, groupID int64, responseID string, accountID int64) context.Context {
	return context.WithValue(ctx, openAIHTTPResponseAccountContextKey{}, openAIHTTPResponseAccount{groupID: groupID, responseID: strings.TrimSpace(responseID), accountID: accountID})
}

func openAIHTTPResponsePinnedAccount(ctx context.Context, groupID int64, responseID string) int64 {
	pin, _ := ctx.Value(openAIHTTPResponseAccountContextKey{}).(openAIHTTPResponseAccount)
	if pin.groupID != groupID || pin.responseID != strings.TrimSpace(responseID) {
		return 0
	}
	return pin.accountID
}

var ErrOpenAIHTTPContinuationAccountUnavailable = errors.New("the account that owns previous_response_id is temporarily unavailable; retry later")

// Only native API-key Responses publishing participates. Keep the existing WS,
// Grok-specific, OAuth and protocol-translation paths out of the new write path.
func openAIHTTPResponsePublishOwner(ctx context.Context, c *gin.Context, account *Account) (openAIHTTPResponseOwner, bool) {
	if c == nil || account == nil || account.ID <= 0 ||
		(!account.IsOpenAIApiKey() && !(account.Platform != PlatformGrok && openAICompositePoolHTTPResponsesOwner(ctx, account))) {
		return openAIHTTPResponseOwner{}, false
	}
	raw, _ := c.Get(openAIHTTPResponseOwnerContextKey)
	owner, _ := raw.(openAIHTTPResponseOwner)
	return owner, owner.userID > 0 && owner.apiKeyID > 0
}

func (s *OpenAIGatewayService) publishHTTPResponseState(ctx context.Context, c *gin.Context, account *Account, responseID string) bool {
	responseID = strings.TrimSpace(responseID)
	if responseID == "" {
		return true
	}
	owner, ok := openAIHTTPResponsePublishOwner(ctx, c, account)
	if !ok {
		return true
	}
	groupID := getOpenAIGroupIDFromContext(c)
	// The usage and the ID may already have arrived when the client disconnects.
	// The state store still bounds this independent Redis operation.
	err := s.getOpenAIWSStateStore().BindHTTPResponse(context.WithoutCancel(ctx), groupID, responseID, OpenAIHTTPResponseBinding{
		AccountID: account.ID, UserID: owner.userID, APIKeyID: owner.apiKeyID,
	}, s.openAIWSResponseStickyTTL())
	if err == nil {
		return true
	}
	c.Set(openAIHTTPResponsePublicationFailedKey, true)
	logger.L().Warn("openai.http_response_state_publish_failed",
		zap.Int64("group_id", groupID), zap.Int64("account_id", account.ID),
		zap.String("response_id", truncateOpenAIWSLogValue(responseID, openAIWSIDValueMaxLen)), zap.Error(err))
	return false
}

const openAIHTTPResponsePublicationFailedKey = "openai_http_response_state_publication_failed"
const openAIHTTPResponsePublicationCode = "response_state_unavailable"
const openAIHTTPResponsePublicationMessage = "The upstream response finished, but its continuation state could not be confirmed. Do not automatically replay this generation."

func OpenAIHTTPResponsePublicationFailed(c *gin.Context) bool {
	return c.GetBool(openAIHTTPResponsePublicationFailedKey)
}

func markOpenAIHTTPResponsePublicationStreamFailure(c *gin.Context) {
	MarkOpsStreamErrorValue(c, OpsStreamError{
		ErrType: "api_error", Code: openAIHTTPResponsePublicationCode, Message: openAIHTTPResponsePublicationMessage,
		IntendedStatus: http.StatusServiceUnavailable, CountTowardsSLA: true, RequestScoped: true,
	})
}

func writeOpenAIHTTPResponsePublicationFailure(c *gin.Context) {
	if StopOpenAICompactSSEKeepaliveCommitted(c) {
		markOpenAIHTTPResponsePublicationStreamFailure(c)
		writeOpenAICompactSSEFailureEvent(c, http.StatusServiceUnavailable, "api_error", openAIHTTPResponsePublicationCode, openAIHTTPResponsePublicationMessage)
		return
	}
	// The upstream body is not going out, so body-specific headers no longer apply.
	for _, name := range []string{"Content-Length", "Content-Encoding", "Content-Range"} {
		c.Writer.Header().Del(name)
	}
	c.Writer.Header().Set("Content-Type", "application/json; charset=utf-8")
	// This is not a pre-forward availability error: the generation already
	// ran and may be billable. The Python/Node SDKs retry 5xx by default.
	// Use a non-retry status as well as the hint for SDKs that honor it.
	c.Header("x-should-retry", "false")
	c.JSON(http.StatusFailedDependency, gin.H{"error": gin.H{
		"type": "api_error", "code": openAIHTTPResponsePublicationCode, "message": openAIHTTPResponsePublicationMessage,
	}})
}

func openAIHTTPResponsePublicationFailureLine(c *gin.Context, responseID, model string, terminalPayload []byte) string {
	markOpenAIHTTPResponsePublicationStreamFailure(c)
	// An upstream event field may already have been written. This last event
	// field overrides it within the same SSE frame. No successful terminal data
	// was written. Leave the final blank line to the existing stream writer.
	source, _ := marshalOpenAIUpstreamJSON(gin.H{
		"sequence_number": openAIResponsesFailedSequenceNumber(terminalPayload),
		"error":           gin.H{"type": "api_error", "code": openAIHTTPResponsePublicationCode, "message": openAIHTTPResponsePublicationMessage},
	})
	return strings.TrimSuffix(buildOpenAIResponseFailedSSE(responseID, model, 0, source, openAIHTTPResponsePublicationMessage), "\n\n")
}
