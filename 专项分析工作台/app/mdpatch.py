"""主稿写回：改字补丁、块源码替换、快照、回滚、另存 vN+1 与只读保护。

所有写入都会先把原文件复制到 <报告>/.workbench/history/，再用临时文件 + os.replace 原子替换。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
from datetime import datetime
from pathlib import Path

import reports

WRITE_LOCK = threading.RLock()
# 网站最近一次看到 / 写入的主稿内容：用来给「Agent 用自带工具直接改文件」补存修改前快照
LAST_SEEN: dict[str, tuple[str, str]] = {}
HISTORY_KEEP = 300
VERSION_RE = re.compile(r"^(最终交付版-.+?)-v(\d+)\.md$")


class PatchError(Exception):
    def __init__(self, status: int, message: str, **extra):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def workbench_dir(folder: Path) -> Path:
    return folder / ".workbench"


def history_dir(folder: Path) -> Path:
    return workbench_dir(folder) / "history"


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    mode = None
    if path.exists():
        mode = path.stat().st_mode & 0o777
    fd, tmp = tempfile.mkstemp(prefix=".wb-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
            f.write(text)
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
        LAST_SEEN[str(path.resolve())] = (sha(text), text)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def snapshot(folder: Path, path: Path, reason: str) -> str | None:
    if not path.is_file():
        return None
    hd = history_dir(folder)
    hd.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
    name = f"{path.name}.{ts}{path.suffix or '.txt'}"
    shutil.copy2(path, hd / name)
    log = hd / "index.jsonl"
    with open(log, "a", encoding="utf-8") as f:
        f.write(json.dumps({"snapshot": name, "file": path.name, "reason": reason,
                            "at": datetime.now().astimezone().isoformat(timespec="seconds")}, ensure_ascii=False) + "\n")
    _prune(hd, path.name)
    return name


def snapshot_text(folder: Path, path: Path, text: str, reason: str) -> str:
    hd = history_dir(folder)
    hd.mkdir(parents=True, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:-3]
    name = f"{path.name}.{ts}{path.suffix or '.txt'}"
    (hd / name).write_text(text, encoding="utf-8")
    with open(hd / "index.jsonl", "a", encoding="utf-8") as f:
        f.write(json.dumps({"snapshot": name, "file": path.name, "reason": reason,
                            "at": datetime.now().astimezone().isoformat(timespec="seconds")}, ensure_ascii=False) + "\n")
    _prune(hd, path.name)
    return name


def observe(folder: Path, path: Path, text: str, snapshot_external: bool = True) -> str | None:
    """记录网站看到的内容；若与上次所见不同（且不是网站自己写的），把上次内容补存为快照。"""
    key = str(path.resolve())
    cur = sha(text)
    with WRITE_LOCK:
        prev = LAST_SEEN.get(key)
        LAST_SEEN[key] = (cur, text)
        if prev and prev[0] != cur and snapshot_external and (folder.name.startswith("【进行中】") or snapshot_external == "active"):
            return snapshot_text(folder, path, prev[1], "外部 / Agent 直接修改前（网站自动补存）")
    return None


def _prune(hd: Path, fname: str) -> None:
    snaps = sorted(hd.glob(f"{glob_escape(fname)}.*"))
    for old in snaps[:-HISTORY_KEEP]:
        try:
            old.unlink()
        except OSError:
            pass


def glob_escape(s: str) -> str:
    return re.sub(r"([\[\]*?])", r"[\1]", s)


def list_history(folder: Path, fname: str | None = None) -> list[dict]:
    log = history_dir(folder) / "index.jsonl"
    out = []
    if log.is_file():
        for line in log.read_text(encoding="utf-8").splitlines():
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            if fname and rec.get("file") != fname:
                continue
            if (history_dir(folder) / rec.get("snapshot", "")).is_file():
                out.append(rec)
    out.reverse()
    return out


# ------------------------------------------------------------------ 权限
def editable_target(folder: Path, desc: dict, fname: str) -> Path:
    """站内编辑只允许：进行中 + Markdown + 当前最新版本。"""
    if desc["status"] != "active":
        raise PatchError(403, "已完成专项为只读，禁止改写定稿")
    if reports.is_proc(folder, fname or ""):
        return folder / fname  # 过程资料：进行中专项里随时可改，写入前同样先存快照
    main = desc.get("main")
    if not main or main["ext"] != "md":
        raise PatchError(403, "该专项没有可编辑的 Markdown 主稿")
    if fname != main["file"]:
        raise PatchError(403, f"只能编辑最新版本 {main['file']}，历史版本只读")
    p = folder / fname
    if not p.is_file():
        raise PatchError(404, "主稿文件不存在")
    return p


def agent_write_allowed(path: Path, session_folder: Path | None) -> tuple[bool, str]:
    """ACP fs/write_text_file 的写入范围：仅限当前会话所属的进行中专项目录。"""
    try:
        rp = path.resolve()
    except OSError:
        return False, "路径无效"
    if session_folder is None:
        return False, "当前会话未绑定专项，网站拒绝代写文件"
    sf = session_folder.resolve()
    try:
        rel = rp.relative_to(sf)
    except ValueError:
        return False, f"只允许写入当前专项目录（{sf.name}）内的文件"
    if not reports.DIR_RE.match(sf.name) or not sf.name.startswith("【进行中】"):
        return False, "已完成专项为只读"
    if rel.parts and rel.parts[0] == ".workbench":
        return False, ".workbench 为工作台内部数据"
    m = VERSION_RE.match(rp.name)
    if m and len(rel.parts) == 1:
        latest = max((int(VERSION_RE.match(p.name).group(2)) for p in sf.glob("最终交付版-*-v*.md") if VERSION_RE.match(p.name)), default=0)
        if rp.exists() and int(m.group(2)) < latest:
            return False, f"历史版本 v{m.group(2)} 只读，请改最新版 v{latest} 或另存新版本"
    return True, ""


def agent_write(path: Path, content: str, session_folder: Path) -> str | None:
    with WRITE_LOCK:
        snap = snapshot(session_folder, path, "Agent 写入前快照") if path.exists() else None
        _atomic_write(path, content)
        return snap


# ------------------------------------------------------------------ 改字补丁
def _check_sha(text: str, expect: str | None) -> None:
    if expect and sha(text) != expect:
        raise PatchError(409, "稿件已被 Agent 或其他编辑器修改，请刷新后再改", current_sha=sha(text))


def _range_offsets(lines: list[str], start: int, end: int) -> tuple[int, int]:
    if start < 1 or end < start or end > len(lines):
        raise PatchError(400, "行号超出范围，请刷新后重试")
    a = sum(len(l) + 1 for l in lines[: start - 1])
    b = a + sum(len(l) + 1 for l in lines[start - 1:end]) - 1
    return a, b


def apply_text_patches(folder: Path, path: Path, expect_sha: str | None, start: int, end: int,
                       patches: list[dict]) -> dict:
    """在 [start,end] 行区间内，对每个文本节点补丁做唯一匹配替换，保留行内 Markdown 标记。"""
    with WRITE_LOCK:
        text = read(path)
        _check_sha(text, expect_sha)
        lines = text.split("\n")
        a, b = _range_offsets(lines, start, end)
        seg = text[a:b]
        for p in patches:
            before = str(p.get("before", ""))
            after = str(p.get("after", ""))
            if before == after:
                continue
            if not before.strip():
                raise PatchError(422, "改动位置无法定位到源码", need_source=True)
            # 先试整段文本节点唯一匹配；失败时退到「去掉公共前后缀」的最小改动段
            cnt = seg.count(before)
            if cnt == 1:
                seg = seg.replace(before, after, 1)
                continue
            pre = 0
            while pre < min(len(before), len(after)) and before[pre] == after[pre]:
                pre += 1
            suf = 0
            while suf < min(len(before), len(after)) - pre and before[-1 - suf] == after[-1 - suf]:
                suf += 1
            core_b = before[pre: len(before) - suf]
            core_a = after[pre: len(after) - suf]
            ctx_l = before[max(0, pre - 12):pre]
            ctx_r = before[len(before) - suf: len(before) - suf + 12]
            needle = ctx_l + core_b + ctx_r
            if needle and len(needle) >= 4 and seg.count(needle) == 1:
                seg = seg.replace(needle, ctx_l + core_a + ctx_r, 1)
                continue
            raise PatchError(422, "该处文字在源码中不唯一或跨越了 Markdown 标记，已切换到块源码编辑", need_source=True)
        new_text = text[:a] + seg + text[b:]
        if new_text == text:
            return {"changed": False, "sha": sha(text)}
        snap = snapshot(folder, path, f"改字 L{start}-{end}")
        _atomic_write(path, new_text)
        return {"changed": True, "sha": sha(new_text), "snapshot": snap}


def get_block_source(path: Path, start: int, end: int) -> dict:
    text = read(path)
    lines = text.split("\n")
    _range_offsets(lines, start, end)
    return {"source": "\n".join(lines[start - 1:end]), "sha": sha(text), "start": start, "end": end}


def replace_block(folder: Path, path: Path, expect_sha: str | None, start: int, end: int, source: str) -> dict:
    with WRITE_LOCK:
        text = read(path)
        _check_sha(text, expect_sha)
        lines = text.split("\n")
        _range_offsets(lines, start, end)
        new_lines = lines[: start - 1] + source.replace("\r\n", "\n").split("\n") + lines[end:]
        new_text = "\n".join(new_lines)
        if new_text == text:
            return {"changed": False, "sha": sha(text)}
        snap = snapshot(folder, path, f"块源码 L{start}-{end}")
        _atomic_write(path, new_text)
        return {"changed": True, "sha": sha(new_text), "snapshot": snap}


def replace_whole(folder: Path, path: Path, expect_sha: str | None, new_text: str, reason: str) -> dict:
    with WRITE_LOCK:
        text = read(path)
        _check_sha(text, expect_sha)
        if new_text == text:
            return {"changed": False, "sha": sha(text)}
        snap = snapshot(folder, path, reason)
        _atomic_write(path, new_text)
        return {"changed": True, "sha": sha(new_text), "snapshot": snap}


def rollback(folder: Path, path: Path, snap_name: str) -> dict:
    hd = history_dir(folder)
    src = (hd / snap_name).resolve()
    try:
        src.relative_to(hd.resolve())
    except ValueError:
        raise PatchError(400, "快照路径无效")
    if not src.is_file() or not snap_name.startswith(path.name + "."):
        raise PatchError(404, "快照不存在或不属于当前主稿")
    return replace_whole(folder, path, None, src.read_text(encoding="utf-8"), f"回滚到 {snap_name}")


def save_as_new_version(folder: Path, desc: dict) -> dict:
    main = desc.get("main")
    if desc["status"] != "active" or not main or main["ext"] != "md":
        raise PatchError(403, "只有进行中专项的 Markdown 主稿可以另存新版本")
    src = folder / main["file"]
    m = VERSION_RE.match(main["file"])
    with WRITE_LOCK:
        nxt = max(desc.get("max_version", 0), int(m.group(2)) if m else 0) + 1
        stem = m.group(1) if m else src.stem
        dst = folder / f"{stem}-v{nxt}.md"
        if dst.exists():
            raise PatchError(409, f"{dst.name} 已存在")
        shutil.copy2(src, dst)
        return {"file": dst.name, "version": nxt}
