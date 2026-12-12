package httpapi

import (
	"fmt"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/export"
)

const maxImportJSONBytes = 2 * 1024 * 1024

// exportHandler 处理宝宝照护数据的多 Sheet Excel（.xlsx）导出下载接口。
// 路由组已挂载 requireBabyOwnershipMiddleware，前置校验目标宝宝归属于当前登录用户。
type exportHandler struct {
	svc    *export.Service
	logger *slog.Logger
}

func newExportHandler(svc *export.Service, logger *slog.Logger) *exportHandler {
	return &exportHandler{
		svc:    svc,
		logger: logger,
	}
}

// exportXLSX 处理 GET /api/babies/:babyId/export/xlsx，按指定时区、日期范围与分类返回标准 .xlsx 附件。
func (h *exportHandler) exportXLSX(c *gin.Context) {
	profile, loc, ok := parseBabyTimezoneContext(c)
	if !ok {
		return
	}

	categoriesRaw, categoriesProvided := c.GetQuery("categories")
	res, err := h.svc.BuildXLSX(c.Request.Context(), export.Params{
		BabyID:             profile.ID,
		BabyNickname:       profile.Nickname,
		DaysRaw:            c.Query("days"),
		StartRaw:           c.Query("start"),
		EndRaw:             c.Query("end"),
		CategoriesRaw:      categoriesRaw,
		CategoriesProvided: categoriesProvided,
		Loc:                loc,
	})
	if err != nil {
		writeAPIError(c, h.logger, "exportXLSX", err)
		return
	}

	c.Header("Content-Disposition", fmt.Sprintf(
		`attachment; filename="%s"; filename*=UTF-8''%s`,
		res.FilenameASCII,
		url.PathEscape(res.FilenameUTF8),
	))
	c.Data(http.StatusOK, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", res.Content)
}

// exportJSON 处理 GET /api/babies/:babyId/export/json，导出当前宝宝的无损可迁移 JSON 数据包。
func (h *exportHandler) exportJSON(c *gin.Context) {
	profile, ok := mustBabyProfile(c)
	if !ok {
		return
	}
	res, err := h.svc.BuildJSONBundle(c.Request.Context(), profile.ID, profile.Nickname)
	if err != nil {
		writeAPIError(c, h.logger, "exportJSON", err)
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf(
		`attachment; filename="%s"; filename*=UTF-8''%s`,
		res.FilenameASCII,
		url.PathEscape(res.FilenameUTF8),
	))
	c.Data(http.StatusOK, "application/json; charset=utf-8", res.Content)
}

// importJSON 处理 POST /api/babies/:babyId/import/json，仅管理者/所有者可执行原子去重导入。
func (h *exportHandler) importJSON(c *gin.Context) {
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	var req export.ImportBabyJSONRequest
	if status, msg := decodeJSONBodyLimited(c, maxImportJSONBytes, "请使用 JSON 格式提交导入数据", "导入数据格式不正确", &req); status != 0 {
		c.JSON(status, gin.H{"error": msg})
		return
	}
	res, err := h.svc.ImportJSONBundle(c.Request.Context(), babyID, req)
	if err != nil {
		writeAPIError(c, h.logger, "importJSON", err)
		return
	}
	c.JSON(http.StatusOK, res)
}
