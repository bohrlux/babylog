package httpapi

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/records"
)

// recordsHandler 处理喂养、睡眠、护理、健康（含生长）四类日常记录的 CRUD、批量补录与智能默认值接口。
// 路由组已挂载 requireBabyOwnershipMiddleware（校验归属并注入完整宝宝档案），各处理器直接从上下文读取 babyID。
type recordsHandler struct {
	recordStore *records.Store
	logger      *slog.Logger
}

func newRecordsHandler(recordStore *records.Store, logger *slog.Logger) *recordsHandler {
	return &recordsHandler{
		recordStore: recordStore,
		logger:      logger,
	}
}

// recordCRUD 是泛型 CRUD 方法集（类型参数 Rec=记录模型、In=写入载荷、Sum=每日小计），
// 用于将四类记录各自的 Store 方法绑定到统一的路由注册模板 `registerRecordRoutes`。
type recordCRUD[Rec any, In any, Sum any] struct {
	opPrefix string
	list     func(context.Context, int64, records.ListFilter) (*records.ListResult[Rec, Sum], error)
	create   func(context.Context, int64, In, ...records.WriteOptions) (*Rec, error)
	update   func(context.Context, int64, int64, In, ...records.WriteOptions) (*Rec, error)
	delete   func(context.Context, int64, int64) error
}

// registerRecordRoutes 将单类记录的 GET/POST/PUT/DELETE 统一注册到路由组，
// 保持四类记录的 JSON 解码、参数校验、状态码与错误处理语义完全一致。
func registerRecordRoutes[Rec any, In any, Sum any](
	group *gin.RouterGroup,
	path string,
	h *recordsHandler,
	crud recordCRUD[Rec, In, Sum],
) {
	group.GET(path, func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		filter, ok := parseListFilter(c)
		if !ok {
			return
		}
		res, err := crud.list(c.Request.Context(), babyID, filter)
		if err != nil {
			writeAPIError(c, h.logger, "list"+crud.opPrefix, err)
			return
		}
		c.JSON(http.StatusOK, res)
	})

	group.POST(path, func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		var input In
		if status, msg := decodeJSONBody(c, &input); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		force, ok := parseForceQuery(c)
		if !ok {
			return
		}
		rec, err := crud.create(c.Request.Context(), babyID, input, records.WriteOptions{Force: force})
		if err != nil {
			writeAPIError(c, h.logger, "create"+crud.opPrefix, err)
			return
		}
		c.JSON(http.StatusCreated, gin.H{"record": rec})
	})

	group.PUT(path+"/:id", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		var input In
		if status, msg := decodeJSONBody(c, &input); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		force, ok := parseForceQuery(c)
		if !ok {
			return
		}
		rec, err := crud.update(c.Request.Context(), babyID, id, input, records.WriteOptions{Force: force})
		if err != nil {
			writeAPIError(c, h.logger, "update"+crud.opPrefix, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"record": rec})
	})

	group.DELETE(path+"/:id", func(c *gin.Context) {
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		if err := crud.delete(c.Request.Context(), babyID, id); err != nil {
			writeAPIError(c, h.logger, "delete"+crud.opPrefix, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"deleted": true})
	})
}

// registerRoutes 挂载智能默认值、批量补录及四类日常记录的标准 CRUD 路由。
// 传入的 `h.recordStore.ListFeeding` 等属于 Go 的“方法值”（Method Value），已自动绑定接收者实例，无需再套匿名闭包。
func (h *recordsHandler) registerRoutes(group *gin.RouterGroup) {
	group.GET("/operations/:operationId", h.saveOperation)
	group.POST("/operations/:operationId", h.saveOperation)
	group.GET("/defaults", h.getDefaults)
	group.GET("/feeding/solids-summary", h.getSolidsSummary)
	group.POST("/batch", h.batchCreate)

	registerRecordRoutes(group, "/feeding", h, recordCRUD[records.FeedingRecord, records.FeedingInput, records.FeedingDailySummary]{
		opPrefix: "Feeding",
		list:     h.recordStore.ListFeeding,
		create:   h.recordStore.CreateFeeding,
		update:   h.recordStore.UpdateFeeding,
		delete:   h.recordStore.DeleteFeeding,
	})
	registerRecordRoutes(group, "/sleep", h, recordCRUD[records.SleepRecord, records.SleepInput, records.SleepDailySummary]{
		opPrefix: "Sleep",
		list:     h.recordStore.ListSleep,
		create:   h.recordStore.CreateSleep,
		update:   h.recordStore.UpdateSleep,
		delete:   h.recordStore.DeleteSleep,
	})
	registerRecordRoutes(group, "/care", h, recordCRUD[records.CareRecord, records.CareInput, records.CareDailySummary]{
		opPrefix: "Care",
		list:     h.recordStore.ListCare,
		create:   h.recordStore.CreateCare,
		update:   h.recordStore.UpdateCare,
		delete:   h.recordStore.DeleteCare,
	})
	registerRecordRoutes(group, "/health", h, recordCRUD[records.HealthRecord, records.HealthInput, records.HealthDailySummary]{
		opPrefix: "Health",
		list:     h.recordStore.ListHealth,
		create:   h.recordStore.CreateHealth,
		update:   h.recordStore.UpdateHealth,
		delete:   h.recordStore.DeleteHealth,
	})
}

// getDefaults 处理 GET /api/babies/:babyId/records/defaults，按可选 ?tz= 本地时区汇总返回智能默认值与预测结果。
func (h *recordsHandler) getDefaults(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	loc, ok := parseTimezoneQuery(c)
	if !ok {
		return
	}
	defaults, err := h.recordStore.GetSmartDefaults(c.Request.Context(), babyID, loc)
	if err != nil {
		writeAPIError(c, h.logger, "getDefaults", err)
		return
	}
	c.JSON(http.StatusOK, defaults)
}

// getSolidsSummary 处理 GET /api/babies/:babyId/records/feeding/solids-summary，汇总返回宝宝辅食排敏观察与已解锁食材清单。
func (h *recordsHandler) getSolidsSummary(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	summary, err := h.recordStore.GetSolidsSummary(c.Request.Context(), babyID)
	if err != nil {
		writeAPIError(c, h.logger, "getSolidsSummary", err)
		return
	}
	c.JSON(http.StatusOK, summary)
}

// batchCreate 处理 POST /api/babies/:babyId/records/batch，在单事务内原子创建多条喂养与护理记录（201 / 400 / 409，支持 ?force=true 确认放行）。
func (h *recordsHandler) batchCreate(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	var input records.BatchCreateInput
	if status, msg := decodeJSONBody(c, &input); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	force, ok := parseForceQuery(c)
	if !ok {
		return
	}
	res, err := h.recordStore.BatchCreate(c.Request.Context(), babyID, input, records.WriteOptions{Force: force})
	if err != nil {
		writeAPIError(c, h.logger, "batchCreateRecords", err)
		return
	}
	c.JSON(http.StatusCreated, res)
}
