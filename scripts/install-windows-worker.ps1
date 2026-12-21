<#
在公司 Windows 安裝或更新 Outfit 常駐 Worker（Windows 內建的 PowerShell 5.1 就能跑）。

  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-windows-worker.ps1             複製程式、驗證 CLI、建立裝置金鑰並啟動排程
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-windows-worker.ps1 -FilesOnly  只複製程式，不碰金鑰和排程
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-windows-worker.ps1 -Uninstall  停止並移除排程（程式、設定和金鑰保留）

程式放在 %LOCALAPPDATA%\Outfit\worker，不跟著 repo 或 worktree 變動；改到 Worker 程式後要重跑一次。
排程「Outfit Chat Worker」在登入後啟動，停掉時每 2 分鐘補啟動；記錄在 %LOCALAPPDATA%\Outfit\Logs。
不需要密碼：這台的私鑰在 %USERPROFILE%\.config\outfit\worker-key.pem，只有本人可讀。
#>
param(
    [switch] $FilesOnly,
    [switch] $Uninstall
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8

$TaskName = 'Outfit Chat Worker'
$Repo = Split-Path -Parent $PSScriptRoot
$Base = Join-Path $env:LOCALAPPDATA 'Outfit'
$AppDir = Join-Path $Base 'worker'
$LogDir = Join-Path $Base 'Logs'
$ConfigDir = Join-Path $env:USERPROFILE '.config\outfit'
$EnvFile = Join-Path $ConfigDir 'worker.env'
$Utf8 = New-Object Text.UTF8Encoding($false)
$Utf8Bom = New-Object Text.UTF8Encoding($true)

function Say([string] $Message) { Write-Output "[Outfit Worker 安裝] $Message" }
function Stop-Install([string] $Message) { throw "[Outfit Worker 安裝] 停止：$Message" }

# 執行外部程式並取回 stdout。PowerShell 5.1 在 Stop 模式轉接原生程式的 stderr 會直接中斷，所以這裡暫時改成 Continue。
function Invoke-Quiet([string] $File, [string[]] $Arguments) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $File @Arguments 2>$null | ForEach-Object { "$_" }
        return [pscustomobject]@{ Code = $LASTEXITCODE; Output = (@($output) -join "`n").Trim() }
    }
    finally { $ErrorActionPreference = $previous }
}

# 排程停掉的是外層 PowerShell；Node 和它叫起來的 CLI 要依程式路徑另外結束。
function Stop-Worker {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    }
    $script = Join-Path $AppDir 'worker\worker.mjs'
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } |
        ForEach-Object {
            Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\taskkill.exe') `
                -ArgumentList "/PID $($_.ProcessId) /T /F" -WindowStyle Hidden -Wait
        }
}

function Read-Shared([string] $Path) {
    $stream = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
    try { return (New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)).ReadToEnd() }
    finally { $stream.Dispose() }
}

if ($FilesOnly -and $Uninstall) { Stop-Install '-FilesOnly 和 -Uninstall 只能擇一' }

if ($Uninstall) {
    Stop-Worker
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Say "排程已移除。程式在 $AppDir，設定在 $EnvFile。"
    exit 0
}

# PATH 上可能先排著舊版 Node（這台曾是 v0.12），逐一找出第一個 24 以上的。
$Node = $null
$candidates = @($env:OUTFIT_NODE_PATH) + @(Get-Command node.exe -All -CommandType Application -ErrorAction SilentlyContinue |
    ForEach-Object { $_.Source }) + @(Join-Path $env:ProgramFiles 'nodejs\node.exe')
foreach ($candidate in $candidates | Where-Object { $_ } | Select-Object -Unique) {
    if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    $major = (Invoke-Quiet $candidate @('-p', "process.versions.node.split('.')[0]")).Output
    if ($major -match '^\d+$' -and [int] $major -ge 24) { $Node = (Resolve-Path -LiteralPath $candidate).Path; break }
}
if (-not $Node) { Stop-Install '找不到 Node.js 24 以上。請安裝 Node.js 24，或設定 OUTFIT_NODE_PATH 為 node.exe 的絕對路徑' }

# 先放到旁邊的新目錄，確認載得起來才替換，失敗時原本的版本還在。
$Stage = "$AppDir.new"
if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $Stage 'worker'), (Join-Path $Stage 'supabase\functions\outfit-sync') | Out-Null
Copy-Item -Path (Join-Path $Repo 'worker\*.mjs') -Destination (Join-Path $Stage 'worker')
Copy-Item -Path (Join-Path $Repo 'supabase\functions\outfit-sync\*.mjs') -Destination (Join-Path $Stage 'supabase\functions\outfit-sync')
[IO.File]::WriteAllText((Join-Path $Stage 'package.json'), '{ "name": "outfit-chat-worker", "private": true, "type": "module" }' + "`n", $Utf8)

