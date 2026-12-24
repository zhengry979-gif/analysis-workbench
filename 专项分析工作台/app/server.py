"""专项分析工作台｜本机服务（仅依赖 Python 3 标准库）。

用法：python3 -B -X utf8 app/server.py [--port 8766] [--open]
只绑定 loopback；所有写接口要求同源 + X-Workbench: 1 请求头。
"""
from __future__ import annotations

import argparse
import atexit
import gzip
import json
import mimetypes
import os
import re
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

sys.dont_write_bytecode = True  # 不在 Google Drive 同步目录里生成 __pycache__
sys.path.insert(0, str(Path(__file__).resolve().parent))
import acp  # noqa: E402
import agent_update  # noqa: E402
import coord  # noqa: E402
import agent_ask
import hotask
import extensions  # noqa: E402
import uploads  # noqa: E402
import weekly_game  # noqa: E402
import wg_review  # noqa: E402
import submit_box  # noqa: E402
import radar  # noqa: E402
import radar_sync  # noqa: E402
import flash  # noqa: E402
import infobase  # noqa: E402
import mdpatch  # noqa: E402
import mdrender  # noqa: E402
import svgedit  # noqa: E402
import wecom_doc  # noqa: E402
import workbuddy  # noqa: E402
import numbering  # noqa: E402
import periodic  # noqa: E402
import polish  # noqa: E402
import reports  # noqa: E402

STATIC = Path(__file__).resolve().parent / "static"
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
MAX_BODY = 2 * 1024 * 1024
DECK_PORT = 0  # 《每周一游》演示稿的只读服务端口；0 表示没启动
NOTES_LOCK = threading.Lock()
NOTE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")
MANAGER = acp.Manager()
BOOT_ID = secrets.token_hex(6)  # 每次启动不同；前端点「重启网站」后靠它判断新进程已起来
ACTIVE_WRITES = 0  # 正在处理的写请求数（含快讯发送、信息库写入等），重启前要等它们做完
ACTIVE_LOCK = threading.Lock()
atexit.register(MANAGER.shutdown)

for ext, typ in {
    ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".webp": "image/webp",
    ".md": "text/markdown; charset=utf-8", ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml",
    ".json": "application/json", ".html": "text/html; charset=utf-8",
}.items():
    mimetypes.add_type(typ, ext)
GZIP_TYPES = {"application/json", "text/html", "text/css", "application/javascript", "image/svg+xml", "text/markdown", "text/plain"}


def _with_archive(d: dict) -> dict:
    """快讯详情里带上它在信息库的现状，前端据此决定显示「收进信息库」还是「同步发布状态」。"""
    try:
        d["archive"] = infobase.archived(d["id"])
    except Exception:  # noqa: BLE001  信息库读不出来不影响看稿
        d["archive"] = None
    return d


class HttpError(Exception):
    def __init__(self, status: int, message: str, **extra):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra


def _base_type(ctype: str | None) -> str:
    return (ctype or "").split(";", 1)[0].strip().lower()


# ---------------------------------------------------------------- 页面标注（移植自测评网站，按专项分目录保存）
def _notes_file(folder: Path) -> Path:
    return mdpatch.workbench_dir(folder) / "notes.json"


def _read_notes(folder: Path) -> list[dict]:
    p = _notes_file(folder)
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return data.get("notes", []) if isinstance(data, dict) else []


def _write_notes(folder: Path, notes: list[dict]) -> None:
    p = _notes_file(folder)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".notes-", suffix=".tmp", dir=str(p.parent))
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump({"notes": notes}, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, p)


