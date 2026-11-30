package admin

import (
	"net/http"
	"strconv"

	"github.com/Wei-Shaw/sub2api/internal/pkg/adminaccess"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

type AccountQualityHandler struct {
	svc *service.AccountQualityService
}

func NewAccountQualityHandler(svc *service.AccountQualityService) *AccountQualityHandler {
	return &AccountQualityHandler{svc}
}
func (h *AccountQualityHandler) Register(group *gin.RouterGroup) {
	g := group.Group("/account-quality")
	g.Use(func(c *gin.Context) {
		if adminaccess.RestrictedFromContext(c.Request.Context()) != nil {
			c.Abort()
			response.Forbidden(c, "受限密钥不能访问账户质量监控")
			return
		}
		c.Header("Cache-Control", "no-store")
		c.Next()
	})
	g.GET("/settings", h.settings)
	g.PUT("/settings", h.save)
	g.GET("/accounts", h.list)
	g.POST("/accounts/:id/run", h.run)
	g.PUT("/accounts/:id/demotion", h.demote)
	g.GET("/accounts/:id/history", h.history)
	g.GET("/accounts/:id/history/:job", h.result)
}
func qualityParam(c *gin.Context, key string) (int64, bool) {
	id, e := strconv.ParseInt(c.Param(key), 10, 64)
	if e != nil || id < 1 {
		response.BadRequest(c, "无效的记录编号")
		return 0, false
	}
	return id, true
}
func (h *AccountQualityHandler) settings(c *gin.Context) {
	v, e := h.svc.Settings(c.Request.Context())
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) save(c *gin.Context) {
	var v service.QualitySettings
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
	if c.ShouldBindJSON(&v) != nil {
		response.BadRequest(c, "无效的监控设置")
		return
	}
	v, e := h.svc.Save(c.Request.Context(), v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) list(c *gin.Context) {
	p, e := strconv.Atoi(c.DefaultQuery("page", "1"))
	if e != nil || p < 1 || p > 1000000 {
		response.BadRequest(c, "无效的页码")
		return
	}
	items, n, e := h.svc.Accounts(c.Request.Context(), p, c.Query("all") == "true", c.Query("search"))
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, items, int64(n), p, 25)
	}
}
func (h *AccountQualityHandler) run(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	if !response.ErrorFrom(c, h.svc.Queue(c.Request.Context(), id)) {
		response.Accepted(c, gin.H{"queued": true})
	}
}
func (h *AccountQualityHandler) demote(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	var v struct {
		Minutes *int `json:"minutes"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	if c.ShouldBindJSON(&v) != nil || v.Minutes == nil {
		response.BadRequest(c, "请输入降级时长")
		return
	}
	if !response.ErrorFrom(c, h.svc.Demote(c.Request.Context(), id, *v.Minutes)) {
		response.Success(c, gin.H{"updated": true})
	}
}
func (h *AccountQualityHandler) history(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	v, e := h.svc.History(c.Request.Context(), id)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) result(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	job, ok := qualityParam(c, "job")
	if !ok {
		return
	}
	v, e := h.svc.Result(c.Request.Context(), id, job)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
