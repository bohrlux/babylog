package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/baby"
	"github.com/nt1r/babylog/backend/internal/dailylog"
	"github.com/nt1r/babylog/backend/internal/dashboard"
	"github.com/nt1r/babylog/backend/internal/export"
	"github.com/nt1r/babylog/backend/internal/growth"
	"github.com/nt1r/babylog/backend/internal/milkstash"
	"github.com/nt1r/babylog/backend/internal/notifications"
	"github.com/nt1r/babylog/backend/internal/records"
	"github.com/nt1r/babylog/backend/internal/reminders"
	"github.com/nt1r/babylog/backend/internal/timeutil"
	"github.com/nt1r/babylog/backend/internal/vaccines"
)

const (
	// maxAPIBodyBytes 限制常规业务 JSON 请求体最大为 64 KiB，防止恶意超大载荷。
	maxAPIBodyBytes = 64 * 1024
	// maxAuthBodyBytes 限制认证与账号管理 JSON 请求体最大为 16 KiB，收紧高敏感入口的载荷上限。
	maxAuthBodyBytes = 16 * 1024
)

// readJSONBytes 统一校验 JSON Content-Type 与载荷上限（精确区分 415/413/400），
// 供认证管理接口（16 KiB）与常规业务写入接口（64 KiB）共用同一道安全守卫。
func readJSONBytes(c *gin.Context, maxBytes int64, wrongCTMsg string) ([]byte, int, string) {
	mediaType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return nil, http.StatusUnsupportedMediaType, wrongCTMsg
	}

	// 快速路径：若请求头声明的 Content-Length 已超限，直接返回 413，无需读取请求体。
	if c.Request.ContentLength > maxBytes {
		return nil, http.StatusRequestEntityTooLarge, "请求内容过大"
	}

	// 流式兜底：使用 http.MaxBytesReader 限制实际读取字节数（防御 chunked 传输或伪造 Content-Length），
	// 超限时通过 errors.As 识别 *http.MaxBytesError 并返回 413。
	limited := http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
	body, err := io.ReadAll(limited)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			return nil, http.StatusRequestEntityTooLarge, "请求内容过大"
		}
		return nil, http.StatusBadRequest, "请求内容读取失败"
	}

	return body, 0, ""
}

// decodeJSONBodyLimited 严格校验 JSON Content-Type、载荷大小、未知字段与尾随内容，精确区分 415/413/400。
func decodeJSONBodyLimited(c *gin.Context, maxBytes int64, wrongCTMsg, badJSONMsg string, dst any) (int, string) {
	body, status, msg := readJSONBytes(c, maxBytes, wrongCTMsg)
	if status != 0 {
		return status, msg
	}

	// DisallowUnknownFields 拒绝前端传入契约之外的未知字段，防止字段拼写错误被静默吞掉。
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return http.StatusBadRequest, badJSONMsg
	}
	// 再尝试解码一次：合法单对象后只应剩下 io.EOF，以此拒绝 `{...}{...}` 等尾随多余内容。
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return http.StatusBadRequest, badJSONMsg
	}
	return 0, ""
}

// decodeJSONBody 使用常规业务载荷上限（64 KiB）执行严格 JSON 解码。
func decodeJSONBody(c *gin.Context, dst any) (int, string) {
	return decodeJSONBodyLimited(c, maxAPIBodyBytes, "请使用 JSON 格式提交数据", "请求数据格式不正确", dst)
}

// decodeAuthJSONBody 使用认证与账号管理载荷上限（16 KiB）执行严格 JSON 解码。
func decodeAuthJSONBody(c *gin.Context, dst any) (int, string) {
	return decodeJSONBodyLimited(c, maxAuthBodyBytes, "请使用 JSON 格式提交数据", "请求数据格式不正确", dst)
}

// parseTimezoneQuery 从查询参数解析 IANA 时区（缺失时默认 Asia/Shanghai），非法时直接写回 400。
func parseTimezoneQuery(c *gin.Context) (*time.Location, bool) {
	loc, err := timeutil.LoadLocation(c.Query("tz"))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return nil, false
	}
	return loc, true
}

// parsePositiveIntParam 解析指定路径参数为正整数，非法时直接写回 HTTP 400 中文错误。
func parsePositiveIntParam(c *gin.Context, paramName, invalidMsg string) (int64, bool) {
	raw := strings.TrimSpace(c.Param(paramName))
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": invalidMsg})
		return 0, false
	}
	return id, true
}

// parseIDParam 解析路径参数 :id 为正整数。
func parseIDParam(c *gin.Context) (int64, bool) {
	return parsePositiveIntParam(c, "id", "无效的记录编号")
}

