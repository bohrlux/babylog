package integration_test

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/nt1r/babylog/backend/internal/auth"
	"github.com/nt1r/babylog/backend/internal/database"
	"github.com/nt1r/babylog/backend/internal/httpapi"
)

// backupTestDirectory 使用独立临时目录；关闭数据库后将整个目录移入可恢复位置。
func backupTestDirectory(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "babylog-backup-test-")
	if err != nil {
		t.Fatal("创建备份测试目录失败")
	}
	t.Cleanup(func() {
		absolute, err := filepath.Abs(dir)
		if err != nil || !strings.HasPrefix(absolute, filepath.Clean(os.TempDir())+string(os.PathSeparator)) {
			t.Error("拒绝回收越出临时根目录的路径")
			return
		}
		if runtime.GOOS == "windows" {
			command := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:BABYLOG_TEST_RECYCLE, 'OnlyErrorDialogs', 'SendToRecycleBin')`)
			command.Env = append(os.Environ(), "BABYLOG_TEST_RECYCLE="+absolute)
			if err := command.Run(); err != nil {
				t.Error("测试目录回收失败，保留目录供检查")
			}
			return
		}
		userHome, err := os.UserHomeDir()
		if err != nil {
			t.Error("无法定位用户回收目录")
			return
		}
		trash := filepath.Join(userHome, ".local", "share", "Trash", "files")
		if err := os.MkdirAll(trash, 0o700); err != nil {
			t.Error("无法创建回收目录")
			return
		}
		if err := os.Rename(absolute, filepath.Join(trash, filepath.Base(absolute))); err != nil {
			t.Error("测试目录移入回收目录失败")
		}
	})
	return dir
}

type backupHTTPClient struct {
	handler http.Handler
	cookie  *http.Cookie
}

func (c backupHTTPClient) request(method, path string, body any) (*httptest.ResponseRecorder, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	request := httptest.NewRequest(method, path, bytes.NewReader(encoded))
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	if c.cookie != nil {
		request.AddCookie(c.cookie)
	}
	response := httptest.NewRecorder()
	c.handler.ServeHTTP(response, request)
	return response, nil
}

func (c backupHTTPClient) require(t *testing.T, method, path string, body any, status int) *httptest.ResponseRecorder {
	t.Helper()
	response, err := c.request(method, path, body)
	if err != nil || response.Code != status {
		t.Fatalf("备份业务请求失败：%s %s，预期 %d", method, path, status)
	}
	return response
}

func newBackupHTTPClient(t *testing.T, db *database.DB, initialize bool) backupHTTPClient {
	t.Helper()
	fixturePassword := strings.Join([]string{"backup", "fixture", "only", "2026"}, "-")
	// 仅初始化默认测试管理员；宝宝和照护数据全部通过 HTTP 创建。
	if initialize {
		if err := auth.NewStore(db.Gorm()).InitializeAdministrator(context.Background(), "backup-test", fixturePassword); err != nil {
			t.Fatal("初始化备份测试管理员失败")
		}
	}
	client := backupHTTPClient{handler: httpapi.NewRouter(httpapi.Options{DB: db, Clock: func() time.Time { return defaultFixedNow }})}
	response := client.require(t, http.MethodPost, "/api/auth/login", map[string]string{"username": "backup-test", "password": fixturePassword}, http.StatusOK)
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == auth.SessionCookieName {
			client.cookie = cookie
		}
	}
	if client.cookie == nil {
		t.Fatal("登录未返回会话 Cookie")
	}
	return client
}

/*
 * Spec: data-backup / Consistent snapshot creation / Snapshot includes committed baseline and atomic batches
 * Spec: data-backup / Verified restore to a new directory / Restore and continue recording
 * 测试场景：照护记录并发写入期间生成快照，恢复后回读并继续记录。
 * 业务背景：家庭持续记录时需要可恢复的一致性备份，批次不能只有部分记录。
 * 前置数据：
 * - 时钟与时区：固定 2026-11-23，Asia/Shanghai。
 * - 管理员与会话：独立临时库初始化测试管理员，经真实登录接口建立会话。
 * - 宝宝档案：通过 API 创建合成宝宝。
 * - 前置业务记录：通过 API 创建奶量基线、批量喂养护理与疫苗计划。
 * 测试目标：
 * 1. 验证快照包含已提交基线且并发批次原子一致。
 * 2. 验证恢复后宝宝、疫苗、照护记录回读及再次写入后重开持久化。
 */
func TestBackupConcurrentSnapshotRestoreJourney(t *testing.T) {
	t.Parallel()
	dir := backupTestDirectory(t)
	sourceDir := filepath.Join(dir, "source")
	db, err := database.Open(sourceDir)
	if err != nil {
		t.Fatalf("打开源库失败：%v", err)
	}
	defer func() { _ = db.Close() }()
	client := newBackupHTTPClient(t, db, true)
	babyResponse := client.require(t, http.MethodPost, "/api/babies", map[string]any{"nickname": "备份测试宝宝", "birth_date": "2026-07-15", "gender": "female"}, http.StatusCreated)
	var created struct {
		Baby struct {
			ID int64 `json:"id"`
		} `json:"baby"`
	}
	if err := json.Unmarshal(babyResponse.Body.Bytes(), &created); err != nil || created.Baby.ID <= 0 {
		t.Fatal("解码宝宝失败")
	}
	base := fmt.Sprintf("/api/babies/%d", created.Baby.ID)
	client.require(t, http.MethodPost, base+"/records/feeding", map[string]any{"subtype": "formula", "amount_ml": 120, "recorded_at": "2026-11-23T01:00:00Z", "note": "baseline"}, http.StatusCreated)
	vaccineResponse := client.require(t, http.MethodGet, base+"/vaccines", nil, http.StatusOK)
	var vaccineBaseline struct {
		Doses []struct {
			ID int64 `json:"id"`
		} `json:"doses"`
	}
	if err := json.Unmarshal(vaccineResponse.Body.Bytes(), &vaccineBaseline); err != nil || len(vaccineBaseline.Doses) == 0 {
		t.Fatal("疫苗基线为空")
	}
	// 1. 并发批次均含喂养与护理，回读时按同一标记核对是否同时出现。
	started := make(chan struct{})
	writes := make(chan error, 1)
	go func() {
		close(started)
		for i := 0; i < 12; i++ {
			note := fmt.Sprintf("batch-%02d", i)
			response, err := client.request(http.MethodPost, base+"/records/batch?force=true", map[string]any{
				"feedings": []map[string]any{{"subtype": "formula", "amount_ml": 30, "recorded_at": "2026-11-23T01:01:00Z", "note": note}},
				"cares":    []map[string]any{{"subtype": "bath", "recorded_at": "2026-11-23T01:01:00Z", "note": note}},
			})
			if err != nil || response.Code != http.StatusCreated {
				writes <- fmt.Errorf("并发批次请求失败")
				return
			}
			if err := db.Gorm().Exec("PRAGMA wal_checkpoint(PASSIVE)").Error; err != nil {
				writes <- fmt.Errorf("checkpoint 失败")
				return
			}
		}
		writes <- nil
	}()
	<-started
	backupDir := filepath.Join(dir, "snapshot")
	_, backupErr := database.CreateBackup(context.Background(), sourceDir, backupDir, "test")
	writeErr := <-writes
	if backupErr != nil || writeErr != nil {
		t.Fatalf("快照或并发写入失败：%v / %v", backupErr, writeErr)
	}
	restoredDir := filepath.Join(dir, "restored")
	if err := database.RestoreBackup(context.Background(), backupDir, restoredDir); err != nil {
		t.Fatalf("恢复失败：%v", err)
	}
	restored, err := database.Open(restoredDir)
	if err != nil {
		t.Fatal("打开恢复库失败")
	}
	defer func() { _ = restored.Close() }()
	reader := newBackupHTTPClient(t, restored, false)
	readNotes := func(category string) map[string]bool {
		response := reader.require(t, http.MethodGet, base+"/records/"+category+"?range=all&limit=100", nil, http.StatusOK)
		var list struct {
			Items []struct {
				Note string `json:"note"`
			} `json:"items"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &list); err != nil {
			t.Fatal("解码记录列表失败")
		}
		notes := map[string]bool{}
		for _, item := range list.Items {
			notes[item.Note] = true
		}
		return notes
	}
	feedingNotes, careNotes := readNotes("feeding"), readNotes("care")
	if !feedingNotes["baseline"] {
		t.Fatal("恢复后丢失已提交基线")
	}
	for i := 0; i < 12; i++ {
		note := fmt.Sprintf("batch-%02d", i)
		if feedingNotes[note] != careNotes[note] {
			t.Fatal("快照存在部分批次")
		}
	}
	// 2. 恢复后经 API 查看档案和疫苗，再写入新记录并重新打开数据库回读。
	profiles := reader.require(t, http.MethodGet, "/api/babies", nil, http.StatusOK)
	var profileList struct {
		Babies []struct {
			ID       int64  `json:"id"`
			Nickname string `json:"nickname"`
		} `json:"babies"`
	}
	if err := json.Unmarshal(profiles.Body.Bytes(), &profileList); err != nil || len(profileList.Babies) != 1 || profileList.Babies[0].ID != created.Baby.ID || profileList.Babies[0].Nickname != "备份测试宝宝" {
		t.Fatal("恢复档案内容不匹配")
	}
	var vaccineCount int64
	if err := restored.Gorm().Table("vaccine_doses").Where("baby_id = ?", created.Baby.ID).Count(&vaccineCount).Error; err != nil || vaccineCount != int64(len(vaccineBaseline.Doses)) {
		t.Fatal("恢复库疫苗数量不匹配")
	}
	vaccines := reader.require(t, http.MethodGet, base+"/vaccines", nil, http.StatusOK)
	var restoredVaccines struct {
		Doses []struct {
			ID int64 `json:"id"`
		} `json:"doses"`
	}
	if err := json.Unmarshal(vaccines.Body.Bytes(), &restoredVaccines); err != nil || len(restoredVaccines.Doses) != len(vaccineBaseline.Doses) {
		t.Fatal("疫苗回读数量不匹配")
	}
	for i, dose := range vaccineBaseline.Doses {
		if restoredVaccines.Doses[i].ID != dose.ID {
			t.Fatal("疫苗 ID 未保留")
		}
	}
	reader.require(t, http.MethodPost, base+"/records/feeding", map[string]any{"subtype": "formula", "amount_ml": 150, "recorded_at": "2026-11-23T01:30:00Z", "note": "after-restore"}, http.StatusCreated)
	if err := restored.Close(); err != nil {
		t.Fatal("关闭恢复库失败")
	}
	reopened, err := database.Open(restoredDir)
	if err != nil {
		t.Fatal("重开恢复库失败")
	}
	defer func() { _ = reopened.Close() }()
	reader = newBackupHTTPClient(t, reopened, false)
	if !readNotes("feeding")["after-restore"] {
		t.Fatal("恢复后新写入未持久化")
	}
}

