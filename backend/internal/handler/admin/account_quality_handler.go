package admin

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/pkg/adminaccess"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

const qualityUserIDKey = "account_quality_user_id"

type AccountQualityHandler struct {
	svc *service.AccountQualityService
}

func NewAccountQualityHandler(svc *service.AccountQualityService) *AccountQualityHandler {
	return &AccountQualityHandler{svc}
}
func (h *AccountQualityHandler) BindGateway(gateway http.Handler) {
	h.svc.BindGateway(gateway)
}

func (h *AccountQualityHandler) Register(group *gin.RouterGroup) {
	g := group.Group("/account-quality")
	g.Use(func(c *gin.Context) {
		if adminaccess.RestrictedFromContext(c.Request.Context()) != nil {
			c.Abort()
			response.Forbidden(c, "受限密钥不能访问账户质量监控")
			return
		}
		subject, ok := middleware.GetAuthSubjectFromContext(c)
		if !ok || subject.UserID <= 0 {
			c.Abort()
			response.Unauthorized(c, "请先登录")
			return
		}
		c.Set(qualityUserIDKey, subject.UserID)
		c.Header("Cache-Control", "no-store")
		c.Next()
	})
	g.GET("/settings", h.settings)
	g.PUT("/settings", h.saveSettings)
	g.GET("/dispatch-settings", h.dispatchSettings)
	g.PUT("/dispatch-settings", h.saveDispatchSettings)
	g.GET("/retry-settings", h.retrySettings)
	g.PUT("/retry-settings", h.saveRetrySettings)
	g.GET("/api-keys", h.apiKeys)
	g.GET("/api-keys/:id/accounts", h.apiKeyAccounts)
	g.GET("/templates", h.templates)
	g.POST("/templates", h.saveTemplate)
	g.POST("/templates/preview", h.previewTemplate)
	g.PUT("/templates/:template", h.saveTemplate)
	g.GET("/capacity", h.capacity)
	g.GET("/api-keys/:id/accounts/:account/models", h.models)
	g.PUT("/accounts/:id/demotion", h.demote)
	g.GET("/tasks", h.tasks)
	g.POST("/tasks", h.saveTask)
	g.PUT("/tasks/:id", h.saveTask)
	g.PUT("/tasks/:id/enabled", h.setEnabled)
	g.DELETE("/tasks/:id", h.deleteTask)
	g.POST("/tasks/:id/run", h.run)
	g.GET("/tasks/:id/accounts", h.taskAccounts)
	g.GET("/tasks/:id/accounts/:account/history", h.history)
	g.GET("/tasks/:id/runs", h.runs)
	g.GET("/tasks/:id/runs/:run/results", h.runResults)
	g.GET("/tasks/:id/history", h.history)
	g.GET("/tasks/:id/latest", h.latest)
	g.GET("/tasks/:id/results/:job", h.result)
	g.GET("/tasks/:id/results/:job/preview", h.preview)
}
func qualityParam(c *gin.Context, key string) (int64, bool) {
	id, e := strconv.ParseInt(c.Param(key), 10, 64)
	if e != nil || id < 1 {
		response.BadRequest(c, "无效的记录编号")
		return 0, false
	}
	return id, true
}
func qualityGroupParam(c *gin.Context) (int64, bool) {
	id, e := strconv.ParseInt(c.Query("group_id"), 10, 64)
	if e != nil || id < 1 {
		response.BadRequest(c, "请选择 API 密钥所属分组")
		return 0, false
	}
	return id, true
}

func qualityPage(c *gin.Context) (int, bool) {
	p, e := strconv.Atoi(c.DefaultQuery("page", "1"))
	if e != nil || p < 1 || p > 1000000 {
		response.BadRequest(c, "无效的页码")
		return 0, false
	}
	return p, true
}

func qualityGalleryPage(c *gin.Context) (page, size int, ok bool) {
	page, ok = qualityPage(c)
	if !ok {
		return 0, 0, false
	}
	size, err := strconv.Atoi(c.DefaultQuery("page_size", strconv.Itoa(service.QualityGalleryDefaultSize)))
	if err != nil || size < 1 || size > 50 {
		response.BadRequest(c, "无效的每页条数")
		return 0, 0, false
	}
	return page, size, true
}

