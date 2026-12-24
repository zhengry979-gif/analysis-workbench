"""快讯：看每条快讯稿走到哪一步，在站内改稿定稿、发初审预览、转二审、发八卦群。

- 所有会改变状态的动作（登记审批、发送、审稿台开稿与定稿）都只通过 news-workflow/scripts/sender.py 子进程完成，
  它是唯一发送入口，本模块不自己拼消息、不碰 Webhook、不写 sender_state.sqlite。
- 读取：以只读方式打开 sender_state.sqlite，读 drafts/<事件>/vN/ 冻结稿与 审稿台/<事件>.md。
- 审批来源登记为 workbench：本人在工作台里点按钮并确认，等同于在对话里下明确指令（2026-12-09 本人确认）。
- 初审群和二审群可以反复发同一版：页面带 again、且上一次确认发成功时，给 sender 加 --again；八卦群仍只能发一次。
- 发八卦群必须带上与配置一致的群名和当前版本的校验码前 8 位，防止页面过期后误点。
- 快讯撰写页的 Agent 对话（acp.py 里 report_id 以 f: 开头）：写入范围与开场说明在本文件末尾，对话不能发群、不能登记审批。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import reports

EVENT_RE = re.compile(r"^[a-z0-9][a-z0-9_]{2,79}$")
APPROVER = os.environ.get("WORKBENCH_APPROVER", "")  # 登记审批时写入台账的审批人 ID，须在 news-workflow 配置的 allowed_approvers 里
SOURCE = "workbench"
ACCEPTED = "api_accepted"
UNSURE = ("submitting", "unknown")
_LOCK = threading.Lock()


class FlashError(Exception):
    def __init__(self, message: str, extra: dict | None = None):
        super().__init__(message)
        self.message = message
        self.extra = extra or {}


def nw() -> Path:
    return reports.reports_root().parent / "news-workflow"


def workdesk() -> Path:
    return reports.reports_root().parent / "审稿台"


def _cfg() -> dict:
    try:
        return json.loads((nw() / "data" / "config.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def targets() -> dict:
    """{role: {target_id, display_name}}"""
    return {t.get("role"): {"id": t.get("target_id"), "name": t.get("display_name")} for t in _cfg().get("targets") or []}


def _db() -> sqlite3.Connection:
    p = nw() / "data" / "sender_state.sqlite"
    if not p.is_file():
        raise FlashError("找不到发送台账 news-workflow/data/sender_state.sqlite")
    conn = sqlite3.connect(f"file:{p.as_posix()}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def _python() -> str:
    m = (_cfg().get("machine") or {})
    for cand in ((m.get("platforms") or {}).get("macos") or {}).get("python"), m.get("python"):
        if cand and Path(cand).is_file():
            return cand
    return sys.executable


def _sender(*args: str, timeout: int = 90) -> dict:
    script = nw() / "scripts" / "sender.py"
    if not script.is_file():
        raise FlashError("找不到 news-workflow/scripts/sender.py")
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1"}
    try:
        p = subprocess.run([_python(), "-B", str(script), *args], capture_output=True, text=True, encoding="utf-8",
                           timeout=timeout, env=env, cwd=str(script.parent))
    except subprocess.TimeoutExpired:
        raise FlashError("发送脚本超时。这一步可能已经发出也可能没有，先在下面的记录里核对，不要直接重试。")
    try:
        out = json.loads(p.stdout)
    except json.JSONDecodeError:
        tail = (p.stderr or p.stdout or "").strip().splitlines()
        raise FlashError("发送脚本没有返回结果：" + (tail[-1] if tail else f"退出码 {p.returncode}"))
    return out if isinstance(out, dict) else {"ok": False, "error": "发送脚本返回了意外的内容"}


def _normalize(text: str) -> str:
    text = text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    return "\n".join(line.rstrip() for line in text.split("\n")).strip("\n") + "\n"


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _title(raw: str) -> str:
    return re.sub(r"^#+\s*", "", raw or "").replace("【今日八卦】", "").strip()


def _now() -> str:
    # 与 sender.py 一致，统一记北京时间
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


# ---------------------------------------------------------------- 读
def _state(stage: str, latest: int, approvals: list, sends: list, tg: dict) -> tuple[str, str]:
    """→ (状态键, 一句话)。按最新版本看走到哪一步；发布看整个事件。"""
    real = [s for s in sends if not s["is_test"]]
    if any(s["status"] in UNSURE for s in real):
        return "unsure", "有一次发送结果未知，先核对群里有没有收到"
    pub, r1, r2 = (tg.get(k, {}).get("id") for k in ("publish", "first_review", "second_review"))
    if any(s["target_id"] == pub and s["status"] == ACCEPTED for s in real):
        return "published", "已发八卦群"
    if any(a["kind"] == "reject" for a in approvals):
        return "rejected", "已定为不发"
    cur = [s for s in real if s["version"] == latest]
    failed = next((s for s in cur if s["status"] in ("rejected", "not_delivered")), None)
    if failed:
        return "failed", "上一次发送没成功"
    if stage == "facts":
        if any(a["kind"] == "archive_only" for a in approvals):
            return "archived", "事实稿，仅入库不转发"
        return "facts", "事实稿，等你给思路后写成完整稿"
    if any(s["target_id"] == r2 and s["status"] == ACCEPTED for s in cur):
        return "wait_publish", "二审已转，等你发八卦群"
    if any(s["target_id"] == r1 and s["status"] == ACCEPTED for s in cur):
        return "wait_second", "初审预览已发，等你转二审"
    return "wait_preview", "已定稿，等你发初审预览"


WAITING = ("wait_preview", "wait_second", "wait_publish", "failed", "unsure")


def listing(limit: int = 60) -> dict:
    tg = targets()
    try:
        conn = _db()
    except FlashError as e:
        return {"available": False, "reason": e.message, "items": [], "targets": tg}
    try:
        events = conn.execute("SELECT * FROM events ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        items = []
        floor = (datetime.now() - timedelta(days=14)).date().isoformat()  # 更早还没走完的算搁置，不再提醒
        for ev in events:
            eid = ev["event_id"]
            vers = conn.execute("SELECT version,sha256,content_stage,created_at FROM versions WHERE event_id=? ORDER BY version", (eid,)).fetchall()
            if not vers:
                continue
            last = vers[-1]
            approvals = [dict(r) for r in conn.execute("SELECT kind,version FROM approvals WHERE event_id=?", (eid,))]
            sends = [dict(r) for r in conn.execute("SELECT version,target_id,is_test,status FROM sends WHERE event_id=?", (eid,))]
            key, text = _state(last["content_stage"], last["version"], approvals, sends, tg)
            items.append({"id": eid, "title": _title(ev["title"]), "column": ev["column_name"], "created_at": ev["created_at"],
                          "version": last["version"], "updated_at": last["created_at"], "stage": last["content_stage"],
                          "state": key, "state_text": text,
                          "waiting": key in WAITING and last["created_at"][:10] >= floor})
        todo, linked = _todo(conn)
        return {"available": True, "items": items, "targets": tg, "todo": todo, "linked": linked}
    finally:
        conn.close()


def _todo(conn) -> tuple[list[dict], dict]:
    """线索定了「快讯」的：→（台账里还找不到稿件的，等写稿；已经有稿件的 {线索键: 事件编号}）。按事件键或来源链接对应。"""
    try:
        import radar
        triage = radar._load_triage()["events"]
    except Exception:  # noqa: BLE001
        return [], {}
    have = {r[0] for r in conn.execute("SELECT event_id FROM versions")}
    keys = {r[0]: r[1] for r in conn.execute("SELECT event_key, event_id FROM candidate_event_keys")}
    urls = {}
    for r in conn.execute("SELECT canonical_url, original_url, event_id FROM candidate_sources"):
        urls.update({u.rstrip("/"): r[2] for u in r[:2] if u})
    out, linked = [], {}
    for key, rec in triage.items():
        if "快讯" not in (rec.get("dests") or []):
            continue
        eid = keys.get(key) or next((urls[u] for u in (str(s.get("url", "")).rstrip("/") for s in rec.get("sources") or []) if u in urls), None)
        if eid:
            if eid in have:  # 只登记了来源、还没冻结过稿件的，页面上仍按「还没有稿」处理
                linked[key] = eid
            continue
        out.append({"key": key, "title": rec.get("title", ""), "idea": rec.get("idea", ""), "date": rec.get("date", ""),
                    "category": rec.get("category", ""), "event_date": rec.get("event_date", ""), "ids": rec.get("ids") or [],
                    "sources": rec.get("sources") or [], "decided_at": rec.get("decided_at", "")})
    out.sort(key=lambda r: r["decided_at"], reverse=True)
    return out, linked


def _check_id(eid: str) -> str:
    if not EVENT_RE.match(eid or ""):
        raise KeyError(eid)
    return eid


def detail(eid: str) -> dict:
    _check_id(eid)
    tg = targets()
    conn = _db()
    try:
        ev = conn.execute("SELECT * FROM events WHERE event_id=?", (eid,)).fetchone()
        if not ev:
            raise KeyError(eid)
        vers = [dict(r) for r in conn.execute("SELECT version,sha256,content_stage,created_at,bytes,editorial_brief FROM versions WHERE event_id=? ORDER BY version", (eid,))]
        approvals = [dict(r) for r in conn.execute("SELECT id,version,kind,approved_at,source,evidence FROM approvals WHERE event_id=? ORDER BY id", (eid,))]
        sends = [dict(r) for r in conn.execute("SELECT id,version,target_id,is_test,status,errcode,note,attempts,updated_at FROM sends WHERE event_id=? ORDER BY id", (eid,))]
        # 初审群重复发送时，之前几次的记录归档在 sends_repeated（台账还没升级时没有这张表）
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sends_repeated'").fetchone():
            old = [dict(r) for r in conn.execute("SELECT send_id AS id,version,target_id,is_test,status,errcode,note,attempts,updated_at FROM sends_repeated WHERE event_id=? ORDER BY id", (eid,))]
            sends = sorted(old + sends, key=lambda s: s["updated_at"])
    finally:
        conn.close()
    if not vers:
        raise KeyError(eid)
    last = vers[-1]
    d = nw() / "drafts" / eid / f"v{last['version']}"
    try:
        body = (d / "body.md").read_text(encoding="utf-8")
    except OSError:
        body = ""
    intact = bool(body) and _sha(body) == last["sha256"]
    try:
        sizes = json.loads(last["bytes"] or "{}")
    except json.JSONDecodeError:
        sizes = {}
    try:
        brief = json.loads(last["editorial_brief"] or "null")
    except json.JSONDecodeError:
        brief = None
    key, text = _state(last["content_stage"], last["version"], approvals, sends, tg)
    # 下一步该做什么：按最新版本已被接口接受的发送来定，发送失败不改变这一步
    ok = {x["target_id"] for x in sends if x["version"] == last["version"] and not x["is_test"] and x["status"] == ACCEPTED}
    nxt = None
    if key not in ("published", "rejected", "unsure") and last["content_stage"] == "editorial":
        nxt = "publish" if tg.get("second_review", {}).get("id") in ok else "second" if tg.get("first_review", {}).get("id") in ok else "preview"
    names = {t["id"]: t["name"] for t in tg.values()}
    for s in sends:
        s["target_name"] = names.get(s["target_id"], s["target_id"])
    # 审稿台：有没有打开的可改稿，和基准版本比有没有改动
    wd = workdesk() / f"{eid}.md"
    desk = {"open": wd.is_file(), "text": "", "dirty": False, "base_version": None}
    if desk["open"]:
        desk["text"] = wd.read_text(encoding="utf-8-sig")
        try:
            st = json.loads((workdesk() / ".state.json").read_text(encoding="utf-8")).get(eid) or {}
        except (OSError, json.JSONDecodeError):
            st = {}
        desk["base_version"] = st.get("base_version")
        desk["dirty"] = _sha(_normalize(desk["text"])) != st.get("sha256")
    return {
        "id": eid, "title": _title(ev["title"]), "column": ev["column_name"], "created_at": ev["created_at"],
        "version": last["version"], "sha8": last["sha256"][:8], "stage": last["content_stage"], "frozen_at": last["created_at"],
        "body": body, "intact": intact, "bytes": sizes, "limit": int(_cfg().get("max_content_utf8_bytes") or 4096),
        "direction": (brief or {}).get("user_direction", "") if isinstance(brief, dict) else "",
        "versions": [{"version": v["version"], "sha8": v["sha256"][:8], "stage": v["content_stage"], "created_at": v["created_at"]} for v in vers],
        "approvals": approvals, "sends": sends, "state": key, "state_text": text, "next": nxt, "targets": tg, "desk": desk,
    }


# ---------------------------------------------------------------- 写（全部经 sender.py）
def _guard(eid: str, version, sha8: str) -> dict:
    """动作必须针对当前最新版本，且带对校验码；页面过期时拒绝。"""
    d = detail(eid)
    if int(version or 0) != d["version"] or str(sha8 or "") != d["sha8"]:
        raise FlashError(f"这条快讯已经有新版本 v{d['version']}（{d['sha8']}），页面上的是旧的。刷新后再操作。")
    if not d["intact"]:
        raise FlashError("冻结稿正文和登记的校验码对不上，没有执行。")
    return d


def _fail(out: dict, what: str) -> FlashError:
    errs = out.get("errors")
    msg = out.get("error") or ("；".join(map(str, errs)) if errs else "") or out.get("errmsg") or f"状态 {out.get('status')}"
    return FlashError(f"{what}没成功：{msg}", {"errors": errs or []})


def _approve(d: dict, kind: str, label: str, extra: str = "") -> None:
    if any(a["kind"] == kind and a["version"] == d["version"] for a in d["approvals"]):
        return
    now = _now()
    evidence = f"{now} 本人在专项分析工作台点击「{label}」并确认 {d['id']} v{d['version']}（{d['sha8']}）{extra}"
    out = _sender("approve", "--event", d["id"], "--version", str(d["version"]), "--kind", kind, "--approver", APPROVER,
                  "--source", SOURCE, "--approved-at", now, "--evidence", evidence)
    if not out.get("ok"):
        raise _fail(out, f"登记「{label}」")


def _send(d: dict, role: str, label: str, preview: bool = False, again: bool = False) -> dict:
    t = d["targets"].get(role) or {}
    if not t.get("id"):
        raise FlashError("config.json 里没有配置这个群")
    args = ["send", "--event", d["id"], "--version", str(d["version"]), "--target", t["id"],
            "--evidence", f"{_now()} 本人在专项分析工作台点击「{label}」，发往「{t['name']}」"]
    if preview:
        args.append("--preview")
    mine = [x["status"] for x in d["sends"] if x["target_id"] == t["id"] and x["version"] == d["version"] and not x["is_test"]]
    if any(s in ("rejected", "not_delivered") for s in mine):
        args.append("--retry")  # 上次确定没发出去，本人再次点击即为确认重试；次数上限由 sender 把关
    elif again and ACCEPTED in mine:
        args.append("--again")  # 上次已发成功，本人要再发一次；sender 只允许初审群和二审群
    out = _sender(*args)
    if out.get("status") != ACCEPTED:
        raise _fail(out, f"发到「{t['name']}」")
    return out


def act(eid: str, action: str, b: dict) -> dict:
    _check_id(eid)
    with _LOCK:
        if action == "open":  # 把最新版本放进审稿台供修改；已有未定稿修改时 sender 会拒绝覆盖
            out = _sender("workdesk-open", "--event", eid)
            if not out.get("ok"):
                raise _fail(out, "打开改稿")
            return {"ok": True, "detail": detail(eid)}
        if action == "save":  # 只写 审稿台/<事件>.md，不产生新版本
            wd = workdesk() / f"{eid}.md"
            if not wd.is_file():
                raise FlashError("还没有打开改稿")
            text = str(b.get("text", ""))
            if not text.strip():
                raise FlashError("正文不能为空")
            tmp = wd.with_suffix(".md.tmp")
            tmp.write_text(_normalize(text), encoding="utf-8")
            os.replace(tmp, wd)
            return {"ok": True, "detail": detail(eid)}
        if action == "freeze":  # 审稿台 → 新版本；格式不合规时 sender 返回 errors，不冻结
            out = _sender("workdesk-freeze", "--event", eid)
            if not out.get("ok"):
                raise _fail(out, "定稿")
            return {"ok": True, "changed": bool(out.get("changed")), "version": out.get("version"), "diff": out.get("diff") or [], "detail": detail(eid)}
        d = _guard(eid, b.get("version"), b.get("sha8"))
        if d["stage"] != "editorial" and action in ("preview", "second", "publish"):
            raise FlashError("这一版不是完整稿（事实稿或历史旧稿），不能预览、转二审或发布。")
        if action == "preview":
            out = _send(d, "first_review", "发初审预览", preview=True, again=b.get("again") is True)
        elif action == "second":
            _approve(d, "to_second_review", "转二审")
            out = _send(d, "second_review", "转二审", again=b.get("again") is True)
        elif action == "publish":
            pub = d["targets"].get("publish") or {}
            if str(b.get("group", "")) != str(pub.get("name")):
                raise FlashError("没有收到发布群的确认，未发送。")
            _approve(d, "publish", "发八卦群", f"发至「{pub['name']}」")
            out = _send(d, "publish", "发八卦群")
        elif action == "reject":
            _approve(d, "reject", "不发")
            out = {"ok": True}
        else:
            raise KeyError(action)
        return {"ok": True, "send_id": out.get("send_id"), "bytes": out.get("bytes"), "detail": detail(eid)}


# ---------------------------------------------------------------- 快讯撰写页的 Agent 对话（acp.py 调用）
def agent_write_allowed(path: Path) -> tuple[bool, str]:
    """快讯对话经网站代写文件的范围：审稿台里某条快讯的可改稿，或 news-workflow/runs/manual/ 下的核验记录。"""
    try:
        rp = path.resolve()
    except OSError:
        return False, "路径无效"
    if rp.parent == workdesk().resolve() and rp.suffix == ".md" and EVENT_RE.match(rp.stem):
        return True, ""
    manual = (nw() / "runs" / "manual").resolve()
    if manual in rp.parents:
        return True, ""
    return False, "快讯对话只代写 审稿台/<事件编号>.md 和 news-workflow/runs/manual/ 下的文件；冻结稿由 sender.py 生成"


def agent_preface(eid: str) -> str:
    root = reports.PROJECT_ROOT
    lines = [
        "【工作台上下文】你正在「一站式分析工作台」的快讯撰写页里协助写、改一条赛道快讯。",
        f"- 项目根目录：{root}（请遵守其中 AGENTS.md、news-workflow/AGENTS.md 与 .agents/skills/sector-news-publishing/SKILL.md）。",
    ]
    if EVENT_RE.match(eid or ""):
        lines += [
            f"- 当前快讯的事件编号：{eid}。可改稿是 {workdesk() / (eid + '.md')}；这个文件不存在时，先运行 "
            f"`python3 news-workflow/scripts/sender.py workdesk-open --event {eid}` 再改。",
            "- 改稿只改这份可改稿并保存，不要自己冻结新版本：本人会在页面上看过后点「发初审群」，页面那时才定稿。",
        ]
    else:
        lines += [
            "- 这条线索还没有稿件。按技能流程查重、核验一手源，写成完整稿（stage=editorial），登记来源并冻结第一版；"
            "editorial-brief 的 source 填 workbench。冻结后页面会自动显示这份稿。",
        ]
    lines += [
        "- 不要向任何群发送，也不要登记审批：不运行 sender.py 的 send、approve、resolve。初审群、二审群、八卦群都只由本人在页面上按顺序点按钮发出。",
        "- 页面随消息附带的「当前文稿」是本人此刻在页面上看到的文字，可能含还没保存的修改，以它为准。",
        "- 事实、日期、数据须核对一手源，核验失败保留缺口，不编造。",
        "- 思考过程（thinking）与进度说明请一律用简体中文书写；动手前先用一句中文说明接下来要做什么。",
    ]
    return "\n".join(lines)