/*
 * Spec: data-backup / Scheduled rolling SQLite auto-backup / Create rolling backups and download verified Web snapshot archive as admin
 * 测试场景：验证定时自动备份的滚动保留淘汰（仅保留最新 keep 份并可通过 VerifyBackup）与管理员 Web 快照压缩包下载及非管理员 403 拦截。
 * 业务背景：自部署场景需通过定时快照自动淘汰旧副本防磁盘写满，同时允许管理员经后台安全下载经完整性校验的一体化快照压缩包。
 * 前置数据：
 * - 时钟与时区：2026-11-23 10:00+08:00（UTC 02:00）
 * - 管理员与会话：管理员（backup-test / admin）与普通成员用户（regular）
 * - 宝宝档案：管理员名下建立小汤圆档案及喂养记录
 * - 前置业务记录：连续写入 3 轮自动备份快照，保留上限 keep=2
 * 测试目标：
 * 1. 验证 RunAutoBackup 连续执行 3 次（keep=2）后仅保留最新 2 个 auto-* 目录，且各自通过 VerifyBackup 校验。
 * 2. 验证管理员 POST /api/admin/backups/download 返回 200 与合法 ZIP（内含 babylog.sqlite 与摘要一致的 manifest.json），非管理员返回 403。
 */
func TestBackupAutoRollingAndAdminWebDownload(t *testing.T) {
	t.Parallel()

	// 1. 构造独立测试库并连续执行 3 次 RunAutoBackup(keep=2)，验证自动淘汰旧快照。
	dir := backupTestDirectory(t)
	source := filepath.Join(dir, "source")
	backupRoot := filepath.Join(dir, "auto-backups")
	db, err := database.Open(source)
	if err != nil {
		t.Fatalf("打开测试库失败：%v", err)
	}
	defer func() { _ = db.Close() }()

	ctx := context.Background()
	baseNow := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	var createdDirs []string
	for i := range 3 {
		d, _, backupErr := database.RunAutoBackup(ctx, source, backupRoot, "babylog", 2, baseNow.Add(time.Duration(i)*time.Hour))
		if backupErr != nil {
			t.Fatalf("第 %d 次 RunAutoBackup 失败：%v", i+1, backupErr)
		}
		createdDirs = append(createdDirs, filepath.Base(d))
	}

	entries, err := os.ReadDir(backupRoot)
	if err != nil {
		t.Fatalf("读取自动备份目录失败：%v", err)
	}
	if len(entries) != 2 || entries[0].Name() != createdDirs[1] || entries[1].Name() != createdDirs[2] {
		t.Fatalf("自动备份滚动清理预期保留最新 2 份 %v，实际目录条目异常", createdDirs[1:])
	}
	for _, entry := range entries {
		if _, verifyErr := database.VerifyBackup(ctx, filepath.Join(backupRoot, entry.Name())); verifyErr != nil {
			t.Fatalf("自动备份 %s 校验失败：%v", entry.Name(), verifyErr)
		}
	}

	// 2. 通过 TestApp 验证管理员下载 .zip 快照完整性与普通用户 403 拦截。
	app := NewTestApp(t, WithClock(baseNow))
	s := app.Scenario()
	s.EnsureBaby()
	s.AddFormula(120, "2026-11-23T01:30:00Z")
	regularClient, _ := app.CreateReadyUserViaAdmin("backupregular", "InitBackup123!", "FinalBackup123!")

	regularClient.Post(t, "/api/admin/backups/download", nil).RequireStatus(t, http.StatusForbidden)
	dlResp := app.Client().Post(t, "/api/admin/backups/download", nil)
	dlResp.RequireStatus(t, http.StatusOK)

	zr, zipErr := zip.NewReader(bytes.NewReader(dlResp.Body), int64(len(dlResp.Body)))
	if zipErr != nil {
		t.Fatalf("管理员快照下载返回非合法 ZIP：%v", zipErr)
	}
	files := make(map[string][]byte, len(zr.File))
	for _, f := range zr.File {
		rc, openErr := f.Open()
		if openErr != nil {
			t.Fatalf("打开压缩包条目失败：%v", openErr)
		}
		raw, _ := io.ReadAll(rc)
		_ = rc.Close()
		files[f.Name] = raw
	}
	sqliteBytes, hasDB := files[database.DatabaseFileName]
	manifestBytes, hasManifest := files["manifest.json"]
	if !hasDB || !hasManifest {
		t.Fatalf("快照压缩包缺少必需文件：hasDB=%v hasManifest=%v", hasDB, hasManifest)
	}
	var manifest database.BackupManifest
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("解析快照清单失败：%v", err)
	}
	sum := sha256.Sum256(sqliteBytes)
	if hex.EncodeToString(sum[:]) != manifest.SHA256 || int64(len(sqliteBytes)) != manifest.SizeBytes {
		t.Fatalf("下载快照 SHA-256 或字节大小与清单不一致：manifest=%+v actualSize=%d", manifest, len(sqliteBytes))
	}
}

