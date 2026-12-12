package database

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/database/migrations"
)

const backupManifestName = "manifest.json"

// BackupManifest 描述可独立恢复的快照；不包含账号、凭据或业务记录内容。
type BackupManifest struct {
	FormatVersion int    `json:"format_version"`
	Application   string `json:"application"`
	CreatedAt     string `json:"created_at"`
	SchemaVersion int64  `json:"schema_version"`
	DatabaseFile  string `json:"database_file"`
	SizeBytes     int64  `json:"size_bytes"`
	SHA256        string `json:"sha256"`
}

// CreateBackup 从只读源生成一致性快照，并在校验通过后发布到全新目录。
// staging 位于输出同级，失败时保留以便移入回收站，绝不覆盖源或已有备份。
func CreateBackup(ctx context.Context, sourceDir, outputDir, application string) (BackupManifest, error) {
	var manifest BackupManifest
	sourcePath := filepath.Join(sourceDir, DatabaseFileName)
	if err := requireRegularFile(sourcePath); err != nil {
		return manifest, errors.New("源数据库必须是存在的普通文件，且路径不得包含符号链接")
	}
	stage, target, err := newBackupStage(outputDir)
	if err != nil {
		return manifest, err
	}
	fail := func(err error) (BackupManifest, error) {
		return BackupManifest{}, fmt.Errorf("备份未发布，暂存目录 %s：%w", stage, err)
	}
	source, err := openReadOnlySQLite(sourcePath)
	if err != nil {
		return fail(errors.New("无法打开源数据库"))
	}
	defer func() { _ = source.Close() }()
	snapshot := filepath.Join(stage, DatabaseFileName)
	// VACUUM INTO 由 SQLite 在同一读取快照中复制主库与 WAL，参数绑定避免路径拼接。
	if _, err := source.ExecContext(ctx, "VACUUM INTO ?", snapshot); err != nil {
		return fail(errors.New("生成一致性快照失败，请检查数据库状态、空间与目录权限"))
	}
	if err := os.Chmod(snapshot, 0o600); err != nil {
		return fail(errors.New("收紧快照权限失败"))
	}
	schema, err := inspectBackupDatabase(ctx, snapshot)
	if err != nil {
		return fail(err)
	}
	size, checksum, err := hashBackupFile(snapshot)
	if err != nil {
		return fail(err)
	}
	manifest = BackupManifest{
		FormatVersion: 1, Application: application, CreatedAt: time.Now().UTC().Format(time.RFC3339),
		SchemaVersion: schema, DatabaseFile: DatabaseFileName, SizeBytes: size, SHA256: checksum,
	}
	encoded, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fail(errors.New("生成备份清单失败"))
	}
	if err := writeExclusiveSynced(filepath.Join(stage, backupManifestName), encoded); err != nil {
		return fail(err)
	}
	if err := syncBackupFile(snapshot); err != nil {
		return fail(err)
	}
	if _, err := VerifyBackup(ctx, stage); err != nil {
		return fail(err)
	}
	if err := publishBackupStage(stage, target); err != nil {
		return fail(err)
	}
	return manifest, nil
}

