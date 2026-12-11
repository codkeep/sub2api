// Test-only loopback node. Build this exact entrypoint against both revisions.
package main

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	dbent "github.com/Wei-Shaw/sub2api/ent"
	_ "github.com/Wei-Shaw/sub2api/ent/runtime"
	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	_ "github.com/lib/pq"
	"github.com/redis/go-redis/v9"
)

func main() {
	dsn, redisAddr := os.Getenv("OA_AUDIT_TEST_DSN"), os.Getenv("OA_AUDIT_TEST_REDIS")
	if dsn == "" || redisAddr == "" {
		log.Fatal("requires the integration harness's isolated PG/Redis")
	}
	if err := timezone.Init("UTC"); err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	db, err := sql.Open("postgres", dsn)
	if err != nil || db.PingContext(ctx) != nil {
		log.Fatal("cannot open isolated PostgreSQL")
	}
	client := dbent.NewClient(dbent.Driver(entsql.OpenDB(dialect.Postgres, db)))
	rdb := redis.NewClient(&redis.Options{Addr: redisAddr})
	if rdb.Ping(ctx).Err() != nil {
		log.Fatal("cannot open isolated Redis")
	}
	cfg := &config.Config{RunMode: config.RunModeStandard}
	cfg.Gateway.MaxBodySize = 1 << 20
	cfg.Gateway.TextMaxBodySize = 1 << 20
	cfg.Security.URLAllowlist.AllowInsecureHTTP = true
	cfg.Security.URLAllowlist.AllowPrivateHosts = true
	users, groups := repository.NewUserRepository(client, db), repository.NewGroupRepository(client, db)
	keys, subs := repository.NewAPIKeyRepository(client, db), repository.NewUserSubscriptionRepository(client)
	keyService := service.NewAPIKeyService(keys, users, groups, subs, nil, nil, cfg)
	billing := service.NewBillingCacheService(repository.NewBillingCache(rdb), users, subs, keys, nil, nil, cfg, nil)
	subService := service.NewSubscriptionService(groups, subs, billing, client, cfg)
	concurrency := service.NewConcurrencyService(repository.NewConcurrencyCache(rdb, 1, 60))
	gateway := service.NewOpenAIGatewayService(repository.NewAccountRepository(client, db, nil), repository.NewUsageLogRepository(client, db),
		repository.NewUsageBillingRepository(client, db), users, subs, nil, repository.NewGatewayCache(rdb), cfg, nil, concurrency,
		service.NewBillingService(cfg, nil), nil, billing, repository.NewHTTPUpstream(cfg), &service.DeferredService{}, nil, nil, nil, nil, nil, nil, nil)
	h := handler.NewOpenAIGatewayHandler(gateway, concurrency, billing, keyService, nil, nil, nil, nil, cfg)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.Use(gin.HandlerFunc(middleware.NewAPIKeyAuthMiddleware(keyService, subService, cfg)))
	r.POST("/v1/responses", h.Responses)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Printf("OA_AUDIT_READY http://%s\n", listener.Addr())
	srv := &http.Server{Handler: r, ReadHeaderTimeout: 5 * time.Second}
	log.Fatal(srv.Serve(listener))
}