$Commit = 'unknown'
$Git = Get-Command git.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($Git) {
    $head = Invoke-Quiet $Git.Source @('-C', $Repo, 'rev-parse', 'HEAD')
    if ($head.Code -eq 0 -and $head.Output -match '^[0-9a-f]{40}$') {
        $Commit = $head.Output
        $dirty = Invoke-Quiet $Git.Source @('-C', $Repo, 'status', '--porcelain', '--', 'worker', 'supabase/functions/outfit-sync')
        if ($dirty.Output) { $Commit += '-dirty' }
    }
}
[IO.File]::WriteAllText((Join-Path $Stage 'PUBLISHED_COMMIT'), $Commit + "`n", $Utf8)

# 由排程執行。工作目錄設在記錄資料夾，程式資料夾沒有被占用，下次安裝才換得掉。
$RunScript = @'
# 由排程「Outfit Chat Worker」以隱藏的 PowerShell 執行。設定讀本人的 worker.env，每次啟動一組記錄檔，保留 30 天。
$ErrorActionPreference = 'Stop'
foreach ($line in [IO.File]::ReadAllLines((Join-Path $env:USERPROFILE '.config\outfit\worker.env'))) {
    if ($line -match '^(OUTFIT_[A-Z_]+)=(.*)$') { Set-Item -Path ('Env:' + $Matches[1]) -Value $Matches[2] }
}
$logDir = Join-Path $env:LOCALAPPDATA 'Outfit\Logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
Get-ChildItem -LiteralPath $logDir -Filter 'chat-worker-*.log' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force -ErrorAction SilentlyContinue
$commit = ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'PUBLISHED_COMMIT'))).Trim()
$name = 'chat-worker-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $commit.Substring(0, [Math]::Min(7, $commit.Length))
$process = Start-Process -FilePath $env:OUTFIT_NODE_PATH -ArgumentList ('"' + (Join-Path $PSScriptRoot 'worker\worker.mjs') + '"') `
    -WorkingDirectory $logDir -NoNewWindow -PassThru -Wait `
    -RedirectStandardOutput (Join-Path $logDir "$name.out.log") -RedirectStandardError (Join-Path $logDir "$name.err.log")
exit $process.ExitCode
'@
[IO.File]::WriteAllText((Join-Path $Stage 'run.ps1'), $RunScript, $Utf8Bom)

$Version = (Invoke-Quiet $Node @((Join-Path $Stage 'worker\worker.mjs'), '--version')).Output
if ($Version -notlike '`[Outfit Worker v*') { Stop-Install '複製出來的 Worker 無法載入或沒有回報版本' }

if (-not $FilesOnly) { Stop-Worker }
if (Test-Path -LiteralPath $AppDir) { Remove-Item -LiteralPath $AppDir -Recurse -Force }
Move-Item -LiteralPath $Stage -Destination $AppDir
Say "程式已放到 $AppDir｜$Version｜提交 $Commit"
if ($FilesOnly) { exit 0 }

