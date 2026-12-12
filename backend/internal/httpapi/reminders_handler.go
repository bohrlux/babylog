package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
)

// registerReminderRoutes 在已有宝宝归属门禁后注册提醒接口；用药写入复用健康领域校验。
func registerReminderRoutes(group *gin.RouterGroup, store *reminders.Store, logger *slog.Logger) {
	group.GET("", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		result, err := store.Overview(c.Request.Context(), babyID)
		if err != nil {
			writeAPIError(c, logger, "listReminders", err)
			return
		}
		c.JSON(http.StatusOK, result)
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
		var in reminders.Input
		if status, msg := decodeJSONBody(c, &in); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		plan, err := store.Save(c.Request.Context(), babyID, id, in)
		if err != nil {
			writeAPIError(c, logger, "saveReminder", err)
			return
		}
		status := http.StatusOK
		if id == 0 {
			status = http.StatusCreated
		}
		c.JSON(status, gin.H{"plan": plan})
	}
	group.POST("", save)
	group.PUT("/:id", save)
	group.POST("/:id/handle", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		var in reminders.HandleInput
		if status, msg := decodeJSONBody(c, &in); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		outcome, err := store.Handle(c.Request.Context(), babyID, id, in, func(ctx context.Context, tx *gorm.DB, babyID int64, in reminders.HandleInput, now time.Time) (int64, error) {
			record, err := records.NewStore(tx).WithClock(func() time.Time { return now }).CreateHealth(ctx, babyID, records.HealthInput{Subtype: records.HealthSubtypeMedicine, RecordedAt: in.ActualAt, MedicineName: &in.MedicineName, MedicineDosage: &in.MedicineDosage}, records.WriteOptions{Force: true})
			if err != nil {
				return 0, err
			}
			return record.ID, nil
		})
		if err != nil {
			writeAPIError(c, logger, "handleReminder", err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"outcome": outcome})
	})
}
