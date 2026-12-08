package testutil

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 回收边界以真实目录为准；链接虽然处于本次夹具内，仍不得借子目录回收触及外部目标。
func TestRecycleRejectsEscapingLink(t *testing.T) {
	root := TempDir(t)
	child := filepath.Join(root, "child")
	if err := os.Mkdir(child, 0700); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "outside.txt")
	if err := os.WriteFile(target, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(child, "escape.txt")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	if err := Recycle(child); err == nil || !strings.Contains(err.Error(), "越界链接") {
		t.Fatalf("真实越界链接应阻止回收，实际 %v", err)
	}
	if data, err := os.ReadFile(target); err != nil || string(data) != "fixture" {
		t.Fatalf("拒绝回收后目标应保留，实际 %q，%v", data, err)
	}
	if _, err := os.Lstat(link); err != nil {
		t.Fatalf("拒绝回收后链接应保留：%v", err)
	}
	directoryLink := filepath.Join(root, "child-link")
	if err := os.Symlink(child, directoryLink); err != nil {
		t.Fatal(err)
	}
	if err := Recycle(directoryLink); err == nil || !strings.Contains(err.Error(), "链接根路径") {
		t.Fatalf("不得把链接根解析为目标后回收，实际 %v", err)
	}
	if _, err := os.Lstat(directoryLink); err != nil {
		t.Fatalf("拒绝回收后目录链接应保留：%v", err)
	}
	if err := Recycle(os.TempDir()); err == nil {
		t.Fatal("不得回收临时目录根")
	}
}
