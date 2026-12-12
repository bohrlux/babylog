package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/nt1r/babylog/backend/internal/records"
)

// saveOperation 对保存与只读核对共用账号及宝宝边界，创建结果与持久化回执由 Store 原子处理。
func (h *recordsHandler) saveOperation(c *gin.Context) {
	user, ok := mustAuthUser(c)
	if !ok {
		return
	}
	if expected, present := c.GetQuery("expected_user_id"); present {
		id, err := strconv.ParseInt(expected, 10, 64)
		if err != nil || id <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "预期账号无效"})
			return
		}
		if id != user.ID {
			c.JSON(http.StatusConflict, gin.H{"error": "账号已切换，请返回原账号继续同步", "code": "ACCOUNT_CHANGED"})
			return
		}
	}
	babyID, ok := mustBabyID(c)
	if !ok {
		return
	}
	var result *records.SaveOperationResult
	var err error
	if c.Request.Method == http.MethodGet {
		result, err = h.recordStore.GetSaveOperation(c.Request.Context(), user.ID, babyID, c.Param("operationId"))
	} else {
		var input records.SaveOperationInput
		if status, msg := decodeJSONBody(c, &input); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		force, ok := parseForceQuery(c)
		if !ok {
			return
		}
		result, err = h.recordStore.SaveOperation(c.Request.Context(), user.ID, babyID, c.Param("operationId"), input, records.WriteOptions{Force: force})
	}
	if err != nil {
		switch {
		case errors.Is(err, records.ErrNotFound):
			c.JSON(http.StatusNotFound, gin.H{"error": "尚未查到这次保存", "code": "SAVE_NOT_FOUND"})
		case errors.Is(err, records.ErrSaveConflict):
			c.JSON(http.StatusConflict, gin.H{"error": err.Error(), "code": "SAVE_CONFLICT"})
		case errors.Is(err, records.ErrSaveExpired):
			c.JSON(http.StatusGone, gin.H{"error": err.Error(), "code": "SAVE_EXPIRED"})
		default:
			writeAPIError(c, h.logger, "saveOperation", err)
		}
		return
	}
	c.JSON(http.StatusOK, result)
}
