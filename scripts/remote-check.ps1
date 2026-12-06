#requires -Version 7.0
<#
统一远程验证入口：仅上传经过白名单与敏感路径过滤的文件，保留最终退出状态及脱敏日志。
实例必须由用户预先准备；脚本只恢复未运行实例，不创建、销毁或关闭实例。
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('test', 'build', 'install')][string]$Task,
    [Parameter(Mandatory)][ValidateSet('linux', 'android14')][string]$Target,
    [ValidateSet('full', 'linux-resources')][string]$Scope = 'full',
    [string]$ApkPath,
    [ValidatePattern('^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$')][string]$PackageName,
    [ValidateRange(60, 7200)][int]$TimeoutSeconds = 1800,
    [switch]$CheckOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if ([IO.Path]::GetFullPath((Get-Location).Path) -ne $repoRoot) { throw '请在仓库根目录调用 scripts/remote-check.ps1。' }
if ($Task -eq 'install' -and $Target -ne 'android14') { throw 'install 仅适用于 android14。' }
if ($Target -eq 'android14' -and $Task -eq 'build') { throw '禁止在 Android 实例编译源码。' }
if ($Scope -eq 'linux-resources' -and ($Target -ne 'linux' -or $Task -ne 'test')) { throw 'linux-resources 仅用于 Linux test。' }
if ($Task -eq 'install' -and (-not $ApkPath -or -not $PackageName)) { throw '安装验证必须提供 -ApkPath 和 -PackageName；不会猜测待测包。' }

$runId = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$evidenceDir = Join-Path $repoRoot ".artifacts/remote-check/$runId"
$null = New-Item -ItemType Directory -Path $evidenceDir -Force
$report = [ordered]@{
    runId = $runId; task = $Task; target = $Target; scope = $Scope
    startedAt = [DateTimeOffset]::UtcNow.ToString('o'); finishedAt = $null
    command = "pwsh -NoProfile -File ./scripts/remote-check.ps1 -Task $Task -Target $Target -Scope $Scope"
    status = 'preflight'; exitCode = 1; stage = 'local-preflight'; files = 0
    tests = $null; remoteCleanup = 'not-started'; evidence = $evidenceDir
}
$remoteRoot = "/data/home/babylog-check-$runId"
$machine = $null
$remoteCreated = $false
$jobRunning = $false
$cli = $null

function Protect-Log([string]$Text) {
    # 永不记录环境变量、认证返回值或原始实例清单；兜底遮蔽 CLI 的常见凭据格式。
    return ($Text -replace '(?i)ibk_[a-z0-9_-]+', '[redacted]' -replace '(?i)(Bearer\s+)\S+', '$1[redacted]' -replace '(?i)((?:token|password|secret|api[_-]?key)\s*[=:]\s*)\S+', '$1[redacted]')
}

function Invoke-Instabox([string[]]$Arguments, [switch]$AllowFailure) {
    $output = @(& $cli @Arguments 2>&1)
    $code = $LASTEXITCODE
    $text = ($output | ForEach-Object { $_.ToString() }) -join "`n"
    if ($code -ne 0 -and -not $AllowFailure) {
        if ($code -eq 3) { throw 'Instabox 认证或权限不足：请在本机运行 instabox login，或配置 INSTABOX_API_KEY。' }
        throw "Instabox 操作失败（exit=$code），请检查网络及实例可用性。"
    }
    return @{ Code = $code; Text = $text }
}

function Assert-RegularPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer) { throw '上传对象必须是普通文件。' }
    for ($cursor = $item; $null -ne $cursor; $cursor = $cursor.Parent) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '上传路径含链接或重解析点，须先审查。' }
        if ($cursor.FullName -eq $repoRoot) { break }
        if ($cursor -is [IO.FileInfo]) { $cursor = $cursor.Directory; if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '上传父目录含链接。' } }
    }
}

