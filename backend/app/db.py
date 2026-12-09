"""数据库连接：SQLAlchemy 2.0 + SQLite，服务启动时建表。"""

from typing import Iterator

from sqlalchemy import create_engine, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app import config

# SQLite 文件位于 backend/data/app.db，允许多线程访问（FastAPI 工作线程）
engine = create_engine(
    f"sqlite:///{config.DB_PATH}", connect_args={"check_same_thread": False}
)

SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    """全部 ORM 模型的基类。"""


def get_db() -> Iterator[Session]:
    """FastAPI 依赖：每个请求一个会话，请求结束后关闭。"""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """建表（表已存在时跳过），可重复调用。"""
    # 导入模型以把表注册到 Base.metadata
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_new_columns()
    _backfill_node_edges()


# 后加的列定义：仅用于旧库补列，新库由模型直接建出
_EXTRA_COLUMNS = {
    "projects": {
        # 用户是否手动改过画布名
        "name_is_custom": "BOOLEAN NOT NULL DEFAULT 0",
        # 归属用户（server 模式）
        "owner_id": "VARCHAR(32)",
    },
    "nodes": {
        "suggestions_consumed": "BOOLEAN NOT NULL DEFAULT 0",
        "pinned": "BOOLEAN NOT NULL DEFAULT 0",
        "node_type": "VARCHAR(16) NOT NULL DEFAULT 'chat'",
        "width": "FLOAT",
        "height": "FLOAT",
        # 联网搜索来源与附件元数据，均为 JSON 数组字符串
        "sources": "TEXT",
        "attachments": "TEXT",
        # 用户原始提问（标题可单独改名，重新提交与复制使用该字段）
        "prompt": "TEXT",
        # 标题是否被用户手动改过
        "title_custom": "BOOLEAN NOT NULL DEFAULT 0",
        # 本次回答是否使用过服务端联网工具（旧库补列）
        "web_tool_used": "BOOLEAN NOT NULL DEFAULT 0",
        # 卡片折叠与分支置顶整理（旧库补列）
        "collapsed": "BOOLEAN NOT NULL DEFAULT 0",
        "branch_above": "BOOLEAN NOT NULL DEFAULT 0",
        # 文字附件卡片是否按 Markdown 渲染
        "note_markdown": "BOOLEAN NOT NULL DEFAULT 0",
        # 附件卡片内容是否进入模型上下文
        "note_in_context": "BOOLEAN NOT NULL DEFAULT 0",
        # 笔记子类型：text / image / video / audio / file
        "note_kind": "VARCHAR(16) NOT NULL DEFAULT 'text'",
    },
    "app_settings": {
        # 服务商与 OpenAI 独立配置（旧库补列）
        "provider": "VARCHAR(16)",
        "openai_api_key": "TEXT",
        "openai_base_url": "VARCHAR(500)",
        "openai_model": "VARCHAR(120)",
        "openai_organization": "VARCHAR(120)",
        "openai_project": "VARCHAR(120)",
        # 火山方舟独立配置（旧库补列）
        "ark_api_key": "TEXT",
        "ark_base_url": "VARCHAR(500)",
        "ark_model": "VARCHAR(120)",
        "openai_temperature_enabled": "BOOLEAN",
        "openai_temperature": "FLOAT",
        "openai_max_tokens": "INTEGER",
        "openai_reasoning_effort": "VARCHAR(16)",
        "openai_timeout_seconds": "INTEGER",
        "card_width": "INTEGER",
        "card_height": "INTEGER",
        "card_gap": "INTEGER",
        "connection_style": "VARCHAR(16)",
        # 指针手势三项；long_press_ms 为旧列，保留但不再使用
        "double_click_ms": "INTEGER",
        "drag_drift_delay_ms": "INTEGER",
        "drag_drift_distance": "INTEGER",
        "wheel_mode": "VARCHAR(16)",
        "pointer_mode": "VARCHAR(16)",
        "long_press_ms": "INTEGER",
        "card_font_size": "INTEGER",
        "autosave_minutes": "INTEGER",
        "undo_steps": "INTEGER",
        "theme_hue": "FLOAT",
        "edge_width": "FLOAT",
        "edge_color": "VARCHAR(16)",
        # 笔记连接线样式、粗细、颜色与释放动作（旧库补列）
        "note_link_style": "VARCHAR(16)",
        "note_link_width": "FLOAT",
        "note_link_color": "VARCHAR(16)",
        "note_link_release_action": "VARCHAR(16)",
        "theme_mode": "VARCHAR(16)",
        "time_format": "VARCHAR(8)",
        # 联网搜索开关与搜索模式（smart / forced）
        "web_search_enabled": "BOOLEAN",
        "web_search_mode": "VARCHAR(16)",
        # 来源抽屉高度比例（旧库补列）
        "sources_panel_ratio": "FLOAT",
        # 画布拖动惯性与背景样式（旧库补列）
        "pan_inertia_enabled": "BOOLEAN",
        "pan_inertia_coefficient": "FLOAT",
        "canvas_style": "VARCHAR(16)",
        # 模型搜索上限（旧库补列）
        "search_limit": "INTEGER",
        # 粘贴时是否立即调用外部 Files API 解析附件（默认关闭）
        "auto_parse_attachments": "BOOLEAN",
    },
    "user_settings": {
        # 火山方舟独立配置（旧库补列）
        "ark_api_key": "TEXT",
        "ark_base_url": "VARCHAR(500)",
        "ark_model": "VARCHAR(120)",
        # server 模式每用户设置：联网搜索模式（旧库补列）
        "web_search_mode": "VARCHAR(16)",
        # 指针设备（旧库补列）
        "pointer_mode": "VARCHAR(16)",
        # 笔记连接线样式、粗细、颜色与释放动作（旧库补列）
        "note_link_style": "VARCHAR(16)",
        "note_link_width": "FLOAT",
        "note_link_color": "VARCHAR(16)",
        "note_link_release_action": "VARCHAR(16)",
        # 粘贴时是否立即调用外部 Files API 解析附件（默认关闭）
        "auto_parse_attachments": "BOOLEAN",
    },
}


