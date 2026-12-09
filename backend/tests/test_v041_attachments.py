"""v0.4.1 附件解析测试：延迟解析、提交时解析一次并缓存、笔记附件不解析。"""

from app import config
from app.services import attachments, llm, suggestions


def _create_project(client, name: str = "v041 附件") -> dict:
    """新建画布，返回 {project, rootNode, nodes}。"""
    return client.post("/api/projects", json={"name": name}).json()


def _upload(client, name: str, content: bytes, mime: str, parse: bool) -> dict:
    """上传附件，parse 控制是否立即调用外部解析。"""
    response = client.post(
        "/api/attachments",
        files={"file": (name, content, mime)},
        data={"parse": "true" if parse else "false"},
    )
    assert response.status_code == 200
    return response.json()


def _patch_parsers(monkeypatch) -> dict:
    """统计外部解析调用次数，并让解析成功返回固定 fileId。"""
    calls = {"document": 0, "ark": 0}

    async def fake_parse_document(content, name, runtime=None):
        calls["document"] += 1
        return "file-deepseek"

    async def fake_upload_ark(content, name, runtime=None):
        calls["ark"] += 1
        return "file-ark"

    monkeypatch.setattr(attachments, "parse_document", fake_parse_document)
    monkeypatch.setattr(attachments, "upload_ark_file", fake_upload_ark)
    return calls


def _patch_llm(monkeypatch) -> None:
    """跳过真实模型与候选方向请求。"""
    monkeypatch.setattr(config, "DEEPSEEK_API_KEY", "test-key")

    async def fake_stream(messages, runtime=None):
        yield "delta", "回答"

    async def fake_generate(node, count=None, used_texts=None, runtime=None):
        return []

    monkeypatch.setattr(llm, "stream_chat", fake_stream)
    monkeypatch.setattr(suggestions, "generate_suggestions", fake_generate)


def test_parse_false_only_saves_locally(client, monkeypatch):
    """parse=False 时只落盘，不调用任何外部解析。"""
    calls = _patch_parsers(monkeypatch)

    uploaded = _upload(client, "doc.pdf", b"%PDF-1.4", "application/pdf", parse=False)

    assert calls == {"document": 0, "ark": 0}
    assert uploaded["parsed"] is False
    assert uploaded.get("fileId") is None
    assert uploaded["provider"] is None


def test_parse_true_calls_external_parser(client, monkeypatch):
    """parse=True 时保持原行为：上传即解析。"""
    calls = _patch_parsers(monkeypatch)
    _patch_llm(monkeypatch)

    uploaded = _upload(client, "doc.pdf", b"%PDF-1.4", "application/pdf", parse=True)

    assert calls["document"] == 1
    assert uploaded["parsed"] is True
    assert uploaded["fileId"] == "file-deepseek"
    assert uploaded["provider"] == "deepseek"


def test_answer_parses_once_and_reuses_file_id(client, monkeypatch):
    """关闭自动解析后，首次提交才解析；再次提交直接复用 fileId。"""
    calls = _patch_parsers(monkeypatch)
    _patch_llm(monkeypatch)

    uploaded = _upload(client, "doc.pdf", b"%PDF-1.4", "application/pdf", parse=False)
    assert calls["document"] == 0

    data = _create_project(client)
    root_id = data["rootNode"]["id"]
    response = client.post(
        f"/api/nodes/{root_id}/question",
        json={"question": "总结附件", "attachments": [uploaded["id"]]},
    )
    assert response.status_code == 200

    assert client.post(f"/api/nodes/{root_id}/answer").status_code == 200
    assert calls["document"] == 1

    # 重新回答同一节点：附件已解析，不再调用 Files API
    assert client.post(f"/api/nodes/{root_id}/answer").status_code == 200
    assert calls["document"] == 1


