"""桌面运行时测试：可配置数据目录、同源托管前端与模式门控。"""

import importlib
import os

import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import create_app

# 这些环境变量会改变 config 的路径解析结果，测试后必须恢复
_ENV_KEYS = ("TREE_THINKING_DATA_DIR", "DB_PATH", "UPLOAD_DIR", "STATIC_DIR")


@pytest.fixture()
def config_env():
    """修改环境变量后重载 config；测试结束恢复环境变量与 config 模块状态。"""
    original = {key: os.environ.get(key) for key in _ENV_KEYS}
    try:
        yield
    finally:
        for key, value in original.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        # 恢复模块级常量，避免污染后续测试（尤其 DB_PATH / UPLOAD_DIR）
        importlib.reload(config)


def test_data_dir_sets_default_paths(config_env, tmp_path, monkeypatch):
    """设置 TREE_THINKING_DATA_DIR 后，DB 与上传目录默认落在该目录下。"""
    data_dir = tmp_path / "appdata"
    monkeypatch.setenv("TREE_THINKING_DATA_DIR", str(data_dir))
    # 用空值表示未配置；若直接删除变量，重载时 backend/.env 里的 DB_PATH 会被重新读入
    monkeypatch.setenv("DB_PATH", "")
    monkeypatch.setenv("UPLOAD_DIR", "")
    importlib.reload(config)

    assert config.DATA_DIR == data_dir
    assert config.DB_PATH == data_dir / "app.db"
    assert config.UPLOAD_DIR == data_dir / "uploads"
    # 导入时仍会自动创建目录
    assert config.DB_PATH.parent.is_dir()
    assert config.UPLOAD_DIR.is_dir()


def test_explicit_paths_override_data_dir(config_env, tmp_path, monkeypatch):
    """显式 DB_PATH / UPLOAD_DIR 优先；相对路径按 data 目录解析。"""
    data_dir = tmp_path / "appdata"
    explicit_db = tmp_path / "custom" / "other.db"
    monkeypatch.setenv("TREE_THINKING_DATA_DIR", str(data_dir))
    monkeypatch.setenv("DB_PATH", str(explicit_db))
    monkeypatch.setenv("UPLOAD_DIR", "relative_uploads")
    importlib.reload(config)

    assert config.DB_PATH == explicit_db
    assert config.UPLOAD_DIR == data_dir / "relative_uploads"


def test_without_data_dir_keeps_backend_data(config_env, monkeypatch):
    """未设置 TREE_THINKING_DATA_DIR 时，默认值保持 backend/data。"""
    # 空值表示未配置，同时避免重载 config 时 backend/.env 把值重新读入
    monkeypatch.setenv("TREE_THINKING_DATA_DIR", "")
    monkeypatch.setenv("DB_PATH", "")
    monkeypatch.setenv("UPLOAD_DIR", "")
    importlib.reload(config)

    assert config.DATA_DIR is None
    assert config.DB_PATH == config.REPO_DIR / "backend" / "data" / "app.db"
    assert config.UPLOAD_DIR == config.REPO_DIR / "backend" / "data" / "uploads"


def test_serve_frontend_mounts_static(tmp_path, monkeypatch):
    """SERVE_FRONTEND=1 时同源托管 index.html，API 仍正常可用。"""
    static_dir = tmp_path / "dist"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<html>桌面首页</html>", encoding="utf-8")
    monkeypatch.setattr(config, "SERVE_FRONTEND", True)
    monkeypatch.setattr(config, "STATIC_DIR", static_dir)
    # 固定 local 模式，避免受开发机 .env 影响
    monkeypatch.setattr(config, "APP_MODE", "local")

    client_app = create_app()
    with TestClient(client_app) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert "桌面首页" in root.text

        session = client.get("/api/auth/session")
        assert session.status_code == 200
        assert session.json() == {"mode": "local", "user": None}


def test_serve_frontend_disabled_has_no_static_mount(monkeypatch):
    """SERVE_FRONTEND=0 时不挂载静态目录，源路径不会被当成前端页面。"""
    monkeypatch.setattr(config, "SERVE_FRONTEND", False)
    monkeypatch.setattr(config, "APP_MODE", "local")

    client_app = create_app()
    with TestClient(client_app) as client:
        response = client.get("/")
        assert response.status_code != 200
        assert "index.html" not in response.text
