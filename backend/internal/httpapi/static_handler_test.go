package httpapi

import (
	"bytes"
	"compress/gzip"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
)

func newTestEmbeddedStaticEngine(t *testing.T, files fstest.MapFS) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	handler := &staticHandler{
		embeddedFS:     files,
		embeddedAssets: preloadEmbeddedAssets(files, logger),
		logger:         logger,
	}
	engine := gin.New()
	engine.NoRoute(handler.serve)
	return engine
}

func gunzipBody(t *testing.T, compressed []byte) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatalf("创建 gzip 解压读取器失败：%v", err)
	}
	defer func() { _ = zr.Close() }()
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("解压 gzip 响应体失败：%v", err)
	}
	return string(out)
}

func TestEmbeddedStaticETagGzipAndCacheControl(t *testing.T) {
	jsPayload := "export const babylogBundle = " + strings.Repeat("'smooth-60fps-performance';", 30)
	htmlPayload := "<!doctype html><html><head><title>BabyLog</title></head><body>" + strings.Repeat("<span>ok</span>", 30) + "</body></html>"
	manifestPayload := `{"name":"BabyLog","short_name":"BabyLog","display":"standalone","description":"` + strings.Repeat("a", 260) + `"}`
	// 构造不可压缩/二进制图标，验证 .png 不会被 gzip 压缩且具备 1 天缓存头。
	pngPayload := append([]byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}, bytes.Repeat([]byte{0x42, 0x99, 0x10, 0xfe}, 120)...)

	engine := newTestEmbeddedStaticEngine(t, fstest.MapFS{
		"index.html":           &fstest.MapFile{Data: []byte(htmlPayload)},
		"manifest.webmanifest": &fstest.MapFile{Data: []byte(manifestPayload)},
		"assets/app-abc123.js": &fstest.MapFile{Data: []byte(jsPayload)},
		"icon-192.png":         &fstest.MapFile{Data: pngPayload},
	})

	t.Run("带哈希 JS 协商 gzip 与强 ETag 304", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
		req.Header.Set("Accept-Encoding", "br, gzip, deflate")
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("预期 200，实际 %d", rec.Code)
		}
		if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("预期 Content-Encoding=gzip，实际 %q", got)
		}
		if got := rec.Header().Get("Vary"); !strings.Contains(got, "Accept-Encoding") {
			t.Fatalf("预期 Vary 包含 Accept-Encoding，实际 %q", got)
		}
		if got := rec.Header().Get("Content-Type"); !strings.Contains(got, "javascript") {
			t.Fatalf("预期保留 JS Content-Type，实际 %q", got)
		}
		if got := rec.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
			t.Fatalf("预期 immutable 缓存头，实际 %q", got)
		}
		etagGzip := rec.Header().Get("ETag")
		if etagGzip == "" {
			t.Fatal("预期返回非空 ETag")
		}
		if got := gunzipBody(t, rec.Body.Bytes()); got != jsPayload {
			t.Fatalf("gzip 解压内容不一致：len=%d vs %d", len(got), len(jsPayload))
		}

		// 携带匹配 ETag 再次请求应命中 304 Not Modified 且响应体为空。
		req304 := httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
		req304.Header.Set("Accept-Encoding", "gzip")
		req304.Header.Set("If-None-Match", etagGzip)
		rec304 := httptest.NewRecorder()
		engine.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("命中 ETag 预期 304，实际 %d", rec304.Code)
		}
		if rec304.Body.Len() != 0 {
			t.Fatalf("304 响应体预期为空，实际 %d 字节", rec304.Body.Len())
		}

		// 显式拒绝 gzip（q=0）时应返回原文与独立未压缩 ETag。
		reqRaw := httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
		reqRaw.Header.Set("Accept-Encoding", "gzip;q=0")
		recRaw := httptest.NewRecorder()
		engine.ServeHTTP(recRaw, reqRaw)
		if recRaw.Code != http.StatusOK {
			t.Fatalf("原文请求预期 200，实际 %d", recRaw.Code)
		}
		if got := recRaw.Header().Get("Content-Encoding"); got != "" {
			t.Fatalf("gzip;q=0 不应返回 Content-Encoding，实际 %q", got)
		}
		if recRaw.Body.String() != jsPayload {
			t.Fatal("未压缩响应体与原始 JS 不一致")
		}
		etagRaw := recRaw.Header().Get("ETag")
		if etagRaw == "" || etagRaw == etagGzip {
			t.Fatalf("原文与 gzip 响应应具备区分的 ETag：raw=%q gz=%q", etagRaw, etagGzip)
		}

		// 携带 Range 请求时应绕过 gzip，避免切片压缩流损坏。
		reqRange := httptest.NewRequest(http.MethodGet, "/assets/app-abc123.js", nil)
		reqRange.Header.Set("Accept-Encoding", "gzip")
		reqRange.Header.Set("Range", "bytes=0-11")
		recRange := httptest.NewRecorder()
		engine.ServeHTTP(recRange, reqRange)
		if recRange.Code != http.StatusPartialContent {
			t.Fatalf("Range 请求预期 206，实际 %d", recRange.Code)
		}
		if got := recRange.Header().Get("Content-Encoding"); got != "" {
			t.Fatalf("Range 请求不应启用 gzip，实际 %q", got)
		}
		if recRange.Body.String() != jsPayload[:12] {
			t.Fatalf("Range 切片内容异常：got=%q want=%q", recRange.Body.String(), jsPayload[:12])
		}
	})

	t.Run("HTML 与 manifest 保留 no-cache 并支持 gzip 协商", func(t *testing.T) {
		for _, tc := range []struct {
			path            string
			wantContentType string
			wantBody        string
		}{
			{"/dashboard", "text/html", htmlPayload},
			{"/manifest.webmanifest", "application/manifest+json", manifestPayload},
		} {
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("%s 预期 200，实际 %d", tc.path, rec.Code)
			}
			if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
				t.Fatalf("%s 预期 Cache-Control=no-cache，实际 %q", tc.path, cc)
			}
			if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, tc.wantContentType) {
				t.Fatalf("%s 预期 Content-Type 前缀 %q，实际 %q", tc.path, tc.wantContentType, ct)
			}
			if enc := rec.Header().Get("Content-Encoding"); enc != "gzip" {
				t.Fatalf("%s 预期 gzip 压缩，实际 %q", tc.path, enc)
			}
			if got := gunzipBody(t, rec.Body.Bytes()); got != tc.wantBody {
				t.Fatalf("%s 解压正文不匹配", tc.path)
			}
		}
	})

	t.Run("二进制根目录图标不启用 gzip 且配置 1 天缓存与 ETag", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/icon-192.png", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		engine.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("预期 200，实际 %d", rec.Code)
		}
		if enc := rec.Header().Get("Content-Encoding"); enc != "" {
			t.Fatalf("PNG 不应二次 gzip，实际 %q", enc)
		}
		if vary := rec.Header().Get("Vary"); vary != "" {
			t.Fatalf("不可压缩 PNG 不应设置 Vary，实际 %q", vary)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=86400" {
			t.Fatalf("根目录图标预期 1 天缓存，实际 %q", cc)
		}
		etag := rec.Header().Get("ETag")
		if etag == "" {
			t.Fatal("PNG 预期返回 ETag")
		}
		if !bytes.Equal(rec.Body.Bytes(), pngPayload) {
			t.Fatal("PNG 字节流不匹配")
		}

		req304 := httptest.NewRequest(http.MethodGet, "/icon-192.png", nil)
		req304.Header.Set("If-None-Match", etag)
		rec304 := httptest.NewRecorder()
		engine.ServeHTTP(rec304, req304)
		if rec304.Code != http.StatusNotModified {
			t.Fatalf("PNG 携带 ETag 预期 304，实际 %d", rec304.Code)
		}
	})
}

