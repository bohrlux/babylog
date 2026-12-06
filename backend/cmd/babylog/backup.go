package main

import (
	"errors"
	"fmt"

	"github.com/spf13/cobra"

	"github.com/nt1r/babylog/backend/internal/config"
	"github.com/nt1r/babylog/backend/internal/database"
)

func newBackupCommand() *cobra.Command {
	command := &cobra.Command{Use: "backup", Short: "创建、校验与恢复数据库快照"}
	var output string
	create := newLeafCommand("create", "生成一致性快照", "用法：babylog backup create --output <新目录>", func(cmd *cobra.Command) error {
		if output == "" {
			return errors.New("必须指定 --output 新备份目录")
		}
		source, err := config.ResolveDataDir()
		if err != nil {
			return errors.New("无法解析源数据库目录")
		}
		if _, err := database.CreateBackup(cmd.Context(), source, config.ResolvePathFromWorkDir(output), version); err != nil {
			return err
		}
		_, err = fmt.Fprintln(cmd.OutOrStdout(), "备份已完成并通过完整性校验：", output)
		return err
	})
	create.Flags().StringVar(&output, "output", "", "全新备份目录，父目录须已存在")
	var verifySource string
	verify := newLeafCommand("verify", "校验快照与版本兼容性", "用法：babylog backup verify --source <备份目录>", func(cmd *cobra.Command) error {
		if verifySource == "" {
			return errors.New("必须指定 --source 备份目录")
		}
		if _, err := database.VerifyBackup(cmd.Context(), config.ResolvePathFromWorkDir(verifySource)); err != nil {
			return err
		}
		_, err := fmt.Fprintln(cmd.OutOrStdout(), "备份校验通过")
		return err
	})
	verify.Flags().StringVar(&verifySource, "source", "", "待校验备份目录")
	var restoreSource, target string
	restore := newLeafCommand("restore", "恢复到全新数据目录", "用法：babylog backup restore --source <备份目录> --target <新数据目录>", func(cmd *cobra.Command) error {
		if restoreSource == "" || target == "" {
			return errors.New("必须指定 --source 和 --target；已有目录不会被覆盖")
		}
		if err := database.RestoreBackup(cmd.Context(), config.ResolvePathFromWorkDir(restoreSource), config.ResolvePathFromWorkDir(target)); err != nil {
			return err
		}
		_, err := fmt.Fprintln(cmd.OutOrStdout(), "恢复完成。请保留旧数据库，停服后使用新数据目录启动：", target)
		return err
	})
	restore.Flags().StringVar(&restoreSource, "source", "", "已验证的备份目录")
	restore.Flags().StringVar(&target, "target", "", "全新数据目录，父目录须已存在")
	command.AddCommand(create, verify, restore)
	return command
}
