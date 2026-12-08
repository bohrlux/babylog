// Package testutil 提供测试临时目录与可恢复回收，避免用例清理执行物理删除。
package testutil

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// TempDir 创建隔离目录并在测试连接关闭后回收。
func TempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "babylog-test-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := Recycle(dir); err != nil {
			t.Errorf("回收测试目录失败：%v", err)
		}
	})
	return dir
}

// Recycle 仅回收系统临时目录内的工作目录，检查链接不越出本目录，绝不物理删除。
func Recycle(dir string) error {
	root, err := filepath.Abs(dir)
	if err != nil {
		return err
	}
	info, err := os.Lstat(root)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("拒绝回收非目录或链接根路径")
	}
	// Windows 短路径与链接解析后的长路径可能指向同一目录，比较前统一解析，避免误判越界。
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return err
	}
	temp, err := filepath.Abs(os.TempDir())
	if err != nil {
		return err
	}
	temp, err = filepath.EvalSymlinks(temp)
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(temp, root)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("拒绝回收临时根以外目录")
	}
	if err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.Type()&os.ModeSymlink != 0 {
			target, err := filepath.EvalSymlinks(path)
			if err != nil {
				return err
			}
			relative, err := filepath.Rel(root, target)
			if err != nil || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
				return fmt.Errorf("拒绝回收含越界链接的目录")
			}
		}
		return nil
	}); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName Microsoft.VisualBasic; for ($attempt = 0; $attempt -lt 5; $attempt++) { try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:BABYLOG_RECYCLE_DIR, 'OnlyErrorDialogs', 'SendToRecycleBin'); exit 0 } catch { if ($attempt -eq 4) { throw }; Start-Sleep -Milliseconds 300 } }`)
		cmd.Env = append(os.Environ(), "BABYLOG_RECYCLE_DIR="+root)
		output, err := cmd.CombinedOutput()
		if err != nil {
			return fmt.Errorf("回收失败：%w：%s", err, output)
		}
		return nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	trash := filepath.Join(home, ".local", "share", "Trash", "files")
	if err := os.MkdirAll(trash, 0700); err != nil {
		return err
	}
	return os.Rename(root, filepath.Join(trash, filepath.Base(root)))
}
