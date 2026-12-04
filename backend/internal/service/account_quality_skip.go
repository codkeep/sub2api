package service

import (
	"context"
	"errors"
	"time"
)

// QualitySkipContext is an immutable, credential-free snapshot of the first
// blocker observed during preflight. It must not be inferred from live data.
type QualitySkipContext struct {
	Code          string     `json:"code"`
	Subject       string     `json:"subject"`
	AccountStatus string     `json:"account_status,omitempty"`
	ParentStatus  string     `json:"parent_status,omitempty"`
	Until         *time.Time `json:"until,omitempty"`
}

func (v *QualitySkipContext) Scan(src any) error { return scanQualityJSON(src, v) }

func qualitySkipped(code, subject, note string, a, parent *Account, until *time.Time) qualityOutcome {
	v := &QualitySkipContext{Code: code, Subject: subject, Until: until}
	if a != nil {
		v.AccountStatus = a.Status
	}
	if parent != nil {
		v.ParentStatus = parent.Status
	}
	return qualityOutcome{status: "skipped", note: note, skipContext: v}
}

func qualityAccountBlockNote(block, status string) string {
	switch block {
	case accountBlockInactive:
		switch status {
		case StatusError:
			return "账号处于异常状态"
		case StatusDisabled, "inactive":
			return "账号已停用"
		case StatusExpired:
			return "账号已过期"
		default:
			return "账号未启用"
		}
	case accountBlockDisabled:
		return "账号调度开关已关闭"
	case accountBlockExpired:
		return "账号已到期并自动停止调度"
	case accountBlockOverloaded:
		return "账号处于过载冷却期"
	case accountBlockRateLimited:
		return "账号处于限流中"
	case accountBlockTemporary:
		return "账号暂不可调度"
	case accountBlockQuota:
		return "账号额度已用尽"
	default:
		return "账号当前不可调度"
	}
}

func qualityAccountPreflight(a *Account) (qualityOutcome, bool) {
	if a == nil {
		return qualitySkipped("missing", "account", "指定账号已删除或不存在", nil, nil, nil), false
	}
	if a.QualityDemotedUntil != nil && time.Now().Before(*a.QualityDemotedUntil) {
		return qualitySkipped("demoted", "account", "账号处于临时降级期", a, nil, a.QualityDemotedUntil), false
	}
	if a.IsSyntheticUITest() {
		return qualitySkipped("synthetic", "account", "界面演示账号不执行真实监测", a, nil, nil), false
	}
	if reason, until := a.schedulingBlock(); reason != "" {
		if reason == accountBlockTemporary && IsAccountSchedulingThresholdReason(a.TempUnschedulableReason) {
			return qualitySkipped("scheduling_threshold", "account", "账号已触发用量调度阈值", a, nil, until), false
		}
		return qualitySkipped(reason, "account", qualityAccountBlockNote(reason, a.Status), a, nil, until), false
	}
	return qualityOutcome{}, true
}

func (s *AccountQualityService) qualityCredentialPreflight(ctx context.Context, a *Account) (qualityOutcome, bool) {
	if !a.IsCredentialShadow() {
		return qualityOutcome{}, true
	}
	parent, err := resolveCredentialAccount(ctx, s.probes.accountRepo, a)
	if errors.Is(err, ErrAccountNotFound) {
		return qualitySkipped("missing", "parent", "母账号已删除或不存在", a, nil, nil), false
	}
	if err != nil || parent == nil {
		// Do not store repository errors or any raw credential material.
		return qualitySkipped("credential_unavailable", "parent", "无法读取或校验母账号凭据", a, nil, nil), false
	}
	if reason, until := parent.shadowCredentialBlock(); reason != "" {
		if reason == accountBlockTemporary && IsAccountSchedulingThresholdReason(parent.TempUnschedulableReason) {
			return qualitySkipped("scheduling_threshold", "parent", "母账号已触发用量调度阈值", a, parent, until), false
		}
		return qualitySkipped(reason, "parent", "母"+qualityAccountBlockNote(reason, parent.Status), a, parent, until), false
	}
	if parent.IsSyntheticUITest() {
		return qualitySkipped("synthetic", "parent", "母账号为界面演示账号，不执行真实监测", a, parent, nil), false
	}
	return qualityOutcome{}, true
}
