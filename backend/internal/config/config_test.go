package config_test

import (
	"github.com/nt1r/babylog/backend/internal/testutil"
	"path/filepath"
	"testing"

	"github.com/nt1r/babylog/backend/internal/config"
)

func TestLoadDefaultsAndValidation(t *testing.T) {
	t.Run("未设置环境变量时采用默认配置", func(t *testing.T) {
		workDir := testutil.TempDir(t)
		t.Setenv("HOST", "")
		t.Setenv("BABYLOG_DATA_DIR", "")
		t.Setenv("BABYLOG_DIST_DIR", "")
		t.Setenv("GIN_MODE", "")
		t.Setenv("BABYLOG_WORK_DIR", workDir)

		cfg, err := config.Load()
		if err != nil {
			t.Fatalf("Load() unexpected error: %v", err)
		}
		if cfg.Host != config.DefaultHost {
			t.Errorf("expected default host %q, got %q", config.DefaultHost, cfg.Host)
		}
		if cfg.Port != config.DefaultPort {
			t.Errorf("expected default port %d, got %d", config.DefaultPort, cfg.Port)
		}
		if cfg.GinMode != "release" {
			t.Errorf("expected default gin mode release, got %q", cfg.GinMode)
		}
		wantDataDir := filepath.Join(workDir, "data")
		if cfg.DataDir != wantDataDir {
			t.Errorf("expected data dir %q, got %q", wantDataDir, cfg.DataDir)
		}
	})

	// PORT=0 放行用于进程测试分配临时端口；显式传入空串 PORT="" 与未设置不同，会被显式拒绝。
	t.Run("校验PORT范围并允许临时端口0", func(t *testing.T) {
		t.Setenv("PORT", "0")
		cfg, err := config.Load()
		if err != nil || cfg.Port != 0 {
			t.Fatalf("expected PORT=0 valid, got (%d, %v)", cfg.Port, err)
		}

		for _, invalid := range []string{"-1", "65536", "abc", ""} {
			t.Setenv("PORT", invalid)
			if _, err := config.Load(); err == nil {
				t.Errorf("expected PORT=%q rejected", invalid)
			}
		}
	})

	// 跨目录脚本通过 BABYLOG_WORK_DIR 透传调用方目录作为相对路径基准。
	t.Run("相对路径按BABYLOG_WORK_DIR解析", func(t *testing.T) {
		workDir := testutil.TempDir(t)
		t.Setenv("BABYLOG_WORK_DIR", workDir)
		t.Setenv("BABYLOG_DATA_DIR", "./custom-data")
		t.Setenv("BABYLOG_DIST_DIR", "./custom-dist")

		cfg, err := config.Load()
		if err != nil {
			t.Fatalf("Load() unexpected error: %v", err)
		}
		if want := filepath.Join(workDir, "custom-data"); cfg.DataDir != want {
			t.Errorf("expected DataDir %q, got %q", want, cfg.DataDir)
		}
		if want := filepath.Join(workDir, "custom-dist"); cfg.DistDir != want {
			t.Errorf("expected DistDir %q, got %q", want, cfg.DistDir)
		}
		if want := filepath.Join(workDir, "dist"); config.DefaultDistDir() != want {
			t.Errorf("expected DefaultDistDir %q, got %q", want, config.DefaultDistDir())
		}
	})

	t.Run("校验GIN_MODE白名单", func(t *testing.T) {
		for _, mode := range []string{"debug", "release", "test"} {
			t.Setenv("GIN_MODE", mode)
			cfg, err := config.Load()
			if err != nil || cfg.GinMode != mode {
				t.Errorf("expected GIN_MODE=%q valid, got (%q, %v)", mode, cfg.GinMode, err)
			}
		}

		t.Setenv("GIN_MODE", "prod")
		if _, err := config.Load(); err == nil {
			t.Error("expected invalid GIN_MODE rejected")
		}
	})

	t.Run("解析BABYLOG_COOKIE_SECURE开关并拒绝非法值", func(t *testing.T) {
		cfg, err := config.Load()
		if err != nil || cfg.CookieSecure {
			t.Fatalf("expected default CookieSecure=false, got (%v, %v)", cfg.CookieSecure, err)
		}

		t.Setenv("BABYLOG_COOKIE_SECURE", "true")
		cfg, err = config.Load()
		if err != nil || !cfg.CookieSecure {
			t.Fatalf("expected BABYLOG_COOKIE_SECURE=true valid, got (%v, %v)", cfg.CookieSecure, err)
		}

		t.Setenv("BABYLOG_COOKIE_SECURE", "FALSE")
		cfg, err = config.Load()
		if err != nil || cfg.CookieSecure {
			t.Fatalf("expected BABYLOG_COOKIE_SECURE=FALSE valid, got (%v, %v)", cfg.CookieSecure, err)
		}

		for _, invalid := range []string{"", "yes", "1", "invalid"} {
			t.Setenv("BABYLOG_COOKIE_SECURE", invalid)
			if _, err := config.Load(); err == nil {
				t.Errorf("expected BABYLOG_COOKIE_SECURE=%q rejected", invalid)
			}
		}
	})

	t.Run("解析定时自动备份配置并拒绝非法间隔、保留份数与同源目录", func(t *testing.T) {
		workDir := testutil.TempDir(t)
		t.Setenv("BABYLOG_WORK_DIR", workDir)
		t.Setenv("BABYLOG_COOKIE_SECURE", "false")
		t.Setenv("BABYLOG_AUTO_BACKUP_INTERVAL", "6h")
		t.Setenv("BABYLOG_AUTO_BACKUP_DIR", "./backups")
		t.Setenv("BABYLOG_AUTO_BACKUP_KEEP", "14")

		cfg, err := config.Load()
		if err != nil {
			t.Fatalf("unexpected auto-backup config error: %v", err)
		}
		if cfg.AutoBackupInterval.Hours() != 6 || cfg.AutoBackupKeep != 14 || cfg.AutoBackupDir != filepath.Join(workDir, "backups") {
			t.Fatalf("unexpected parsed auto-backup config: %+v", cfg)
		}

		for _, badInterval := range []string{"5m", "900h", "bad"} {
			t.Setenv("BABYLOG_AUTO_BACKUP_INTERVAL", badInterval)
			if _, err := config.Load(); err == nil {
				t.Errorf("expected invalid BABYLOG_AUTO_BACKUP_INTERVAL=%q rejected", badInterval)
			}
		}

		t.Setenv("BABYLOG_AUTO_BACKUP_INTERVAL", "0")
		for _, badKeep := range []string{"0", "366", "abc"} {
			t.Setenv("BABYLOG_AUTO_BACKUP_KEEP", badKeep)
			if _, err := config.Load(); err == nil {
				t.Errorf("expected invalid BABYLOG_AUTO_BACKUP_KEEP=%q rejected", badKeep)
			}
		}

		t.Setenv("BABYLOG_AUTO_BACKUP_KEEP", "7")
		t.Setenv("BABYLOG_AUTO_BACKUP_DIR", cfg.DataDir)
		if _, err := config.Load(); err == nil {
			t.Error("expected BABYLOG_AUTO_BACKUP_DIR == DataDir rejected")
		}
	})
}
