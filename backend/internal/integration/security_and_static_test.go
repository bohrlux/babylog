package integration_test

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/records"
)

/*
 * Spec: admin-auth / Administrator login and session creation / Reject cross-origin state-changing requests; Reject unsupported content type or oversized login body
 * Spec: daily-records / Authenticated access and baby-profile precondition for records
 * 测试场景：验证全局 API 安全中间件、严格 JSON 契约解码、HTTP 方法路由兜底与未预期 Panic 恢复。
 * 业务背景：所有状态变更接口面临跨站 CSRF、超大载荷、非 JSON 伪造及前后端字段漂移风险，必须在路由中间件与解码层统一拦死并保证零脏写。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：已初始化并登录管理员，另建普通用户 SecUser 用于验证跨源 PATCH 防护
 * - 宝宝档案：默认档案小汤圆（2026-07-15，female）
 * - 前置业务记录：无（步骤 1 内为测试 PUT/DELETE 跨源先写入 1 条配方奶记录）
 * 测试目标：
 * 1. 验证 POST/PUT/PATCH/DELETE 跨源及 Origin=null/畸形 Origin 请求均返回 403 且无脏写，而省略 Origin 请求头的同源/非浏览器写请求正常放行。
 * 2. 验证非 JSON Content-Type 返回 415，超限请求体（含 Content-Length 快速路径与 chunked 流式 MaxBytesReader 兜底）返回 413。
 * 3. 验证登录畸形载荷、业务接口未知字段（DisallowUnknownFields）与尾随多 JSON 均返回 400，非法方法返回 405，未知 /api/* 返回 404。
 * 4. 验证未预期 panic 被恢复中间件捕获并统一返回中文 500 JSON。
 */
