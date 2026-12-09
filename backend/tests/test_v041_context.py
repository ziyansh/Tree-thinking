"""v0.4.1 DAG 上下文测试：全部祖先、笔记跳过、改边后顺序与多起始卡片。"""

from app import config
from app.models import ConversationNode, NodeEdge
from app.services import llm, suggestions
from app.services.context import get_ancestor_chain


def _create_project(client, name: str = "v041 上下文") -> dict:
    """新建画布，返回 {project, rootNode, nodes}。"""
    return client.post("/api/projects", json={"name": name}).json()


def _create_chat(client, project_id: str, parent_id: str, question: str) -> dict:
    """在指定卡片下新建对话卡片。"""
    return client.post(
        f"/api/projects/{project_id}/nodes",
        json={"parentId": parent_id, "question": question},
    ).json()


def _create_start(client, project_id: str, x: float = 900, y: float = 100) -> dict:
    """新建没有父节点的起始对话卡片。"""
    return client.post(
        f"/api/projects/{project_id}/start-cards", json={"x": x, "y": y}
    ).json()


def _ask(client, node_id: str, question: str) -> None:
    """给待输入节点写入问题。"""
    assert (
        client.post(f"/api/nodes/{node_id}/question", json={"question": question}).status_code
        == 200
    )


def _edge(client, project_id: str, source_id: str, target_id: str) -> dict:
    """建立一条通用连接。"""
    response = client.post(
        f"/api/projects/{project_id}/edges",
        json={"sourceId": source_id, "targetId": target_id},
    )
    assert response.status_code == 200
    return response.json()


def _patch_llm(monkeypatch) -> dict:
    """用假 LLM 捕获 messages，并跳过候选方向生成。"""
    captured: dict = {}
    monkeypatch.setattr(config, "DEEPSEEK_API_KEY", "test-key")

    async def fake_stream(messages, runtime=None):
        captured["messages"] = messages
        yield "delta", "回答"

    async def fake_generate(node, count=None, used_texts=None, runtime=None):
        return []

    monkeypatch.setattr(llm, "stream_chat", fake_stream)
    monkeypatch.setattr(suggestions, "generate_suggestions", fake_generate)
    return captured


def _users(messages: list[dict]) -> list[str]:
    """按顺序取 user 消息的文本内容。"""
    return [message["content"] for message in messages if message["role"] == "user"]


def test_merged_branches_collect_all_ancestors_in_topo_order(client, monkeypatch):
    """D 与 C 同时指向 E 时，E 继承 A、B、C、D 全部祖先，按稳定拓扑序排列。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    _ask(client, root_id, "A")
    b = _create_chat(client, project_id, root_id, "B")
    c = _create_chat(client, project_id, b["id"], "C")
    d = _create_chat(client, project_id, b["id"], "D")
    e = _create_chat(client, project_id, d["id"], "E")
    # C 也指向 E，形成多父汇合
    _edge(client, project_id, c["id"], e["id"])

    captured = _patch_llm(monkeypatch)
    assert client.post(f"/api/nodes/{e['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == ["A", "B", "C", "D", "E"]


def test_note_between_chats_is_skipped(client, monkeypatch):
    """未勾选「卡片进入上下文」的笔记只参与遍历，不进入 messages。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    _ask(client, root_id, "A")
    b = _create_start(client, project_id)
    _ask(client, b["id"], "B")
    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 500, "y": 500, "content": "笔记正文不应进入上下文"},
    ).json()
    _edge(client, project_id, root_id, note["id"])
    _edge(client, project_id, note["id"], b["id"])

    captured = _patch_llm(monkeypatch)
    assert client.post(f"/api/nodes/{b['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == ["A", "B"]
    joined = "\n".join(str(message["content"]) for message in captured["messages"])
    assert "笔记正文不应进入上下文" not in joined


def test_note_marked_in_context_is_included(client, monkeypatch):
    """勾选「卡片进入上下文」的笔记在祖先链路中插入一条 user 消息。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    _ask(client, root_id, "A")
    b = _create_start(client, project_id)
    _ask(client, b["id"], "B")
    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 500, "y": 500, "content": "笔记正文进入上下文"},
    ).json()
    patched = client.patch(
        f"/api/nodes/{note['id']}",
        json={"title": "笔记标题", "noteInContext": True},
    )
    assert patched.status_code == 200
    assert patched.json()["noteInContext"] is True
    _edge(client, project_id, root_id, note["id"])
    _edge(client, project_id, note["id"], b["id"])

    captured = _patch_llm(monkeypatch)
    assert client.post(f"/api/nodes/{b['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == [
        "A",
        "【附件卡片：笔记标题】\n笔记正文进入上下文",
        "B",
    ]


def test_note_in_context_flag_is_exported(client):
    """「卡片进入上下文」开关随导出保留。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 500, "y": 500, "content": "正文"},
    ).json()
    client.patch(f"/api/nodes/{note['id']}", json={"noteInContext": True})

    exported = client.get(f"/api/projects/{project_id}/export").json()
    exported_note = next(item for item in exported["nodes"] if item["id"] == note["id"])
    assert exported_note["noteInContext"] is True


def test_removing_edge_changes_context(client, monkeypatch):
    """删除 A->B 后 B 变成起始卡片，C 的上下文只剩 B。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    _ask(client, root_id, "A")
    b = _create_chat(client, project_id, root_id, "B")
    c = _create_chat(client, project_id, b["id"], "C")

    captured = _patch_llm(monkeypatch)
    assert client.post(f"/api/nodes/{c['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == ["A", "B", "C"]

    edge = next(
        item
        for item in client.get(f"/api/projects/{project_id}/edges").json()
        if item["sourceId"] == root_id and item["targetId"] == b["id"]
    )
    assert (
        client.delete(f"/api/projects/{project_id}/edges/{edge['id']}").status_code == 200
    )

    assert client.post(f"/api/nodes/{c['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == ["B", "C"]


def test_multiple_start_cards_have_independent_context(client, monkeypatch):
    """同一画布允许多张起始卡片，各自回答只带自己的问题。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    _ask(client, root_id, "第一棵树")
    second = _create_start(client, project_id)
    _ask(client, second["id"], "第二棵树")

    captured = _patch_llm(monkeypatch)
    assert client.post(f"/api/nodes/{second['id']}/answer").status_code == 200
    assert _users(captured["messages"]) == ["第二棵树"]

    assert client.post(f"/api/nodes/{root_id}/answer").status_code == 200
    assert _users(captured["messages"]) == ["第一棵树"]


def test_cycle_dirty_data_does_not_block_ancestor_chain(client, session_factory):
    """脏数据中存在环时，祖先收集不挂死并返回可读结果。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    a = _create_start(client, project_id, 100, 100)
    b = _create_start(client, project_id, 100, 700)

    db = session_factory()
    try:
        db.add(NodeEdge(project_id=project_id, source_id=a["id"], target_id=b["id"]))
        db.add(NodeEdge(project_id=project_id, source_id=b["id"], target_id=a["id"]))
        db.commit()
        node = db.get(ConversationNode, b["id"])
        ancestors = get_ancestor_chain(db, node)
        # 环上的祖先至多出现一次，且不会包含当前节点自身
        assert all(item.id != b["id"] for item in ancestors)
    finally:
        db.close()
