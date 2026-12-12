package httpapi

import (
	"fmt"
	"log/slog"
	"net/http"
	"net/url"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/database"
)

// adminBackupHandler 处理系统管理员通过 Web 端触发并下载经校验 SQLite 快照归档的接口。
type adminBackupHandler struct {
	dataDir string
	logger  *slog.Logger
}

func newAdminBackupHandler(dataDir string, logger *slog.Logger) *adminBackupHandler {
	return &adminBackupHandler{
		dataDir: dataDir,
		logger:  logger,
	}
}

func (h *adminBackupHandler) registerRoutes(group *gin.RouterGroup) {
	group.POST("/download", h.downloadSnapshot)
}

func (h *adminBackupHandler) downloadSnapshot(c *gin.Context) {
	archive, filename, err := database.BuildBackupArchiveZip(c.Request.Context(), h.dataDir, "babylog")
	if err != nil {
		writeAPIError(c, h.logger, "downloadAdminBackup", err)
		return
	}
	c.Header("Content-Disposition", fmt.Sprintf(
		`attachment; filename="%s"; filename*=UTF-8''%s`,
		filename,
		url.PathEscape(filename),
	))
	c.Data(http.StatusOK, "application/zip", archive)
}