def _sanitize_text_edit(raw) -> dict | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise HttpError(400, "text_edit 必须为对象")
    out = {
        "before": str(raw.get("before") or "").replace("\r\n", "\n")[:8000],
        "after": str(raw.get("after") or "").replace("\r\n", "\n")[:8000],
    }
    patches = raw.get("node_patches")
    if isinstance(patches, list) and patches:
        cleaned = []
        for item in patches[:100]:
            if not isinstance(item, dict) or not isinstance(item.get("index"), int):
                raise HttpError(400, "text_edit.node_patches 格式无效")
            cleaned.append({"index": item["index"], "before": str(item.get("before") or "")[:4000],
                            "after": str(item.get("after") or "")[:4000]})
        out["node_patches"] = cleaned
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "AnalysisWorkbench/1.0"

    def log_message(self, fmt, *args):
        if "/events" in self.path or "/stat" in self.path:
            return
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        if not getattr(self, "_allow_frame", False):
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Content-Security-Policy", "frame-ancestors 'none'")
        else:
            self.send_header("X-Frame-Options", "SAMEORIGIN")
            self.send_header("Content-Security-Policy", "frame-ancestors 'self'")
        super().end_headers()

    # ------------------------------------------------------------ 输出
    def _json(self, obj, status=200):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        body, gz = raw, False
        if len(raw) > 1024 and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            body, gz = gzip.compress(raw, 6), True
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        if gz:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (ConnectionResetError, BrokenPipeError):
                pass

    def _file(self, path: Path | None, cache: bool = False, frame: bool = False):
        if not path or not path.is_file():
            self._allow_frame = False
            return self._json({"error": "未找到文件"}, 404)
        self._allow_frame = frame
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        st = path.stat()
        size = st.st_size
        # 稿件素材改用协商缓存：文件一改（修改时间或大小变化）浏览器就重新取，未改则回 304
        etag = f'W/"{st.st_mtime_ns:x}-{size:x}"'
        if not cache and self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            return
        rng = self.headers.get("Range")
        if rng and rng.startswith("bytes=") and size:
            a, _, b = rng[6:].split(",")[0].partition("-")
            try:
                start = int(a) if a else max(0, size - int(b))
                end = min(int(b), size - 1) if a and b else size - 1
            except ValueError:
                start, end = 0, size - 1
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.send_response(206)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            with open(path, "rb") as f:
                f.seek(start)
                remaining = end - start + 1
                try:
                    while remaining > 0:
                        chunk = f.read(min(512 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
                except (ConnectionResetError, BrokenPipeError):
                    pass
            return
        gz = _base_type(ctype) in GZIP_TYPES and 1024 < size < 16 * 1024 * 1024 and "gzip" in (self.headers.get("Accept-Encoding") or "")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "max-age=3600" if cache else "no-cache")
        if not cache:
            self.send_header("ETag", etag)
        self.send_header("Accept-Ranges", "bytes")
        if gz:
            body = gzip.compress(path.read_bytes(), 6)
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except (ConnectionResetError, BrokenPipeError):
                pass
            return
        self.send_header("Content-Length", str(size))
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            try:
                while chunk := f.read(512 * 1024):
                    self.wfile.write(chunk)
            except (ConnectionResetError, BrokenPipeError):
                pass

    # ------------------------------------------------------------ 安全
    def _verify_write(self) -> None:
        host = self.server.server_address[0]
        if host not in LOOPBACK_HOSTS:
            raise HttpError(403, "写接口只在本机 loopback 启用")
        if self.headers.get("X-Workbench") != "1":
            raise HttpError(403, "缺少本站请求头")
        for hdr in ("Origin", "Referer"):
            val = self.headers.get(hdr)
            if not val:
                continue
            u = urlparse(val)
            if u.scheme != "http" or (u.hostname or "").lower() not in LOOPBACK_HOSTS or (u.port and u.port != self.server.server_port):
                raise HttpError(403, "拒绝跨源请求")

    def _body(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise HttpError(413, "请求体过大")
        if n <= 0:
            return {}
        try:
            data = json.loads(self.rfile.read(n).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise HttpError(400, "JSON 格式无效")
        if not isinstance(data, dict):
            raise HttpError(400, "请求体必须为 JSON 对象")
        return data

    # ------------------------------------------------------------ 路由
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urlparse(self.path)
        path = unquote(url.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        self._allow_frame = False
        try:
            if path.startswith("/api/"):
                return self._get_api([p for p in path[5:].split("/") if p], q)
            if path.startswith("/files/"):
                rid, _, rel = path[7:].partition("/")
                folder, _ = reports.find(rid)
                target = _safe_join(folder, rel)
                if target and ".workbench" in target.relative_to(folder.resolve()).parts:
                    target = None
                return self._file(target, frame=True)
            if path in ("/", ""):
                # ?embed=1：稿件页里的过程资料子页面，把本站嵌在本站里（只许同源嵌套）
                return self._file(STATIC / "index.html", frame=q.get("embed") == "1")
            return self._file(_safe_join(STATIC, path.lstrip("/")), cache=path.startswith("/fonts/"))
        except HttpError as e:
            self._json({"error": e.message, **e.extra}, e.status)
        except svgedit.SvgError as e:
            self._json({"error": e.message}, e.status)
        except KeyError as e:
            self._json({"error": f"未找到：{e.args[0] if e.args else ''}"}, 404)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json({"error": f"{type(e).__name__}: {e}"}, 500)

    def do_POST(self):
        self._write("POST")

    def do_PATCH(self):
        self._write("PATCH")

    def do_DELETE(self):
        self._write("DELETE")

    def _write(self, method: str):
        url = urlparse(self.path)
        parts = [p for p in unquote(url.path)[5:].split("/") if p] if url.path.startswith("/api/") else []
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        self._allow_frame = False
        global ACTIVE_WRITES
        with ACTIVE_LOCK:
            ACTIVE_WRITES += 1
        try:
            self._verify_write()
            if parts == ["restart"] and method == "POST":
                return self._restart()
            return self._write_api(method, parts, q)
        except HttpError as e:
            self._json({"error": e.message, **e.extra}, e.status)
        except mdpatch.PatchError as e:
            self._json({"error": e.message, **e.extra}, e.status)
        except svgedit.SvgError as e:
            self._json({"error": e.message}, e.status)
        except KeyError as e:
            self._json({"error": f"未找到：{e.args[0] if e.args else ''}"}, 404)
        except (ValueError, RuntimeError) as e:
            self._json({"error": str(e)}, 400)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json({"error": f"{type(e).__name__}: {e}"}, 500)
        finally:
            with ACTIVE_LOCK:
                ACTIVE_WRITES -= 1

    def _restart(self):
        """顶栏「重启网站」：有 Agent 正在回复、或有别的写入／发送没做完时拒绝，否则稍后原地重启。"""
        if any(s.busy for s in list(MANAGER.sessions.values())):
            raise HttpError(409, "有 Agent 对话正在回复，等它答完或先点「停止」再重启（重启会中断这一轮）")
        if ACTIVE_WRITES > 1:  # 1 是本次请求自己
            raise HttpError(409, "有写入或发送还没做完，稍等几秒再重启")
        if wecom_doc.running():
            raise HttpError(409, "正在写入企业微信在线文档，写完再重启")
        threading.Timer(0.5, _restart_self).start()
        return self._json({"ok": True, "boot": BOOT_ID})

    # ------------------------------------------------------------ GET API
    def _get_api(self, parts: list[str], q: dict):
        head = parts[0] if parts else ""
        if head == "uploads" and len(parts) == 2 and parts[1] == "raw":
            return self._file(uploads.resolve(q.get("path", "")), cache=True)
        if head == "meta":
            return self._json({
                "reports_root": str(reports.reports_root()),
                "project_root": str(reports.PROJECT_ROOT),
                "isolated": bool(os.environ.get("WORKBENCH_REPORTS_ROOT")),
                "deck_port": DECK_PORT,
                "boot": BOOT_ID,
            })
        if head == "flash":
            try:
                if len(parts) == 1:
                    return self._json(flash.listing())
                if len(parts) == 2:
                    return self._json(_with_archive(flash.detail(parts[1])))
            except flash.FlashError as e:
                raise HttpError(500, e.message)
            raise HttpError(404, "未知接口")
        if head == "infobase":
            try:
                if len(parts) == 2 and parts[1] == "picks":
                    return self._json(infobase.candidates(int(q["no"]) if str(q.get("no") or "").isdigit() else None))
            except (infobase.InfoError, flash.FlashError) as e:
                raise HttpError(500, str(getattr(e, "message", e)))
            raise HttpError(404, "未知接口")
        if head == "hotask":  # 热点资讯页「问 AI」：问过的资讯、某一条的对话
            if len(parts) == 1:
                return self._json({"items": hotask.index(MANAGER)})
            return self._json(hotask.thread(MANAGER, "/".join(parts[1:])))
        if head == "radar":
            try:
                if len(parts) == 1:
                    return self._json(radar.overview())
                if len(parts) == 2 and parts[1] == "day":
                    return self._json(radar.day(q.get("date")))
                if len(parts) == 2 and parts[1] == "feed":
                    return self._json(radar.feed())
                if len(parts) == 2 and parts[1] == "sync":
                    return self._json(radar_sync.state())
                if len(parts) == 2 and parts[1] == "feedback":
                    return self._json(radar.feedback_pending())
            except radar.RadarError as e:
                raise HttpError(500, str(e))
            raise HttpError(404, "未知接口")
        if head == "weekly-game":
            if len(parts) == 1:
                return self._json({"info": weekly_game.info(), "items": weekly_game.list_issues(),
                                   "suggest": weekly_game.suggest(), "deck_port": DECK_PORT})
            if len(parts) == 2:
                return self._json({"issue": weekly_game.find(parts[1])[1], "deck_port": DECK_PORT})
            if len(parts) == 3 and parts[2] == "doc":
                rn = int(q.get("round") or 0) or None
                folder, desc, p, label = weekly_game.doc_source(parts[1], q.get("name", ""), rn)
                host = (self.headers.get("Host") or "127.0.0.1").rsplit(":", 1)[0]
                rel_dir = p.parent.relative_to(folder).as_posix()
                base = f"http://{host}:{DECK_PORT}/wg/{desc['id']}/" + (quote(rel_dir) + "/" if rel_dir != "." else "")
                html, heads = mdrender.render(mdpatch.read(p), base if DECK_PORT else "")
                return self._json({"name": q.get("name", ""), "label": label, "file": p.relative_to(folder).as_posix(),
                                   "html": html, "headings": heads, "mtime": p.stat().st_mtime})
            if len(parts) == 3 and parts[2] == "review":
                # 审稿页：某一轮的页、要点、上一轮要点与勾选（app/wg_review.py）
                try:
                    out = wg_review.state(parts[1], int(q.get("n") or 0) or None)
                except wg_review.ReviewError as e:
                    raise HttpError(400, str(e))
                out["deck_port"] = DECK_PORT
                return self._json(out)
            raise HttpError(404, "未知接口")
        if head == "submit-box":  # 交稿箱：收稿情况；周报、月报某一期的审稿数据（app/submit_box.py）
            if len(parts) == 1:
                return self._json(submit_box.overview())
            if len(parts) == 2:
                host = (self.headers.get("Host") or "127.0.0.1").rsplit(":", 1)[0]
                try:
                    out = submit_box.state(parts[1], int(q.get("n") or 0) or None, host, DECK_PORT)
                except submit_box.BoxError as e:
                    raise HttpError(400, str(e))
                out["deck_port"] = DECK_PORT
                return self._json(out)
            raise HttpError(404, "未知接口")
        if head == "coord":  # 协调与讨论串（wb-thread 调用）、左栏模型设置
            return self._json(coord.get_api(MANAGER, parts, q))
        if head == "agents":
            if parts[1:] == ["workbuddy", "login"]:
                return self._json(workbuddy.login_status())
            if len(parts) == 2 and parts[1] == "setup":  # 连接引导与「更新模型」弹窗：versions=1 时才联网查版本
                return self._json(agent_update.status(versions=q.get("versions") == "1"))
            return self._json({"agents": acp.agent_status(), "models": acp.load_models()})
        if head == "extensions":
            sub = parts[1] if len(parts) > 1 else ""
            force = q.get("refresh") == "1"
            try:
                if sub == "":
                    return self._json(extensions.overview(force))
                if sub == "available":
                    return self._json(extensions.available(q.get("q", ""), q.get("market", ""), int(q.get("offset", 0) or 0),
                                                           int(q.get("limit", 60) or 60), force))
                if sub == "connectors":
                    return self._json(extensions.connectors(force))
                if sub == "skill":
                    return self._json(extensions.skill_text(q.get("path", "")))
            except extensions.ExtError as e:
                raise HttpError(502, str(e))
            raise HttpError(404, "未知接口")
        if head == "periodic":
            if len(parts) == 1:
                return self._json({"kinds": periodic.kinds_info(),
                                   "counts": {k: len(periodic.list_items(k)) for k in periodic.KINDS}})
            if parts[1] not in periodic.KINDS:
                raise HttpError(404, "未知报告类型")
            if parts[1] == "biweekly" and len(parts) == 3 and parts[2] == "cover":
                try:
                    return self._json(periodic.biweekly_cover(q.get("date", ""), q.get("start") or None, q.get("end") or None))
                except ValueError as e:
                    raise HttpError(400, str(e) if "涵盖" in str(e) else "日期格式应为 YYYY-MM-DD")
            return self._json({"kind": parts[1], "info": periodic.kinds_info()[parts[1]],
                               "items": periodic.list_items(parts[1]), "suggest": periodic.suggest(parts[1])})
        if head == "reports" and len(parts) == 1:
            items = reports.list_reports()
            week = time.time() - 7 * 86400
            return self._json({
                "reports": items,
                "kpi": {
                    "active": sum(r["status"] == "active" for r in items),
                    "done": sum(r["status"] == "done" for r in items),
                    "week": sum(r["mtime"] >= week for r in items),
                },
            })
        if head == "reports" and len(parts) >= 2:
            folder, desc = reports.find(parts[1])
            sub = parts[2] if len(parts) > 2 else ""
            if sub == "":
                return self._json({"report": desc})
            if sub == "doc":
                return self._json(self._doc(folder, desc, q.get("file")))
            if sub == "wecom":
                try:
                    return self._json(wecom_doc.status(folder, desc, q.get("plan") == "1"))
                except wecom_doc.WecomError as e:
                    raise HttpError(409, e.message, code=e.code) from e
            if sub == "proc-candidates":
                return self._json({"items": reports.proc_candidates(folder)})
            if sub == "stat":
                v = reports.resolve_version_file(folder, desc, q.get("file"))
                p = folder / v["file"]
                st = p.stat()
                txt = mdpatch.read(p) if v["ext"] == "md" else ""
                if txt:
                    mdpatch.observe(folder, p, txt)
                return self._json({"file": v["file"], "mtime": st.st_mtime, "sha": mdpatch.sha(txt) if txt else "",
                                   "latest": (desc["main"] or {}).get("file")})
            if sub == "svg":
                return self._json(svgedit.read(folder, desc, q.get("path", "")))
            if sub == "raw":
                v = reports.resolve_version_file(folder, desc, q.get("file"))
                return self._json({"file": v["file"], "text": mdpatch.read(folder / v["file"])})
            if sub == "block":
                v = reports.resolve_version_file(folder, desc, q.get("file"))
                return self._json(mdpatch.get_block_source(folder / v["file"], int(q.get("start", 0)), int(q.get("end", 0))))
            if sub == "numbering":
                v = reports.resolve_version_file(folder, desc, q.get("file"))
                return self._json(numbering.analyze(mdpatch.read(folder / v["file"])))
            if sub == "history":
                if len(parts) == 4:
                    name = parts[3]
                    hd = mdpatch.history_dir(folder)
                    p = _safe_join(hd, name)
                    if not p or not p.is_file():
                        raise KeyError(name)
                    return self._json({"snapshot": name, "text": p.read_text(encoding="utf-8", errors="replace")})
                main = desc.get("main") or {}
                # 快照按文件名登记；子目录里的过程资料传来的是相对路径，取最后一段
                return self._json({"history": mdpatch.list_history(folder, Path(q.get("file") or main.get("file") or "").name or None)})
            if sub == "notes":
                with NOTES_LOCK:
                    notes = _read_notes(folder)
                st = q.get("status")
                if st in ("pending", "done"):
                    notes = [n for n in notes if n.get("status") == st]
                return self._json({"enabled": True, "file": f"{folder.name}/.workbench/notes.json", "notes": notes})
            if sub == "delegations":
                if len(parts) == 4:
                    return self._json(agent_ask.read_delegation(folder, parts[3]))
                items = agent_ask.list_delegations(folder)
                # 顺带给出这份稿件（或这一段过程资料）开着的对话，面板据此显示并行对话数与未读
                live = [{k: c.get(k) for k in ("id", "agent", "agent_name", "title", "created_at", "busy", "status", "seq", "inbox")}
                        for c in MANAGER.for_report(desc["id"], q.get("scope") or "")]
                return self._json({"items": items[:60], "running": sum(1 for r in items if r.get("status") == "running"),
                                   "live": live})
            if sub == "rail":  # 稿件页左栏：开着的对话、派活、今天结束的对话
                return self._json(coord.rail(MANAGER, folder, desc))
            if sub == "chats":
                if len(parts) == 4:
                    return self._json(acp.archived_chat(folder, parts[3]))
                scope = q.get("scope") or ""  # 过程资料子页面的对话单独一段，不和主对话混
                live = MANAGER.for_report(desc["id"], scope)
                live_ids = {s["id"] for s in live}
                # 周报、月报多期共用一个目录：只列本期的对话
                arch = [c for c in acp.archived_chats(folder) if c.get("id") not in live_ids
                        and (c.get("scope") or "") == scope
                        and (not desc.get("kind") or c.get("report_id") == desc["id"])]
                return self._json({"live": live, "archived": arch[:30]})
            raise HttpError(404, "未知接口")
        if head == "chats" and len(parts) >= 2:
            s = MANAGER.get(parts[1])
            sub = parts[2] if len(parts) > 2 else ""
            if sub == "":
                return self._json({"chat": s.summary(), "events": list(s.events)})
            if sub == "events":
                return self._sse(s, int(q.get("after", 0) or 0))
            if sub == "slice":  # 这段对话最近的内容，整理成可以带进另一段对话的文字（过程资料 → 主对话）
                h = acp.build_handoff(list(s.events), acp._model_label(s.config_options, s.agent), acp.SLICE_FROM_PROC)
                return self._json({"text": h["text"], "turns": h["turns"]})
        raise HttpError(404, "未知接口")

    def _doc(self, folder: Path, desc: dict, fname: str | None) -> dict:
        if not desc.get("main") and not fname:
            return {"report": desc, "file": None, "ext": "none", "version": 0, "editable": False, "is_latest": True}
        v = reports.resolve_version_file(folder, desc, fname)
        base = f"/files/{desc['id']}/"
        p = folder / v["file"]
        is_latest = desc["main"] and v["file"] == desc["main"]["file"]
        out = {
            "report": desc, "file": v["file"], "ext": v["ext"], "version": v["version"],
            "editable": bool(desc["editable"] and is_latest and v["ext"] == "md"),
            "is_latest": bool(is_latest),
        }
        if v.get("proc"):  # 过程资料：不是主稿的某个版本，进行中专项里可改
            out.update({"proc": v["topic"], "editable": desc["status"] == "active" and not desc.get("kind")})
        if v["ext"] == "html":
            out["frame_url"] = base + quote(v["file"])
            return out
        text = mdpatch.read(p)
        mdpatch.observe(folder, p, text, "active" if desc.get("kind") and desc["status"] == "active" else True)
        html, heads = mdrender.render(text, base)
        html = _bust_assets(html, folder, base)
        out.update({"html": html, "headings": heads, "sha": mdpatch.sha(text), "lines": text.count("\n") + 1,
                    "numbering": {"issues": len(numbering.analyze(text)["issues"])}})
        return out

    def _sse(self, s: acp.ChatSession, after: int):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.end_headers()
        self.close_connection = True
        last = after
        idle_since = time.time()
        try:
            while True:
                evs = s.wait_events(last, timeout=15)
                if evs:
                    for e in evs:
                        self.wfile.write(f"id: {e['seq']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n".encode("utf-8"))
                        last = e["seq"]
                    idle_since = time.time()
                else:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                if s.status == "closed" or time.time() - idle_since > 3600:
                    break
        except (ConnectionResetError, BrokenPipeError, OSError):
            pass

    # ------------------------------------------------------------ 写 API
    def _write_api(self, method: str, parts: list[str], q: dict):
        head = parts[0] if parts else ""
        if head == "uploads" and len(parts) == 1 and method == "POST":
            # 原始字节上传（不走 JSON，便于传视频）；文件名放在 X-Filename（URL 编码）
            n = int(self.headers.get("Content-Length") or 0)
            name = unquote(self.headers.get("X-Filename") or "素材")
            return self._json(uploads.save(q.get("report") or None, name, self.headers.get("Content-Type", ""), self.rfile, n), 201)
        if head == "flash" and method == "POST" and len(parts) == 3:
            # 快讯的每个动作都经 news-workflow/scripts/sender.py 执行；发八卦群须带群名与版本校验码
            try:
                out = flash.act(parts[1], parts[2], self._body())
                if isinstance(out.get("detail"), dict):
                    _with_archive(out["detail"])
                return self._json(out)
            except flash.FlashError as e:
                raise HttpError(409, e.message, **({"errors": e.extra["errors"]} if e.extra.get("errors") else {}))
        if head == "infobase" and method == "POST" and len(parts) == 3:
            # 信息库只有这里能写：plan 只返回差异，apply 须带回 plan 时的文件校验值；不发群、不动发送台账
            b = self._body()
            try:
                eid, subject, ed = str(b.get("id", "")), str(b.get("subject", "")), str(b.get("event_date", ""))
                if parts[1:] == ["archive", "plan"]:
                    return self._json(infobase.public(infobase.archive_plan(eid, subject, ed)))
                if parts[1:] == ["archive", "apply"]:
                    return self._json(infobase.archive_apply(eid, subject, ed, str(b.get("base_sha", ""))))
                if parts[1:] == ["picks", "save"]:
                    return self._json(infobase.save_picks(int(b.get("no")), b.get("items") or []))
                if parts[1:] == ["backfill", "plan"]:
                    return self._json(infobase.public(infobase.backfill_plan(int(b.get("no")))))
                if parts[1:] == ["backfill", "apply"]:
                    return self._json(infobase.backfill_apply(int(b.get("no")), str(b.get("base_sha", ""))))
            except (infobase.InfoError, flash.FlashError) as e:
                raise HttpError(409, str(getattr(e, "message", e)))
            except (TypeError, ValueError):
                raise HttpError(400, "参数不对")
            raise HttpError(404, "未知写接口")
        if head == "hotask" and method == "DELETE" and len(parts) >= 2:
            hotask.clear(MANAGER, "/".join(parts[1:]))
            return self._json({"ok": True})
        if head == "radar" and method == "POST" and len(parts) == 2:
            # 线索去向只记在本机 workbench_triage.json，不向任何群发消息；sync 只做 git clone / pull
            try:
                if parts[1] == "sync":
                    return self._json(radar_sync.run("manual"))
                b = self._body()
                if parts[1] == "decide":
                    return self._json(radar.decide(str(b.get("key", "")), str(b.get("date", "")), b.get("dests") or [],
                                                   str(b.get("idea", "")), str(b.get("reason", "")), b.get("stars"),
                                                   b.get("topics") if isinstance(b.get("topics"), dict) else None), 201)
                if parts[1] == "undo":
                    return self._json(radar.undo(str(b.get("key", ""))))
                if parts[1] == "feedback":
                    # 「不该推」回写热点库校准判例并推送 GitHub：只在本人看过确认清单后由页面调用
                    try:
                        return self._json(radar.feedback_apply(b.get("items") if isinstance(b.get("items"), list) else []))
                    except ValueError as e:
                        raise HttpError(400, str(e))
            except radar.RadarError as e:
                raise HttpError(502, str(e))
            raise HttpError(404, "未知写接口")
        if head == "weekly-game" and method == "POST":
            if len(parts) == 2 and parts[1] == "upload":
                # 收稿：原始字节上传，文件名放在 X-Filename（URL 编码）；压缩包解压到本期 05_收稿/第N轮_…/
                n = int(self.headers.get("Content-Length") or 0)
                fname = unquote(self.headers.get("X-Filename") or "")
                try:
                    no = int(q.get("no") or 0)
                except ValueError:
                    raise HttpError(400, "期号应为整数")
                return self._json(weekly_game.receive(q.get("issue") or "", fname, self.rfile, n, no=no,
                                                      week=q.get("week", ""), name=q.get("name", ""), note=q.get("note", "")), 201)
            if len(parts) == 3 and parts[2] == "reveal":
                b = self._body()
                _open_path(weekly_game.reveal_path(parts[1], int(b.get("round") or 0) or None))
                return self._json({"ok": True})
            if len(parts) == 3 and parts[2] == "review":
                # 审稿：记改删要点、勾上一轮、标记讨论过、通过、重新打开、标记已交付；不生成意见单、不发消息
                return self._json(wg_review.act(parts[1], self._body()))
            raise HttpError(404, "未知写接口")
        if head == "submit-box" and method == "POST":
            if len(parts) == 2 and parts[1] == "scan":  # 立刻扫一遍交稿箱
                submit_box.sync()
                return self._json(submit_box.overview())
            if len(parts) == 2:
                # 审稿：记改删要点、勾上一轮、标记讨论过、通过（转为正式稿）、重新打开；不写回交稿箱、不发消息
                b = self._body()
                b["_host"] = (self.headers.get("Host") or "127.0.0.1").rsplit(":", 1)[0]
                b["_deck_port"] = DECK_PORT
                return self._json(submit_box.act(parts[1], b))
            raise HttpError(404, "未知写接口")
        if head == "coord":
            return self._json(coord.write_api(MANAGER, method, parts, self._body()))
        if head == "agents" and len(parts) == 3 and parts[2] in ("update", "models") and method == "POST":
            # 一键更新：升级代理并重新读它的模型列表；models = 把代理报出的新模型加进白名单（本人点「加入列表」才写）
            try:
                if parts[2] == "update":
                    return self._json(agent_update.update(parts[1], MANAGER))
                return self._json(agent_update.add_model(parts[1], str(self._body().get("value") or "")))
            except agent_update.UpdateError as e:
                raise HttpError(409, str(e)) from e
        if head == "agents" and len(parts) == 3 and parts[2] == "login" and method == "POST":
            if parts[1] == "workbuddy":  # 在浏览器里登录，页面轮询 GET agents/workbuddy/login 看结果
                a = next((x for x in acp.load_agents() if x["id"] == "workbuddy"), None)
                if not a:
                    raise HttpError(404, "agents.json 里没有 WorkBuddy")
                return self._json(workbuddy.start_login(a))
            return self._json({"ok": True, "command": acp.open_login_terminal(parts[1])})
        if head == "extensions" and len(parts) == 2 and method == "POST":
            b = self._body()
            try:
                if parts[1] == "plugins":
                    return self._json(extensions.plugin_action(str(b.get("action", "")), str(b.get("id", "")), b.get("accept") or None))
                if parts[1] == "marketplaces":
                    return self._json(extensions.marketplace_action(str(b.get("action", "")), str(b.get("target", "")), bool(b.get("claudeai"))))
            except extensions.ExtError as e:
                raise HttpError(502, str(e))
        if head == "periodic" and len(parts) == 2 and method == "POST":
            if parts[1] not in periodic.KINDS:
                raise HttpError(404, "未知报告类型")
            return self._json({"items": periodic.create(parts[1], self._body())}, 201)
        if head == "reports" and len(parts) == 1 and method == "POST":
            b = self._body()
            desc = reports.create_report(str(b.get("topic", "")), bool(b.get("with_main", True)))
            return self._json({"report": desc}, 201)
        if head == "reports" and len(parts) >= 3:
            folder, desc = reports.find(parts[1])
            sub = parts[2]
            if desc.get("kind"):
                if sub in ("finalize", "reopen") and method == "POST":
                    return self._json({"report": periodic.set_open(desc["id"], sub == "reopen")})
                if sub == "save-version" and method == "POST":
                    return self._json(periodic.save_new_version(desc["id"]), 201)
                if sub not in ("render", "open-antigravity", "reveal", "edit", "block", "source", "rollback", "notes", "svg", "polish", "wecom"):
                    raise HttpError(403, f"{desc['kind_label']}暂不支持该操作")
            if sub == "notes":
                return self._notes_write(method, folder, desc, parts[3:], q)
            if method != "POST":
                raise HttpError(405, "不支持该请求方法")
            b = self._body()
            if sub == "wecom":  # 新建／更新企业微信在线文档：只由本人在稿件页点击触发，后台执行，进度靠 GET 轮询
                try:
                    return self._json({"job": wecom_doc.start(folder, desc, b)}, 202)
                except wecom_doc.WecomError as e:
                    raise HttpError(409, e.message, code=e.code) from e
            if sub == "proc":  # 新建一份过程资料（过程资料-<名称>.md），或把目录里已有的 md 登记成过程资料（add）
                try:
                    if b.get("add"):
                        return self._json({"proc": reports.add_proc(folder, desc, str(b["add"]))}, 201)
                    return self._json({"proc": reports.create_proc(folder, desc, str(b.get("name", "")))}, 201)
                except ValueError as e:
                    raise HttpError(400, str(e)) from e
            if sub == "render":
                # 只读：把修订片段（含修订标记字符）按正文同一套版式渲染，供修订视图使用
                texts = [str(t) for t in (b.get("texts") or [])][:200]
                return self._json({"html": [mdrender.render(t, f"/files/{desc['id']}/")[0] for t in texts]})
            if sub == "review":
                if desc["status"] != "active":
                    raise HttpError(403, "已完成专项为只读，不送审")
                main = desc.get("main") or {}
                if not str(main.get("file", "")).endswith(".md"):
                    raise HttpError(400, "该专项还没有 Markdown 主稿")
                running = [r for r in agent_ask.list_delegations(folder) if r.get("role") == "review" and r.get("status") == "running"]
                if running:
                    return self._json({"id": running[0]["id"], "already": True})
                task = "本人在工作台点了「送审」：请审查最新版主稿。" + ("涉及关键数字，请深审。" if b.get("deep") else "")
                return self._json({"id": agent_ask.spawn("review", folder, task, bool(b.get("deep")))}, 201)
            if sub == "delegations" and len(parts) == 5 and parts[4] == "cancel":
                try:
                    return self._json(agent_ask.cancel_delegation(folder, parts[3]))
                except ValueError as e:
                    raise HttpError(409, str(e)) from e
            if sub == "delegations" and len(parts) == 5 and parts[4] == "decision":
                dec = str(b.get("decision") or "")
                if dec not in ("放行", "继续修改"):
                    raise HttpError(400, "decision 只能是 放行 或 继续修改")
                return self._json(agent_ask.set_decision(folder, parts[3], dec))
            if sub == "svg":
                layout = b.get("layout") if isinstance(b.get("layout"), dict) else None
                return self._json(svgedit.write(folder, desc, str(b.get("path", "")), b.get("sha"), str(b.get("svg", "")), layout))
            if sub == "edit":
                p = mdpatch.editable_target(folder, desc, b.get("file", ""))
                patches = b.get("patches") or []
                if not isinstance(patches, list) or not patches:
                    raise HttpError(400, "缺少改字补丁")
                return self._json(mdpatch.apply_text_patches(folder, p, b.get("sha"), int(b["start"]), int(b["end"]), patches))
            if sub == "polish":  # 一键润色：只准备改写请求（写作规范＋所在段落），不调用模型、不写文件
                return self._json(polish.brief(folder, desc, str(b.get("file", "")), int(b["start"]), int(b["end"]),
                                               str(b.get("selected", ""))))
            if sub == "block":
                p = mdpatch.editable_target(folder, desc, b.get("file", ""))
                return self._json(mdpatch.replace_block(folder, p, b.get("sha"), int(b["start"]), int(b["end"]), str(b.get("source", ""))))
            if sub == "source":
                p = mdpatch.editable_target(folder, desc, b.get("file", ""))
                return self._json(mdpatch.replace_whole(folder, p, b.get("sha"), str(b.get("text", "")), "全文源码编辑"))
            if sub == "numbering-fix":
                p = mdpatch.editable_target(folder, desc, b.get("file", ""))
                text = mdpatch.read(p)
                new, changes = numbering.fix(text, include_missing=bool(b.get("include_missing", True)))
                res = mdpatch.replace_whole(folder, p, b.get("sha"), new, f"规范标题序号（{len(changes)} 处）")
                return self._json(res | {"changes": changes})
            if sub == "rollback":
                p = mdpatch.editable_target(folder, desc, b.get("file", ""))
                return self._json(mdpatch.rollback(folder, p, str(b.get("snapshot", ""))))
            if sub == "save-version":
                return self._json(mdpatch.save_as_new_version(folder, desc), 201)
            if sub == "finalize":
                # 定稿：目录前缀【进行中】→【已完成】并清走历史旧版。先确认没有 Agent 或派活还在写，再关掉绑在旧目录上的对话，最后改名
                try:
                    reports.finalize_target(folder)
                except ValueError as e:
                    raise HttpError(409, str(e)) from e
                bound = [s for s in list(MANAGER.sessions.values()) if s.report_id == desc["id"] and s.status != "closed"]
                if any(s.busy for s in bound):
                    raise HttpError(409, "Agent 还在这个专项里工作，等它停下再定稿")
                if any(r.get("status") == "running" for r in agent_ask.list_delegations(folder)):
                    raise HttpError(409, "还有派出去的活没交回（送审或协作），等它结束再定稿")
                if wecom_doc.running(folder):
                    raise HttpError(409, "正在写入企业微信在线文档，写完再定稿")
                for s in bound:
                    MANAGER.close(s.id)
                try:
                    out = reports.finalize(folder)
                except ValueError as e:
                    raise HttpError(409, str(e)) from e
                try:
                    radar.rename_report(out["old_dir"], out["report"])
                except Exception:  # noqa: BLE001  去向记录改不了不影响定稿本身
                    traceback.print_exc()
                return self._json(out)
            if sub == "open-antigravity":
                app = os.environ.get("WORKBENCH_ANTIGRAVITY_APP", "Antigravity")
                if sys.platform != "darwin":
                    raise HttpError(501, "这个按钮目前只支持 macOS，请在 Antigravity 里手动打开专项目录")
                r = subprocess.run(["open", "-a", app, str(folder)], capture_output=True, text=True, timeout=20)
                if r.returncode != 0:
                    raise HttpError(500, f"无法打开 {app}：{r.stderr.strip()[:200]}")
                return self._json({"ok": True, "app": app})
            if sub == "reveal":
                _open_path(folder)
                return self._json({"ok": True})
            raise HttpError(404, "未知写接口")
        if head == "chats":
            if len(parts) == 1 and method == "POST":
                b = self._body()
                folder = rid = None
                if b.get("report"):
                    folder, desc = reports.find(str(b["report"]))
                    rid = desc["id"]
                elif b.get("flash"):  # 快讯撰写页的对话：可改这条快讯的可改稿，不能发群（见 flash.agent_preface）
                    eid = str(b["flash"])
                    if eid != "~":
                        try:
                            flash.detail(eid)
                        except flash.FlashError as e:
                            raise HttpError(500, e.message)
                    rid = f"f:{eid}"
                elif b.get("hot"):  # 热点资讯页「问 AI」：一条资讯一段只读对话
                    rid = hotask.rid(b["hot"])
                try:
                    if b.get("role") == "coord" and folder and not b.get("scope"):
                        # 稿件页的「协调」：一份稿件只开一个，已有就接回；模型和思考强度按左栏设置
                        ex = None if b.get("handoff_from") else MANAGER.coord_of(rid)
                        if ex is not None:
                            return self._json({"chat": ex.summary()})
                        agent_id, preset = acp.preset_for("coord")
                        s = MANAGER.create(agent_id, folder, rid, b.get("handoff_from") or None, role="coord", preset=preset)
                    else:
                        s = MANAGER.create(str(b.get("agent", "")), folder, rid, b.get("handoff_from") or None)
                except RuntimeError as e:
                    raise HttpError(409, str(e))
                if hotask.is_hot(rid):
                    hotask.trim(MANAGER, s.id)
                scope = str(b.get("scope") or "")
                if folder and scope.startswith("proc:") and reports.is_proc(folder, scope[5:]):
                    s.scope = scope
                    # 新开的过程资料对话：把主对话最近的内容作为切片带进来（换模型接续时前文已经在了，不重复带）
                    main = MANAGER.sessions.get(str(b.get("context_from") or ""))
                    if main and not b.get("handoff_from") and main.report_id == rid and not main.scope:
                        h = acp.build_handoff(list(main.events), acp._model_label(main.config_options, main.agent), acp.SLICE_FROM_MAIN)
                        if h["text"]:
                            s.handoff_text = h["text"]
                            s.emit("handoff", from_model="主对话", turns=h["turns"], events=h["events"])
                return self._json({"chat": s.summary()}, 201)
            if len(parts) >= 2:
                if method == "DELETE" and len(parts) == 2:
                    MANAGER.close(parts[1])
                    return self._json({"ok": True})
                s = MANAGER.get(parts[1])
                sub = parts[2] if len(parts) > 2 else ""
                b = self._body()
                if sub == "prompt":
                    text = str(b.get("text", "")).strip()
                    atts = b.get("attachments") if isinstance(b.get("attachments"), list) else []
                    if not text and atts:
                        text = "请查看我附带的素材。"
                    if not text:
                        raise HttpError(400, "请输入内容")
                    queued = s.send_or_queue(text[:20000], str(b.get("context", ""))[:60000], atts)  # 正忙就排队（v1.43.6）
                    return self._json({"ok": True, "queued": queued})
                if sub == "cancel":
                    s.cancel()
                    return self._json({"ok": True})
                if sub == "permission":
                    s.answer_permission(str(b.get("id", "")), b.get("optionId"))
                    return self._json({"ok": True})
                if sub == "mode":
                    s.set_mode(str(b.get("modeId", "")))
                    return self._json({"ok": True})
                if sub == "model":
                    s.set_model(str(b.get("modelId", "")))
                    return self._json({"ok": True})
                if sub == "config":
                    try:
                        s.set_config(str(b.get("configId", "")), b.get("value"))
                    except (KeyError, ValueError) as e:
                        raise HttpError(400, str(e).strip("'"))
                    return self._json({"ok": True, "config_options": s.config_options})
        raise HttpError(404, "未知写接口")

    def _notes_write(self, method: str, folder: Path, desc: dict, rest: list[str], q: dict):
        if desc["status"] != "active":
            raise HttpError(403, "已完成专项为只读")
        with NOTES_LOCK:
            notes = _read_notes(folder)
            if method == "POST" and not rest:
                b = self._body()
                if not isinstance(b.get("target"), dict):
                    raise HttpError(400, "缺少 target 选区对象")
                note = {
                    "id": f"n-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}",
                    "status": "pending",
                    "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                    "url": str(b.get("url") or "")[:1000], "hash": str(b.get("hash") or "")[:500],
                    "page_title": str(b.get("page_title") or "")[:200],
                    "viewport": b.get("viewport") if isinstance(b.get("viewport"), dict) else {},
                    "intent": str(b.get("intent") or "")[:64], "comment": str(b.get("comment") or "")[:4000].strip(),
                    "target": b["target"],
                }
                te = _sanitize_text_edit(b.get("text_edit"))
                if te:
                    note["text_edit"] = te
                if not (note["comment"] or note["intent"] or te):
                    raise HttpError(400, "请填写修改说明")
                notes.append(note)
                _write_notes(folder, notes)
                return self._json({"note": note, "notes": notes}, 201)
            if method == "PATCH" and len(rest) == 1 and NOTE_ID_RE.match(rest[0]):
                b = self._body()
                hit = next((n for n in notes if n.get("id") == rest[0]), None)
                if not hit:
                    raise HttpError(404, "未找到对应标注")
                for k in ("comment", "intent", "resolution"):
                    if k in b:
                        hit[k] = str(b.get(k) or "")[:4000].strip()
                if b.get("status") in ("pending", "done"):
                    hit["status"] = b["status"]
                if "text_edit" in b:
                    te = _sanitize_text_edit(b.get("text_edit"))
                    if te is None:
                        hit.pop("text_edit", None)
                    else:
                        hit["text_edit"] = te
                hit["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
                _write_notes(folder, notes)
                return self._json({"note": hit, "notes": notes})
            if method == "DELETE":
                if len(rest) == 1 and NOTE_ID_RE.match(rest[0]):
                    new = [n for n in notes if n.get("id") != rest[0]]
                    if len(new) == len(notes):
                        raise HttpError(404, "未找到对应标注")
                elif q.get("all") == "1":
                    new = []
                elif q.get("status") == "done":
                    new = [n for n in notes if n.get("status") != "done"]
                else:
                    raise HttpError(400, "请指定 ?status=done 或 ?all=1")
                _write_notes(folder, new)
                return self._json({"notes": new})
        raise HttpError(405, "不支持该请求方法")


def _bust_assets(html: str, folder: Path, base: str) -> str:
    """正文里的本地图片地址加 ?v=<修改时间>：图表编辑器或脚本改完图，刷新正文即显示新图，不吃浏览器内存缓存。"""
    def sub(m: re.Match) -> str:
        url = m.group(2)
        if "?" in url:
            return m.group(0)
        p = _safe_join(folder, unquote(url[len(base):]))
        if not p or not p.is_file():
            return m.group(0)
        return f'{m.group(1)}{url}?v={p.stat().st_mtime_ns:x}"'
    return re.sub(r'(<img src=")(' + re.escape(base) + r'[^"]+)"', sub, html)


def _safe_join(base: Path, rel: str) -> Path | None:
    p = (base / rel).resolve()
    try:
        p.relative_to(base.resolve())
    except ValueError:
        return None
    return p


class DeckHandler(Handler):
    """《每周一游》演示稿的只读服务，单独一个端口。

    演示稿是带脚本的网页，其中一部分是上传来的。放在另一个端口就是另一个源：
    浏览器的同源策略让这些脚本读不到、也写不了工作台的接口（写接口还会核对 Origin 的端口）。
    只提供 GET /wg/<期次 id>/<期目录内相对路径>，只允许被工作台页面内嵌。
    """
    main_port = 0

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        allow = " ".join(f"http://{h}:{self.main_port}" for h in ("127.0.0.1", "localhost"))
        self.send_header("Content-Security-Policy", f"frame-ancestors 'self' {allow}")
        BaseHTTPRequestHandler.end_headers(self)

    def do_GET(self):
        self._allow_frame = True
        try:
            host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
            if host not in LOOPBACK_HOSTS:
                raise HttpError(403, "只在本机访问")
            path = unquote(urlparse(self.path).path)
            if path.startswith("/sb/"):  # 交稿箱收来的周报、月报配图（只给收稿目录里的图片）
                sid, _, rel = path[4:].partition("/")
                return self._file(submit_box.resolve_image(sid, rel), frame=True)
            if not path.startswith("/wg/"):
                raise HttpError(404, "未找到")
            gid, _, rel = path[4:].partition("/")
            target = weekly_game.resolve_file(gid, rel) if rel else None
            if target and target.is_dir():
                target = target / "index.html"
            if "wb=review" in (urlparse(self.path).query or "") and target and target.is_file() and target.suffix.lower() in (".html", ".htm"):
                return self._review_html(target)
            return self._file(target, frame=True)
        except HttpError as e:
            self._json({"error": e.message}, e.status)
        except KeyError:
            self._json({"error": "未找到这一期"}, 404)
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            self._json({"error": f"{type(e).__name__}: {e}"}, 500)

    def _write(self, method: str):
        self._json({"error": "只读服务"}, 405)

    # 审稿页翻页桥（2026-12-21）：审稿页整份加载 index.html（词云等排版脚本都在），翻页时发消息给演示稿自己的 show()，
    # 不再每页重新加载。只在 ?wb=review 时临时加在返回的网页末尾，不改文件；只听父页面的消息，只会翻页。
    REVIEW_BRIDGE = (
        b'<script>(function(){if(window.parent===window)return;'
        b'var st=document.createElement("style");st.textContent=".nav-controls{display:none!important}";document.head.appendChild(st);'
        b'addEventListener("message",function(e){if(e.source!==window.parent)return;var d=e.data||{};if(d.wb!=="page")return;'
        b'if(typeof show==="function"){try{show(Number(d.n)-1);return;}catch(err){}}parent.postMessage({wb:"nobridge"},"*");});'
        b'parent.postMessage({wb:"ready",fn:typeof show==="function"},"*");})();</script>'
    )

    def _review_html(self, target: Path):
        data = target.read_bytes()
        i = data.lower().rfind(b"</body>")
        data = data[:i] + self.REVIEW_BRIDGE + data[i:] if i >= 0 else data + self.REVIEW_BRIDGE
        self._allow_frame = True
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _open_path(path) -> None:
    """用系统文件管理器打开目录或文件：macOS 访达、Windows 资源管理器、Linux xdg-open。"""
    if os.name == "nt":
        os.startfile(str(path))  # noqa: S606
    elif sys.platform == "darwin":
        subprocess.run(["open", str(path)], timeout=20)
    else:
        subprocess.run(["xdg-open", str(path)], timeout=20)


def _restart_self():
    """原地重启（进程号、终端窗口不变）：先关掉 Agent 子进程，再重新执行本脚本载入最新后台代码。
    监听端口在 exec 时自动关闭；送审等派活是独立进程，不受影响。"""
    print("正在重启工作台，载入最新代码…", flush=True)
    try:
        MANAGER.shutdown()
    except Exception:  # noqa: BLE001
        traceback.print_exc()
    args = [a for a in sys.argv if a != "--open"]
    if os.name == "nt":  # Windows 没有真正的 exec：另起一个新进程后退出当前进程
        subprocess.Popen([sys.executable, "-B", "-X", "utf8", *args])
        os._exit(0)
    os.execv(sys.executable, [sys.executable, "-B", "-X", "utf8", *args])


def main():
    ap = argparse.ArgumentParser(description="专项分析工作台")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=int(os.environ.get("WORKBENCH_PORT", 8766)))
    ap.add_argument("--open", action="store_true", help="启动后自动打开浏览器")
    args = ap.parse_args()
    if args.host not in LOOPBACK_HOSTS:
        print("拒绝启动：工作台含内部资料，只允许绑定 127.0.0.1 / localhost / ::1")
        sys.exit(2)
    httpd = Server((args.host, args.port), Handler)
    url = f"http://{args.host}:{args.port}"
    acp.SERVER_URL = url  # 交给代理进程：wb-thread 靠它回调网站
    # 《每周一游》演示稿走另一个端口（默认主端口 + 1），占用时依次往后找；起不来不影响其他功能
    global DECK_PORT
    DeckHandler.main_port = args.port
    first = int(os.environ.get("WORKBENCH_DECK_PORT", args.port + 1))
    for cand in range(first, first + 10):
        try:
            deckd = Server((args.host, cand), DeckHandler)
        except OSError:
            continue
        DECK_PORT = cand
        threading.Thread(target=deckd.serve_forever, daemon=True).start()
        break
    else:
        print("每周一游演示稿服务没能启动（端口被占用），演示稿暂时无法在站内显示")
    print(f"专项分析工作台已启动：{url}（报告目录：{reports.reports_root()}；按 Ctrl+C 停止）")
    if args.open:
        webbrowser.open(url)
    radar_sync.start()  # 热点库：启动时拉一次，之后白天每小时拉一次
    submit_box.start()  # 交稿箱：每分钟扫一次，交完的轮次自动收进来
    MANAGER.start_inbox()  # 派活交回：发回发起它的对话
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        MANAGER.shutdown()


if __name__ == "__main__":
    main()