// parseBabyTimezoneContext 统一提取中间件注入的宝宝档案上下文与请求 IANA 时区，供看板、导出与疫苗处理器共用。
func parseBabyTimezoneContext(c *gin.Context) (*baby.Profile, *time.Location, bool) {
	profile, ok := mustBabyProfile(c)
	if !ok {
		return nil, nil, false
	}
	loc, ok := parseTimezoneQuery(c)
	if !ok {
		return nil, nil, false
	}
	return profile, loc, true
}

// parseForceQuery 解析日常记录写入接口的可选 force 查询参数：
// 省略回退为 false；仅接受 true/1/false/0，显式传空或非法值一律返回 HTTP 400。
func parseForceQuery(c *gin.Context) (bool, bool) {
	raw, exists := c.GetQuery("force")
	if !exists {
		return false, true
	}
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "true", "1":
		return true, true
	case "false", "0":
		return false, true
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "force 参数无效"})
		return false, false
	}
}

// writeAPIError 将各领域包的预期业务校验/状态冲突/未命中错误统一映射为结构化中文 JSON 响应
// （含 *records.EntryGuardError 映射为 409 + code/warnings），其余未预期底层错误仅记录脱敏日志并返回 500；
// 认证登录与改密（需 401/403 凭据分流与清 Cookie）保留在 authHandler。
func writeAPIError(c *gin.Context, logger *slog.Logger, op string, err error) {
	var (
		authValErr      *auth.ValidationError
		babyValErr      *baby.ValidationError
		recordsValErr   *records.ValidationError
		entryGuardErr   *records.EntryGuardError
		vaccinesValErr  *vaccines.ValidationError
		dashboardValErr *dashboard.ValidationError
		dailyLogValErr  *dailylog.ValidationError
		exportValErr    *export.ValidationError
		reminderValErr  *reminders.ValidationError
		notifValErr     *notifications.ValidationError
		milkValErr      *milkstash.ValidationError
		growthValErr    *growth.ValidationError
	)
	switch {
	case errors.Is(err, records.ErrSleepSessionConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
	case errors.As(err, &reminderValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": reminderValErr.Error()})
	case errors.Is(err, reminders.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
	case errors.Is(err, reminders.ErrConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
	case errors.Is(err, auth.ErrRateLimited):
		c.JSON(http.StatusTooManyRequests, gin.H{"error": err.Error()})
	case errors.As(err, &authValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": authValErr.Error()})
	case errors.As(err, &babyValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": babyValErr.Error()})
	case errors.As(err, &recordsValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": recordsValErr.Error()})
	case errors.As(err, &entryGuardErr):
		c.JSON(http.StatusConflict, gin.H{
			"code":     records.EntryGuardCode,
			"error":    entryGuardErr.Error(),
			"warnings": entryGuardErr.Warnings,
		})
	case errors.As(err, &vaccinesValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": vaccinesValErr.Error()})
	case errors.As(err, &dashboardValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": dashboardValErr.Error()})
	case errors.As(err, &dailyLogValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": dailyLogValErr.Error()})
	case errors.As(err, &exportValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": exportValErr.Error()})
	case errors.As(err, &notifValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": notifValErr.Error()})
	case errors.As(err, &milkValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": milkValErr.Error()})
	case errors.As(err, &growthValErr):
		c.JSON(http.StatusBadRequest, gin.H{"error": growthValErr.Error()})
	case errors.Is(err, auth.ErrAdminProtected), errors.Is(err, vaccines.ErrCannotDeleteNIP):
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
	case errors.Is(err, auth.ErrUserNotFound),
		errors.Is(err, baby.ErrNotFound),
		errors.Is(err, records.ErrNotFound),
		errors.Is(err, vaccines.ErrNotFound),
		errors.Is(err, notifications.ErrNotFound),
		errors.Is(err, milkstash.ErrNotFound),
		errors.Is(err, growth.ErrNotFound):
		c.JSON(http.StatusNotFound, gin.H{"error": err.Error()})
	case errors.Is(err, auth.ErrUsernameExists), errors.Is(err, vaccines.ErrTemplateAlreadyAdded), errors.Is(err, milkstash.ErrConflict):
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
	default:
		logger.Error(op+" failed", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "服务器暂时无法处理请求"})
	}
}

// parseListFilter 解析记录列表查询的时区并透传原始筛选与分页参数，由 records 领域层统一校验合法区间与默认值。
func parseListFilter(c *gin.Context) (records.ListFilter, bool) {
	loc, ok := parseTimezoneQuery(c)
	if !ok {
		return records.ListFilter{}, false
	}

	return records.ListFilter{
		Subtype:   c.Query("subtype"),
		Range:     c.Query("range"),
		StartRaw:  c.Query("start"),
		EndRaw:    c.Query("end"),
		Query:     c.Query("q"),
		Loc:       loc,
		LimitRaw:  c.Query("limit"),
		OffsetRaw: c.Query("offset"),
	}, true
}
