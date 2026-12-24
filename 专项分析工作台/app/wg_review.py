"""《每周一游》审稿：逐页看实习生交来的某一轮稿，在画面上记讨论要点，和上一轮同页对比，标记讨论过、通过、已交付。

修改意见由本人当面跟实习生讨论，工作台不生成意见单、不往交稿处写任何东西、不发消息；要点只给本人自己看。
- 入口：GET  /api/weekly-game/<id>/review[?n=轮次]      审稿页要的全部数据（不带 n 取最新一轮）
        POST /api/weekly-game/<id>/review  {action, n, …}  action 见 act()
- 审稿记录存 <期目录>/.workbench/review.json，按轮次分开：状态（open 待审 / returned 已讨论，等下一轮 / approved 已通过）、
  这一轮的要点、对上一轮要点的勾选（done 已改 / todo 没改）。工作台数据，不是交付物，不手改。
- 要点只能记在最新一轮、且这一轮还是「待审」时；标了讨论过或通过后要改，先点「重新打开」。
- 页面：从演示稿 index.html 里 class 含 slide 的 <section> 读出页码、data-page-id、data-title；
  有 slides/NN.html 就逐页单独显示，没有就用 index.html?page=N（模板的 deck.js 认这个参数）。
  「这页改没改」按 index.html 里该页 <section> 的源码和上一轮同一页（先按 page-id，再按页码）比，图片换了同名文件看不出来。
- 「通过」即交付（本人 12-21 定）：记下通过，同时在 90_本期交付/ 新建 00_交付记录.json（已有就不动），期次随之显示已交付。
  工作台自己写的这份记录（source=wg_review，且没有交付 PPTX）可以经「重新打开」撤回；12-21 之前只点了通过的轮次仍可点「标记已交付」。
"""
from __future__ import annotations

import hashlib
import html as htmlmod
import json
import os
import re
import secrets
import threading
from datetime import datetime
from pathlib import Path

import weekly_game

STORE = ".workbench/review.json"
LOCK = threading.Lock()
STATUS_LABEL = {"open": "待审", "returned": "已讨论", "approved": "已通过"}
MAX_TEXT = 2000

SECTION_RE = re.compile(r"<section\b([^>]*)>", re.I)
ATTR_RE = re.compile(r'([\w-]+)\s*=\s*"([^"]*)"')


class ReviewError(ValueError):
    pass


# ---------------------------------------------------------------- 存储
def _store(folder: Path) -> Path:
    return folder / STORE


