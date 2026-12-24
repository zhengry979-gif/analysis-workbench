"""Agent 对话素材（图片、视频、音频、文档）：存到专项的 .workbench/uploads/，供 Agent 读取。

素材不是交付物；需要放进报告时由 Agent 另行复制到专项的 assets/。
"""
from __future__ import annotations

import base64
import mimetypes
import re
import time
from pathlib import Path

import reports

WB_ROOT = Path(__file__).resolve().parents[1]
MAX_UPLOAD = 1024 * 1024 * 1024  # 1 GB
IMAGE_INLINE_MAX = 5 * 1024 * 1024  # 超过 5 MB 的图片只给路径，不直接塞进对话
IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}


def upload_dir(report_id: str | None) -> Path:
    if report_id:
        folder, _ = reports.find(report_id)
        return folder / ".workbench" / "uploads"
    return WB_ROOT / ".workbench" / "uploads"


def _clean_name(name: str) -> str:
    name = Path(name or "素材").name
    name = re.sub(r'[\x00-\x1f/\\:*?"<>|]+', "_", name).strip(" .") or "素材"
    stem, ext = Path(name).stem[:80], Path(name).suffix[:12]
    return f"{stem}{ext}"


def save(report_id: str | None, name: str, mime: str, stream, length: int) -> dict:
    if length <= 0:
        raise ValueError("空文件")
    if length > MAX_UPLOAD:
        raise ValueError("单个素材不能超过 1 GB")
    d = upload_dir(report_id)
    d.mkdir(parents=True, exist_ok=True)
    fname = f"{time.strftime('%Y%m%d-%H%M%S')}-{_clean_name(name)}"
    target = d / fname
    n = 1
    while target.exists():
        target = d / f"{Path(fname).stem}-{n}{Path(fname).suffix}"
        n += 1
    tmp = target.with_name(f".{target.name}.part")
    left = length
    with open(tmp, "wb") as f:
        while left > 0:
            chunk = stream.read(min(1024 * 1024, left))
            if not chunk:
                break
            f.write(chunk)
            left -= len(chunk)
    if left:
        tmp.unlink(missing_ok=True)
        raise ValueError("上传中断")
    tmp.replace(target)
    mime = (mime or "").split(";")[0].strip() or mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    return {"name": _clean_name(name), "path": str(target), "mime": mime, "size": length}


def resolve(path: str) -> Path | None:
    """只放行各上传目录里的文件。"""
    try:
        p = Path(path).resolve()
    except (OSError, ValueError):
        return None
    if not p.is_file() or p.parent.name != "uploads" or p.parent.parent.name != ".workbench":
        return None
    roots = [reports.reports_root().resolve(), WB_ROOT.resolve()]
    if not any(str(p).startswith(str(r) + "/") for r in roots):
        return None
    return p


def kind_label(mime: str) -> str:
    if mime.startswith("image/"):
        return "图片"
    if mime.startswith("video/"):
        return "视频"
    if mime.startswith("audio/"):
        return "音频"
    if mime == "application/pdf":
        return "PDF"
    return "文件"


def _size(n: int) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n} B"


def prompt_parts(items: list[dict]) -> tuple[str, list[dict], list[dict]]:
    """返回（给 Agent 的附件说明文字, 内联图片块, 规范化后的附件列表）。"""
    lines, blocks, clean = [], [], []
    for it in items[:20]:
        p = resolve(str(it.get("path", "")))
        if not p:
            continue
        mime = mimetypes.guess_type(p.name)[0] or str(it.get("mime") or "application/octet-stream")
        size = p.stat().st_size
        name = str(it.get("name") or p.name)[:120]
        kind = kind_label(mime)
        inline = mime in IMAGE_TYPES and size <= IMAGE_INLINE_MAX
        if inline:
            blocks.append({"type": "image", "mimeType": mime, "data": base64.b64encode(p.read_bytes()).decode("ascii")})
        note = "（已作为图片直接附在本条消息里）" if inline else (
            "（视频请按需用 ffprobe / ffmpeg 查看时长、抽关键帧后再看）" if kind == "视频" else "")
        lines.append(f"- {kind}「{name}」：{p}（{_size(size)}）{note}")
        clean.append({"name": name, "path": str(p), "mime": mime, "size": size, "kind": kind})
    if not lines:
        return "", [], []
    text = ("【用户附带的素材】文件已存到本机，可直接用工具读取；要放进报告时请复制到专项的 assets/ 并按规范引用：\n"
            + "\n".join(lines))
    return text, blocks, clean
