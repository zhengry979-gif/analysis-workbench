"""稿件 SVG 图表编辑：读取、写回带编辑标记的 SVG，并同步一份布局文件给生成脚本用。

前端在 chart-editor.js。图里带 `g.editable-node`（data-id / data-x / data-y / data-r / data-anchor / data-name）
或 `text.editable-text`（data-text-id）的 SVG 才能编辑；连线 path 带 data-from / data-to / data-bend 时随节点重算。

读：GET  /api/reports/<id>/svg?path=assets/x.svg → {path, text, sha, layout_path}
写：POST /api/reports/<id>/svg {path, sha, svg, layout} → 先快照到 .workbench/history/，再原子替换。
布局写到 <专项>/数据/<图文件名>.layout.json（无 数据/ 目录时与 SVG 同目录），生成脚本读它，重跑不会冲掉手调结果。

限制：只允许可编辑的专项（进行中 + 最新版是 Markdown）；路径须在专项目录内、不在 .workbench/；
写入内容须是合法 SVG，不得含脚本、事件属性、foreignObject 或外部链接。
"""
from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

import mdpatch

MAX_SVG = 1536 * 1024
EDIT_MARK_RE = re.compile(r'class="[^"]*\beditable-(?:node|text)\b')
BAD_TAGS = {"script", "foreignobject", "iframe", "object", "embed"}


class SvgError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _target(folder: Path, desc: dict, rel: str) -> Path:
    if not desc.get("editable"):
        raise SvgError(403, "只有进行中专项的图表可以编辑；已完成专项只读")
    rel = (rel or "").strip().lstrip("/")
    if rel.startswith("./"):
        rel = rel[2:]
    p = (folder / rel).resolve()
    try:
        parts = p.relative_to(folder.resolve()).parts
    except ValueError:
        raise SvgError(403, "图表路径越出专项目录")
    if p.suffix.lower() != ".svg" or ".workbench" in parts:
        raise SvgError(403, "只能编辑专项目录内的 .svg 图表")
    if not p.is_file():
        raise SvgError(404, f"未找到图表文件：{rel}")
    return p


def _layout_path(folder: Path, svg: Path) -> Path:
    data_dir = folder / "数据"
    base = data_dir if data_dir.is_dir() else svg.parent
    return base / f"{svg.stem}.layout.json"


def _rel(folder: Path, p: Path) -> str:
    return p.resolve().relative_to(folder.resolve()).as_posix()


def read(folder: Path, desc: dict, rel: str) -> dict:
    p = _target(folder, desc, rel)
    text = mdpatch.read(p)
    if not EDIT_MARK_RE.search(text):
        raise SvgError(422, "这张图没有编辑标记（editable-node / editable-text），请让 Agent 在生成脚本里补上后再编辑")
    return {"path": _rel(folder, p), "text": text, "sha": mdpatch.sha(text),
            "layout_path": _rel(folder, _layout_path(folder, p))}


def _validate(svg: str) -> None:
    if len(svg.encode("utf-8")) > MAX_SVG:
        raise SvgError(413, "SVG 过大")
    try:
        root = ET.fromstring(svg)
    except ET.ParseError as e:
        raise SvgError(400, f"SVG 格式无效：{e}")
    if root.tag.rsplit("}", 1)[-1] != "svg":
        raise SvgError(400, "根元素必须是 <svg>")
    for el in root.iter():
        tag = el.tag.rsplit("}", 1)[-1].lower()
        if tag in BAD_TAGS:
            raise SvgError(400, f"SVG 不得包含 <{tag}>")
        for k, v in el.attrib.items():
            name = k.rsplit("}", 1)[-1].lower()
            if name.startswith("on"):
                raise SvgError(400, "SVG 不得包含事件属性")
            if name == "href" and not v.strip().startswith("#"):
                raise SvgError(400, "SVG 不得引用外部链接")
    if not EDIT_MARK_RE.search(svg):
        raise SvgError(400, "保存内容丢失了编辑标记，已拒绝写入")


def _clean_layout(layout: dict) -> dict:
    nodes = {}
    for nid, n in (layout.get("nodes") or {}).items():
        if not isinstance(n, dict):
            continue
        item = {}
        for k in ("x", "y", "r"):
            if isinstance(n.get(k), (int, float)):
                item[k] = round(float(n[k]), 1)
        if n.get("anchor") in ("start", "end", "top", "bottom", "middle"):
            item["anchor"] = n["anchor"]
        if isinstance(n.get("name"), str) and n["name"].strip():
            item["name"] = n["name"].strip()[:120]
        if item:
            nodes[str(nid)[:80]] = item
    texts = {str(k)[:80]: str(v)[:600] for k, v in (layout.get("texts") or {}).items() if isinstance(v, str)}
    return {"nodes": nodes, "texts": texts}


def write(folder: Path, desc: dict, rel: str, expect_sha: str | None, svg: str, layout: dict | None) -> dict:
    p = _target(folder, desc, rel)
    svg = svg.strip() + "\n"
    _validate(svg)
    lp = _layout_path(folder, p)
    with mdpatch.WRITE_LOCK:
        cur = mdpatch.read(p)
        if expect_sha and mdpatch.sha(cur) != expect_sha:
            raise SvgError(409, "图表文件已被其他人或 Agent 改过，请重新打开编辑器后再改")
        snap = mdpatch.snapshot(folder, p, "图表编辑器保存")
        mdpatch._atomic_write(p, svg)
        if isinstance(layout, dict):
            # 合并：只记本次改动，之前手调过的节点和文字保留
            prev = {}
            if lp.is_file():
                try:
                    prev = _clean_layout(json.loads(lp.read_text(encoding="utf-8")))
                except (json.JSONDecodeError, OSError):
                    prev = {}
            cur_l = _clean_layout(layout)
            nodes = dict(prev.get("nodes") or {})
            for nid, item in cur_l["nodes"].items():
                nodes[nid] = {**nodes.get(nid, {}), **item}
            merged = {"nodes": nodes, "texts": {**(prev.get("texts") or {}), **cur_l["texts"]}}
            payload = {
                "说明": "工作台图表编辑器写入的手调布局；生成脚本读取后覆盖默认坐标、大小、标签方位与文字。删掉本文件即恢复脚本默认值。",
                "svg": _rel(folder, p),
                "updated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                **merged,
            }
            if lp.is_file():
                mdpatch.snapshot(folder, lp, "图表编辑器保存前的布局")
            mdpatch._atomic_write(lp, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return {"ok": True, "path": _rel(folder, p), "sha": mdpatch.sha(svg), "snapshot": snap,
            "layout_path": _rel(folder, lp) if isinstance(layout, dict) else None}
