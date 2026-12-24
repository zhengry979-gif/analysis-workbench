"""信息库入库与周报选稿。

- 入库：把已获「转二审／发八卦群／收录」审批的完整稿写进 信息库/第N期_起-止.md（按事件日期归期），同一事件同一版本已在库时只更新发布状态；
  同时在 news-workflow/data/审核台账.md 末尾追加一条记录。
- 周报选稿：本人在工作台选定本期每赛道的深度／快讯（每赛道最多 4 条），记在 news-workflow/data/workbench_picks.json；
  「回填信息库」把入选状态写回当期信息库文件里对应条目、索引表和「周报人工筛选」一节。
- 两类写入都分两步：plan 只算出改动并返回差异，apply 必须带回 plan 时文件的校验值，文件其间被改过就拒绝；
  写入前把原文件另存到 信息库/.workbench/history/。本模块不发群、不写发送台账。
"""
from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import flash
import reports

TZ = timezone(timedelta(hours=8))
COLUMNS = ("AI 游戏引擎", "AI 游戏")
TYPES = ("深度", "快讯")
MAX_PER_COLUMN = 4
FILE_RE = re.compile(r"^第(\d+)期_(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.md$")
KIND_LABEL = {"to_second_review": "转二审", "publish": "发布", "archive": "收录"}
SRC_LABEL = {"workbench": "专项分析工作台", "chatgpt": "ChatGPT", "antigravity": "Antigravity", "claude": "Claude"}
_LOCK = threading.Lock()


class InfoError(Exception):
    pass


def lib() -> Path:
    return reports.reports_root().parent / "信息库"


def _now() -> str:
    return datetime.now(TZ).isoformat(timespec="seconds")


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _files() -> list[dict]:
    out = []
    if lib().is_dir():
        for p in lib().iterdir():
            m = FILE_RE.match(p.name)
            if m:
                start = date(int(m.group(2)), int(m.group(3)), int(m.group(4)))
                out.append({"no": int(m.group(1)), "start": start, "end": start + timedelta(days=6), "path": p})
    return sorted(out, key=lambda f: f["start"])


def issue_for(d: date) -> dict:
    """事件日期落在哪一期（周五至周四）。文件不存在时按已有期号推算。"""
    start = d - timedelta(days=(d.weekday() - 4) % 7)
    files = _files()
    hit = next((f for f in files if f["start"] == start), None)
    if hit:
        return {**hit, "exists": True}
    if not files:
        raise InfoError("信息库里还没有任何一期，无法推算期号。先在 信息库/ 里放入第一期文件（第N期_YYYY.MM.DD-MM.DD.md）")
    ref = files[-1]
    no = ref["no"] + (start - ref["start"]).days // 7
    end = start + timedelta(days=6)
    name = f"第{no}期_{start:%Y.%m.%d}-{end:%m.%d}.md"
    return {"no": no, "start": start, "end": end, "path": lib() / name, "exists": False}


def issue_by_no(no: int) -> dict:
    hit = next((f for f in _files() if f["no"] == no), None)
    if hit:
        return {**hit, "exists": True}
    cur = issue_for(date.today())
    start = cur["start"] + timedelta(days=7 * (no - cur["no"]))
    return issue_for(start)


def _skeleton(iss: dict) -> str:
    return (f"# 第{iss['no']}期资讯库｜{iss['start']:%Y.%m.%d}–{iss['end']:%Y.%m.%d}\n\n"
            "状态：尚无入库资讯。周期按常规周五至周四设定。\n\n## 通过资讯索引\n\n"
            "| 标题 | 栏目 | 事件日期 | 来源 | 通过时间 | 周报入选 |\n| --- | --- | --- | --- | --- | --- |\n\n"
            "## 周报人工筛选\n\n- 深度／快讯合计，每赛道不超过 4 条；本周期周报尚未选定。\n")