def _load(folder: Path) -> dict:
    try:
        data = json.loads(_store(folder).read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {"rounds": {}}
    except (OSError, json.JSONDecodeError):
        return {"rounds": {}}


def _save(folder: Path, data: dict) -> None:
    p = _store(folder)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".review-{secrets.token_hex(4)}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


def _rec(data: dict, n: int) -> dict:
    r = data.setdefault("rounds", {}).setdefault(str(n), {})
    r.setdefault("status", "open")
    r.setdefault("comments", [])
    r.setdefault("checks", {})
    return r


def round_status(folder: Path, n: int) -> str:
    """给 weekly_game._describe 用：这一轮的审稿状态，没记录就是 open。"""
    return str(_load(folder).get("rounds", {}).get(str(n), {}).get("status") or "open")


def _now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


# ---------------------------------------------------------------- 页面
def _read(p: Path) -> str:
    try:
        return p.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _pages(folder: Path, rnd: dict) -> list[dict]:
    """这一轮演示稿的页：[{no, pid, title, rel, sig}]。rel 是期目录内的相对路径（可带 ?page=N）。"""
    deck = rnd.get("deck")
    if not deck:
        return []
    index = folder / deck["rel"]
    base = index.parent
    src = _read(index)
    starts = []
    for m in SECTION_RE.finditer(src):
        attrs = dict(ATTR_RE.findall(m.group(1)))
        if "slide" in attrs.get("class", "").split():
            starts.append((m.start(), attrs))
    slides_dir = base / "slides"
    files = sorted([p for p in slides_dir.glob("*.html") if p.stem.isdigit()], key=lambda p: int(p.stem)) if slides_dir.is_dir() else []
    count = len(starts) or len(files) or int(deck.get("slides") or 0)
    out = []
    for i in range(count):
        attrs = starts[i][1] if i < len(starts) else {}
        if i < len(starts):
            end = starts[i + 1][0] if i + 1 < len(starts) else len(src)
            chunk = src[starts[i][0]:end]
        elif i < len(files):
            chunk = _read(files[i])
        else:
            chunk = ""
        if i < len(files) and (len(files) == count or not starts):
            rel = files[i].relative_to(folder).as_posix()
        else:
            rel = f"{deck['rel']}?page={i + 1}"
        title = htmlmod.unescape(attrs.get("data-title", "")).strip()
        # view：审稿页显示用，整份 index.html 定位到这一页（单页 slides/NN.html 缺 index 里的排版脚本，词云会乱）
        view = f"{deck['rel']}?page={i + 1}" if i < len(starts) else rel
        out.append({"no": i + 1, "pid": attrs.get("data-page-id", "") or f"P{i + 1:02d}", "title": title,
                    "rel": rel, "view": view, "sig": hashlib.sha1(re.sub(r"\s+", " ", chunk).encode("utf-8")).hexdigest() if chunk else ""})
    return out


def _match(prev: list[dict], page: dict) -> dict | None:
    for p in prev:
        if page["pid"] and p["pid"] == page["pid"]:
            return p
    return prev[page["no"] - 1] if page["no"] <= len(prev) else None


def _round(desc: dict, n: int) -> dict:
    r = next((x for x in desc["rounds"] if x["n"] == n), None)
    if not r:
        raise KeyError(f"第 {n} 轮")
    return r


def _page_label(pages: list[dict], no) -> str:
    if not no:
        return "整份稿"
    p = pages[no - 1] if 0 < no <= len(pages) else None
    if not p:
        return f"第 {no} 页"
    return f"P{no:02d}" + (f" {p['title']}" if p["title"] else "")


# ---------------------------------------------------------------- 读
def state(gid: str, n: int | None = None) -> dict:
    folder, desc = weekly_game.find(gid)
    if not desc["rounds"]:
        raise ReviewError("这一期还没有收稿，先上传实习生的稿件")
    latest = desc["rounds"][-1]["n"]
    n = n or latest
    rnd = _round(desc, n)
    data = _load(folder)
    rec = _rec(data, n)
    pages = _pages(folder, rnd)
    prev_round = next((x for x in reversed(desc["rounds"]) if x["n"] < n), None)
    prev_pages = _pages(folder, prev_round) if prev_round else []
    for p in pages:
        m = _match(prev_pages, p) if prev_pages else None
        p["prev_no"] = m["no"] if m else None
        p["prev_rel"] = m["rel"] if m else None
        p["prev_view"] = m["view"] if m else None
        p["changed"] = None if not prev_pages else (True if not m else m["sig"] != p["sig"])
    for c in rec["comments"]:
        c["label"] = _page_label(pages, c.get("page"))
    prev = None
    if prev_round:
        prec = _rec(data, prev_round["n"])
        items = []
        for c in prec["comments"]:
            item = dict(c)
            item["label"] = _page_label(prev_pages, c.get("page"))
            item["check"] = rec["checks"].get(c["id"], "")
            # 上一轮这页在本轮对应的页，以及那页有没有改
            cur = None
            if c.get("page") and 0 < c["page"] <= len(prev_pages):
                pp = prev_pages[c["page"] - 1]
                cur = next((p for p in pages if (pp["pid"] and p["pid"] == pp["pid"])), None) or \
                    (pages[c["page"] - 1] if c["page"] <= len(pages) else None)
            item["now_page"] = cur["no"] if cur else None
            item["page_changed"] = cur["changed"] if cur else None
            items.append(item)
        prev = {"n": prev_round["n"], "status": prec["status"], "comments": items}
    rounds = []
    for x in desc["rounds"]:
        st = _rec(data, x["n"])["status"] if str(x["n"]) in data.get("rounds", {}) else "open"
        rounds.append({"n": x["n"], "at": x["at"], "status": st, "status_label": STATUS_LABEL[st],
                       "backfill": x.get("backfill", False)})
    delivered = (folder / "90_本期交付" / "00_交付记录.json").is_file() or bool(desc["pptx"])
    undo = n == latest and _own_delivery(folder, desc) is not None
    return {
        "issue": {k: desc[k] for k in ("id", "issue", "name", "title", "week_label", "status", "status_label")},
        "rounds": rounds,
        "round": {"n": n, "at": rnd["at"], "source": rnd["source"], "note": rnd["note"], "files": rnd["files"],
                  "status": rec["status"], "status_label": STATUS_LABEL[rec["status"]], "decided_at": rec.get("decided_at", ""),
                  "copy": rnd.get("copy"), "has_deck": bool(rnd.get("deck")), "checks": rnd.get("checks") or [],
                  "pdf": rnd["pdf"][0]["rel"] if rnd.get("pdf") else None},
        "latest": n == latest, "editable": n == latest and rec["status"] == "open" and not delivered,
        "delivered": delivered, "undo_deliver": undo,
        "pages": pages, "comments": rec["comments"], "prev": prev,
    }


# ---------------------------------------------------------------- 写
def _write_delivery(folder: Path, n: int, rnd: dict) -> None:
    dest = folder / "90_本期交付" / "00_交付记录.json"
    if dest.exists():
        return
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps({
        "delivered": True, "source": "wg_review",
        "note": f"本人在工作台审稿页点了通过，以第 {n} 轮收稿为准（{rnd['rel']}/）。",
        "recorded_at": datetime.now().strftime("%Y-%m-%d"), "round": n,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _own_delivery(folder: Path, desc: dict) -> Path | None:
    """工作台审稿页自己写的交付记录（可撤回）；有交付 PPTX 或记录不是审稿页写的就返回 None。"""
    p = folder / "90_本期交付" / "00_交付记录.json"
    if desc.get("pptx") or not p.is_file():
        return None
    try:
        rec = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if rec.get("source") == "wg_review" or "在工作台审稿页标记已交付" in str(rec.get("note", "")):
        return p
    return None


def _clip01(v) -> float | None:
    if v is None or v == "":
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        raise ReviewError("位置不对")
    return round(min(1.0, max(0.0, f)), 4)


def act(gid: str, body: dict) -> dict:
    action = str(body.get("action") or "")
    try:
        n = int(body.get("n") or 0)
    except (TypeError, ValueError):
        raise ReviewError("轮次应为整数")
    with LOCK:
        folder, desc = weekly_game.find(gid)
        if not desc["rounds"]:
            raise ReviewError("这一期还没有收稿")
        latest = desc["rounds"][-1]["n"]
        n = n or latest
        rnd = _round(desc, n)
        data = _load(folder)
        rec = _rec(data, n)
        delivered = (folder / "90_本期交付" / "00_交付记录.json").is_file() or bool(desc["pptx"])
        result: dict = {}

        def need_open():
            if n != latest:
                raise ReviewError(f"只能在最新一轮（第 {latest} 轮）上记要点")
            if delivered:
                raise ReviewError("这一期已经交付，不再改审稿记录")
            if rec["status"] != "open":
                raise ReviewError(f"第 {n} 轮{STATUS_LABEL[rec['status']]}，要改先点「重新打开」")

        if action == "add":
            need_open()
            text = str(body.get("text") or "").strip()
            if not text:
                raise ReviewError("要点没写内容")
            page = body.get("page")
            page = int(page) if page not in (None, "", 0) else None
            npages = len(_pages(folder, rnd))
            if page is not None and not 1 <= page <= max(npages, 1):
                raise ReviewError("页码超出范围")
            x, y = _clip01(body.get("x")), _clip01(body.get("y"))
            c = {"id": secrets.token_hex(4), "page": page, "x": x if page else None, "y": y if page else None,
                 "text": text[:MAX_TEXT], "at": _now()}
            quote = str(body.get("quote") or "").strip()
            if quote:
                c["quote"] = quote[:500]
                c["doc"] = "copy"
            rec["comments"].append(c)
            result["comment"] = c
        elif action in ("edit", "delete"):
            need_open()
            cid = str(body.get("id") or "")
            c = next((x for x in rec["comments"] if x["id"] == cid), None)
            if not c:
                raise KeyError("这条要点")
            if action == "delete":
                rec["comments"].remove(c)
            else:
                text = str(body.get("text") or "").strip()
                if not text:
                    raise ReviewError("要点没写内容")
                c["text"] = text[:MAX_TEXT]
                c["edited"] = _now()
        elif action == "check":
            need_open()
            cid, val = str(body.get("id") or ""), str(body.get("check") or "")
            if val not in ("done", "todo", ""):
                raise ReviewError("勾选值不对")
            if val:
                rec["checks"][cid] = val
            else:
                rec["checks"].pop(cid, None)
        elif action == "return":
            # 当面讨论过了，等实习生交下一轮
            need_open()
            rec["status"] = "returned"
            rec["decided_at"] = _now()
        elif action == "approve":
            # 通过即交付（本人 12-21 定）
            need_open()
            rec["status"] = "approved"
            rec["decided_at"] = _now()
            _write_delivery(folder, n, rnd)
        elif action == "reopen":
            if n != latest:
                raise ReviewError(f"只能重新打开最新一轮（第 {latest} 轮）")
            if delivered:
                own = _own_delivery(folder, desc)
                if own is None:
                    raise ReviewError("这一期已经交付，不能重新打开")
                own.unlink()  # 只撤回工作台审稿页自己写的交付记录
            rec["status"] = "open"
            rec.pop("decided_at", None)
        elif action == "deliver":
            if rec["status"] != "approved":
                raise ReviewError("先点「通过」，再标记已交付")
            _write_delivery(folder, n, rnd)
        else:
            raise ReviewError("未知操作")
        _save(folder, data)
    return result
