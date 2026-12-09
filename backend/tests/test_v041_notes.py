"""v0.4.1 笔记卡片测试：noteKind、附件笔记与默认尺寸。"""


def _create_project(client, name: str = "v041 笔记") -> dict:
    """新建画布，返回 {project, rootNode, nodes}。"""
    return client.post("/api/projects", json={"name": name}).json()


def _upload(client, name: str, content: bytes, mime: str, parse: bool = False) -> dict:
    """上传附件，默认只保存本地文件。"""
    response = client.post(
        "/api/attachments",
        files={"file": (name, content, mime)},
        data={"parse": "true" if parse else "false"},
    )
    assert response.status_code == 200
    return response.json()


def _create_note(client, project_id: str, payload: dict) -> dict:
    """创建笔记卡片。"""
    return client.post(f"/api/projects/{project_id}/notes", json=payload).json()


def test_text_note_keeps_content_and_default_size(client):
    """文本笔记写入正文，默认 320×220，noteKind 为 text。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    note = _create_note(
        client,
        project_id,
        {"x": 100, "y": 200, "content": "一段笔记正文"},
    )

    assert note["nodeType"] == "note"
    assert note["noteKind"] == "text"
    assert note["answer"] == "一段笔记正文"
    assert note["width"] == 320
    assert note["height"] == 220
    assert note["attachments"] == []


def test_attachment_notes_use_filename_title_and_default_sizes(client):
    """图片 / 视频 / 音频 / 文件笔记都带一个附件，标题默认文件名。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    cases = [
        ("pic.png", b"png", "image/png", "image", 260),
        ("clip.mp4", b"mp4", "video/mp4", "video", 260),
        ("voice.mp3", b"mp3", "audio/mpeg", "audio", 140),
        ("archive.zip", b"zip", "application/zip", "file", 160),
    ]
    for index, (name, content, mime, kind, height) in enumerate(cases):
        uploaded = _upload(client, name, content, mime)
        note = _create_note(
            client,
            project_id,
            {
                "x": index * 400,
                "y": 100,
                "noteKind": kind,
                "attachments": [uploaded["id"]],
            },
        )
        assert note["noteKind"] == kind
        assert note["question"] == name
        assert note["answer"] == ""
        assert note["width"] == 320
        assert note["height"] == height
        assert len(note["attachments"]) == 1
        assert note["attachments"][0]["id"] == uploaded["id"]


def test_attachment_note_requires_attachment(client):
    """附件笔记缺少附件时返回 400。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    response = client.post(
        f"/api/projects/{project_id}/notes",
        json={"x": 0, "y": 0, "noteKind": "image"},
    )
    assert response.status_code == 400


def test_blank_attachment_card_can_receive_file(client):
    """空白附件卡片允许没有附件；选择文件后切换类型并调整默认尺寸。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    blank = _create_note(client, project_id, {"x": 100, "y": 100, "noteKind": "blank"})
    assert blank["noteKind"] == "blank"
    assert blank["question"] == ""
    assert blank["attachments"] == []
    assert blank["width"] == 320
    assert blank["height"] == 220

    uploaded = _upload(client, "pic.png", b"png", "image/png")
    patched = client.patch(
        f"/api/nodes/{blank['id']}",
        json={"noteKind": "image", "attachments": [uploaded["id"]]},
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["noteKind"] == "image"
    assert body["question"] == "pic.png"
    assert len(body["attachments"]) == 1
    assert body["height"] == 260


def test_invalid_note_kind_falls_back_to_text(client):
    """未知 noteKind 按文本笔记处理，避免旧前端写入脏数据。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    note = _create_note(
        client,
        project_id,
        {"x": 0, "y": 0, "noteKind": "unknown", "content": "正文"},
    )
    assert note["noteKind"] == "text"
    assert note["answer"] == "正文"


def test_text_note_accepts_title_and_markdown(client):
    """导入纯文本文件：可指定标题并自动开启 Markdown 渲染。"""
    data = _create_project(client)
    project_id = data["project"]["id"]

    note = _create_note(
        client,
        project_id,
        {
            "x": 0,
            "y": 0,
            "noteKind": "text",
            "content": "# 标题\n\n正文",
            "title": "readme.md",
            "noteMarkdown": True,
        },
    )
    assert note["question"] == "readme.md"
    assert note["answer"] == "# 标题\n\n正文"
    assert note["noteMarkdown"] is True


def test_text_note_markdown_toggle_persists(client):
    """文字附件卡片可切换 Markdown 渲染，并在图数据与导出中保留。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    note = _create_note(client, project_id, {"x": 0, "y": 0, "content": "# 标题"})
    assert note["noteMarkdown"] is False

    patched = client.patch(f"/api/nodes/{note['id']}", json={"noteMarkdown": True})
    assert patched.status_code == 200
    assert patched.json()["noteMarkdown"] is True

    graph = client.get(f"/api/projects/{project_id}/graph").json()
    stored = next(item for item in graph["nodes"] if item["id"] == note["id"])
    assert stored["noteMarkdown"] is True

    exported = client.get(f"/api/projects/{project_id}/export").json()
    exported_node = next(item for item in exported["nodes"] if item["id"] == note["id"])
    assert exported_node["noteMarkdown"] is True