$Codex = $env:OUTFIT_CODEX_PATH
if (-not $Codex) { $Codex = Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $_.Source } }
if (-not $Codex) { $Codex = Join-Path $env:LOCALAPPDATA 'Programs\OpenAI\Codex\bin\codex.exe' }
if (-not (Test-Path -LiteralPath $Codex -PathType Leaf)) { Stop-Install '找不到 Codex CLI（codex.exe）。請安裝並登入（codex login），或設定 OUTFIT_CODEX_PATH' }
$Agy = $env:OUTFIT_AGY_PATH
if (-not $Agy) { $Agy = Get-Command agy.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { $_.Source } }
# 官方安裝程式（https://antigravity.google/cli/install.ps1）的預設位置。
if (-not $Agy) { $Agy = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe' }
if (-not (Test-Path -LiteralPath $Agy -PathType Leaf)) { Stop-Install '找不到 Antigravity CLI（agy.exe）。請用官方安裝程式安裝並登入（agy acp --login），或設定 OUTFIT_AGY_PATH' }

Say '用合成色票確認兩個模型都能用（約半分鐘）'
$env:OUTFIT_CODEX_PATH = $Codex
$env:OUTFIT_AGY_PATH = $Agy
foreach ($model in 'gpt', 'gemini') {
    $check = Invoke-Quiet $Node @((Join-Path $AppDir 'worker\worker.mjs'), '--verify', $model)
    Write-Output $check.Output
    if ($check.Code -ne 0) { Stop-Install "$model 驗證沒有通過。cli_auth 代表要重新登入：codex login 或 agy acp --login" }
}

# 裝置用自己的金鑰登入，不設密碼。私鑰只留在這台，後端的信任清單只有公鑰。
$PublicKey = (Invoke-Quiet $Node @((Join-Path $AppDir 'worker\worker.mjs'), '--device-key')).Output
if ($PublicKey -notmatch '^[A-Za-z0-9_-]{43}$') { Stop-Install '裝置金鑰無法建立' }
$KeyFile = if ($env:OUTFIT_WORKER_KEY_FILE) { $env:OUTFIT_WORKER_KEY_FILE } else { Join-Path $ConfigDir 'worker-key.pem' }
$User = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$acl = Invoke-Quiet (Join-Path $env:SystemRoot 'System32\icacls.exe') @($KeyFile, '/inheritance:r', '/grant:r', "${User}:F")
if ($acl.Code -ne 0) { Stop-Install "無法把 $KeyFile 設成只有本人可讀" }
$Devices = [IO.File]::ReadAllText((Join-Path $Repo 'supabase\functions\outfit-sync\devices.mjs'))
if (-not $Devices.Contains("windows: '$PublicKey'")) {
    Stop-Install "這台還不在信任清單。把 supabase/functions/outfit-sync/devices.mjs 的 windows 改成 '$PublicKey'，部署後端後再執行一次"
}

# 網址與 publishable key 和網站前端相同，本來就是公開的。
$Client = [IO.File]::ReadAllText((Join-Path $Repo 'src\cloud\client.ts'))
$Url = [regex]::Match($Client, 'https://[a-z]+\.supabase\.co').Value
$Key = [regex]::Match($Client, 'sb_publishable_[A-Za-z0-9_-]+').Value
if (-not $Url -or -not $Key) { Stop-Install '讀不到網站的 Supabase 網址' }
New-Item -ItemType Directory -Force -Path $ConfigDir, $LogDir | Out-Null
[IO.File]::WriteAllLines($EnvFile, [string[]] @(
    'OUTFIT_WORKER_DEVICE=windows',
    "OUTFIT_SUPABASE_URL=$Url",
    "OUTFIT_SUPABASE_PUBLISHABLE_KEY=$Key",
    "OUTFIT_NODE_PATH=$Node",
    "OUTFIT_CODEX_PATH=$Codex",
    "OUTFIT_AGY_PATH=$Agy"
), $Utf8)

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -WorkingDirectory $Base `
    -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$(Join-Path $AppDir 'run.ps1')`""
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $User),
    (New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) -RepetitionInterval (New-TimeSpan -Minutes 2))
)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 9 -RestartInterval (New-TimeSpan -Minutes 1) `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Hidden
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$started = Get-Date
Register-ScheduledTask -TaskName $TaskName -Description 'Outfit 聊天室與入庫搜尋的訂閱 Worker（GPT、Gemini、活動查證）' `
    -Action $action -Trigger $triggers -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

# 以 Worker 自己印的啟動訊息為準，「排程執行中」不代表是新版。
# 用字串比對，不用 -like：版本字首的方括號在 -like 裡是萬用字元，會把連上的訊息判成失敗。
# 啟動時偶爾先斷線一次，所以等滿時限都沒連上，才拿最後一筆「等候派工：原因」回報。
$prefix = $Version.Substring(0, $Version.IndexOf(']') + 1)
$line = $null
$waiting = $null
for ($i = 0; $i -lt 40 -and -not $line; $i++) {
    Start-Sleep -Seconds 1
    $log = Get-ChildItem -LiteralPath $LogDir -Filter 'chat-worker-*.out.log' -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -ge $started.AddSeconds(-2) } | Sort-Object LastWriteTime | Select-Object -Last 1
    if (-not $log) { continue }
    foreach ($row in ((Read-Shared $log.FullName) -split "`r?`n")) {
        if ($row.StartsWith($prefix) -and $row.Contains('已連上後端')) { $line = $row; break }
        if ($row.Contains('等候派工：')) { $waiting = $row }
    }
}
if (-not $line -and $waiting) {
    Stop-Install "背景服務已啟動但還不能領件：$waiting。device_auth 代表後端還沒部署含這台公鑰的版本"
}
if (-not $line) { Stop-Install "沒有看到 $prefix 的啟動與連線訊息，請查看 $LogDir 最新的 chat-worker-*.log" }
Say "背景服務已啟動：$line"
Say "記錄檔 $($log.FullName)"
