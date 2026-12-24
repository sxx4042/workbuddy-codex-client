# 构建 WorkBuddy-Codex 客户端（在仓库根目录运行：pwsh -File scripts\build.ps1）
# 产物：payload.zip（内嵌资源）、dist\WorkBuddy-Codex.exe、dist\WorkBuddy-Codex-<版本>.zip、dist\SHA256SUMS.txt
# 前置：runtime\node.exe 已就位（没有就先跑 scripts\fetch-node.ps1）；Windows 自带 .NET Framework csc。
param([string]$Version = '1.0.1-beta')
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($Version) -or $Version -notmatch '^[0-9A-Za-z._-]+$') {
  throw "无效的发行版本号：$Version"
}
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$node = Join-Path $root 'runtime\node.exe'
if (-not (Test-Path $node)) { throw "缺少 runtime\node.exe，请先运行 scripts\fetch-node.ps1" }

# 1) payload.zip：app/** + runtime/node.exe + Node-LICENSE.txt（与启动器解压布局一致）
$payloadZip = Join-Path $root 'payload.zip'
if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($payloadZip, 'Create')
try {
  $appDir = Join-Path $root 'app'
  Get-ChildItem $appDir -Recurse -File | ForEach-Object {
    $rel = 'app/' + $_.FullName.Substring($appDir.Length + 1).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $node, 'runtime/node.exe', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root 'Node-LICENSE.txt'), 'Node-LICENSE.txt', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
} finally { $zip.Dispose() }
$payloadHash = (Get-FileHash $payloadZip -Algorithm SHA256).Hash.ToLower()
Write-Host "payload.zip sha256: $payloadHash (版本指纹: $($payloadHash.Substring(0,16)))"

# 2) 编译启动器 exe（内嵌 payload.zip 资源）
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "找不到 csc.exe: $csc" }
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Path $dist -Force | Out-Null
$exe = Join-Path $dist 'WorkBuddy-Codex.exe'
& $csc /nologo /target:winexe /optimize+ /platform:anycpu `
  "/win32icon:$root\app\tools\workbuddy-tray.ico" `
  /r:System.Windows.Forms.dll /r:System.Drawing.dll `
  /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll `
  "/resource:$payloadZip,payload.zip" `
  "/out:$exe" `
  "$root\src\WorkBuddyCodex.cs"
if ($LASTEXITCODE -ne 0) { throw "csc 编译失败 exit=$LASTEXITCODE" }

# 3) 发行包：exe + 使用说明.txt（文件名带版本，避免不同版本在下载目录里互相覆盖）
$stage = Join-Path $dist "WorkBuddy-Codex-$Version"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
Copy-Item $exe $stage
Copy-Item (Join-Path $root 'docs\使用说明.txt') $stage
$distZip = Join-Path $dist "WorkBuddy-Codex-$Version.zip"
Get-ChildItem $dist -Filter 'WorkBuddy-Codex-*.zip' -File -ErrorAction SilentlyContinue | Remove-Item -Force
if (Test-Path $distZip) { Remove-Item $distZip -Force }
$zip2 = [System.IO.Compression.ZipFile]::Open($distZip, 'Create')
try {
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip2, (Join-Path $stage 'WorkBuddy-Codex.exe'), 'WorkBuddy-Codex.exe', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip2, (Join-Path $stage '使用说明.txt'), '使用说明.txt', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
} finally { $zip2.Dispose() }

# 4) 校验和
$exeHash = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
$zipHash = (Get-FileHash $distZip -Algorithm SHA256).Hash.ToLower()
$sums = "WorkBuddy-Codex.exe  $exeHash`nWorkBuddy-Codex-$Version.zip  $zipHash`n"
[System.IO.File]::WriteAllText((Join-Path $dist 'SHA256SUMS.txt'), $sums, (New-Object System.Text.UTF8Encoding $false))
Write-Host "exe sha256:  $exeHash"
Write-Host "dist zip:    $distZip ($([math]::Round((Get-Item $distZip).Length/1MB,1)) MB)"
Write-Host '构建完成。'