func TestAPISecurityGuards(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t)
	_, secUser := app.CreateUserViaAdmin("SecUser", "secuser-init-secret-123")
	s := app.Scenario()
	b := s.EnsureBaby()
	feedURL := babyPath(b.ID, "/records/feeding")
	client := app.Client()

	// 1. 跨来源保护覆盖 POST/PUT/PATCH/DELETE 全部写方法与 Origin=null/畸形 Origin 且零脏写；无 Origin 头允许正常写入。
	evilClient := client.WithOrigin("http://evil.example")
	for _, tc := range []struct {
		path string
		body any
	}{
		{"/api/auth/login", map[string]string{"username": defaultAdminUser, "password": defaultAdminPass}},
		{"/api/auth/logout", nil},
		{"/api/auth/change-password", map[string]string{"current_password": defaultAdminPass, "new_password": "new-cross-origin-secret"}},
		{feedURL, map[string]any{"subtype": "formula", "amount_ml": 100, "recorded_at": "2026-11-23T01:00:00Z"}},
	} {
		evilClient.Post(t, tc.path, tc.body).RequireError(t, http.StatusForbidden, "跨来源")
	}
	for _, badOrigin := range []string{"null", "://bad-origin"} {
		client.WithOrigin(badOrigin).Post(t, feedURL, records.FeedingInput{
			Subtype:    records.FeedingSubtypeFormula,
			AmountML:   ptr(100),
			RecordedAt: "2026-11-23T01:00:00Z",
		}).RequireError(t, http.StatusForbidden, "跨来源")
	}
	evilClient.Patch(t, fmt.Sprintf("/api/admin/users/%d", secUser.ID), map[string]bool{"disabled": true}).
		RequireError(t, http.StatusForbidden, "跨来源")
	if persistedUser := FirstRow[auth.User](t, app, "id = ?", secUser.ID); persistedUser.Disabled {
		t.Fatalf("跨源 PATCH 被拒后目标用户不应被停用：%+v", persistedUser)
	}
	if got := CountRows[records.FeedingRecord](t, app, ""); got != 0 {
		t.Fatalf("跨源 POST 被拒后不应落库喂养记录，实际 %d", got)
	}

	// 省略 Origin 头发起合法写入（模拟同源直调或非浏览器客户端），随后验证跨源 PUT/DELETE 同样返回 403 且记录完好。
	noOriginResp := client.WithOrigin("").Post(t, feedURL, records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(100),
		RecordedAt: "2026-11-23T01:00:00Z",
	})
	created := DecodeStatus[struct {
		Record records.FeedingRecord `json:"record"`
	}](t, noOriginResp, http.StatusCreated).Record

	evilClient.Put(t, fmt.Sprintf("%s/%d", feedURL, created.ID), records.FeedingInput{
		Subtype:    records.FeedingSubtypeFormula,
		AmountML:   ptr(180),
		RecordedAt: "2026-11-23T01:00:00Z",
	}).RequireError(t, http.StatusForbidden, "跨来源")
	evilClient.Delete(t, fmt.Sprintf("%s/%d", feedURL, created.ID)).
		RequireError(t, http.StatusForbidden, "跨来源")
	if row := FirstRow[records.FeedingRecord](t, app, "id = ?", created.ID); row.AmountML == nil || *row.AmountML != 100 {
		t.Fatalf("跨源 PUT/DELETE 被拒后原记录不应被篡改或删除：%+v", row)
	}

	// 2. 非 JSON Content-Type 返回 415，超限请求体（含 Content-Length 与 chunked MaxBytesReader 两条路径）返回 413。
	client.DoRaw(t, http.MethodPost, "/api/auth/login", "text/plain", []byte("username=admin")).
		RequireError(t, http.StatusUnsupportedMediaType, "")
	client.DoRaw(t, http.MethodPost, feedURL, "text/plain", []byte("subtype=formula")).
		RequireError(t, http.StatusUnsupportedMediaType, "")

	oversizedLogin, _ := json.Marshal(map[string]string{
		"username": defaultAdminUser,
		"password": strings.Repeat("x", 20*1024),
	})
	client.DoRaw(t, http.MethodPost, "/api/auth/login", "application/json", oversizedLogin).
		RequireError(t, http.StatusRequestEntityTooLarge, "")

	oversizedAdminPatch := []byte(`{"disabled":true` + strings.Repeat(" ", 20*1024) + `}`)
	client.DoRaw(t, http.MethodPatch, fmt.Sprintf("/api/admin/users/%d", secUser.ID), "application/json", oversizedAdminPatch).
		RequireError(t, http.StatusRequestEntityTooLarge, "")

	oversizedRecord, _ := json.Marshal(map[string]any{
		"subtype":     "formula",
		"amount_ml":   100,
		"recorded_at": "2026-11-23T01:00:00Z",
		"note":        strings.Repeat("a", 70*1024),
	})
	client.DoRaw(t, http.MethodPost, feedURL, "application/json", oversizedRecord).
		RequireError(t, http.StatusRequestEntityTooLarge, "")

	// 通过结构封装屏蔽字节长度触发 HTTP chunked 传输（ContentLength = -1），实测 MaxBytesReader 流式兜底返回 413。
	chunkedReq, err := http.NewRequest(http.MethodPost, app.Server.URL+feedURL, io.NopCloser(bytes.NewReader(oversizedRecord)))
	if err != nil {
		t.Fatalf("构造 chunked 请求失败：%v", err)
	}
	chunkedReq.ContentLength = -1
	chunkedReq.Header.Set("Content-Type", "application/json")
	chunkedReq.Header.Set("Origin", app.Server.URL)
	chunkedReq.Header.Set("Cookie", client.cookie)
	chunkedHTTPResp, err := app.Server.Client().Do(chunkedReq)
	if err != nil {
		t.Fatalf("发起 chunked 超限请求失败：%v", err)
	}
	chunkedBody, readErr := io.ReadAll(chunkedHTTPResp.Body)
	_ = chunkedHTTPResp.Body.Close()
	if readErr != nil {
		t.Fatalf("读取 chunked 超限响应体失败：%v", readErr)
	}
	(&Response{
		Method:     http.MethodPost,
		Path:       feedURL,
		StatusCode: chunkedHTTPResp.StatusCode,
		Header:     chunkedHTTPResp.Header,
		Body:       chunkedBody,
	}).RequireError(t, http.StatusRequestEntityTooLarge, "过大")

	// 3. 登录畸形 JSON、业务未知字段（防拼写漂移静默吞掉）、尾随多余 JSON、非法方法 405 与未知路由 404 全部精确拦截。
	for _, raw := range []string{
		`{invalid`,
		`["admin","secret"]`,
		`null`,
		`{"username":"admin"}`,
		`{"username":123,"password":"secret"}`,
		`{"username":"admin","password":null}`,
		`{"username":"admin","password":"secret","extra":true}`,
		`{"username":"admin","password":"secret"}{"extra":true}`,
	} {
		client.DoRaw(t, http.MethodPost, "/api/auth/login", "application/json", []byte(raw)).
			RequireError(t, http.StatusBadRequest, "")
	}
	for _, raw := range []string{
		`{"subtype":"formula","amount_ml":120,"recorded_at":"2026-11-23T01:10:00Z","unknown_field":1}`,
		`{"subtype":"formula","amount_ml":120,"recorded_at":"2026-11-23T01:10:00Z"}{"extra":true}`,
	} {
		client.DoRaw(t, http.MethodPost, feedURL, "application/json", []byte(raw)).
			RequireError(t, http.StatusBadRequest, "格式不正确")
	}
	if got := CountRows[records.FeedingRecord](t, app, ""); got != 1 {
		t.Fatalf("非法 JSON 被拒后记录总数应仍为 1，实际 %d", got)
	}

	client.Delete(t, "/api/auth/session").RequireError(t, http.StatusMethodNotAllowed, "")
	client.Get(t, "/api/unknown").RequireError(t, http.StatusNotFound, "")

	// 4. 挂载模拟 panic 路由，核对恢复中间件统一兜底为中文 500 JSON 且不崩溃进程。
	app.Router.GET("/api/test-panic", func(_ *gin.Context) {
		panic("simulated panic")
	})
	client.Get(t, "/api/test-panic").RequireError(t, http.StatusInternalServerError, "服务器暂时无法处理请求")
}

