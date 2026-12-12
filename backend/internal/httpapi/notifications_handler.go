package httpapi

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/notifications"
)

// notificationsHandler 处理宝宝级后台推送通道的配置管理与测试推送接口。
type notificationsHandler struct {
	store  *notifications.Store
	logger *slog.Logger
}

func newNotificationsHandler(store *notifications.Store, logger *slog.Logger) *notificationsHandler {
	return &notificationsHandler{
		store:  store,
		logger: logger,
	}
}

func (h *notificationsHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("", h.list)
	group.POST("", h.create)
	group.PUT("/:id", h.update)
	group.DELETE("/:id", h.delete)
	group.POST("/:id/test", h.testSend)
}

func (h *notificationsHandler) list(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	channels, err := h.store.List(c.Request.Context(), babyID)
	if err != nil {
		writeAPIError(c, h.logger, "listNotifications", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"channels": channels})
}

func (h *notificationsHandler) create(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	var in notifications.ChannelInput
	if status, msg := decodeJSONBody(c, &in); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	ch, err := h.store.Create(c.Request.Context(), babyID, in)
	if err != nil {
		writeAPIError(c, h.logger, "createNotification", err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{"channel": ch})
}

func (h *notificationsHandler) update(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	var in notifications.ChannelInput
	if status, msg := decodeJSONBody(c, &in); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	ch, err := h.store.Update(c.Request.Context(), babyID, id, in)
	if err != nil {
		writeAPIError(c, h.logger, "updateNotification", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"channel": ch})
}

func (h *notificationsHandler) delete(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	if err := h.store.Delete(c.Request.Context(), babyID, id); err != nil {
		writeAPIError(c, h.logger, "deleteNotification", err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"deleted": true})
}

func (h *notificationsHandler) testSend(c *gin.Context) {
	profile, ok := mustBabyProfile(c)
	if !ok {
		return
	}
	id, ok := parseIDParam(c)
	if !ok {
		return
	}
	res, err := h.store.TestSend(c.Request.Context(), profile.ID, id, profile.Nickname)
	if err != nil {
		writeAPIError(c, h.logger, "testNotification", err)
		return
	}
	c.JSON(http.StatusOK, res)
}
