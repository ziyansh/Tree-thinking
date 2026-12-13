# 构建便携版单文件启动器（自定义 SFX）
#
# 流程：校验解包产物 -> 编译 splash.exe -> 用 7za 打包 app.7z -> 调用 makensis 生成单文件 exe
# 用法：
#   .\scripts\build-portable.ps1
#   desktop> npm run portable
# 依赖：desktop\release\win-unpacked（npm run dist 产生）、.NET Framework 的 csc.exe、
#       electron-builder 缓存中的 NSIS 与 7za（首次 npm run dist 会自动下载）。
# 说明：不启用 $ErrorActionPreference = "Stop"，改为显式检查 $LASTEXITCODE，避免把外部程序的
#       正常 stderr 输出当成终止错误。

param(
    [string]$Version
)

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$desktopDir = Join-Path $repoRoot "desktop"
$releaseDir = Join-Path $desktopDir "release"
$unpackedDir = Join-Path $releaseDir "win-unpacked"
$sourceNsi = Join-Path $desktopDir "build\portable\portable.nsi"
$splashSource = Join-Path $desktopDir "build\portable\Splash.cs"
$workDir = Join-Path $releaseDir ".portable"

# 打印步骤标题
function Write-Step {
    param([string]$Message)
    Write-Host "==> $Message" -ForegroundColor Cyan
}

# 打印错误并以非 0 退出码结束
function Fail {
    param([string]$Message)
    Write-Host $Message -ForegroundColor Red
    exit 1
}

# 在给定通配符路径中取第一个匹配项
function Find-First {
    param([string]$Pattern)
    $item = Get-ChildItem -Path $Pattern -ErrorAction SilentlyContinue | Select-Object -First 1
    return $item
}

if (-not $Version) {
    $Version = (Get-Content (Join-Path $desktopDir "package.json") -Raw | ConvertFrom-Json).version
}
Write-Host "便携版版本：$Version"

$appExe = Join-Path $unpackedDir "Tree Thinking.exe"
if (-not (Test-Path $appExe)) {
    Fail "缺少解包产物：$appExe（请先执行 npm run dist）"
}
if (-not (Test-Path $sourceNsi)) {
    Fail "缺少 NSIS 脚本：$sourceNsi"
}
if (-not (Test-Path $splashSource)) {
    Fail "缺少启动画面源码：$splashSource"
}

# csc：.NET Framework 4.x 自带，用于编译启动画面
$csc = $null
foreach ($candidate in @(
        (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
        (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"))) {
    if (Test-Path $candidate) {
        $csc = $candidate
        break
    }
}
if (-not $csc) {
    Fail "未找到 csc.exe，请确认已安装 .NET Framework 4.x"
}

# NSIS 与 7za 来自 electron-builder 缓存（构建 MSI 时已下载）
$cacheRoot = Join-Path $env:LOCALAPPDATA "electron-builder\Cache"
$makensis = Find-First (Join-Path $cacheRoot "nsis-*\*\makensis.exe")
$pluginDir = Find-First (Join-Path $cacheRoot "nsis-resources-*\*\plugins\x86-unicode")
$sevenZip = Find-First (Join-Path $cacheRoot "7zip@*\*\bin\7za.exe")
if (-not $makensis -or -not $pluginDir -or -not $sevenZip) {
    Fail "未找到 NSIS 或 7za 工具链，请先执行一次 npm run dist 让 electron-builder 下载依赖（缓存目录：$cacheRoot）"
}

Remove-Item $workDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $workDir | Out-Null

# 1) 编译启动画面（winexe，双击后不会出现控制台窗口）
Write-Step "编译启动画面 splash.exe"
$splashExe = Join-Path $workDir "splash.exe"
& $csc /nologo /target:winexe /optimize+ /out:$splashExe `
    /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    $splashSource
if ($LASTEXITCODE -ne 0) {
    Fail "启动画面编译失败，退出码 $LASTEXITCODE"
}

# 2) 把解包产物打成 7z（内置到 SFX 中，首次运行时解压）
Write-Step "打包应用资源 app.7z（体积较大，需要一段时间）"
$archive = Join-Path $workDir "app.7z"
Push-Location $unpackedDir
try {
    & $sevenZip.FullName a -t7z -mx=9 -md=64m -ms=on -mmt=on $archive ".\*" | Out-Null
    $sevenZipExit = $LASTEXITCODE
}
finally {
    Pop-Location
}
if ($sevenZipExit -ne 0) {
    Fail "7z 打包失败，退出码 $sevenZipExit"
}

# 应用包哈希作为缓存键的一部分：同版本重新打包后旧缓存自动失效
$buildTag = (Get-FileHash -Path $archive -Algorithm SHA256).Hash.Substring(0, 8).ToLower()
Write-Host "应用包哈希标记：$buildTag"

# 3) 生成携带绝对路径的外壳脚本并编译 SFX
Write-Step "编译便携版单文件启动器"
$outFile = Join-Path $releaseDir "TreeThinking-$Version-x64-portable.exe"
$wrapper = Join-Path $workDir "portable-build.nsi"
$defines = @(
    "!define APP_VERSION `"$Version`"",
    "!define APP_BUILD_TAG `"$buildTag`"",
    "!define OUT_FILE `"$outFile`"",
    "!define APP_ARCHIVE `"$archive`"",
    "!define SPLASH_EXE `"$splashExe`"",
    "!define NSIS7Z_PLUGIN_DIR `"$($pluginDir.FullName)`"",
    "!include `"$sourceNsi`""
)
Set-Content -Path $wrapper -Value $defines -Encoding UTF8

& $makensis.FullName /V2 $wrapper
if ($LASTEXITCODE -ne 0) {
    Fail "NSIS 编译失败，退出码 $LASTEXITCODE"
}

if (-not (Test-Path $outFile)) {
    Fail "未生成便携版：$outFile"
}

$sizeMb = [math]::Round((Get-Item $outFile).Length / 1MB, 1)
Write-Host "便携版已生成：$outFile（$sizeMb MB）" -ForegroundColor Green

Remove-Item $workDir -Recurse -Force -ErrorAction SilentlyContinue
exit 0
