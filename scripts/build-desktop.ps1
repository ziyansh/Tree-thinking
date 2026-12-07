# 一键构建桌面端：前端构建 -> 后端 sidecar 构建 -> MSI 安装包 / 便携版
# 用法：
#   .\scripts\build-desktop.ps1
#   .\scripts\build-desktop.ps1 -SkipFrontend -SkipBackend
# 说明：不启用 $ErrorActionPreference = "Stop"，否则 npm / PyInstaller 写到 stderr 的正常日志
#       会被 Windows PowerShell 5 当成终止错误；改为显式检查 $LASTEXITCODE。

param(
    [switch]$SkipFrontend,
    [switch]$SkipBackend
)

# 由脚本位置推导路径，不写死绝对路径
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$frontendDir = Join-Path $repoRoot "frontend"
$desktopDir = Join-Path $repoRoot "desktop"
$backendScript = Join-Path $PSScriptRoot "build-backend.ps1"
$frontendIndex = Join-Path $frontendDir "dist\index.html"
$backendExe = Join-Path $repoRoot "backend\dist\tree-thinking-backend\tree-thinking-backend.exe"

Write-Host "仓库根目录：$repoRoot"

if ($SkipFrontend) {
    # 跳过前端构建时，必须已有可用的前端产物
    if (-not (Test-Path $frontendIndex)) {
        Write-Host "已指定 -SkipFrontend，但缺少前端产物：$frontendIndex" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 跳过前端构建"
}
else {
    Write-Host "==> 构建前端：npm run build" -ForegroundColor Cyan
    Push-Location $frontendDir
    try {
        & npm.cmd run build
        $exitCode = $LASTEXITCODE
    }
    finally {
        Pop-Location
    }
    if ($exitCode -ne 0) {
        Write-Host "前端构建失败，退出码 $exitCode" -ForegroundColor Red
        exit 1
    }
}

if ($SkipBackend) {
    # 跳过后端构建时，必须已有可用的 sidecar
    if (-not (Test-Path $backendExe)) {
        Write-Host "已指定 -SkipBackend，但缺少后端产物：$backendExe" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 跳过后端构建"
}
else {
    Write-Host "==> 构建后端 sidecar：scripts\build-backend.ps1" -ForegroundColor Cyan
    try {
        & $backendScript
    }
    catch {
        Write-Host "后端构建失败：$($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
    if ($LASTEXITCODE -ne 0) {
        Write-Host "后端构建失败，退出码 $LASTEXITCODE" -ForegroundColor Red
        exit 1
    }
}

Write-Host "==> 打包 Electron：npm run dist（MSI + 便携版）" -ForegroundColor Cyan
Push-Location $desktopDir
try {
    & npm.cmd run dist
    $exitCode = $LASTEXITCODE
}
finally {
    Pop-Location
}
if ($exitCode -ne 0) {
    Write-Host "Electron 打包失败，退出码 $exitCode" -ForegroundColor Red
    exit 1
}

Write-Host ("构建完成，产物目录：" + (Join-Path $desktopDir "release")) -ForegroundColor Green
exit 0
