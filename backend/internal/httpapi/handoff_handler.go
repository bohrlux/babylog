package httpapi

import (
	"github.com/gin-gonic/gin"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"log/slog"
	"time"
)

// registerHandoff 汇总正式记录与独立当前状态，沿用宝宝请求权限锁保证不与写入交错。
func registerHandoff(group *gin.RouterGroup, store *records.Store, reminderStore *reminders.Store, logger *slog.Logger) {
	group.GET("/handoff", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		hours, hasHours := c.GetQuery("hours")
		start, hasStart := c.GetQuery("start")
		if (hasHours && hours == "") || (hasStart && start == "") || (hasHours && hasStart) {
			c.JSON(400, gin.H{"error": "请指定一种有效时间范围"})
			return
		}
		snapshot, err := store.Handoff(c.Request.Context(), babyID, hours, start)
		if err != nil {
			writeAPIError(c, logger, "handoffRecords", err)
			return
		}
		sleep, err := store.ActiveSleep(c.Request.Context(), babyID)
		if err != nil {
			writeAPIError(c, logger, "handoffSleep", err)
			return
		}
		overview, err := reminderStore.Overview(c.Request.Context(), babyID)
		if err != nil {
			writeAPIError(c, logger, "handoffReminders", err)
			return
		}
		now, err := time.Parse(time.RFC3339, snapshot.UpdatedAt)
		if err != nil {
			writeAPIError(c, logger, "handoffTime", err)
			return
		}
		pending := []reminders.Occurrence{}
		until := timeutil.FormatUTC(now.Add(24 * time.Hour))
		for _, item := range overview.Pending {
			if item.ScheduledAt <= until {
				pending = append(pending, item)
			}
		}
		c.JSON(200, gin.H{"records": snapshot, "sleep": sleep, "pending": pending})
	})
}
