//go:build unit

package service

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAdminProxyUpdateCredentials(t *testing.T) {
	check := func(name string, input UpdateProxyInput, username, password string) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			repo := &updatingProxyRepoStub{proxyRepoStub: &proxyRepoStub{}, proxy: &Proxy{
				ID: 9, Username: "old-user", Password: "old-pass", FallbackMode: FallbackModeNone,
			}}
			svc := &adminServiceImpl{proxyRepo: repo}
			got, err := svc.UpdateProxy(context.Background(), 9, &input)
			require.NoError(t, err)
			require.Equal(t, username, got.Username)
			require.Equal(t, password, got.Password)
			require.Equal(t, 1, repo.updateCalls)
		})
	}
	empty, username, password := "", "new-user", "new-pass"
	check("omitted", UpdateProxyInput{Status: "inactive"}, "old-user", "old-pass")
	check("clear both", UpdateProxyInput{Username: &empty, Password: &empty}, "", "")
	check("clear username only", UpdateProxyInput{Username: &empty}, "", "old-pass")
	check("clear password only", UpdateProxyInput{Password: &empty}, "old-user", "")
	check("replace both", UpdateProxyInput{Username: &username, Password: &password}, username, password)
}

func TestAdminProxyUpdatePasswordModePreservesFixedCredentials(t *testing.T) {
	ctx := context.Background()
	repo := &updatingProxyRepoStub{proxyRepoStub: &proxyRepoStub{}, proxy: &Proxy{
		ID: 9, Username: "proxy-user", Password: "fixed-secret", FallbackMode: FallbackModeNone,
	}}
	svc := &adminServiceImpl{proxyRepo: repo}
	enabled, disabled, empty := true, false, ""
	_, err := svc.UpdateProxy(ctx, 9, &UpdateProxyInput{PasswordFromAccountName: &enabled})
	require.NoError(t, err)
	stored, err := svc.UpdateProxy(ctx, 9, &UpdateProxyInput{Name: "renamed"})
	require.NoError(t, err)
	require.True(t, stored.PasswordFromAccountName)

	_, err = svc.UpdateProxy(ctx, 9, &UpdateProxyInput{Username: &empty})
	require.ErrorIs(t, err, errProxyAccountNamePasswordNeedsUsername)
	stored, err = svc.UpdateProxy(ctx, 9, &UpdateProxyInput{PasswordFromAccountName: &disabled})
	require.NoError(t, err)
	require.False(t, stored.PasswordFromAccountName)
	require.Equal(t, "fixed-secret", stored.Password)
	require.Equal(t, "proxy-user", stored.Username)
}
