package httpapi

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/nt1r/babylog/backend/internal/webui"
)

const (
	notBuiltMessage  = "页面尚未构建，请先运行 pnpm build；开发时请访问 Vite 开发服务器"
	minGzipBytes     = 256
	maxDiskGzipBytes = 8 << 20
)

type precompressedAsset struct {
	name        string
	raw         []byte
	gzipped     []byte
	etagRaw     string
	etagGzip    string
	contentType string
}

type staticHandler struct {
	distDir         string
	fallbackDistDir string
	embeddedFS      fs.FS
	embeddedAssets  map[string]*precompressedAsset
	logger          *slog.Logger
}

// newStaticHandler 初始化静态文件处理器：仅在未显式指定 distDir 时探测内嵌文件系统，
// 并以打开 index.html 验证构建产物非空，同时在启动期为 embed.FS 预计算确定性 ETag 与静态文本 gzip 缓冲。
func newStaticHandler(distDir, fallbackDistDir string, logger *slog.Logger) *staticHandler {
	var (
		embedded fs.FS
		assets   map[string]*precompressedAsset
	)
	if distDir == "" {
		if sub, err := webui.DistFS(); err == nil {
			if f, openErr := sub.Open("index.html"); openErr == nil {
				_ = f.Close()
				embedded = sub
				assets = preloadEmbeddedAssets(sub, logger)
			}
		}
	}
	return &staticHandler{
		distDir:         distDir,
		fallbackDistDir: fallbackDistDir,
		embeddedFS:      embedded,
		embeddedAssets:  assets,
		logger:          logger,
	}
}

// preloadEmbeddedAssets 在服务启动期遍历编译期只读 embed.FS，为每个文件预计算内容哈希 ETag 与文本类资源的 gzip 副本，
// 解决 embed.FS 零值 ModTime 导致无法协商 304 Not Modified 的问题，并避免每次请求重复压缩。
func preloadEmbeddedAssets(fsys fs.FS, logger *slog.Logger) map[string]*precompressedAsset {
	assets := make(map[string]*precompressedAsset)
	err := fs.WalkDir(fsys, ".", func(relPath string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return walkErr
		}
		raw, readErr := fs.ReadFile(fsys, relPath)
		if readErr != nil {
			return readErr
		}
		sum := sha256.Sum256(raw)
		hashHex := hex.EncodeToString(sum[:8])
		asset := &precompressedAsset{
			name:        path.Base(relPath),
			raw:         raw,
			etagRaw:     fmt.Sprintf("%q", hashHex),
			etagGzip:    fmt.Sprintf("%q", hashHex+"-gz"),
			contentType: resolveStaticContentType(relPath, raw),
		}
		if isCompressibleStaticPath(relPath) && len(raw) >= minGzipBytes {
			if gz, ok := gzipBytes(raw); ok {
				asset.gzipped = gz
			}
		}
		assets[relPath] = asset
		return nil
	})
	if err != nil && logger != nil {
		logger.Warn("preload embedded static assets failed", "error", err)
	}
	return assets
}