def _ensure_new_columns() -> None:
    """给已有的旧数据库补上后加的列（SQLite 的 create_all 不会改已有表结构）。

    补上 nodes.pinned 后，顺手把旧库里的根节点（parent_id 为空）置为固定；
    只在本次真正新增该列时执行一次，避免每次启动都把用户解除的固定又改回来。
    """
    with engine.begin() as conn:
        for table, columns in _EXTRA_COLUMNS.items():
            existing = {
                row[1] for row in conn.execute(text(f"PRAGMA table_info({table})"))
            }
            if not existing:
                continue
            for name, definition in columns.items():
                if name not in existing:
                    conn.execute(
                        text(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")
                    )
                    if table == "nodes" and name == "pinned":
                        conn.execute(
                            text(
                                "UPDATE nodes SET pinned = 1 "
                                "WHERE parent_id IS NULL AND pinned = 0"
                            )
                        )


def _backfill_node_edges() -> None:
    """把旧 parent_id 与 NoteLink 幂等迁移成 NodeEdge。

    NodeEdge 是连接与上下文遍历的权威来源；parent_id 保留为主父节点缓存。
    使用 INSERT OR IGNORE，重复启动不会产生重复边。
    """
    with engine.begin() as conn:
        # 旧单亲树：parent_id -> 当前节点
        conn.execute(
            text(
                "INSERT OR IGNORE INTO node_edges "
                "(id, project_id, source_id, target_id, created_at) "
                "SELECT lower(hex(randomblob(16))), project_id, parent_id, id, CURRENT_TIMESTAMP "
                "FROM nodes WHERE parent_id IS NOT NULL"
            )
        )
        # 旧笔记连接：回答卡片 -> 笔记卡片
        conn.execute(
            text(
                "INSERT OR IGNORE INTO node_edges "
                "(id, project_id, source_id, target_id, created_at) "
                "SELECT lower(hex(randomblob(16))), project_id, answer_node_id, note_node_id, CURRENT_TIMESTAMP "
                "FROM note_links"
            )
        )