/*
 * 范围：基础设施（无对应 OpenSpec 规格）
 * 测试场景：验证静态资源托管、SPA 路由回退、PWA 缓存策略、ETag/gzip 协商及路径穿越/符号链接逃逸防护。
 * 业务背景：单二进制发布态由后端直接托管前端构建产物，既要确保刷新子路由能回退 index.html 并遵循 PWA 缓存与 gzip/304 协商，也要防路径穿越读取宿主机敏感文件。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（Asia/Shanghai）
 * - 管理员与会话：未登录匿名客户端
 * - 宝宝档案：无
 * - 前置业务记录：启用 WithDistFixtures() 在临时目录构造 index.html、manifest.webmanifest、sw.js、favicon.svg、可压缩带哈希 JS 与指向外部 secret.txt 的符号链接
 * 测试目标：
 * 1. 验证无扩展名 SPA 路由（GET/HEAD /dashboard）回退 index.html，返回 text/html 与 Cache-Control: no-cache。
 * 2. 验证 manifest.webmanifest、sw.js、带哈希静态资源与根目录图标的 MIME 类型和缓存头策略（no-cache / immutable / max-age=86400）。
 * 3. 验证可压缩静态文本资源支持 Accept-Encoding: gzip 无损压缩、Vary: Accept-Encoding 及基于强 ETag 的 304 Not Modified 协商。
 * 4. 验证缺失资源、编码路径穿越、反斜杠路径与符号链接逃逸全部返回 404。
 * 5. 验证静态路径非 GET/HEAD 返回 405、含空字节路径返回 400、以及未构建前端 dist 目录时返回中文构建指引。
 */
