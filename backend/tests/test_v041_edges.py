"""v0.4.1 通用连接测试：任意卡片连接、环检测、主父同步与删除级联。"""


def _create_project(client, name: str = "v041 连接") -> dict:
    """新建画布，返回 {project, rootNode, nodes}。"""
    return client.post("/api/projects", json={"name": name}).json()


def _create_chat(client, project_id: str, parent_id: str, question: str = "子问题") -> dict:
    """在指定卡片下新建一张对话卡片。"""
    return client.post(
        f"/api/projects/{project_id}/nodes",
        json={"parentId": parent_id, "question": question},
    ).json()


def _create_start(client, project_id: str, x: float = 900, y: float = 100) -> dict:
    """新建一张没有父节点的起始对话卡片。"""
    return client.post(
        f"/api/projects/{project_id}/start-cards", json={"x": x, "y": y}
    ).json()


def _create_note(client, project_id: str, x: float = 500, y: float = 500) -> dict:
    """新建一张文本笔记卡片。"""
    return client.post(
        f"/api/projects/{project_id}/notes", json={"x": x, "y": y}
    ).json()


def _post_edge(client, project_id: str, source_id: str, target_id: str):
    """创建一条通用连接。"""
    return client.post(
        f"/api/projects/{project_id}/edges",
        json={"sourceId": source_id, "targetId": target_id},
    )


def _edges(client, project_id: str) -> list[dict]:
    """读取画布全部通用连接。"""
    return client.get(f"/api/projects/{project_id}/edges").json()


def _pairs(edges: list[dict]) -> set[tuple[str, str]]:
    """把连接列表压缩成 (source, target) 集合。"""
    return {(item["sourceId"], item["targetId"]) for item in edges}


def _node(client, project_id: str, node_id: str) -> dict:
    """从 graph 接口读取单个节点。"""
    nodes = client.get(f"/api/projects/{project_id}/graph").json()["nodes"]
    return next(item for item in nodes if item["id"] == node_id)


def test_parent_relation_and_note_link_are_edges(client):
    """新建子卡片与旧笔记连接都会写入通用边，/edges 返回同一份关系。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    child = _create_chat(client, project_id, root_id)
    note = _create_note(client, project_id)

    # 旧笔记连接接口仍可用，并转化为通用边
    assert (
        client.post(
            f"/api/projects/{project_id}/links",
            json={"answerNodeId": child["id"], "noteNodeId": note["id"]},
        ).status_code
        == 200
    )

    assert _pairs(_edges(client, project_id)) == {
        (root_id, child["id"]),
        (child["id"], note["id"]),
    }


def test_create_edge_allows_any_pair_and_is_idempotent(client):
    """起始卡片之间、对话与笔记之间都能连接；重复创建返回同一条记录。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 100, 700)
    note = _create_note(client, project_id)

    created = _post_edge(client, project_id, start_a["id"], start_b["id"])
    assert created.status_code == 200
    edge = created.json()
    assert edge["sourceId"] == start_a["id"]
    assert edge["targetId"] == start_b["id"]

    again = _post_edge(client, project_id, start_a["id"], start_b["id"])
    assert again.status_code == 200
    assert again.json()["id"] == edge["id"]
    assert len(_edges(client, project_id)) == 1

    # 对话 -> 笔记允许；再让笔记指回起始卡片会形成环，必须拒绝
    assert _post_edge(client, project_id, start_b["id"], note["id"]).status_code == 200
    assert _post_edge(client, project_id, note["id"], start_a["id"]).status_code == 400


def test_edge_cycle_and_self_reference_rejected(client):
    """自环返回 400；A->B 已存在时反向提交视为同一条连接，不新增也不改方向。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 100, 700)

    assert _post_edge(client, project_id, start_a["id"], start_a["id"]).status_code == 400
    first = _post_edge(client, project_id, start_a["id"], start_b["id"])
    assert first.status_code == 200
    reverse = _post_edge(client, project_id, start_b["id"], start_a["id"])
    assert reverse.status_code == 200
    assert reverse.json()["id"] == first.json()["id"]
    assert reverse.json()["sourceId"] == start_a["id"]
    assert len(_edges(client, project_id)) == 1


def test_delete_edge_reassigns_primary_parent(client):
    """删除主父边后，parentId 自动改选下一条入边；全部删除后置空。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 100, 700)
    target = _create_start(client, project_id, 900, 400)

    first = _post_edge(client, project_id, start_a["id"], target["id"]).json()
    _post_edge(client, project_id, start_b["id"], target["id"])
    assert _node(client, project_id, target["id"])["parentId"] == start_a["id"]

    assert (
        client.delete(f"/api/projects/{project_id}/edges/{first['id']}").status_code == 200
    )
    assert _node(client, project_id, target["id"])["parentId"] == start_b["id"]

    remaining = _edges(client, project_id)
    assert (
        client.delete(
            f"/api/projects/{project_id}/edges/{remaining[0]['id']}"
        ).status_code
        == 200
    )
    assert _node(client, project_id, target["id"])["parentId"] is None


