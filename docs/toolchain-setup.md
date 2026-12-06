# 本机工具链与统一远程验证

## 全局安装

本次工具位于当前用户的 `%LOCALAPPDATA%\Programs\AgentTools`，通过用户 PATH 对各仓库可用。Node 复用已有安装，Git shell 复用 Git for Windows。重启终端及启动 Agent 的客户端后，新进程会继承更新后的 PATH。

| 工具 | 版本 | 校验来源 |
| --- | --- | --- |
| Node | 26.13.1 | 项目 `.node-version`，已有本机命令 |
| pnpm | 12.21.0 | `package.json`，npm 完整性校验的 Windows 原生组件 |
| Go | 1.27.4 | `backend/go.mod`，go.dev 官方 SHA-256 |
| PowerShell | 7.7.0 | GitHub PowerShell 官方发行包 SHA-256 |
| Instabox | 0.8.563 | npm 官方包 SHA-512，原生 Windows CLI |
| OpenSpec | 2.3.0 | npm `@fission-ai/openspec` |

Go、OpenSpec 等安装完成情况以本页末尾的执行记录为准，版本表本身不代表安装或项目验证成功。环境变更前的 PATH 和项目文件副本保存在根目录 `backups/toolchain-<时间>/`，不得提交或上传。

## 统一入口

在仓库根目录执行：

```powershell
pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task test -Target linux
pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task build -Target linux
pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task test -Target linux -Scope linux-resources
pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task test -Target android14
pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task install -Target android14 -ApkPath C:/path/to/test.apk -PackageName com.example.test
```

`-CheckOnly` 仅验证参数和本地过滤清单，不访问 Instabox，也不表示远程测试通过。全局 `remote-check` 命令转发到当前仓库入口，并要求同样的 `-Task` 和 `-Target`。

脚手架从已有的、可识别平台且未运行的实例中随机选择一个，只使用 start/resume，不创建、销毁或 stop 实例。远程预先安装与仓库匹配的 Node、pnpm、Go 和 Python；Android 实例须提供 ADB，安装验证还需要 aapt，并实测 API 34。没有符合条件的实例或工具版本不匹配时明确中止，不切换平台。

源码通过 Git 清单、目录白名单、敏感路径排除和链接检查生成 tar，仅上传该归档；排除 `.env*`、凭据、数据库、构建输出、依赖、备份和证据目录。Android 只上传已构建 APK，拒绝覆盖已安装的同名包，完成后收集进程日志和崩溃缓冲、卸载测试包。

证据保存在 `.artifacts/remote-check/<runId>/`，包含输入清单、最终 `report.json`、运行日志与测试统计。任务超时后终止其进程组；远程本次工作目录移至用户回收目录，遵守禁止物理删除的硬约束，实例依赖空闲自动挂起。报告区分本地打包、认证、上传、执行与回收阶段。

## 认证与人工配合

在个人终端运行 `instabox login`，或自行设置 Windows 用户环境变量 `INSTABOX_API_KEY` 并重启终端及其父客户端。密钥不要发到聊天、写入项目文件或命令参数。脚手架继承现有认证，不生成或读取密钥文件。

2026-12-07 的初次探测：进程/用户环境均未配置该变量，`instabox ls --json` 返回退出码 3（需登录）。这意味着远程认证与实例实际执行尚未通过，源码未上传。认证完成后仍须执行 Linux/Android 对应验证，不能用本地检查替代。

## 执行记录

- 已确认本机可运行：Node 26.13.1、pnpm 12.21.0、Go 1.27.4、PowerShell 7.7.0、Instabox 0.8.563、OpenSpec 2.3.0、Git Bash 5.3.15。
- 全局 `remote-check.cmd` 已安装；用户 PATH 已配置，未修改系统级 PATH。
- 脚手架：本地预检、清单排除规则、Android 编译拒绝、shell 语法检查已通过；尚未完成远程执行模拟，真实执行待认证。Linux 全量测试暂时明确拦截旧测试中的物理删除清理，需回收适配后解除；不把这项拦截视作测试通过。
- 项目检查：锁定依赖安装、`pnpm check`、`go vet ./...` 和中文注释检查通过；Go 下载初次遇到网络超时，当前命令使用 `GOPROXY=https://goproxy.cn,https://proxy.golang.org,direct` 后成功，未关闭校验或修改版本。
- 项目功能状态见 [开发计划](development-plan.md) 的执行记录。