// serve 提供静态文件托管与单页应用（SPA）回退：
// 1. 仅允许 GET/HEAD，并对原始路径做反编码及空字节/路径穿越检查；
// 2. 命中真实静态文件直接返回；未命中且无文件扩展名时回退到 index.html；
// 3. 缺失静态资源返回 404，尚未构建前端时给出中文构建指引。
func (h *staticHandler) serve(c *gin.Context) {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
		c.JSON(http.StatusMethodNotAllowed, gin.H{"error": "不支持此请求方法"})
		return
	}

	// 优先读取 RawPath，避免 net/http 提前解码或规整 %2e%2e 造成穿越检查遗漏。
	rawPath := c.Request.URL.RawPath
	if rawPath == "" {
		rawPath = c.Request.URL.Path
	}

	decoded, err := url.PathUnescape(rawPath)
	if err != nil || strings.ContainsRune(decoded, '\x00') {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请求路径无效"})
		return
	}
	if decoded == "" {
		decoded = "/"
	}

	if hasUnsafePathSegment(decoded) {
		c.JSON(http.StatusNotFound, gin.H{"error": "文件不存在"})
		return
	}

	targetRel := "index.html"
	if decoded != "/" {
		targetRel = strings.TrimPrefix(decoded, "/")
	}

	served, serveErr := h.serveFile(c, targetRel)
	if served {
		return
	}
	if serveErr != nil {
		h.logger.Error("serve static file failed", "path", targetRel, "error", serveErr)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "服务器暂时无法处理请求"})
		return
	}

	// 无扩展名的前端路由回退到 index.html，缺失的静态资源仍返回 404。
	allowSpaFallback := path.Ext(decoded) == "" && decoded != "/"
	if allowSpaFallback {
		servedFallback, fallbackErr := h.serveFile(c, "index.html")
		if servedFallback {
			return
		}
		if fallbackErr != nil {
			h.logger.Error("serve SPA fallback failed", "path", "index.html", "error", fallbackErr)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "服务器暂时无法处理请求"})
			return
		}
	}

	if decoded == "/" || allowSpaFallback {
		c.JSON(http.StatusNotFound, gin.H{"error": notBuiltMessage})
		return
	}
	c.JSON(http.StatusNotFound, gin.H{"error": "文件不存在"})
}

// hasUnsafePathSegment 拒绝包含反斜杠或相对段（. / ..）的请求路径。
func hasUnsafePathSegment(decodedPath string) bool {
	if strings.Contains(decodedPath, "\\") {
		return true
	}
	for _, seg := range strings.Split(decodedPath, "/") {
		if seg == "." || seg == ".." {
			return true
		}
	}
	return false
}

// serveFile 按“外部 BABYLOG_DIST_DIR > 内嵌 embed.FS > 工作目录 dist/”优先级查找并响应静态文件。
func (h *staticHandler) serveFile(c *gin.Context, relPath string) (bool, error) {
	if !fs.ValidPath(relPath) {
		return false, nil
	}

	// 1. 显式指定 BABYLOG_DIST_DIR 时优先从外部磁盘目录读取。
	if h.distDir != "" {
		return serveFromDiskRoot(c, h.distDir, relPath)
	}

	// 2. 生产单二进制优先使用内嵌前端产物（优先命中启动期预计算的 ETag/gzip 缓存）。
	if h.embeddedFS != nil {
		if asset, ok := h.embeddedAssets[relPath]; ok {
			servePrecompressedAsset(c, relPath, asset)
			return true, nil
		}
		return serveFromFS(c, h.embeddedFS, relPath)
	}

	// 3. 本地构建前端后直接运行时回退检查调用方注入的默认产物目录（如工作目录下的 dist/）。
	if h.fallbackDistDir == "" {
		return false, nil
	}
	return serveFromDiskRoot(c, h.fallbackDistDir, relPath)
}

// servePrecompressedAsset 响应启动期预加载的 embed.FS 静态资源：
// 按 Accept-Encoding 协商输出预压缩 gzip 或原文，并借由不同强 ETag 支持标准 304 Not Modified。
func servePrecompressedAsset(c *gin.Context, relPath string, asset *precompressedAsset) {
	applyStaticHeaders(c, relPath)
	c.Header("Content-Type", asset.contentType)
	if asset.gzipped != nil {
		appendVaryAcceptEncoding(c)
		if acceptsGzip(c.Request) && c.Request.Header.Get("Range") == "" {
			c.Header("Content-Encoding", "gzip")
			c.Header("ETag", asset.etagGzip)
			http.ServeContent(c.Writer, c.Request, asset.name, time.Time{}, bytes.NewReader(asset.gzipped))
			return
		}
	}
	c.Header("ETag", asset.etagRaw)
	http.ServeContent(c.Writer, c.Request, asset.name, time.Time{}, bytes.NewReader(asset.raw))
}