def parse(text: str) -> list[dict]:
    """条目 = 二级标题后紧跟「- 栏目：」的一节（归档正文里的【今日八卦】标题不算）。"""
    lines = text.split("\n")
    heads = [i for i, l in enumerate(lines) if l.startswith("## ")]
    out = []
    for n, i in enumerate(heads):
        nxt = next((k for k in range(i + 1, min(i + 4, len(lines))) if lines[k].strip()), None)
        if nxt is None or not lines[nxt].startswith("- 栏目："):
            continue
        end = next((h for h in heads[n + 1:] if any(lines[k].startswith("- 栏目：") for k in range(h + 1, min(h + 4, len(lines))) if lines[k].strip())), len(lines))
        block = lines[i:end]
        get = lambda key: next(((i + k, l) for k, l in enumerate(block) if l.startswith(f"- {key}：")), (None, ""))  # noqa: E731
        m = re.search(r"`([a-z0-9_]{3,80})` v(\d+)", get("稿件")[1])
        col = re.match(r"- 栏目：([^。]+)。", get("栏目")[1])
        wi, wl = get("周报入选")
        pi, pl = get("发布状态")
        ti, _ = get("时间")
        out.append({"title": lines[i][3:].strip(), "start": i, "end": end, "column": col.group(1) if col else "",
                    "event_id": m.group(1) if m else None, "version": int(m.group(2)) if m else None,
                    "weekly_line": wi, "weekly": wl[len("- 周报入选："):].rstrip("。") if wl else "",
                    "publish_line": pi, "publish": pl[len("- 发布状态："):] if pl else "", "time_line": ti})
    return out


def _diff(old: str, new: str, name: str) -> list[str]:
    return list(difflib.unified_diff(old.splitlines(), new.splitlines(), f"{name}（现在）", f"{name}（写入后）", lineterm="", n=1))[:400]


def _write(path: Path, old: str, new: str) -> None:
    if path.exists():
        hist = lib() / ".workbench" / "history"
        hist.mkdir(parents=True, exist_ok=True)
        (hist / f"{path.name}.{datetime.now(TZ):%Y%m%d-%H%M%S}.md").write_text(old, encoding="utf-8")
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(new, encoding="utf-8")
    os.replace(tmp, path)


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


# ---------------------------------------------------------------- 入库
def _publish_text(d: dict) -> tuple[str, str]:
    """→ (发布状态整句, 索引用的短状态)"""
    tg = d["targets"]
    ok = [s for s in d["sends"] if not s["is_test"] and s["status"] == "api_accepted" and s["version"] == d["version"]]
    pub = next((s for s in ok if s["target_id"] == tg.get("publish", {}).get("id")), None)
    r2 = next((s for s in ok if s["target_id"] == tg.get("second_review", {}).get("id")), None)
    size = lambda s: d["bytes"].get(s["target_id"])  # noqa: E731
    if pub:
        t = (f"已发布。机器人已向发布群「{pub['target_name']}」（`{pub['target_id']}`）提交 v{d['version']} 冻结正文原样"
             f"（`send_id={pub['id']}`，`api_accepted`，`errcode=0`，`{size(pub)}` UTF-8 字节；手机端显示待本人核验）")
        if r2:
            t += f"；二审提交记录 `send_id={r2['id']}` 保留"
        return t + "。", "已发布"
    if r2:
        return (f"二审中。机器人已向二审群「{r2['target_name']}」（`{r2['target_id']}`）提交 v{d['version']}"
                f"（`send_id={r2['id']}`，`api_accepted`）；尚未发布。"), "二审中"
    return "不发布（仅收录）。", "不发布"


def _t(ts: str) -> str:
    """台账时间统一成东八区写法。"""
    try:
        return datetime.fromisoformat(ts).astimezone(TZ).isoformat(timespec="seconds")
    except (TypeError, ValueError):
        return str(ts)


