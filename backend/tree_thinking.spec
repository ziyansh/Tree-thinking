# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller 打包配置：把后端打成 onedir sidecar，供 Electron 以子进程方式启动。

产物：backend/dist/tree-thinking-backend/tree-thinking-backend.exe + _internal/
不打包 .env、data/、tests/、.venv/ 与 frontend/dist（前端由 Electron 单独提供）。
"""

from pathlib import Path

# spec 所在目录即 backend，入口与包路径都基于它推导，避免写死绝对路径
backend_dir = Path(SPECPATH).resolve()

# 运行时通过字符串动态加载、静态分析难以发现的模块
hiddenimports = [
    # uvicorn：loop / http / websocket / lifespan 均按字符串选择实现
    "uvicorn.logging",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.websockets_sansio_impl",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    # SQLAlchemy：SQLite 方言按 URL 字符串加载
    "sqlalchemy.dialects.sqlite",
    "sqlalchemy.dialects.sqlite.pysqlite",
    # 其余运行时依赖
    "pypdf",
    "bcrypt",
    "cryptography",
    "itsdangerous",
    "multipart",
    "python_multipart",
    "dotenv",
    "openai",
]

a = Analysis(
    [str(backend_dir / "run_desktop.py")],
    pathex=[str(backend_dir)],
    binaries=[],
    # 不加入任何数据文件：.env / data / tests / .venv / frontend/dist 都不应进入 sidecar
    datas=[],
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "pytest",
        "_pytest",
        "tests",
        "tkinter",
        # Windows 不需要 uvloop，避免收集缺失平台依赖
        "uvloop",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

# onedir：console=True 让 stdout 的 TT_PORT 能被 Electron 主进程解析
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="tree-thinking-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="tree-thinking-backend",
)