// serveFromDiskRoot 通过 os.OpenRoot 在受限根目录内打开普通文件，防止符号链接与父目录逃逸；
// 同时提供基于大小与修改时间的 ETag 协商以及静态文本资源的按需 gzip 压缩。
func serveFromDiskRoot(c *gin.Context, dir, relPath string) (bool, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	defer func() { _ = root.Close() }()

	file, err := root.Open(relPath)
	if err != nil {
		if isNotFoundOrEscaped(err) {
			return false, nil
		}
		return false, err
	}
	defer func() { _ = file.Close() }()

	info, err := file.Stat()
	if err != nil {
		return false, err
	}
	if !info.Mode().IsRegular() {
		return false, nil
	}

	applyStaticHeaders(c, relPath)
	baseTag := fmt.Sprintf("%x-%x", info.Size(), info.ModTime().UnixNano())
	compressible := isCompressibleStaticPath(relPath) && info.Size() >= minGzipBytes && info.Size() <= maxDiskGzipBytes
	if compressible {
		appendVaryAcceptEncoding(c)
	}

	if compressible && acceptsGzip(c.Request) && c.Request.Header.Get("Range") == "" {
		gzETag := fmt.Sprintf("%q", baseTag+"-gz")
		// 仅当客户端此前已收到本文件同版本 gzip 响应时才会携带匹配的 gzETag，可直接协商 304 免去读盘与重压缩。
		if ifNoneMatchMatches(c.Request.Header.Get("If-None-Match"), gzETag) {
			c.Header("Content-Encoding", "gzip")
			c.Header("ETag", gzETag)
			http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), bytes.NewReader(nil))
			return true, nil
		}
		raw, readErr := io.ReadAll(file)
		if readErr != nil {
			return false, readErr
		}
		c.Header("Content-Type", resolveStaticContentType(relPath, raw))
		if gz, ok := gzipBytes(raw); ok {
			c.Header("Content-Encoding", "gzip")
			c.Header("ETag", gzETag)
			http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), bytes.NewReader(gz))
			return true, nil
		}
		c.Header("ETag", fmt.Sprintf("%q", baseTag))
		http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), bytes.NewReader(raw))
		return true, nil
	}

	c.Header("ETag", fmt.Sprintf("%q", baseTag))
	http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), file)
	return true, nil
}

// applyStaticHeaders 为静态资源与 PWA 关键文件补充显式 MIME 与缓存策略：
// 1. .webmanifest 显式声明 application/manifest+json，防止精简系统缺少扩展名映射；
// 2. index.html、sw.js 与 manifest.webmanifest 使用 no-cache，确保发版后立即发现更新（配合 ETag 命中 304）；
// 3. Vite 生成的带内容哈希 /assets/* 文件启用长期不可变缓存；
// 4. 其余根目录图标等静态资源配置 1 天公开缓存，避免无 SW 的局域网 HTTP 重复全量拉取。
func applyStaticHeaders(c *gin.Context, relPath string) {
	if isWebManifestPath(relPath) {
		c.Header("Content-Type", "application/manifest+json; charset=utf-8")
		c.Header("Cache-Control", "no-cache")
		return
	}
	if relPath == "sw.js" || relPath == "index.html" {
		c.Header("Cache-Control", "no-cache")
		return
	}
	if strings.HasPrefix(relPath, "assets/") {
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		return
	}
	c.Header("Cache-Control", "public, max-age=86400")
}

func isWebManifestPath(relPath string) bool {
	return strings.HasSuffix(strings.ToLower(relPath), ".webmanifest")
}

// isCompressibleStaticPath 判断静态文件路径是否属于适合 gzip 压缩的文本/矢量产物（排除已压缩的 png/woff2 等二进制）。
func isCompressibleStaticPath(relPath string) bool {
	switch strings.ToLower(path.Ext(relPath)) {
	case ".js", ".mjs", ".css", ".html", ".svg", ".json", ".webmanifest", ".txt", ".xml":
		return true
	default:
		return false
	}
}

// resolveStaticContentType 在输出 gzip 字节流前基于原始扩展名或未压缩内容确定 Content-Type，
// 避免 http.ServeContent 将 gzip 魔数误嗅探为 application/x-gzip。
func resolveStaticContentType(relPath string, raw []byte) string {
	if isWebManifestPath(relPath) {
		return "application/manifest+json; charset=utf-8"
	}
	if ct := mime.TypeByExtension(path.Ext(relPath)); ct != "" {
		return ct
	}
	return http.DetectContentType(raw)
}