def _sources(body: str) -> list[tuple[str, str]]:
    line = next((l for l in reversed(body.splitlines()) if l.startswith("**来源**")), "")
    return re.findall(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", line)


def _guess_date(eid: str) -> str:
    m = re.search(r"_(\d{4})(\d{2})(\d{2})$", eid)
    return f"{m.group(1)}-{m.group(2)}-{m.group(3)}" if m else ""


def archive_plan(eid: str, subject: str = "", event_date: str = "") -> dict:
    d = flash.detail(eid)
    ok_kinds = [a for a in d["approvals"] if a["version"] == d["version"] and a["kind"] in KIND_LABEL]
    if d["stage"] != "editorial" or not ok_kinds:
        raise InfoError("入库要求当前版本是完整稿，并且已有你的「转二审」「发八卦群」或「收录」。")
    if not d["intact"]:
        raise InfoError("冻结稿正文和登记的校验码对不上，没有入库。")
    event_date = (event_date or _guess_date(eid)).strip()
    try:
        ed = date.fromisoformat(event_date)
    except ValueError:
        raise InfoError("事件日期要写成 2026-12-04 这样")
    iss = issue_for(ed)
    path = iss["path"]
    old = _read(path)
    base = old if iss["exists"] else _skeleton(iss)
    entries = parse(base)
    now = _now()
    pub_text, pub_short = _publish_text(d)
    hit = next((e for e in entries if e["event_id"] == eid), None)
    lines = base.split("\n")
    conn = flash._db()
    try:
        sha = conn.execute("SELECT sha256 FROM versions WHERE event_id=? AND version=?", (eid, d["version"])).fetchone()[0]
    finally:
        conn.close()
    if hit:
        if hit["version"] != d["version"]:
            raise InfoError(f"信息库里这条登记的是 v{hit['version']}，现在是 v{d['version']}。换版本入库请交给 Agent 处理，工作台只更新同一版本的发布状态。")
        if hit["publish_line"] is None:
            raise InfoError("信息库里这条没有「发布状态」一行，没有改动。")
        mode = "update"
        lines[hit["publish_line"]] = f"- 发布状态：{pub_text}"
        if hit["time_line"] is not None and "发布状态更新" not in lines[hit["time_line"]]:
            lines[hit["time_line"]] = lines[hit["time_line"]].rstrip("。") + f"；发布状态更新 `{now}`。"
        new = "\n".join(lines)
    else:
        mode = "add"
        if not subject.strip():
            raise InfoError("请填写主体／地区，例如：Google Labs／美国")
        srcs = _sources(d["body"])
        times = "、".join(f"`{_t(a['approved_at'])}`（{KIND_LABEL[a['kind']]}）" for a in ok_kinds)
        via = "、".join(sorted({SRC_LABEL.get(a["source"], a["source"]) for a in ok_kinds}))
        entry = [
            f"## {d['title']}", "",
            f"- 栏目：{d['column']}。主体／地区：{subject.strip().rstrip('。')}。",
            f"- 时间：事件日期 {event_date}；v{d['version']} 冻结 `{_t(d['frozen_at'])}`；入库 `{now}`。",
            f"- 稿件：`{eid}` v{d['version']}，SHA-256 `{sha}`（前8位 `{d['sha8']}`），冻结稿 `../news-workflow/drafts/{eid}/v{d['version']}/body.md`。",
            f"- 审批：审批种类 {'、'.join('`' + a['kind'] + '`' for a in ok_kinds)}；审批作者 `{flash.APPROVER}`；批准时间 {times}；"
            f"依据：本人在{via}对 v{d['version']}（`{d['sha8']}`）的明确指令，`sender_state.sqlite` 已登记（{'、'.join('`source=' + s + '`' for s in sorted({a['source'] for a in ok_kinds}))}），原文见 `sender.py status --event {eid}`。",
            f"- 来源与核验：{'、'.join(f'[{n}]({u})' for n, u in srcs) if srcs else '见归档正文末行'}。",
            f"- 发布状态：{pub_text}", "- 周报入选：未选择。", "",
            f"<u><i><b>v{d['version']} 归档正文</b></i></u>", "", d["body"].rstrip("\n"), "",
        ]
        passed = "／".join(f"{_t(a['approved_at'])} {KIND_LABEL[a['kind']]}" for a in ok_kinds) + f"（v{d['version']}）"
        row = f"| {d['title'].replace('|', '｜')} | {d['column']} | {event_date} | {'、'.join(n for n, _ in srcs)} | {passed} | 未选择 |"
        # 索引表：插在表的最后一行之后
        ti = max((i for i, l in enumerate(lines) if l.startswith("|")), default=None)
        if ti is None:
            raise InfoError("这一期信息库文件里找不到「通过资讯索引」表，没有改动。")
        lines.insert(ti + 1, row)
        # 状态行：条数加一，括号里追加这一条
        short = f"{d['title'].split('：')[0].split('，')[0]} v{d['version']}，{pub_short}"
        for i, l in enumerate(lines):
            if l.startswith("状态："):
                m = re.match(r"状态：已入库(\d+)条资讯（(.*)）。(.*)$", l)
                lines[i] = (f"状态：已入库{int(m.group(1)) + 1}条资讯（{m.group(2)}；{short}）。{m.group(3)}" if m
                            else f"状态：已入库1条资讯（{short}）。周期按常规周五至周四设定。")
                break
        new = "\n".join(lines).rstrip("\n") + "\n\n" + "\n".join(entry)
    if not new.endswith("\n"):
        new += "\n"
    rel = f"信息库/{path.name}"
    ledger = (f"\n\n### {now} {d['title'].split('：')[0]} v{d['version']} 经工作台{'入库' if mode == 'add' else '更新信息库发布状态'}\n\n"
              f"- 本人指令：在专项分析工作台「快讯」页看过差异后确认（{now}）。\n"
              f"- 稿件：`{eid}` v{d['version']}，SHA-256 前8位 `{d['sha8']}`，冻结稿 `drafts/{eid}/v{d['version']}/body.md`。\n"
              f"- 信息库：`{rel}` {'新增条目' if mode == 'add' else '同步发布状态'}；发布状态「{pub_short}」；周报入选状态未改动。\n")
    return {"mode": mode, "file": rel, "new_file": not iss["exists"], "issue": iss["no"], "event_date": event_date,
            "base_sha": _sha(old), "diff": _diff(old, new, path.name), "changed": new != old,
            "_new": new, "_old": old, "_path": path, "_ledger": ledger}


def archive_apply(eid: str, subject: str, event_date: str, base_sha: str) -> dict:
    with _LOCK:
        plan = archive_plan(eid, subject, event_date)
        if plan["base_sha"] != base_sha:
            raise InfoError("信息库文件在你确认前被改过了，没有写入。重新看一遍差异再确认。")
        if not plan["changed"]:
            return {"ok": True, "changed": False, "file": plan["file"]}
        _write(plan["_path"], plan["_old"], plan["_new"])
        ledger = flash.nw() / "data" / "审核台账.md"
        if ledger.exists():
            with ledger.open("a", encoding="utf-8") as f:
                f.write(plan["_ledger"])
        return {"ok": True, "changed": True, "file": plan["file"], "mode": plan["mode"]}


def archived(eid: str) -> dict | None:
    """这条快讯在信息库里的现状（哪一期、哪个版本、发布状态、周报入选）。"""
    for f in reversed(_files()):
        for e in parse(_read(f["path"])):
            if e["event_id"] == eid:
                return {"file": f"信息库/{f['path'].name}", "issue": f["no"], "version": e["version"],
                        "published": e["publish"].startswith("已发布"), "weekly": e["weekly"]}
    return None


# ---------------------------------------------------------------- 周报选稿
def _picks_path() -> Path:
    return flash.nw() / "data" / "workbench_picks.json"


def _load_picks() -> dict:
    try:
        return json.loads(_picks_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"schema_version": 1, "issues": {}}
    except (OSError, json.JSONDecodeError) as e:
        raise InfoError(f"选稿记录读不出来（{e}），没有覆盖它")


def candidates(no: int | None = None) -> dict:
    iss = issue_by_no(no) if no else issue_for(date.today())
    text = _read(iss["path"]) if iss["exists"] else ""
    picks = (_load_picks()["issues"].get(str(iss["no"])) or {}).get("items") or []
    chosen = {p["id"]: p for p in picks}
    items = []
    lines = text.split("\n")
    for e in parse(text):
        # date、url 只给总览 Weekly Picks 显示用：条目里的「事件日期」和第一条 Markdown 链接
        blk = "\n".join(lines[e["start"]:e["end"]])
        dm = re.search(r"事件日期\s*(\d{4}-\d{2}-\d{2})", blk)
        um = re.search(r"\]\((https?://[^)\s]+)\)", blk)
        items.append({"id": f"lib:{e['event_id'] or e['title']}", "title": e["title"], "column": e["column"], "origin": "信息库",
                      "event_id": e["event_id"], "note": f"信息库现在写的是：{e['weekly'] or '未选择'}",
                      "date": dm.group(1) if dm else "", "url": um.group(1) if um else ""})
    try:
        import radar
        triage = radar._load_triage()["events"]
    except Exception:  # noqa: BLE001
        triage = {}
    known = {i["title"] for i in items}
    lo, hi = iss["start"].isoformat(), iss["end"].isoformat()
    for key, rec in triage.items():
        if "周报" in (rec.get("dests") or []) and lo <= str(rec.get("decided_at", ""))[:10] <= hi and rec.get("title") not in known:
            items.append({"id": f"radar:{key}", "title": rec.get("title", ""), "column": rec.get("category", ""), "origin": "线索",
                          "event_id": None, "note": "线索页盖了「周报」章，还没有入库的稿",
                          "date": rec.get("event_date") or rec.get("date", ""), "url": ((rec.get("sources") or [{}])[0] or {}).get("url", "")})
    for p in picks:
        if p["id"].startswith("manual:") and p["id"] not in {i["id"] for i in items}:
            items.append({"id": p["id"], "title": p["title"], "column": p["column"], "origin": "你加的", "event_id": None, "note": "手动加的候选",
                          "date": "", "url": ""})
    for i in items:
        i["type"] = (chosen.get(i["id"]) or {}).get("type", "")
    files = _files()
    return {"issue": iss["no"], "start": iss["start"].isoformat(), "end": iss["end"].isoformat(), "file_exists": iss["exists"],
            "file": f"信息库/{iss['path'].name}", "items": items, "columns": list(COLUMNS), "max": MAX_PER_COLUMN,
            "saved_at": (_load_picks()["issues"].get(str(iss["no"])) or {}).get("saved_at"),
            "prev": iss["no"] - 1 if files and iss["no"] > files[0]["no"] else None,
            "next": iss["no"] + 1 if iss["start"] < issue_for(date.today())["start"] else None}


def save_picks(no: int, items: list) -> dict:
    clean = []
    for it in items or []:
        t = str(it.get("type") or "")
        col = str(it.get("column") or "")
        title = re.sub(r"\s+", " ", str(it.get("title") or "")).strip()
        if t not in TYPES or col not in COLUMNS or not title or not str(it.get("id") or ""):
            continue
        clean.append({"id": str(it["id"])[:200], "title": title[:200], "column": col, "type": t, "event_id": it.get("event_id") or None})
    for col in COLUMNS:
        n = sum(1 for c in clean if c["column"] == col)
        if n > MAX_PER_COLUMN:
            raise InfoError(f"{col}选了 {n} 条，每个赛道最多 {MAX_PER_COLUMN} 条")
    with _LOCK:
        data = _load_picks()
        data["issues"][str(int(no))] = {"items": clean, "saved_at": _now()}
        p = _picks_path()
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, p)
    return {"ok": True, **candidates(int(no))}


