package service

import (
	"net"
	"net/url"
	"strconv"
	"time"
)

const (
	FallbackModeNone   = "none"
	FallbackModeProxy  = "proxy"
	FallbackModeDirect = "direct"
)

type Proxy struct {
	ID                      int64
	Name                    string
	Protocol                string
	Host                    string
	Port                    int
	Username                string
	Password                string
	PasswordFromAccountName bool
	Status                  string
	CreatedAt               time.Time
	UpdatedAt               time.Time
	ExpiresAt               *time.Time
	FallbackMode            string
	BackupProxyID           *int64
	ExpiryWarnDays          int
}

func (p *Proxy) IsActive() bool {
	return p.Status == StatusActive
}

// IsExpired 报告代理是否已过期（基于 expires_at，与 status 无关）。
func (p *Proxy) IsExpired(now time.Time) bool {
	return p.ExpiresAt != nil && !p.ExpiresAt.After(now)
}

// URL uses the stored credentials for operations without an account context.
func (p *Proxy) URL() string {
	return p.urlWithPassword(p.Password)
}

// URLForAccountName uses the account's display name exactly as stored. It does
// not change the proxy, which may be shared by several accounts.
func (p *Proxy) URLForAccountName(name string) string {
	if p.PasswordFromAccountName && name != "" {
		return p.urlWithPassword(name)
	}
	return p.URL()
}

func (p *Proxy) urlWithPassword(password string) string {
	u := &url.URL{
		Scheme: p.Protocol,
		Host:   net.JoinHostPort(p.Host, strconv.Itoa(p.Port)),
	}
	if p.Username != "" && password != "" {
		u.User = url.UserPassword(p.Username, password)
	}
	return u.String()
}

type ProxyWithAccountCount struct {
	Proxy
	AccountCount   int64
	LatencyMs      *int64
	LatencyStatus  string
	LatencyMessage string
	IPAddress      string
	Country        string
	CountryCode    string
	Region         string
	City           string
	QualityStatus  string
	QualityScore   *int
	QualityGrade   string
	QualitySummary string
	QualityChecked *int64
	LatencyChecked *time.Time
}

type ProxyAccountSummary struct {
	ID       int64
	Name     string
	Platform string
	Type     string
	Notes    *string
}
