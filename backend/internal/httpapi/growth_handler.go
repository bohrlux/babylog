package httpapi

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/growth"
)

// growthHandler 处理宝宝发育里程碑与儿保体检档案接口。
type growthHandler struct {
	store  *growth.Store
	logger *slog.Logger
}

func newGrowthHandler(store *growth.Store, logger *slog.Logger) *growthHandler {
	return &growthHandler{
		store:  store,
		logger: logger,
	}
}

func (h *growthHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("/milestones", h.listMilestones)
	group.POST("/milestones", h.createMilestone)
	group.PUT("/milestones/:id", h.updateMilestone)
	group.DELETE("/milestones/:id", h.deleteMilestone)

	group.GET("/checkups", h.listCheckups)
	group.POST("/checkups", h.createCheckup)
	group.PUT("/checkups/:id", h.updateCheckup)
	group.DELETE("/checkups/:id", h.deleteCheckup)
}

func (h *growthHandler) listMilestones(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	items, err := h.store.ListMilestones(c.Request.Context(), babyID)
	if err != nil {
		writeAPIError(c, h.logger, "listMilestones", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *growthHandler) createMilestone(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}
	var input growth.MilestoneInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	item, err := h.store.CreateMilestone(c.Request.Context(), profile.ID, input, loc)
	if err != nil {
		writeAPIError(c, h.logger, "createMilestone", err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"item": item})
}

func (h *growthHandler) updateMilestone(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	var input growth.MilestoneInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	item, err := h.store.UpdateMilestone(c.Request.Context(), profile.ID, id, input, loc)
	if err != nil {
		writeAPIError(c, h.logger, "updateMilestone", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"item": item})
}

func (h *growthHandler) deleteMilestone(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	if err := h.store.DeleteMilestone(c.Request.Context(), babyID, id); err != nil {
		writeAPIError(c, h.logger, "deleteMilestone", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *growthHandler) listCheckups(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	items, err := h.store.ListCheckups(c.Request.Context(), babyID)
	if err != nil {
		writeAPIError(c, h.logger, "listCheckups", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *growthHandler) createCheckup(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}
	var input growth.CheckupInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	item, err := h.store.CreateCheckup(c.Request.Context(), profile.ID, input, loc)
	if err != nil {
		writeAPIError(c, h.logger, "createCheckup", err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"item": item})
}

func (h *growthHandler) updateCheckup(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	var input growth.CheckupInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	item, err := h.store.UpdateCheckup(c.Request.Context(), profile.ID, id, input, loc)
	if err != nil {
		writeAPIError(c, h.logger, "updateCheckup", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"item": item})
}

func (h *growthHandler) deleteCheckup(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	if err := h.store.DeleteCheckup(c.Request.Context(), babyID, id); err != nil {
		writeAPIError(c, h.logger, "deleteCheckup", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}