// VerifyBackup 只读核对清单、摘要、SQLite 完整性及内嵌迁移版本兼容性。
func VerifyBackup(ctx context.Context, backupDir string) (BackupManifest, error) {
	var manifest BackupManifest
	manifestPath := filepath.Join(backupDir, backupManifestName)
	if err := requireRegularFile(manifestPath); err != nil {
		return manifest, errors.New("备份清单必须为普通文件，且路径不得包含符号链接")
	}
	file, err := os.Open(manifestPath)
	if err != nil {
		return manifest, errors.New("无法读取备份清单")
	}
	defer func() { _ = file.Close() }()
	info, err := file.Stat()
	if err != nil || info.Size() > 64*1024 {
		return manifest, errors.New("备份清单超过大小限制或无法读取")
	}
	decoder := json.NewDecoder(io.LimitReader(file, 64*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&manifest); err != nil {
		return manifest, errors.New("备份清单格式无效")
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return manifest, errors.New("备份清单含多余内容")
	}
	if err := validateBackupManifest(manifest); err != nil {
		return manifest, err
	}
	dbPath := filepath.Join(backupDir, DatabaseFileName)
	if err := requireRegularFile(dbPath); err != nil {
		return manifest, errors.New("快照必须为普通文件，且路径不得包含符号链接")
	}
	// 快照必须自包含；额外 WAL 不能悄悄改变经 SHA-256 绑定的数据库内容。
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(dbPath + suffix); !os.IsNotExist(err) {
			return manifest, errors.New("备份包含数据库旁路日志，不是独立快照")
		}
	}
	size, checksum, err := hashBackupFile(dbPath)
	if err != nil {
		return manifest, err
	}
	if size != manifest.SizeBytes || checksum != manifest.SHA256 {
		return manifest, errors.New("备份大小或 SHA-256 校验不一致")
	}
	schema, err := inspectBackupDatabase(ctx, dbPath)
	if err != nil {
		return manifest, err
	}
	if schema != manifest.SchemaVersion {
		return manifest, errors.New("清单与数据库迁移版本不一致")
	}
	return manifest, nil
}

// RestoreBackup 将经验证快照复制到全新数据目录，不替换任何已有目录或运行中的数据库。
func RestoreBackup(ctx context.Context, backupDir, targetDir string) error {
	manifest, err := VerifyBackup(ctx, backupDir)
	if err != nil {
		return err
	}
	stage, target, err := newBackupStage(targetDir)
	if err != nil {
		return err
	}
	fail := func(err error) error { return fmt.Errorf("恢复未发布，暂存目录 %s：%w", stage, err) }
	source, err := os.Open(filepath.Join(backupDir, DatabaseFileName))
	if err != nil {
		return fail(errors.New("无法读取快照"))
	}
	defer func() { _ = source.Close() }()
	destination := filepath.Join(stage, DatabaseFileName)
	output, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return fail(errors.New("无法创建恢复副本"))
	}
	hash := sha256.New()
	written, copyErr := io.Copy(io.MultiWriter(output, hash), io.LimitReader(source, manifest.SizeBytes+1))
	syncErr := output.Sync()
	closeErr := output.Close()
	if copyErr != nil || syncErr != nil || closeErr != nil || written != manifest.SizeBytes || hex.EncodeToString(hash.Sum(nil)) != manifest.SHA256 {
		return fail(errors.New("恢复复制失败或源备份在复制期间发生变化"))
	}
	schema, err := inspectBackupDatabase(ctx, destination)
	if err != nil {
		return fail(err)
	}
	if schema != manifest.SchemaVersion {
		return fail(errors.New("恢复副本迁移版本不一致"))
	}
	if err := publishBackupStage(stage, target); err != nil {
		return fail(err)
	}
	return nil
}

func validateBackupManifest(manifest BackupManifest) error {
	if manifest.FormatVersion != 1 || manifest.DatabaseFile != DatabaseFileName || manifest.Application == "" || manifest.SizeBytes <= 0 || manifest.SizeBytes > 1<<40 {
		return errors.New("不支持的备份格式或无效清单")
	}
	if _, err := time.Parse(time.RFC3339, manifest.CreatedAt); err != nil {
		return errors.New("备份时间格式无效")
	}
	checksum, err := hex.DecodeString(manifest.SHA256)
	if err != nil || len(checksum) != sha256.Size || manifest.SHA256 != strings.ToLower(manifest.SHA256) {
		return errors.New("备份摘要格式无效")
	}
	return validateBackupSchema(manifest.SchemaVersion)
}

func validateBackupSchema(version int64) error {
	entries, err := migrations.FS.ReadDir(".")
	if err != nil {
		return errors.New("无法读取程序支持的迁移版本")
	}
	for _, entry := range entries {
		prefix, _, ok := strings.Cut(entry.Name(), "_")
		if !ok || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		candidate, err := strconv.ParseInt(prefix, 10, 64)
		if err == nil && candidate == version {
			return nil
		}
	}
	return errors.New("备份迁移版本不受当前程序支持")
}

