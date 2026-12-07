package httpapi

import (
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/nt1r/babylog/backend/internal/records"
	"log/slog"
	"net/http"
)

// registerBreastfeedingRoutes 在既有宝宝归属门禁下挂载共享计时读取与显式动作。
func registerBreastfeedingRoutes(group *gin.RouterGroup, store *records.Store, logger *slog.Logger) {
	group.GET("", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		session, err := store.ActiveBreastfeeding(c.Request.Context(), babyID)
		if err != nil {
			writeAPIError(c, logger, "activeBreastfeeding", err)
			return
		}
		c.JSON(200, gin.H{"session": session})
	})
	handle := func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		var id int64
		if c.Param("id") != "" {
			id, ok = parseIDParam(c)
			if !ok {
				return
			}
		}
		var input records.BreastfeedingAction
		if status, msg := decodeJSONBody(c, &input); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		session, err := store.HandleBreastfeeding(c.Request.Context(), babyID, id, input)
		if errors.Is(err, records.ErrBreastfeedingConflict) {
			c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
			return
		}
		if err != nil {
			writeAPIError(c, logger, "handleBreastfeeding", err)
			return
		}
		c.JSON(200, gin.H{"session": session})
	}
	group.POST("", handle)
	group.POST("/:id", handle)
}
