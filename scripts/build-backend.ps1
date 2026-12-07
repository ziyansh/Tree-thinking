# 构建后端 sidecar：使用项目隔离环境 backend/.venv，产物在 backend/dist/tree-thinking-backend/
# 注意：本脚本通过显式检查退出码控制流程，不启用 $ErrorActionPreference = "Stop"，
# 否则 pip / PyInstaller 写到 stderr 的正常日志会被当成终止错误。

# 由脚本位置推导 backend 目录，不写死绝对路径
$backendDir = (Resolve-Path (Join-Path $PSScriptRoot "..\backend")).Path
$python = Join-Path $backendDir ".venv\Scripts\python.exe"
$requirements = Join-Path $backendDir "requirements-build.txt"
$spec = Join-Path $backendDir "tree_thinking.spec"
$distDir = Join-Path $backendDir "dist"
$buildDir = Join-Path $backendDir "build"

if (-not (Test-Path $python)) {
    throw "未找到隔离环境解释器：$python，请先创建 backend/.venv"
}

# 用导入结果判断 PyInstaller 是否已安装，未安装才安装构建依赖
$probe = & $python -c "import PyInstaller; print('ok')" 2>$null
if ($probe -ne "ok") {
    Write-Host "安装构建依赖 requirements-build.txt ..."
    & $python -m pip install -r $requirements
    if ($LASTEXITCODE -ne 0) {
        throw "构建依赖安装失败"
    }
}

# 在 backend 目录执行；同时显式指定产物与中间目录，避免工作目录差异导致输出跑偏
Push-Location $backendDir
try {
    & $python -m PyInstaller --noconfirm --clean --distpath $distDir --workpath $buildDir $spec
    if ($LASTEXITCODE -ne 0) {
        throw "PyInstaller 构建失败"
    }
}
finally {
    Pop-Location
}

$exePath = Join-Path $distDir "tree-thinking-backend\tree-thinking-backend.exe"
Write-Host ("构建完成：" + $exePath)
