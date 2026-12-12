// Package httpapi 装配 Gin HTTP 引擎、安全中间件、认证接口、管理员用户管理、多宝宝业务接口及静态前端托管。
package httpapi

import (
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/dailylog"
	"github.com/nt1r/babylog/backend/internal/dashboard"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/export"
	"github.com/nt1r/babylog/backend/internal/growth"
	"github.com/nt1r/babylog/backend/internal/milkstash"
	"github.com/nt1r/babylog/backend/internal/notifications"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

// Options 控制 HTTP 路由装配所需的底层数据库（DB 为必填项）、时钟与外部运行参数。
type Options struct {
	DB              *database.DB
	Clock           func() time.Time
	CookieSecure    bool
	DistDir         string
	FallbackDistDir string
	Logger          *slog.Logger
}

// NewRouter 装配 Gin 引擎、安全中间件、认证、管理员用户管理、多宝宝档案、日常记录、首页看板、数据导出、疫苗管理与静态前端回退处理。
// 调用方须提供有效的 opts.DB，并应在进程启动入口（而非路由构造函数内）设置 gin.SetMode，避免全局状态并发竞争。
func NewRouter(opts Options) *gin.Engine {
	if opts.DB == nil || opts.DB.Gorm() == nil {
		panic("httpapi.NewRouter: opts.DB 不能为空")
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	clock := opts.Clock
	if clock == nil {
		clock = time.Now
	}

	gormDB := opts.DB.Gorm()
	authStore := auth.NewStore(gormDB).WithClock(clock)
	babyStore := baby.NewStore(gormDB).WithClock(clock)
	recordStore := records.NewStore(gormDB).WithClock(clock)
	dashboardSvc := dashboard.NewService(recordStore).WithClock(clock)
	exportSvc := export.NewService(recordStore).WithClock(clock)
	vaccineStore := vaccines.NewStore(gormDB).WithClock(clock)
	reminderStore := reminders.NewStore(gormDB).WithClock(clock)
	notifStore := notifications.NewStore(gormDB, nil).WithClock(clock)
	milkStashStore := milkstash.NewStore(gormDB).WithClock(clock)
	growthStore := growth.NewStore(gormDB).WithClock(clock)
	dailyLogSvc := dailylog.NewService(recordStore, vaccineStore).WithClock(clock)

	r := gin.New()
	r.RedirectTrailingSlash = false
	r.RedirectFixedPath = false
	r.RemoveExtraSlash = false
	r.HandleMethodNotAllowed = true

	r.Use(recoveryMiddleware(logger))
	r.Use(requestLoggerMiddleware(logger))
	r.Use(apiSecurityMiddleware())

	authH := newAuthHandler(authStore, opts.CookieSecure, logger)
	staticH := newStaticHandler(opts.DistDir, opts.FallbackDistDir, logger)

	api := r.Group("/api")
	{
		// 公开认证接口：会话探测、登录与退出均不经过 requireAuthMiddleware。
		authGroup := api.Group("/auth")
		authGroup.GET("/session", authH.getSession)
		authGroup.POST("/login", authH.login)
		authGroup.POST("/logout", authH.logout)

		// 已认证路由组：允许处于强制改密态的用户完成自助改密。
		protected := api.Group("")
		protected.Use(requireAuthMiddleware(authStore, logger, opts.CookieSecure))
		{
			protected.POST("/auth/change-password", authH.changePassword)

			// 业务与管理路由组：统一要求已完成初始密码修改（must_change_password = false）。
			ready := protected.Group("")
			ready.Use(requirePasswordChangedMiddleware())
			{
				adminUsersH := newAdminUsersHandler(authStore, logger)
				adminGroup := ready.Group("/admin/users", requireAdminMiddleware())
				adminUsersH.registerRoutes(adminGroup)

				adminBackupH := newAdminBackupHandler(opts.DB.DataDir(), logger)
				adminBackupGroup := ready.Group("/admin/backups", requireAdminMiddleware())
				adminBackupH.registerRoutes(adminBackupGroup)

				babyH := newBabyHandler(babyStore, logger)
				ready.GET("/babies", babyH.listProfiles)
				ready.POST("/babies", babyH.createProfile)
				registerInvitationInbox(ready, babyStore, logger)

				// 宝宝作用域业务路由组：统一按 (babyId, user.ID) 校验归属，未命中返回 404 防枚举。
				babyGroup := ready.Group("/babies/:babyId", requireBabyOwnershipMiddleware(babyStore, logger))
				{
					babyGroup.PUT("", babyH.updateProfile)
					babyGroup.DELETE("", babyH.deleteProfile)
					registerCaregiverRoutes(babyGroup, babyStore, logger)
					recH := newRecordsHandler(recordStore, logger)
					recH.registerRoutes(babyGroup.Group("/records"))
					registerSleepSessionRoutes(babyGroup.Group("/sleep-session"), recordStore, logger)
					registerBreastfeedingRoutes(babyGroup.Group("/breastfeeding-session"), recordStore, logger)
					registerReminderRoutes(babyGroup.Group("/reminders"), reminderStore, logger)
					registerHandoff(babyGroup, recordStore, reminderStore, logger)

					dashH := newDashboardHandler(dashboardSvc, logger)
					dashGroup := babyGroup.Group("/dashboard")
					dashGroup.GET("/summary", dashH.getSummary)
					dashGroup.GET("/trends", dashH.getTrends)

					visitSummaryH := newVisitSummaryHandler(recordStore, logger)
					visitSummaryH.registerRoutes(babyGroup.Group("/health"))

					dailyLogH := newDailyLogHandler(dailyLogSvc, logger)
					dailyLogH.registerRoutes(babyGroup.Group("/daily-log"))

					expH := newExportHandler(exportSvc, logger)
					babyGroup.GET("/export/xlsx", expH.exportXLSX)
					babyGroup.GET("/export/json", expH.exportJSON)
					babyGroup.POST("/import/json", expH.importJSON)

					vacH := newVaccinesHandler(vaccineStore, logger)
					vacGroup := babyGroup.Group("/vaccines")
					vacGroup.PUT("/default-clinic", babyH.updateDefaultClinic)
					vacH.registerRoutes(vacGroup)

					notifH := newNotificationsHandler(notifStore, logger)
					notifH.registerRoutes(babyGroup.Group("/notifications"))

					milkStashH := newMilkStashHandler(milkStashStore, logger)
					milkStashH.registerRoutes(babyGroup.Group("/milk-stash"))

					growthH := newGrowthHandler(growthStore, logger)
					growthH.registerRoutes(babyGroup)
				}
			}
		}
	}

	r.NoMethod(func(c *gin.Context) {
		c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "不支持此请求方法"})
	})

	r.NoRoute(func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api/") {
			c.JSON(http.StatusNotFound, gin.H{"error": "接口不存在"})
			return
		}
		staticH.serve(c)
	})

	return r
}
