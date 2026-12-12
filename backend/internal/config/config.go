// Package config 负责解析服务端与 CLI 运行所需的环境变量及工作目录路径。
package config

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultHost 为默认监听地址，仅绑定本机回环以降低暴露面。
	DefaultHost = "127.0.0.1"
	// DefaultPort 为默认 HTTP 监听端口，与前端 Vite 开发代理保持一致。
	DefaultPort = 21115
	// DefaultAutoBackupKeep 为定时自动备份默认保留的历史快照份数。
	DefaultAutoBackupKeep = 7

	minAutoBackupInterval = 15 * time.Minute
	maxAutoBackupInterval = 720 * time.Hour
	minAutoBackupKeep     = 1
	maxAutoBackupKeep     = 365
)

// Config 保存服务端运行所需的环境变量配置。
type Config struct {
	Host               string
	Port               int
	DataDir            string
	DistDir            string
	GinMode            string
	CookieSecure       bool
	AutoBackupInterval time.Duration
	AutoBackupDir      string
	AutoBackupKeep     int
}

// Load 从环境变量加载运行配置并显式校验端口与 Gin 运行模式。
// 未设置 PORT 时回退为 [DefaultPort]；PORT=0 合法，表示由操作系统自动分配空闲端口（常用于集成测试）。
func Load() (Config, error) {
	host := os.Getenv("HOST")
	if host == "" {
		host = DefaultHost
	}

	port := DefaultPort
	// 使用 os.LookupEnv 区分“未设置 PORT”与“显式设为 PORT= 空串”：
	// 若用户显式设置了空值或非法字符，应直接报错而不是静默回退默认端口。
	if rawPort, ok := os.LookupEnv("PORT"); ok {
		parsed, err := strconv.Atoi(strings.TrimSpace(rawPort))
		if err != nil || parsed < 0 || parsed > 65535 {
			return Config{}, fmt.Errorf("PORT 必须为 0 至 65535 之间的整数")
		}
		port = parsed
	}

	dataDir, err := ResolveDataDir()
	if err != nil {
		return Config{}, err
	}

	distDir := ""
	if rawDist := os.Getenv("BABYLOG_DIST_DIR"); rawDist != "" {
		absDist, absErr := filepath.Abs(ResolvePathFromWorkDir(rawDist))
		if absErr != nil {
			// fmt.Errorf 的 `%w` 占位符会包装底层错误，保留错误链供上层 errors.Is / errors.As 识别。
			return Config{}, fmt.Errorf("解析 BABYLOG_DIST_DIR 失败: %w", absErr)
		}
		distDir = absDist
	}

	ginMode := os.Getenv("GIN_MODE")
	if ginMode == "" {
		ginMode = "release"
	}
	switch ginMode {
	case "debug", "release", "test":
	default:
		return Config{}, fmt.Errorf("GIN_MODE 必须为 debug、release 或 test")
	}

	cookieSecure := false
	if rawSecure, ok := os.LookupEnv("BABYLOG_COOKIE_SECURE"); ok {
		switch strings.ToLower(strings.TrimSpace(rawSecure)) {
		case "true":
			cookieSecure = true
		case "false":
			cookieSecure = false
		default:
			return Config{}, fmt.Errorf("BABYLOG_COOKIE_SECURE 必须为 true 或 false")
		}
	}

	var autoBackupInterval time.Duration
	if rawInterval := strings.TrimSpace(os.Getenv("BABYLOG_AUTO_BACKUP_INTERVAL")); rawInterval != "" && rawInterval != "0" {
		parsedInterval, parseErr := time.ParseDuration(rawInterval)
		if parseErr != nil || parsedInterval < minAutoBackupInterval || parsedInterval > maxAutoBackupInterval {
			return Config{}, fmt.Errorf("BABYLOG_AUTO_BACKUP_INTERVAL 必须为 15m 至 720h 之间的时长（或 0 关闭）")
		}
		autoBackupInterval = parsedInterval
	}

	autoBackupDir := filepath.Join(dataDir, "auto-backups")
	if rawBackupDir := strings.TrimSpace(os.Getenv("BABYLOG_AUTO_BACKUP_DIR")); rawBackupDir != "" {
		absBackupDir, absErr := filepath.Abs(ResolvePathFromWorkDir(rawBackupDir))
		if absErr != nil {
			return Config{}, fmt.Errorf("解析 BABYLOG_AUTO_BACKUP_DIR 失败: %w", absErr)
		}
		autoBackupDir = absBackupDir
	}
	if autoBackupDir == dataDir {
		return Config{}, fmt.Errorf("BABYLOG_AUTO_BACKUP_DIR 不能与数据目录相同")
	}

	autoBackupKeep := DefaultAutoBackupKeep
	if rawKeep, ok := os.LookupEnv("BABYLOG_AUTO_BACKUP_KEEP"); ok && strings.TrimSpace(rawKeep) != "" {
		parsedKeep, parseErr := strconv.Atoi(strings.TrimSpace(rawKeep))
		if parseErr != nil || parsedKeep < minAutoBackupKeep || parsedKeep > maxAutoBackupKeep {
			return Config{}, fmt.Errorf("BABYLOG_AUTO_BACKUP_KEEP 必须为 1 至 365 之间的整数")
		}
		autoBackupKeep = parsedKeep
	}

	return Config{
		Host:               host,
		Port:               port,
		DataDir:            dataDir,
		DistDir:            distDir,
		GinMode:            ginMode,
		CookieSecure:       cookieSecure,
		AutoBackupInterval: autoBackupInterval,
		AutoBackupDir:      autoBackupDir,
		AutoBackupKeep:     autoBackupKeep,
	}, nil
}

// ResolvePathFromWorkDir 将相对路径基于调用方工作目录（BABYLOG_WORK_DIR）解析；
// 例如通过根目录 `pnpm dev:server` 切进 `backend/` 启动进程时，仍能正确定位仓库根目录下的 `data/` 或密码文件。
// 若已为绝对路径或未设置 BABYLOG_WORK_DIR，则原样返回。
func ResolvePathFromWorkDir(path string) string {
	if path == "" || filepath.IsAbs(path) {
		return path
	}
	if workDir := os.Getenv("BABYLOG_WORK_DIR"); workDir != "" {
		return filepath.Join(workDir, path)
	}
	return path
}

// ResolveDataDir 解析 SQLite 数据目录，默认使用调用方工作目录下的 data/。
func ResolveDataDir() (string, error) {
	rawDir := os.Getenv("BABYLOG_DATA_DIR")
	if rawDir == "" {
		rawDir = "data"
	}
	absDir, err := filepath.Abs(ResolvePathFromWorkDir(rawDir))
	if err != nil {
		return "", fmt.Errorf("解析数据目录失败: %w", err)
	}
	return absDir, nil
}

// DefaultDistDir 返回未显式指定 BABYLOG_DIST_DIR 且未内嵌前端时的默认静态产物目录。
func DefaultDistDir() string {
	return ResolvePathFromWorkDir("dist")
}
