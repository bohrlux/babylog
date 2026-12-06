package httpapi

import (
	"github.com/gin-gonic/gin"
	"github.com/nt1r/babylog/backend/internal/records"
	"log/slog"
	"net/http"
)

func registerSleepSessionRoutes(group *gin.RouterGroup, store *records.Store, logger *slog.Logger) {
	group.GET("", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		session, err := store.ActiveSleep(c.Request.Context(), babyID)
		if err != nil {
			writeAPIError(c, logger, "getActiveSleep", err)
			return
		}
		c.JSON(200, gin.H{"session": session})
	})
	save := func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		var id int64
		if c.Request.Method == http.MethodPut {
			id, ok = parseIDParam(c)
			if !ok {
				return
			}
		}
		var in records.SleepSessionInput
		if status, msg := decodeJSONBody(c, &in); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		session, err := store.SaveActiveSleep(c.Request.Context(), babyID, id, in)
		if err != nil {
			writeAPIError(c, logger, "saveActiveSleep", err)
			return
		}
		status := 200
		if id == 0 {
			status = 201
		}
		c.JSON(status, gin.H{"session": session})
	}
	group.POST("", save)
	group.PUT("/:id", save)
	action := func(finish bool) gin.HandlerFunc {
		return func(c *gin.Context) {
			babyID, ok := mustBabyID(c)
			if !ok {
				return
			}
			id, ok := parseIDParam(c)
			if !ok {
				return
			}
			var in records.SleepSessionAction
			if status, msg := decodeJSONBody(c, &in); status != 0 {
				c.JSON(status, gin.H{"error": msg})
				return
			}
			session, err := store.HandleActiveSleep(c.Request.Context(), babyID, id, in, finish)
			if err != nil {
				writeAPIError(c, logger, "handleActiveSleep", err)
				return
			}
			c.JSON(200, gin.H{"session": session})
		}
	}
	group.POST("/:id/finish", action(true))
	group.POST("/:id/cancel", action(false))
}