func inspectBackupDatabase(ctx context.Context, path string) (int64, error) {
	db, err := openReadOnlySQLite(path)
	if err != nil {
		return 0, errors.New("无法打开快照进行校验")
	}
	defer func() { _ = db.Close() }()
	var integrity string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		return 0, errors.New("SQLite 完整性校验失败")
	}
	var schema int64
	if err := db.QueryRowContext(ctx, "SELECT version_id FROM goose_db_version WHERE is_applied = 1 ORDER BY id DESC LIMIT 1").Scan(&schema); err != nil {
		return 0, errors.New("无法识别备份数据库迁移版本")
	}
	if err := validateBackupSchema(schema); err != nil {
		return 0, err
	}
	return schema, nil
}

func openReadOnlySQLite(path string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	u := sqliteFileURL(abs)
	query := u.Query()
	query.Set("mode", "ro")
	query.Add("_pragma", "busy_timeout(5000)")
	u.RawQuery = query.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err == nil {
		db.SetMaxOpenConns(1)
	}
	return db, err
}

func requireRegularFile(path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	for cursor := abs; ; cursor = filepath.Dir(cursor) {
		info, err := os.Lstat(cursor)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || (cursor == abs && !info.Mode().IsRegular()) {
			return errors.New("不支持的文件类型")
		}
		if filepath.Dir(cursor) == cursor {
			break
		}
	}
	return nil
}

func newBackupStage(output string) (string, string, error) {
	if strings.TrimSpace(output) == "" {
		return "", "", errors.New("必须指定全新的输出目录")
	}
	target, err := filepath.Abs(output)
	if err != nil {
		return "", "", errors.New("输出路径无效")
	}
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		return "", "", errors.New("输出目录已存在或不可访问，拒绝覆盖")
	}
	parent := filepath.Dir(target)
	for cursor := parent; ; cursor = filepath.Dir(cursor) {
		info, err := os.Lstat(cursor)
		if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
			return "", "", errors.New("输出父目录必须存在且不含符号链接")
		}
		if filepath.Dir(cursor) == cursor {
			break
		}
	}
	stage, err := os.MkdirTemp(parent, ".babylog-backup-staging-")
	if err != nil {
		return "", "", errors.New("无法创建备份暂存目录")
	}
	if err := os.Chmod(stage, 0o700); err != nil {
		return "", "", fmt.Errorf("无法收紧暂存目录权限：%s", stage)
	}
	return stage, target, nil
}

func publishBackupStage(stage, target string) error {
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		return errors.New("输出目录已出现，拒绝覆盖")
	}
	if err := os.Rename(stage, target); err != nil {
		return errors.New("发布目录失败，请保留暂存目录并检查目标")
	}
	return nil
}

func hashBackupFile(path string) (int64, string, error) {
	file, err := os.Open(path)
	if err != nil {
		return 0, "", errors.New("无法读取快照文件")
	}
	defer func() { _ = file.Close() }()
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return 0, "", errors.New("计算快照摘要失败")
	}
	return size, hex.EncodeToString(hash.Sum(nil)), nil
}

func writeExclusiveSynced(path string, data []byte) error {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return errors.New("无法创建备份清单")
	}
	_, writeErr := file.Write(data)
	syncErr := file.Sync()
	closeErr := file.Close()
	if writeErr != nil || syncErr != nil || closeErr != nil {
		return errors.New("写入备份清单失败")
	}
	return nil
}

func syncBackupFile(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return errors.New("无法同步快照到磁盘")
	}
	syncErr := file.Sync()
	closeErr := file.Close()
	if syncErr != nil || closeErr != nil {
		return errors.New("同步快照到磁盘失败")
	}
	return nil
}