def backfill_plan(no: int) -> dict:
    iss = issue_by_no(int(no))
    if not iss["exists"]:
        raise InfoError(f"第 {no} 期的信息库文件还不存在，没有可回填的条目。")
    cur = issue_for(date.today())
    if iss["no"] < cur["no"] - 1:
        raise InfoError("只回填本期和上一期，更早的期次不改。")
    picks = (_load_picks()["issues"].get(str(iss["no"])) or {}).get("items") or []
    old = _read(iss["path"])
    lines = old.split("\n")
    by_event = {p["event_id"]: p for p in picks if p.get("event_id")}
    by_title = {p["title"]: p for p in picks}
    for e in parse(old):
        p = by_event.get(e["event_id"]) or by_title.get(e["title"])
        status = f"入选第{iss['no']}期（{p['type']}）" if p else "未入选"
        if e["weekly_line"] is not None:
            lines[e["weekly_line"]] = f"- 周报入选：{status}。"
        for i, l in enumerate(lines):
            if l.startswith(f"| {e['title'].replace('|', '｜')} |"):
                cells = l.rstrip().rstrip("|").split(" | ")
                cells[-1] = status + " "
                lines[i] = " | ".join(cells).rstrip() + " |"
    # 「周报人工筛选」一节：每赛道一行，列出选定的全部条目
    s = next((i for i, l in enumerate(lines) if l.strip() == "## 周报人工筛选"), None)
    if s is None:
        raise InfoError("信息库文件里找不到「周报人工筛选」一节，没有改动。")
    e2 = next((i for i in range(s + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    in_lib = {e["title"] for e in parse(old)}
    sec = ["## 周报人工筛选", ""]
    for col in ("AI 游戏", "AI 游戏引擎"):
        got = [p for p in picks if p["column"] == col]
        if got:
            names = "、".join(f"{p['title'].split('：')[0]}（{p['type']}{'' if p['title'] in in_lib or p.get('event_id') else '，本库暂无条目'}）" for p in got)
            sec.append(f"- {col}：第{iss['no']}期周报已由本人在工作台选定 {len(got)} 条（{names}）。")
        else:
            sec.append(f"- {col}：第{iss['no']}期周报暂未选定条目。")
    sec += ["- 深度／快讯合计，每赛道不超过 4 条。", ""]
    lines[s:e2] = sec
    new = "\n".join(lines)
    return {"file": f"信息库/{iss['path'].name}", "issue": iss["no"], "base_sha": _sha(old), "changed": new != old,
            "diff": _diff(old, new, iss["path"].name), "_new": new, "_old": old, "_path": iss["path"]}


def backfill_apply(no: int, base_sha: str) -> dict:
    with _LOCK:
        plan = backfill_plan(no)
        if plan["base_sha"] != base_sha:
            raise InfoError("信息库文件在你确认前被改过了，没有写入。重新看一遍差异再确认。")
        if plan["changed"]:
            _write(plan["_path"], plan["_old"], plan["_new"])
        return {"ok": True, "changed": plan["changed"], "file": plan["file"]}


def public(plan: dict) -> dict:
    return {k: v for k, v in plan.items() if not k.startswith("_")}
