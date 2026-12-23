# 下载并放置构建所需的 Node.js 运行时（runtime\node.exe，不进 git）。
# 用法：pwsh -File scripts\fetch-node.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = 'v24.22.3'
$expectedSha = '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6'
$runtimeDir = Join-Path $root 'runtime'
$nodeExe = Join-Path $runtimeDir 'node.exe'
if (Test-Path $nodeExe) {
  $h = (Get-FileHash $nodeExe -Algorithm SHA256).Hash.ToLower()
  if ($h -eq $expectedSha) { Write-Host 'runtime\node.exe 已就位且校验通过。'; exit 0 }
  Write-Host '已存在的 node.exe 校验不符，重新下载。'
}
New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
$url = "https://nodejs.org/dist/$version/node-$version-win-x64.zip"
$tmpZip = Join-Path $env:TEMP "node-$version-win-x64.zip"
Write-Host "下载 $url ..."
Invoke-WebRequest -Uri $url -OutFile $tmpZip -UseBasicParsing
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($tmpZip)
try {
  $entry = $zip.Entries | Where-Object { $_.FullName -eq "node-$version-win-x64/node.exe" }
  if (-not $entry) { throw 'zip 内找不到 node.exe' }
  [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $nodeExe, $true)
} finally { $zip.Dispose() }
Remove-Item $tmpZip -Force
$h = (Get-FileHash $nodeExe -Algorithm SHA256).Hash.ToLower()
if ($h -ne $expectedSha) { throw "node.exe sha256 不符：$h" }
Write-Host "runtime\node.exe 就位，sha256 校验通过。"