// ifNoneMatchMatches 按弱比较语义检查 If-None-Match 列表是否包含目标强 ETag 或通配符 "*"。
func ifNoneMatchMatches(header, targetETag string) bool {
	if header == "" {
		return false
	}
	for _, token := range strings.Split(header, ",") {
		candidate := strings.TrimSpace(token)
		if candidate == "*" || candidate == targetETag {
			return true
		}
		if strings.HasPrefix(candidate, "W/") && candidate[2:] == targetETag {
			return true
		}
	}
	return false
}

// gzipBytes 使用标准库 compress/gzip 压缩静态字节，仅在压缩后确实比原文更小时返回 true。
func gzipBytes(raw []byte) ([]byte, bool) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write(raw); err != nil {
		return nil, false
	}
	if err := zw.Close(); err != nil {
		return nil, false
	}
	if buf.Len() >= len(raw) {
		return nil, false
	}
	return buf.Bytes(), true
}

// acceptsGzip 按 RFC 9110 解析 Accept-Encoding 列表，仅当显式接受 gzip 且权重 q > 0 时返回 true。
func acceptsGzip(r *http.Request) bool {
	header := r.Header.Get("Accept-Encoding")
	if header == "" {
		return false
	}
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		encoding, params, hasParams := strings.Cut(part, ";")
		if !strings.EqualFold(strings.TrimSpace(encoding), "gzip") {
			continue
		}
		if !hasParams {
			return true
		}
		qVal := 1.0
		for _, param := range strings.Split(params, ";") {
			k, v, ok := strings.Cut(strings.TrimSpace(param), "=")
			if ok && strings.EqualFold(strings.TrimSpace(k), "q") {
				if parsed, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil {
					qVal = parsed
				}
			}
		}
		if qVal > 0 {
			return true
		}
	}
	return false
}

func appendVaryAcceptEncoding(c *gin.Context) {
	existing := c.Writer.Header().Get("Vary")
	if existing == "" {
		c.Header("Vary", "Accept-Encoding")
		return
	}
	for _, token := range strings.Split(existing, ",") {
		if strings.EqualFold(strings.TrimSpace(token), "Accept-Encoding") {
			return
		}
	}
	c.Header("Vary", existing+", Accept-Encoding")
}

// isNotFoundOrEscaped 判断错误是否属于资源缺失、无效路径或 os.Root 拦截的路径/符号链接逃逸。
func isNotFoundOrEscaped(err error) bool {
	if errors.Is(err, fs.ErrNotExist) || errors.Is(err, fs.ErrInvalid) || errors.Is(err, syscall.ENOTDIR) {
		return true
	}
	return strings.Contains(err.Error(), "escapes from parent")
}

// serveFromFS 从抽象只读文件系统（如测试或未命中预加载缓存时的 fs.FS）读取并响应静态文件。
func serveFromFS(c *gin.Context, fsys fs.FS, relPath string) (bool, error) {
	file, err := fsys.Open(relPath)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	defer func() { _ = file.Close() }()

	info, err := file.Stat()
	if err != nil {
		return false, err
	}
	if info.IsDir() {
		return false, nil
	}

	applyStaticHeaders(c, relPath)
	// http.ServeContent 需要 io.ReadSeeker 以支持 Range 请求与条件缓存；
	// embed.FS 打开的文件通常已实现该接口，通过接口断言优先零拷贝输出，否则兜底读入内存再包装。
	if seeker, ok := file.(io.ReadSeeker); ok {
		http.ServeContent(c.Writer, c.Request, info.Name(), info.ModTime(), seeker)
		return true, nil
	}

	data, err := io.ReadAll(file)
	if err != nil {
		return false, err
	}
	http.ServeContent(c.Writer, c.Request, info.Name(), time.Time{}, bytes.NewReader(data))
	return true, nil
}