func TestStaticAssetsAndSPAFallback(t *testing.T) {
	t.Parallel()

	app := NewTestApp(t, WithoutAutoLogin(), WithDistFixtures())
	anon := app.UnauthenticatedClient()

	// 1. 刷新前端深层路由时必须回退 index.html 并禁止强缓存，同时支持 HEAD 探测。
	spaResp := anon.Get(t, "/dashboard")
	spaResp.RequireStatus(t, http.StatusOK)
	if ct := spaResp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/html") {
		t.Errorf("SPA 回退预期 text/html，实际 %q", ct)
	}
	if cc := spaResp.Header.Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("index.html 预期 Cache-Control=no-cache，实际 %q", cc)
	}
	if !strings.Contains(string(spaResp.Body), "BabyLog Test") {
		t.Errorf("SPA 回退 HTML 内容不符合预期：%q", string(spaResp.Body))
	}
	anon.DoRaw(t, http.MethodHead, "/dashboard", "", nil).RequireStatus(t, http.StatusOK)

	// 2. 核对 PWA 清单、Service Worker、内容哈希资源与根目录图标的 MIME 及缓存策略，避免 SW 缓存卡死更新或图标重复拉取。
	manifestResp := anon.Get(t, "/manifest.webmanifest")
	manifestResp.RequireStatus(t, http.StatusOK)
	if ct := manifestResp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/manifest+json") {
		t.Errorf("manifest 预期 application/manifest+json，实际 %q", ct)
	}
	if cc := manifestResp.Header.Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("manifest 预期 Cache-Control=no-cache，实际 %q", cc)
	}

	swResp := anon.Get(t, "/sw.js")
	swResp.RequireStatus(t, http.StatusOK)
	if cc := swResp.Header.Get("Cache-Control"); cc != "no-cache" {
		t.Errorf("sw.js 预期 Cache-Control=no-cache，实际 %q", cc)
	}

	assetResp := anon.Get(t, "/assets/app-hash123.js")
	assetResp.RequireStatus(t, http.StatusOK)
	if cc := assetResp.Header.Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Errorf("带哈希静态资源预期 immutable 缓存头，实际 %q", cc)
	}

	iconResp := anon.Get(t, "/favicon.svg")
	iconResp.RequireStatus(t, http.StatusOK)
	if cc := iconResp.Header.Get("Cache-Control"); cc != "public, max-age=86400" {
		t.Errorf("根目录静态图标预期 Cache-Control=public, max-age=86400，实际 %q", cc)
	}

	// 3. 显式携带 Accept-Encoding: gzip 访问带哈希 JS，验证压缩响应头、无损解压正文以及强 ETag 命中 304 Not Modified。
	gzReq, err := http.NewRequest(http.MethodGet, app.Server.URL+"/assets/app-hash123.js", nil)
	if err != nil {
		t.Fatalf("构造 gzip 静态资源请求失败：%v", err)
	}
	gzReq.Header.Set("Accept-Encoding", "gzip")
	gzResp, err := app.Server.Client().Do(gzReq)
	if err != nil {
		t.Fatalf("请求 gzip 静态资源失败：%v", err)
	}
	gzBody, readErr := io.ReadAll(gzResp.Body)
	_ = gzResp.Body.Close()
	if readErr != nil {
		t.Fatalf("读取 gzip 静态资源响应体失败：%v", readErr)
	}
	if gzResp.StatusCode != http.StatusOK {
		t.Fatalf("gzip 静态资源预期 200，实际 %d", gzResp.StatusCode)
	}
	if enc := gzResp.Header.Get("Content-Encoding"); enc != "gzip" {
		t.Fatalf("带哈希 JS 预期返回 Content-Encoding=gzip，实际 %q", enc)
	}
	if vary := gzResp.Header.Get("Vary"); !strings.Contains(vary, "Accept-Encoding") {
		t.Fatalf("gzip 静态资源预期包含 Vary: Accept-Encoding，实际 %q", vary)
	}
	etag := gzResp.Header.Get("ETag")
	if etag == "" {
		t.Fatal("静态资源预期返回非空 ETag")
	}
	zr, zrErr := gzip.NewReader(bytes.NewReader(gzBody))
	if zrErr != nil {
		t.Fatalf("解压静态资源 gzip 失败：%v", zrErr)
	}
	plainJS, plainErr := io.ReadAll(zr)
	_ = zr.Close()
	if plainErr != nil {
		t.Fatalf("读取解压后的 JS 失败：%v", plainErr)
	}
	if !strings.Contains(string(plainJS), "console.log('ok');") {
		t.Fatalf("解压后的 JS 内容与夹具不符：%q", string(plainJS))
	}

	condReq, err := http.NewRequest(http.MethodGet, app.Server.URL+"/assets/app-hash123.js", nil)
	if err != nil {
		t.Fatalf("构造 304 条件请求失败：%v", err)
	}
	condReq.Header.Set("Accept-Encoding", "gzip")
	condReq.Header.Set("If-None-Match", etag)
	condResp, err := app.Server.Client().Do(condReq)
	if err != nil {
		t.Fatalf("发起 304 条件请求失败：%v", err)
	}
	_, _ = io.Copy(io.Discard, condResp.Body)
	_ = condResp.Body.Close()
	if condResp.StatusCode != http.StatusNotModified {
		t.Fatalf("携带匹配 ETag 预期返回 304 Not Modified，实际 %d", condResp.StatusCode)
	}

	// 4. 缺失静态资源、编码路径穿越、反斜杠路径与指向目录外敏感文件的符号链接均须返回 404，杜绝越界读文件。
	for _, targetPath := range []string{"/assets/missing.js", "/%2e%2e/secret.txt", "/%5csecret.txt", "/escape.txt"} {
		anon.Get(t, targetPath).RequireStatus(t, http.StatusNotFound)
	}

	// 5. 非 GET/HEAD 访问静态路径返回 405，含空字节返回 400，未构建 dist 目录时返回中文构建提示。
	anon.Post(t, "/dashboard", nil).RequireError(t, http.StatusMethodNotAllowed, "不支持此请求方法")
	anon.Get(t, "/index%00.html").RequireError(t, http.StatusBadRequest, "路径无效")

	unbuiltApp := NewTestApp(t, WithoutAutoLogin())
	unbuiltApp.UnauthenticatedClient().Get(t, "/").RequireError(t, http.StatusNotFound, "页面尚未构建")
	unbuiltApp.UnauthenticatedClient().Get(t, "/dashboard").RequireError(t, http.StatusNotFound, "页面尚未构建")
}