def test_note_attachment_is_never_parsed(client, monkeypatch):
    """未勾选进入上下文的笔记附件永远不调用外部解析。"""
    calls = _patch_parsers(monkeypatch)
    _patch_llm(monkeypatch)

    uploaded = _upload(client, "pic.png", b"png", "image/png", parse=False)
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]

    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 600, "y": 100, "noteKind": "image", "attachments": [uploaded["id"]]},
    ).json()
    assert note["attachments"][0]["id"] == uploaded["id"]
    assert calls == {"document": 0, "ark": 0}

    # 把笔记挂在对话卡片后面并回答对话卡片，笔记附件仍不解析
    assert (
        client.post(
            f"/api/projects/{project_id}/edges",
            json={"sourceId": root_id, "targetId": note["id"]},
        ).status_code
        == 200
    )
    client.post(f"/api/nodes/{root_id}/question", json={"question": "普通问题"})
    assert client.post(f"/api/nodes/{root_id}/answer").status_code == 200
    assert calls == {"document": 0, "ark": 0}


def test_note_in_context_attachment_is_parsed(client, monkeypatch):
    """勾选进入上下文且位于祖先链上的笔记附件，提交时按提问附件规则解析。"""
    calls = _patch_parsers(monkeypatch)
    _patch_llm(monkeypatch)

    uploaded = _upload(client, "doc.pdf", b"%PDF-1.4", "application/pdf", parse=False)
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    client.post(f"/api/nodes/{root_id}/question", json={"question": "A"})

    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 600, "y": 100, "noteKind": "file", "attachments": [uploaded["id"]]},
    ).json()
    assert (
        client.patch(
            f"/api/nodes/{note['id']}", json={"noteInContext": True}
        ).status_code
        == 200
    )

    b = client.post(
        f"/api/projects/{project_id}/start-cards", json={"x": 900, "y": 100}
    ).json()
    client.post(f"/api/nodes/{b['id']}/question", json={"question": "B"})
    client.post(
        f"/api/projects/{project_id}/edges",
        json={"sourceId": root_id, "targetId": note["id"]},
    )
    client.post(
        f"/api/projects/{project_id}/edges",
        json={"sourceId": note["id"], "targetId": b["id"]},
    )

    assert client.post(f"/api/nodes/{b['id']}/answer").status_code == 200
    assert calls["document"] == 1


def test_local_file_link_requires_desktop_mode(client, tmp_path):
    """服务器/浏览器模式禁止登记本地文件路径。"""
    sample = tmp_path / "note.txt"
    sample.write_text("hello", encoding="utf-8")

    response = client.post(
        "/api/attachments/link",
        json={"path": str(sample), "name": sample.name, "mime": "text/plain"},
    )
    assert response.status_code == 403


def test_local_file_link_stores_path_without_copy(client, tmp_path, monkeypatch):
    """桌面模式只记录原始路径，读取附件时直接读取原文件。"""
    monkeypatch.setattr(config, "ALLOW_LOCAL_FILE_LINKS", True)
    sample = tmp_path / "clip.mp4"
    sample.write_bytes(b"video-bytes")

    response = client.post(
        "/api/attachments/link",
        json={"path": str(sample), "name": sample.name, "mime": "video/mp4"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["localPath"] == str(sample.resolve())
    assert body["kind"] == "video"
    assert body["linked"] is True

    served = client.get(f"/api/attachments/{body['id']}")
    assert served.status_code == 200
    assert served.content == b"video-bytes"


def test_local_file_link_respects_size_limit(client, tmp_path, monkeypatch):
    """链接附件与普通上传共用后端大小上限。"""
    monkeypatch.setattr(config, "ALLOW_LOCAL_FILE_LINKS", True)
    monkeypatch.setattr(attachments, "MAX_FILE_BYTES", 4)
    sample = tmp_path / "big.bin"
    sample.write_bytes(b"12345")

    response = client.post(
        "/api/attachments/link",
        json={"path": str(sample), "name": sample.name, "mime": "application/octet-stream"},
    )
    assert response.status_code == 400
    assert "不能超过" in response.json()["detail"]
