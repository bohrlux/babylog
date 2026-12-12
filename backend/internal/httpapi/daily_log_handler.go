package httpapi

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/dailylog"
)

// dailyLogHandler 处理按日/时间段聚合的只读每日日志与日历活跃标记查询接口。
// 路由组已挂载 requireBabyOwnershipMiddleware，前置校验目标宝宝归属于当前登录用户。
type dailyLogHandler struct {
	svc    *dailylog.Service
	logger *slog.Logger
}

func newDailyLogHandler(svc *dailylog.Service, logger *slog.Logger) *dailyLogHandler {
	return &dailyLogHandler{
		svc:    svc,
		logger: logger,
	}
}

func (h *dailyLogHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("", h.getDailyLog)
	group.GET("/calendar", h.getCalendarMarkers)
}

// getDailyLog 处理 GET /api/babies/:babyId/daily-log，按可选起止日期与 IANA 时区返回活跃日完整日志与时段概览。
func (h *dailyLogHandler) getDailyLog(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	loc, ok := parseTimezoneQuery(c)
	if !ok {
		return
	}
	res, err := h.svc.GetDailyLog(c.Request.Context(), babyID, c.Query("start"), c.Query("end"), loc)
	if err != nil {
		writeAPIError(c, h.logger, "getDailyLog", err)
		return
	}
	c.JSON(http.StatusOK, res)
}

// getCalendarMarkers 处理 GET /api/babies/:babyId/daily-log/calendar，按起止日期与时区返回日历圆点标记。
func (h *dailyLogHandler) getCalendarMarkers(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	loc, ok := parseTimezoneQuery(c)
	if !ok {
		return
	}
	res, err := h.svc.GetCalendarMarkers(c.Request.Context(), babyID, c.Query("start"), c.Query("end"), loc)
	if err != nil {
		writeAPIError(c, h.logger, "getDailyLogCalendar", err)
		return
	}
	c.JSON(http.StatusOK, res)
}
