# 检查桌面端构建产物：敏感/冗余文件、关键资源、安装包 SHA256
# 用法：.\scripts\check-desktop-release.ps1
# 任意检查不通过时以非 0 退出码结束。

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$releaseDir = Join-Path $repoRoot "desktop\release"
$unpackedDir = Join-Path $releaseDir "win-unpacked"
$resourcesDir = Join-Path $unpackedDir "resources"
# 只校验当前 desktop/package.json 的版本，避免把 release 里旧版本产物也算进 SHA256
$version = (Get-Content (Join-Path $repoRoot "desktop\package.json") -Raw | ConvertFrom-Json).version

$script:hasError = $false

# 打印失败并标记整体失败
function Write-Fail {
    param([string]$Message)
    Write-Host "[失败] $Message" -ForegroundColor Red
    $script:hasError = $true
}

# 打印通过
function Write-Pass {
    param([string]$Message)
    Write-Host "[通过] $Message" -ForegroundColor Green
}

if (-not (Test-Path $resourcesDir)) {
    Write-Fail "未找到解包资源目录：$resourcesDir（请先执行 npm run dist）"
    exit 1
}

# 1) 不应出现在产物中的文件：.env、app.db
$forbiddenFiles = Get-ChildItem -Path $resourcesDir -Recurse -Force -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq ".env" -or $_.Name -eq "app.db" }
if ($forbiddenFiles) {
    foreach ($item in $forbiddenFiles) {
        Write-Fail "产物中存在不应打包的文件：$($item.FullName)"
    }
}
else {
    Write-Pass "未发现 .env / app.db"
}

# 2) 不应出现在产物中的目录：uploads、tests、.venv、node_modules
$forbiddenDirNames = @("uploads", "tests", ".venv", "node_modules")
$forbiddenDirs = Get-ChildItem -Path $resourcesDir -Recurse -Force -Directory -ErrorAction SilentlyContinue |
    Where-Object { $forbiddenDirNames -contains $_.Name }
if ($forbiddenDirs) {
    foreach ($item in $forbiddenDirs) {
        Write-Fail "产物中存在不应打包的目录：$($item.FullName)"
    }
}
else {
    Write-Pass "未发现 uploads / tests / .venv / node_modules 目录"
}

# 3) 关键资源必须存在
$backendExe = Join-Path $resourcesDir "backend\tree-thinking-backend.exe"
$frontendIndex = Join-Path $resourcesDir "frontend\dist\index.html"
if (Test-Path $backendExe) {
    Write-Pass "存在后端 sidecar：$backendExe"
}
else {
    Write-Fail "缺少后端 sidecar：$backendExe"
}
if (Test-Path $frontendIndex) {
    Write-Pass "存在前端入口：$frontendIndex"
}
else {
    Write-Fail "缺少前端入口：$frontendIndex"
}

# 4) 对安装包与便携版生成 SHA256，写入 SHA256SUMS.txt
$installers = @()
$installers += Get-ChildItem -Path $releaseDir -Filter "TreeThinking-$version-x64.msi" -File -ErrorAction SilentlyContinue
$installers += Get-ChildItem -Path $releaseDir -Filter "TreeThinking-$version-x64-portable.exe" -File -ErrorAction SilentlyContinue

if ($installers.Count -eq 0) {
    Write-Fail "未找到当前版本 $version 的 MSI 或便携版（TreeThinking-$version-x64.msi / *-portable.exe）"
}
else {
    $lines = foreach ($file in $installers) {
        $hash = (Get-FileHash -Path $file.FullName -Algorithm SHA256).Hash.ToLower()
        # 采用 sha256sum 兼容格式：<hash>  <文件名>
        "$hash  $($file.Name)"
    }
    $sumsPath = Join-Path $releaseDir "SHA256SUMS.txt"
    # 用 -Value 直接传数组，避免依赖管道写入
    Set-Content -Path $sumsPath -Value $lines -Encoding UTF8
    Write-Pass "已写入 $sumsPath"
    $lines | ForEach-Object { Write-Host "  $_" }
}

if ($script:hasError) {
    Write-Host "产物检查未通过" -ForegroundColor Red
    exit 1
}

Write-Host "产物检查全部通过" -ForegroundColor Green
exit 0
