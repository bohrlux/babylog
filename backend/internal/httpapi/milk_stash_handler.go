package httpapi

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/milkstash"
)

// milkStashHandler 处理宝宝吸奶记录与母乳冻奶库存接口，复用记录权限矩阵。
type milkStashHandler struct {
	store  *milkstash.Store
	logger *slog.Logger
}

func newMilkStashHandler(store *milkstash.Store, logger *slog.Logger) *milkStashHandler {
	return &milkStashHandler{
		store:  store,
		logger: logger,
	}
}

func (h *milkStashHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("", h.list)
	group.POST("", h.create)
	group.PUT("/:id", h.update)
	group.POST("/:id/consume", h.consume)
	group.DELETE("/:id", h.delete)
}

func (h *milkStashHandler) list(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	res, err := h.store.Overview(c.Request.Context(), babyID, c.Query("status"))
	if err != nil {
		writeAPIError(c, h.logger, "listMilkStash", err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *milkStashHandler) create(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	var input milkstash.CreateInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	bag, err := h.store.Create(c.Request.Context(), babyID, input)
	if err != nil {
		writeAPIError(c, h.logger, "createMilkStash", err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"bag": bag})
}

func (h *milkStashHandler) update(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	var input milkstash.UpdateInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	bag, err := h.store.Update(c.Request.Context(), babyID, id, input)
	if err != nil {
		writeAPIError(c, h.logger, "updateMilkStash", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"bag": bag})
}

func (h *milkStashHandler) consume(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	var input milkstash.ConsumeInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	res, err := h.store.Consume(c.Request.Context(), babyID, id, input)
	if err != nil {
		writeAPIError(c, h.logger, "consumeMilkStash", err)
		return
	}
	c.JSON(http.StatusOK, res)
}

func (h *milkStashHandler) delete(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	if err := h.store.Delete(c.Request.Context(), babyID, id); err != nil {
		writeAPIError(c, h.logger, "deleteMilkStash", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}