function Get-SourceFiles {
    $paths = @(& git -c core.quotePath=false ls-files --cached --others --exclude-standard)
    if ($LASTEXITCODE -ne 0) { throw '无法读取当前 Git 文件清单。' }
    $selected = foreach ($path in ($paths | Sort-Object -Unique)) {
        if ($path -match '(^|/)(\.env[^/]*|\.git|\.artifacts|backups|data|\.secrets|node_modules|bin|obj|target|\.gradle|dist|tmp)(/|$)') { continue }
        if ($path -match '(?i)(^|/)(\.npmrc|\.netrc|credentials?(\.[^/]*)?|tokens?(\.(json|txt))?|passwords?(\.(json|txt))?|id_rsa|id_ed25519)$|\.(sqlite(?:-wal|-shm)?|pem|key|pfx|p12|jks|keystore|apk|exe|dll|zip|tgz|tar|gz)$') { continue }
        if ($path -notmatch '^(src/|public/|backend/|scripts/|openspec/|docs/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|tsconfig[^/]*\.json$|vite\.config\.[cm]?ts$|biome\.json$|index\.html$|\.node-version$|\.gitignore$)') { continue }
        if ($path -match '(^|/)\.\.?(/|$)|[\r\n]' -or [IO.Path]::IsPathRooted($path)) { throw '文件清单包含非法路径。' }
        $absolute = [IO.Path]::GetFullPath((Join-Path $repoRoot $path))
        if (-not $absolute.StartsWith($repoRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw '上传路径越出仓库。' }
        if (-not (Test-Path -LiteralPath $absolute)) { continue }
        Assert-RegularPath $absolute
        $path
    }
    return @($selected)
}

try {
    if ($Target -eq 'linux' -and $Scope -eq 'full') {
        $files = Get-SourceFiles
        $report.files = $files.Count
        if ($files.Count -eq 0) { throw '没有可上传的源码文件。' }
        $files | Set-Content -LiteralPath (Join-Path $evidenceDir 'manifest.txt') -Encoding utf8NoBOM
    }
    if ($Task -eq 'install') {
        $ApkPath = (Resolve-Path -LiteralPath $ApkPath).Path
        Assert-RegularPath $ApkPath
        if ([IO.Path]::GetExtension($ApkPath) -ne '.apk') { throw '仅接受本机已构建的 APK。' }
    }
    if ($CheckOnly) {
        $report.status = 'preflight-only'; $report.exitCode = 0
    } else {
        $cliCommand = Get-Command instabox.exe -ErrorAction SilentlyContinue
        if (-not $cliCommand) { $cliCommand = Get-Command instabox -ErrorAction Stop }
        $cli = $cliCommand.Source
        $report.stage = 'authentication'
        $listing = Invoke-Instabox @('ls', '--json')
        $parsed = $listing.Text | ConvertFrom-Json
        # 只接受可识别的数据结构；不凭实例名称推断平台。
        if ($parsed -is [array]) { $machines = $parsed }
        elseif ($parsed.PSObject.Properties['sandboxes']) { $machines = @($parsed.sandboxes) }
        elseif ($parsed.PSObject.Properties['machines']) { $machines = @($parsed.machines) }
        else { throw 'Instabox 实例清单结构无法识别，需按实际 CLI 版本更新适配。' }
        $candidates = @($machines | Where-Object {
            $props = $_.PSObject.Properties
            $state = if ($props['status']) { [string]$_.status } elseif ($props['state']) { [string]$_.state } else { '' }
            $template = if ($props['template']) { [string]$_.template } elseif ($props['templateName']) { [string]$_.templateName } else { '' }
            $platformMatches = if ($Target -eq 'android14') { $template -match '(?i)android' } else { $template -match '^(ci|agent-browser|omarchy|ubuntu|debian|linux)([-:].*)?$' }
            $state -in @('paused', 'suspended', 'stopped') -and $platformMatches -and $props['id']
        })
        if ($candidates.Count -eq 0) { throw '没有可识别平台的未运行实例，请预先准备空闲实例。' }
        $chosen = $candidates | Get-Random
        $machine = [string]$chosen.id
        $report.stage = 'resume'
        $state = if ($chosen.PSObject.Properties['status']) { [string]$chosen.status } else { [string]$chosen.state }
        $verb = if ($state -eq 'stopped') { 'start' } else { 'resume' }
        $null = Invoke-Instabox @($verb, $machine, '--no-vault', '--json')
        $report.stage = 'remote-preflight'
        $probe = Invoke-Instabox @('exec', $machine, '--json', '--', 'uname', '-s')
        $probeJSON = $probe.Text | ConvertFrom-Json
        if ($probeJSON.stdout.Trim() -ne 'Linux') { throw '目标实例未通过 Linux 内核检查。' }
        $null = Invoke-Instabox @('exec', $machine, '--', 'mkdir', '-m', '700', $remoteRoot)
        $remoteCreated = $true
        $report.stage = 'upload'
        $null = Invoke-Instabox @('push', $machine, (Join-Path $PSScriptRoot 'remote-check-run.sh'), "$remoteRoot/run.sh", '--json')
        $null = Invoke-Instabox @('push', $machine, (Join-Path $PSScriptRoot 'remote-check-cleanup.py'), "$remoteRoot/cleanup.py", '--json')
        if ($Target -eq 'linux' -and $Scope -eq 'full') {
            $archive = Join-Path $evidenceDir 'source.tar'
            & tar.exe -cf $archive -C $repoRoot -T (Join-Path $evidenceDir 'manifest.txt')
            if ($LASTEXITCODE -ne 0) { throw '本地源码打包失败。' }
            $report.sourceSha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
            $null = Invoke-Instabox @('push', $machine, $archive, "$remoteRoot/source.tar", '--json')
        }
        if ($Task -eq 'install') { $null = Invoke-Instabox @('push', $machine, $ApkPath, "$remoteRoot/test.apk", '--json') }
        $report.stage = 'execution'
        $startArgs = @('exec', $machine, '--background', '--json', '--cwd', $remoteRoot, '--', 'bash', 'run.sh', $Task, $Target, $Scope)
        if ($PackageName) { $startArgs += $PackageName }
        $started = (Invoke-Instabox $startArgs).Text | ConvertFrom-Json
        $jobRunning = $true
        $jobId = [string]$started.jobId
        $deadline = [DateTimeOffset]::UtcNow.AddSeconds($TimeoutSeconds)
        do {
            $wait = Invoke-Instabox @('jobs', 'wait', $machine, $jobId, '--timeout', '30s', '--json') -AllowFailure
            if ($wait.Code -eq 124) { Write-Host "远程任务仍在运行：$runId" }
        } while ($wait.Code -eq 124 -and [DateTimeOffset]::UtcNow -lt $deadline)
        if ($wait.Code -eq 124) {
            $null = Invoke-Instabox @('jobs', 'kill', $machine, $jobId) -AllowFailure
            $report.status = 'timeout'; $report.exitCode = 124
            $terminated = Invoke-Instabox @('jobs', 'wait', $machine, $jobId, '--timeout', '30s', '--json') -AllowFailure
            if ($terminated.Code -eq 124) { throw '超时任务尚未确认退出，保留远程目录待人工处理。' }
        } else {
            $finished = $wait.Text | ConvertFrom-Json
            $report.exitCode = [int]$finished.exitCode
            $report.status = if ($report.exitCode -eq 0) { 'passed' } else { 'failed' }
        }
        $jobRunning = $false
        $report.stage = 'evidence'
        $null = Invoke-Instabox @('pull', $machine, "$remoteRoot/results/", (Join-Path $evidenceDir 'results'), '--json')
        $summaryFile = Join-Path $evidenceDir 'results/summary.json'
        if (Test-Path -LiteralPath $summaryFile) { $report.tests = Get-Content -LiteralPath $summaryFile -Raw | ConvertFrom-Json }
    }
} catch {
    $report.status = 'blocked'; $report.exitCode = 1
    $report.error = Protect-Log $_.Exception.Message
    Write-Host $report.error
} finally {
    if ($remoteCreated -and -not $jobRunning) {
        try {
            $cleanup = Invoke-Instabox @('exec', $machine, '--', 'python3', "$remoteRoot/cleanup.py", $remoteRoot) -AllowFailure
            $report.remoteCleanup = if ($cleanup.Code -eq 0) { 'recycled' } else { 'failed' }
        } catch { $report.remoteCleanup = 'failed' }
        if ($report.remoteCleanup -eq 'failed' -and $report.exitCode -eq 0) { $report.exitCode = 1; $report.status = 'cleanup-failed' }
    }
    $report.finishedAt = [DateTimeOffset]::UtcNow.ToString('o')
    $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidenceDir 'report.json') -Encoding utf8NoBOM
    Write-Host "结果：$($report.status)，退出码：$($report.exitCode)，证据：$evidenceDir"
}
exit $report.exitCode