// RunAutoBackup 在 backupRootDir 下创建带时间戳的独立一致快照目录，并按 keep 份数清理最旧的 auto-* 快照。
func RunAutoBackup(ctx context.Context, sourceDir, backupRootDir, application string, keep int, now time.Time) (string, BackupManifest, error) {
	if keep <= 0 {
		return "", BackupManifest{}, errors.New("自动备份保留份数必须大于 0")
	}
	absSource, err := filepath.Abs(sourceDir)
	if err != nil {
		return "", BackupManifest{}, errors.New("源数据目录无效")
	}
	absRoot, err := filepath.Abs(backupRootDir)
	if err != nil || absRoot == absSource {
		return "", BackupManifest{}, errors.New("自动备份目录无效或与源数据目录冲突")
	}
	if err := os.MkdirAll(absRoot, 0o700); err != nil {
		return "", BackupManifest{}, fmt.Errorf("创建自动备份目录失败: %w", err)
	}
	if err := os.Chmod(absRoot, 0o700); err != nil {
		return "", BackupManifest{}, fmt.Errorf("设置自动备份目录权限失败: %w", err)
	}

	baseName := "auto-" + now.UTC().Format("20060102-150405Z")
	targetDir := filepath.Join(absRoot, baseName)
	for seq := 1; ; seq++ {
		if _, statErr := os.Lstat(targetDir); os.IsNotExist(statErr) {
			break
		}
		targetDir = filepath.Join(absRoot, fmt.Sprintf("%s-%02d", baseName, seq))
	}

	manifest, err := CreateBackup(ctx, absSource, targetDir, application)
	if err != nil {
		return "", BackupManifest{}, err
	}

	entries, readErr := os.ReadDir(absRoot)
	if readErr == nil {
		var autoDirs []string
		for _, entry := range entries {
			name := entry.Name()
			if !strings.HasPrefix(name, "auto-") || !entry.IsDir() {
				continue
			}
			full := filepath.Join(absRoot, name)
			info, lerr := os.Lstat(full)
			if lerr != nil || info.Mode()&os.ModeSymlink != 0 {
				continue
			}
			autoDirs = append(autoDirs, name)
		}
		sort.Strings(autoDirs)
		for len(autoDirs) > keep {
			oldest := filepath.Join(absRoot, autoDirs[0])
			autoDirs = autoDirs[1:]
			_ = os.RemoveAll(oldest)
		}
	}

	return targetDir, manifest, nil
}

// StartAutoBackupLoop 在独立后台协程按 interval 周期执行一致快照与滚动清理，收到 ctx 取消信号时退出。
func StartAutoBackupLoop(ctx context.Context, sourceDir, backupRootDir, application string, interval time.Duration, keep int, logger *slog.Logger) {
	if interval <= 0 {
		return
	}
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				dir, _, err := RunAutoBackup(ctx, sourceDir, backupRootDir, application, keep, now)
				if err != nil {
					logger.Error("scheduled auto backup failed", "error", err)
					continue
				}
				logger.Info("scheduled auto backup completed", "dir", filepath.Base(dir))
			}
		}
	}()
}

// BuildBackupArchiveZip 基于只读源库生成一次经完整性校验的独立快照并打包为包含 babylog.sqlite 与 manifest.json 的 ZIP 归档。
func BuildBackupArchiveZip(ctx context.Context, sourceDir, application string) ([]byte, string, error) {
	tmpRoot, err := os.MkdirTemp("", "babylog-zip-backup-*")
	if err != nil {
		return nil, "", errors.New("无法创建临时备份目录")
	}
	defer func() { _ = os.RemoveAll(tmpRoot) }()

	snapshotDir := filepath.Join(tmpRoot, "snapshot")
	if _, err := CreateBackup(ctx, sourceDir, snapshotDir, application); err != nil {
		return nil, "", err
	}

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, filename := range []string{DatabaseFileName, backupManifestName} {
		srcPath := filepath.Join(snapshotDir, filename)
		raw, err := os.ReadFile(srcPath)
		if err != nil {
			_ = zw.Close()
			return nil, "", errors.New("读取快照归档文件失败")
		}
		w, err := zw.Create(filename)
		if err != nil {
			_ = zw.Close()
			return nil, "", errors.New("创建快照归档条目失败")
		}
		if _, err := w.Write(raw); err != nil {
			_ = zw.Close()
			return nil, "", errors.New("写入快照归档条目失败")
		}
	}
	if err := zw.Close(); err != nil {
		return nil, "", errors.New("封装快照压缩包失败")
	}

	archiveName := fmt.Sprintf("babylog-backup-%s.zip", time.Now().UTC().Format("20060102-150405Z"))
	return buf.Bytes(), archiveName, nil
}