func (h *AccountQualityHandler) templates(c *gin.Context) {
	v, e := h.svc.Templates(c.Request.Context())
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) saveTemplate(c *gin.Context) {
	var v service.QualityTemplate
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	if c.ShouldBindJSON(&v) != nil {
		response.BadRequest(c, "无效的模板内容")
		return
	}
	v.ID = c.Param("template")
	v, e := h.svc.SaveTemplate(c.Request.Context(), v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) previewTemplate(c *gin.Context) {
	var input struct {
		Format service.QualityResultFormat `json:"result_format"`
		Sample string                      `json:"sample"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	if c.ShouldBindJSON(&input) != nil {
		response.BadRequest(c, "无效的样例输出")
		return
	}
	v, err := service.PreviewQualityTemplate(input.Format, input.Sample)
	if !response.ErrorFrom(c, err) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) capacity(c *gin.Context) {
	raw := c.Query("ids")
	if len(raw) > 1000 {
		response.BadRequest(c, "无效的账号范围")
		return
	}
	parts := strings.Split(raw, ",")
	if len(parts) > 50 {
		response.BadRequest(c, "单次最多查询 50 个账号的容量")
		return
	}
	ids := make([]int64, 0, len(parts))
	for _, part := range parts {
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil || id <= 0 {
			response.BadRequest(c, "无效的账号编号")
			return
		}
		ids = append(ids, id)
	}
	v, err := h.svc.AccountCapacity(c.Request.Context(), ids)
	if !response.ErrorFrom(c, err) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) models(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	account, ok := qualityParam(c, "account")
	if !ok {
		return
	}
	group, ok := qualityGroupParam(c)
	if !ok {
		return
	}
	v, e := h.svc.Models(c.Request.Context(), c.GetInt64(qualityUserIDKey), id, group, account)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) tasks(c *gin.Context) {
	p, ok := qualityPage(c)
	if !ok {
		return
	}
	v, n, e := h.svc.Tasks(c.Request.Context(), c.GetInt64(qualityUserIDKey), p)
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, v, n, p, service.QualityPageSize)
	}
}
func (h *AccountQualityHandler) saveTask(c *gin.Context) {
	var id int64
	if c.Param("id") != "" {
		var ok bool
		id, ok = qualityParam(c, "id")
		if !ok {
			return
		}
	}
	var v service.QualityTaskInput
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20)
	if c.ShouldBindJSON(&v) != nil {
		response.BadRequest(c, "无效的监测配置")
		return
	}
	saved, e := h.svc.SaveTask(c.Request.Context(), c.GetInt64(qualityUserIDKey), id, v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, saved)
	}
}
func (h *AccountQualityHandler) deleteTask(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	if !response.ErrorFrom(c, h.svc.DeleteTask(c.Request.Context(), id)) {
		response.Success(c, gin.H{"deleted": true})
	}
}
func (h *AccountQualityHandler) run(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	if !response.ErrorFrom(c, h.svc.QueueTask(c.Request.Context(), c.GetInt64(qualityUserIDKey), id)) {
		response.Accepted(c, gin.H{"queued": true})
	}
}
func (h *AccountQualityHandler) taskAccounts(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	v, e := h.svc.TaskAccounts(c.Request.Context(), id)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) settings(c *gin.Context) {
	v, e := h.svc.DemotionSettings(c.Request.Context())
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) saveSettings(c *gin.Context) {
	var v service.QualityDemotionSettings
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 128<<10)
	if c.ShouldBindJSON(&v) != nil || v.Revision < 1 {
		response.BadRequest(c, "无效的降级设置")
		return
	}
	saved, e := h.svc.SaveDemotionSettings(c.Request.Context(), v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, saved)
	}
}
func (h *AccountQualityHandler) demote(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	var v struct {
		Revision int64 `json:"revision"`
		Restore  bool  `json:"restore"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	if c.ShouldBindJSON(&v) != nil || (!v.Restore && v.Revision < 1) {
		response.BadRequest(c, "请重新确认降级设置")
		return
	}
	until, e := h.svc.Demote(c.Request.Context(), id, v.Revision, v.Restore)
	if !response.ErrorFrom(c, e) {
		response.Success(c, gin.H{"demoted_until": until})
	}
}
func (h *AccountQualityHandler) history(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	var account int64
	if c.Param("account") != "" {
		account, ok = qualityParam(c, "account")
		if !ok {
			return
		}
	}
	p, size, ok := qualityGalleryPage(c)
	if !ok {
		return
	}
	v, n, e := h.svc.History(c.Request.Context(), id, account, p, size)
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, v, n, p, size)
	}
}
func (h *AccountQualityHandler) preview(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	job, ok := qualityParam(c, "job")
	if !ok {
		return
	}
	out, e := h.svc.Preview(c.Request.Context(), id, job)
	if !response.ErrorFrom(c, e) {
		response.Success(c, out)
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

func (h *AccountQualityHandler) runs(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	p, ok := qualityPage(c)
	if !ok {
		return
	}
	v, n, e := h.svc.Runs(c.Request.Context(), id, p)
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, v, n, p, service.QualityPageSize)
	}
}
func (h *AccountQualityHandler) runResults(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	run, ok := qualityParam(c, "run")
	if !ok {
		return
	}
	p, size, ok := qualityGalleryPage(c)
	if !ok {
		return
	}
	v, e := h.svc.RunResults(c.Request.Context(), id, run, p, size)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) setEnabled(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	var v struct {
		Revision int64 `json:"revision"`
		Enabled  *bool `json:"enabled"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 2048)
	if c.ShouldBindJSON(&v) != nil || v.Enabled == nil || v.Revision < 1 {
		response.BadRequest(c, "无效的监测任务状态")
		return
	}
	if !response.ErrorFrom(c, h.svc.SetTaskEnabled(c.Request.Context(), c.GetInt64(qualityUserIDKey), id, v.Revision, *v.Enabled)) {
		response.Success(c, gin.H{"updated": true})
	}
}

func (h *AccountQualityHandler) dispatchSettings(c *gin.Context) {
	v, e := h.svc.DispatchSettings(c.Request.Context())
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}

func (h *AccountQualityHandler) saveDispatchSettings(c *gin.Context) {
	var v service.QualityDispatchSettings
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1024)
	if c.ShouldBindJSON(&v) != nil || v.Revision < 1 {
		response.BadRequest(c, "无效的并发设置")
		return
	}
	saved, e := h.svc.SaveDispatchSettings(c.Request.Context(), v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, saved)
	}
}

func (h *AccountQualityHandler) retrySettings(c *gin.Context) {
	v, e := h.svc.RetrySettings(c.Request.Context())
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) saveRetrySettings(c *gin.Context) {
	var v service.QualityRetrySettings
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	if c.ShouldBindJSON(&v) != nil || v.Revision < 1 {
		response.BadRequest(c, "无效的重试设置")
		return
	}
	saved, e := h.svc.SaveRetrySettings(c.Request.Context(), v)
	if !response.ErrorFrom(c, e) {
		response.Success(c, saved)
	}
}
func (h *AccountQualityHandler) apiKeys(c *gin.Context) {
	p, ok := qualityPage(c)
	if !ok {
		return
	}
	v, n, e := h.svc.APIKeys(c.Request.Context(), c.GetInt64(qualityUserIDKey), c.Query("search"), p)
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, v, n, p, service.QualityPageSize)
	}
}
func (h *AccountQualityHandler) apiKeyAccounts(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	group, ok := qualityGroupParam(c)
	if !ok {
		return
	}
	v, e := h.svc.APIKeyAccounts(c.Request.Context(), c.GetInt64(qualityUserIDKey), id, group)
	if !response.ErrorFrom(c, e) {
		response.Success(c, v)
	}
}
func (h *AccountQualityHandler) latest(c *gin.Context) {
	id, ok := qualityParam(c, "id")
	if !ok {
		return
	}
	p, size, ok := qualityGalleryPage(c)
	if !ok {
		return
	}
	v, n, e := h.svc.Latest(c.Request.Context(), id, p, size)
	if !response.ErrorFrom(c, e) {
		response.Paginated(c, v, n, p, size)
	}
}
