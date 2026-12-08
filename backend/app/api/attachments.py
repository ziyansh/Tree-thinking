"""附件 API：上传文件与按 id 读取（用于前端预览）。"""

from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app import config
from app.db import get_db
from app.models import User
from app.schemas import AttachmentLinkCreate
from app.services import attachments
from app.services import settings as runtime_settings
from app.services.auth import require_user

router = APIRouter(prefix="/api/attachments", tags=["attachments"])


@router.post("/link")
async def link_attachment(
    payload: AttachmentLinkCreate,
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """桌面端：登记本地文件为链接附件，不复制文件本体。"""
    if not config.ALLOW_LOCAL_FILE_LINKS:
        raise HTTPException(status_code=403, detail="当前模式不允许链接本地文件")
    runtime = runtime_settings.effective(db, user)
    return await attachments.save_link(
        payload.path,
        payload.name,
        payload.mime,
        user,
        runtime,
        parse=payload.parse,
    )


@router.post("")
async def upload_attachment(
    file: UploadFile = File(...),
    parse: bool = Form(True),
    db: Session = Depends(get_db),
    user: User | None = Depends(require_user),
) -> dict:
    """上传单个附件，返回元数据与访问地址。

    parse=True 时立即调用外部 Files API / OCR（现有行为）；
    parse=False 时只保存本地文件，提交提问时再解析。
    """
    runtime = runtime_settings.effective(db, user)
    return await attachments.save_upload(file, user, runtime, parse=parse)


@router.get("/{attachment_id}")
def read_attachment(
    attachment_id: str, user: User | None = Depends(require_user)
):
    """按 id 回读附件本体；server 模式校验归属，非本人按不存在处理。"""
    meta = attachments.load_meta(attachment_id)
    if meta is None or not attachments.is_owned(meta, user):
        raise HTTPException(status_code=404, detail="附件不存在")
    path = attachments.file_path(meta)
    if path is None:
        raise HTTPException(status_code=404, detail="附件不存在")
    # 浏览器可直接预览的类型声明 inline，避免被下载器按附件捕获；
    # 其它类型仍按附件下载。中文文件名使用 RFC 5987 编码。
    filename = str(meta.get("name") or path.name)
    disposition = (
        "inline"
        if meta.get("kind") in {"pdf", "image", "text", "video", "audio"}
        else "attachment"
    )
    headers = {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{quote(filename)}",
    }
    return FileResponse(
        path,
        media_type=meta.get("mime") or "application/octet-stream",
        headers=headers,
    )