func TestAcceptsGzip(t *testing.T) {
	cases := []struct {
		name   string
		header string
		want   bool
	}{
		{name: "空请求头", header: "", want: false},
		{name: "纯 gzip", header: "gzip", want: true},
		{name: "多编码列表含 gzip", header: "br, gzip, deflate", want: true},
		{name: "大写与非零权重", header: "GZIP; q=0.8", want: true},
		{name: "显式零权重拒绝", header: "gzip;q=0, br;q=1", want: false},
		{name: "仅其他编码", header: "br, deflate", want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/", nil)
			if tc.header != "" {
				req.Header.Set("Accept-Encoding", tc.header)
			}
			if got := acceptsGzip(req); got != tc.want {
				t.Fatalf("acceptsGzip(%q) = %v, want %v", tc.header, got, tc.want)
			}
		})
	}
}

func TestIfNoneMatchMatches(t *testing.T) {
	const tag = `"abc-gz"`
	cases := []struct {
		name   string
		header string
		want   bool
	}{
		{name: "空请求头", header: "", want: false},
		{name: "精确匹配强 ETag", header: `"abc-gz"`, want: true},
		{name: "弱前缀匹配", header: `W/"abc-gz"`, want: true},
		{name: "逗号列表命中", header: `"other", "abc-gz"`, want: true},
		{name: "通配符命中", header: "*", want: true},
		{name: "未命中其他 ETag", header: `"abc"`, want: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ifNoneMatchMatches(tc.header, tag); got != tc.want {
				t.Fatalf("ifNoneMatchMatches(%q, %q) = %v, want %v", tc.header, tag, got, tc.want)
			}
		})
	}
}