def test_delete_node_keeps_shared_descendant_and_removes_orphans(client):
    """删除卡片时保留仍有其它父节点的后代，孤立后代递归删除。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    root_id = data["rootNode"]["id"]
    shared = _create_chat(client, project_id, root_id, "共享后代")
    start = _create_start(client, project_id, 900, 100)
    orphan = _create_chat(client, project_id, root_id, "孤立后代")
    # 共享后代同时挂在起始卡片下
    assert _post_edge(client, project_id, start["id"], shared["id"]).status_code == 200

    response = client.delete(f"/api/nodes/{root_id}")
    assert response.status_code == 200
    deleted_ids = set(response.json()["deletedIds"])
    assert root_id in deleted_ids
    assert orphan["id"] in deleted_ids
    assert shared["id"] not in deleted_ids

    graph = client.get(f"/api/projects/{project_id}/graph").json()
    node_ids = {item["id"] for item in graph["nodes"]}
    assert shared["id"] in node_ids
    assert root_id not in node_ids
    assert orphan["id"] not in node_ids
    # 主父节点自动切换到仍然存在的起始卡片
    assert _node(client, project_id, shared["id"])["parentId"] == start["id"]


def test_sync_edges_replaces_all_and_rejects_cycle(client):
    """PUT 全量覆盖：合法集合替换成功，含环集合整体拒绝且不修改原图。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 100, 700)
    _post_edge(client, project_id, start_a["id"], start_b["id"])

    payload = {"edges": [{"sourceId": start_b["id"], "targetId": start_a["id"]}]}
    assert client.put(f"/api/projects/{project_id}/edges", json=payload).status_code == 200
    assert _pairs(_edges(client, project_id)) == {(start_b["id"], start_a["id"])}

    cyclic = {
        "edges": [
            {"sourceId": start_a["id"], "targetId": start_b["id"]},
            {"sourceId": start_b["id"], "targetId": start_a["id"]},
        ]
    }
    assert client.put(f"/api/projects/{project_id}/edges", json=cyclic).status_code == 400
    assert _pairs(_edges(client, project_id)) == {(start_b["id"], start_a["id"])}


def test_reverse_pair_returns_same_edge(client):
    """同一对卡片只保留一条连接：反向创建返回已有记录，不产生第二条边。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 700, 100)

    first = _post_edge(client, project_id, start_a["id"], start_b["id"])
    assert first.status_code == 200
    reverse = _post_edge(client, project_id, start_b["id"], start_a["id"])
    assert reverse.status_code == 200
    assert reverse.json()["id"] == first.json()["id"]
    assert reverse.json()["sourceId"] == start_a["id"]
    assert len(_edges(client, project_id)) == 1


def test_note_source_does_not_become_primary_parent(client):
    """笔记指向对话时只建立通用边，不写入 parent_id，避免影响根卡片与建议箭头。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    note = _create_note(client, project_id)
    start = _create_start(client, project_id, 900, 100)

    assert _post_edge(client, project_id, note["id"], start["id"]).status_code == 200
    assert _node(client, project_id, start["id"])["parentId"] is None
    assert (note["id"], start["id"]) in _pairs(_edges(client, project_id))


def test_export_import_v2_preserves_edges_and_note_kind(client):
    """导出格式 v2 保留通用边与 noteKind，重新导入后关系与类型不变。"""
    data = _create_project(client)
    project_id = data["project"]["id"]
    start_a = _create_start(client, project_id, 100, 100)
    start_b = _create_start(client, project_id, 100, 700)
    uploaded = client.post(
        "/api/attachments",
        files={"file": ("clip.mp4", b"mp4", "video/mp4")},
        data={"parse": "false"},
    ).json()
    note = client.post(
        f"/api/projects/{project_id}/notes",
        json={
            "x": 500,
            "y": 500,
            "noteKind": "video",
            "attachments": [uploaded["id"]],
        },
    ).json()
    _post_edge(client, project_id, start_a["id"], start_b["id"])
    _post_edge(client, project_id, start_b["id"], note["id"])

    exported = client.get(f"/api/projects/{project_id}/export").json()
    assert exported["version"] == 2
    exported_note = next(item for item in exported["nodes"] if item["id"] == note["id"])
    assert exported_note["noteKind"] == "video"
    assert len(exported["edges"]) == 2

    imported = client.post("/api/projects/import", json=exported)
    assert imported.status_code == 200
    body = imported.json()
    assert len(body["edges"]) == 2

    graph = client.get(f"/api/projects/{body['project']['id']}/graph").json()
    assert any(item["noteKind"] == "video" for item in graph["nodes"])
    assert len(graph["edges"]) == 2
