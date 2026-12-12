package httpapi

import (
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/records"
)

// visitSummaryHandler 处理宝宝生病就医速览聚合接口，仅供只读汇总查看，不构成医疗建议。
type visitSummaryHandler struct {
	recordStore *records.Store
	logger      *slog.Logger
}

func newVisitSummaryHandler(recordStore *records.Store, logger *slog.Logger) *visitSummaryHandler {
	return &visitSummaryHandler{
		recordStore: recordStore,
		logger:      logger,
	}
}

func (h *visitSummaryHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("/visit-summary", h.getVisitSummary)
}

// getVisitSummary 处理 GET /api/babies/:babyId/health/visit-summary?hours=72&tz=<IANA>。
func (h *visitSummaryHandler) getVisitSummary(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}
	summary, err := h.recordStore.BuildVisitSummary(
		c.Request.Context(),
		profile.ID,
		c.Query("hours"),
		loc,
		profile.BirthWeightKg,
	)
	if err != nil {
		writeAPIError(c, h.logger, "getVisitSummary", err)
		return
	}
	c.JSON(http.StatusOK, summary)
}
