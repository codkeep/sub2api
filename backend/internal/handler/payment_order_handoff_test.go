//go:build unit

package handler

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/ent/enttest"
	"github.com/Wei-Shaw/sub2api/internal/payment"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
	_ "modernc.org/sqlite"
)

func TestPendingPaymentHandoffIsOnlyAvailableOnOwnedActiveOrderDetail(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := sql.Open("sqlite", "file:payment_order_handoff?mode=memory&cache=shared&_pragma=foreign_keys(1)")
	require.NoError(t, err)
	client := enttest.NewClient(t, enttest.WithOptions(dbent.Driver(entsql.OpenDB(dialect.SQLite, db))))
	t.Cleanup(func() { _ = client.Close() })
	ctx := context.Background()
	user, err := client.User.Create().SetEmail("order-owner@example.test").SetPasswordHash("fixture").Save(ctx)
	require.NoError(t, err)

	const qr = "weixin://wxpay/bizpayurl?pr=fixture"
	const payURL = "https://pay.example.test/fixture"
	const secret = "provider-config-fixture"
	now := time.Now()
	create := func(tradeNo, status, code, url string, deadline time.Time) *dbent.PaymentOrder {
		order, err := client.PaymentOrder.Create().
			SetUserID(user.ID).SetUserEmail(user.Email).SetUserName("Owner").
			SetAmount(10).SetPayAmount(12).SetFeeRate(0).SetRechargeCode(tradeNo).
			SetOutTradeNo(tradeNo).SetPaymentType(payment.TypeWxpay).SetPaymentTradeNo(tradeNo).
			SetOrderType(payment.OrderTypeSubscription).SetStatus(status).SetExpiresAt(deadline).
			SetQrCode(code).SetPayURL(url).SetProviderSnapshot(map[string]any{"secret": secret}).
			SetClientIP("127.0.0.1").SetSrcHost("example.test").Save(ctx)
		require.NoError(t, err)
		return order
	}
	active := create("active-fixture", service.OrderStatusPending, qr, payURL, now.Add(time.Hour))
	hostedOnly := create("hosted-fixture", service.OrderStatusPending, "", payURL, now.Add(time.Hour))
	expired := create("expired-fixture", service.OrderStatusPending, qr, payURL, now.Add(-time.Hour))
	paid := create("paid-fixture", service.OrderStatusPaid, qr, payURL, now.Add(time.Hour))
	missing := create("missing-fixture", service.OrderStatusPending, "", "", now.Add(time.Hour))

	h := NewPaymentHandler(service.NewPaymentService(client, payment.NewRegistry(), nil, nil, nil, nil, nil, nil, nil), nil)
	request := func(path string, userID, orderID int64, handler gin.HandlerFunc) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodGet, path, nil)
		if userID > 0 {
			c.Set(string(middleware.ContextKeyUser), middleware.AuthSubject{UserID: userID})
		}
		if orderID > 0 {
			c.AddParam("id", fmt.Sprint(orderID))
		}
		handler(c)
		return recorder
	}
	const path = "/api/v1/payment/orders"
	for _, item := range []struct {
		order *dbent.PaymentOrder
		qr    string
		url   string
	}{
		{active, qr, payURL}, {hostedOnly, "", payURL}, {expired, "", ""}, {paid, "", ""}, {missing, "", ""},
	} {
		recorder := request(fmt.Sprintf("%s/%d", path, item.order.ID), user.ID, item.order.ID, h.GetOrder)
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
		require.Equal(t, "no-store", recorder.Header().Get("Cache-Control"))
		var response struct{ Data map[string]any }
		require.NoError(t, json.Unmarshal(recorder.Body.Bytes(), &response))
		require.Equal(t, float64(item.order.ID), response.Data["id"])
		for key, value := range map[string]string{"qr_code": item.qr, "pay_url": item.url} {
			if value == "" {
				require.NotContains(t, response.Data, key)
			} else {
				require.Equal(t, value, response.Data[key])
			}
		}
		require.NotContains(t, recorder.Body.String(), secret)
	}

	list := request(path+"/my?status=PENDING", user.ID, 0, h.GetMyOrders)
	require.Equal(t, http.StatusOK, list.Code, list.Body.String())
	var page struct {
		Data struct{ Items []map[string]any }
	}
	require.NoError(t, json.Unmarshal(list.Body.Bytes(), &page))
	require.Len(t, page.Data.Items, 4)
	for _, item := range page.Data.Items {
		_, resumable := item["can_resume_payment"]
		require.Equal(t, item["id"] == float64(active.ID) || item["id"] == float64(hostedOnly.ID), resumable)
		require.NotContains(t, item, "qr_code")
		require.NotContains(t, item, "pay_url")
		require.NotContains(t, item, "provider_snapshot")
	}
	for principal, status := range map[int64]int{0: http.StatusUnauthorized, user.ID + 1: http.StatusForbidden} {
		recorder := request(fmt.Sprintf("%s/%d", path, active.ID), principal, active.ID, h.GetOrder)
		require.Equal(t, status, recorder.Code)
		require.NotContains(t, recorder.Body.String(), "qr_code")
		require.NotContains(t, recorder.Body.String(), "pay_url")
	}
}