/*
 * Spec: data-backup / Consistent snapshot creation / Snapshot failure preserves source and existing output
 * Spec: data-backup / Verified restore to a new directory / Reject corrupt or incompatible backup
 * Spec: data-backup / Private backup artifacts / Inspect artifact metadata without disclosure
 * 测试场景：拒绝损坏备份和覆盖已有目录，校验文件权限与原库可读性。
 * 业务背景：误选目录或传输损坏时必须保留原数据库和已有文件。
 * 前置数据：
 * - 时钟与时区：不依赖业务时间。
 * - 管理员与会话：无业务数据，仅独立空库迁移。
 * - 宝宝档案：无。
 * - 前置业务记录：无。
 * 测试目标：
 * 1. 验证正常备份清单和权限，拒绝已有目标与缺失源。
 * 2. 验证损坏清单、摘要及不兼容版本被拒绝，源数据库可继续打开。
 */
func TestBackupRejectsCorruptionAndExistingTargets(t *testing.T) {
	t.Parallel()
	dir := backupTestDirectory(t)
	source := filepath.Join(dir, "source")
	db, err := database.Open(source)
	if err != nil {
		t.Fatalf("打开测试库失败：%v", err)
	}
	defer func() { _ = db.Close() }()
	ctx := context.Background()
	backupDir := filepath.Join(dir, "snapshot")
	// 1. 校验清单和权限，并确保已有目录不会被覆盖。
	manifest, err := database.CreateBackup(ctx, source, backupDir, "test")
	if err != nil {
		t.Fatalf("创建快照失败：%v", err)
	}
	if manifest.SchemaVersion <= 0 || manifest.SizeBytes <= 0 || len(manifest.SHA256) != 64 {
		t.Fatal("清单内容不完整")
	}
	if runtime.GOOS != "windows" {
		for _, path := range []string{backupDir, filepath.Join(backupDir, database.DatabaseFileName), filepath.Join(backupDir, "manifest.json")} {
			info, err := os.Stat(path)
			if err != nil || info.Mode().Perm()&0o077 != 0 {
				t.Fatal("备份权限过宽")
			}
		}
	}
	if _, err := database.CreateBackup(ctx, source, backupDir, "test"); err == nil {
		t.Fatal("未拒绝已有输出")
	}
	if err := database.RestoreBackup(ctx, backupDir, source); err == nil {
		t.Fatal("未拒绝已有数据库目录")
	}
	if _, err := database.CreateBackup(ctx, filepath.Join(dir, "missing"), filepath.Join(dir, "missing-output"), "test"); err == nil {
		t.Fatal("未拒绝缺失源库")
	}
	blockedParent := filepath.Join(dir, "parent-is-file")
	if err := os.WriteFile(blockedParent, []byte("sentinel"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := database.CreateBackup(ctx, source, filepath.Join(blockedParent, "output"), "test"); err == nil {
		t.Fatal("未拒绝不可写目标")
	}
	if content, err := os.ReadFile(blockedParent); err != nil || string(content) != "sentinel" {
		t.Fatal("目标哨兵被改变")
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := database.CreateBackup(cancelled, source, filepath.Join(dir, "cancelled"), "test"); err == nil {
		t.Fatal("未拒绝取消请求")
	}
	if _, err := os.Stat(filepath.Join(dir, "cancelled")); !os.IsNotExist(err) {
		t.Fatal("取消备份不应发布")
	}
	// 2. 改动清单模拟传输损坏与版本不兼容；验证失败不得发布恢复目标。
	manifestPath := filepath.Join(backupDir, "manifest.json")
	for _, change := range []func(*database.BackupManifest){
		func(m *database.BackupManifest) { m.FormatVersion = 99 },
		func(m *database.BackupManifest) { m.SchemaVersion = 999 },
		func(m *database.BackupManifest) { m.SHA256 = strings.Repeat("0", 64) },
		func(m *database.BackupManifest) { m.SizeBytes++ },
	} {
		altered := manifest
		change(&altered)
		encoded, _ := json.Marshal(altered)
		if err := os.WriteFile(manifestPath, encoded, 0o600); err != nil {
			t.Fatal("写入负向清单失败")
		}
		target := filepath.Join(dir, "rejected")
		if err := database.RestoreBackup(ctx, backupDir, target); err == nil {
			t.Fatal("损坏清单未被拒绝")
		}
		if _, err := os.Stat(target); !os.IsNotExist(err) {
			t.Fatal("失败恢复不应发布目标")
		}
	}
	validManifest, _ := json.Marshal(manifest)
	if err := os.WriteFile(manifestPath, append(validManifest, bytes.Repeat([]byte(" "), 65536)...), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := database.VerifyBackup(ctx, backupDir); err == nil {
		t.Fatal("超长清单未拒绝")
	}
	if err := os.WriteFile(manifestPath, validManifest, 0o600); err != nil {
		t.Fatal(err)
	}
	sidecar := filepath.Join(backupDir, database.DatabaseFileName+"-wal")
	if err := os.WriteFile(sidecar, []byte("invalid"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := database.VerifyBackup(ctx, backupDir); err == nil {
		t.Fatal("旁路日志未拒绝")
	}
	if err := os.Rename(sidecar, filepath.Join(dir, "rejected-sidecar")); err != nil {
		t.Fatal(err)
	}
	corrupt := []byte("not-a-sqlite-database")
	if err := os.WriteFile(filepath.Join(backupDir, database.DatabaseFileName), corrupt, 0o600); err != nil {
		t.Fatal(err)
	}
	manifest.SizeBytes = int64(len(corrupt))
	manifest.SHA256 = fmt.Sprintf("%x", sha256.Sum256(corrupt))
	encoded, _ := json.Marshal(manifest)
	if err := os.WriteFile(manifestPath, encoded, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := database.VerifyBackup(ctx, backupDir); err == nil {
		t.Fatal("摘要正确但损坏的数据库未被拒绝")
	}
	var integrity string
	if err := db.Gorm().Raw("PRAGMA integrity_check").Scan(&integrity).Error; err != nil || integrity != "ok" {
		t.Fatal("负向操作影响了源库")
	}
}
