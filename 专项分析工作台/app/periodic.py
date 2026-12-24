"""扫描 周报/、双周汇报/、月报/：把每一期描述成与专项相同形状的 dict，供阅读页复用。

第一期（只读接入）：所有期次 status=done，站内一律只读；目录位置与命名规则见 KINDS。
项目根取 专项分析/ 的上一级（测试时 WORKBENCH_REPORTS_ROOT 指向副本里的 专项分析/，副本根下放 周报/ 等目录即可）。
"""
from __future__ import annotations

import hashlib
import re
from datetime import datetime
from pathlib import Path

import reports
import workdays

KINDS = {
    "weekly": {
        "label": "周报", "root": "周报",
        "skill": ".agents/skills/periodic-reports/SKILL.md",
        "ref": ".agents/skills/periodic-reports/references/weekly.md",
        "template": "周报/模板-周报.md",
        "naming": "周报/第N期-AI游戏引擎&AI游戏周报.md，周期为上周五至本周四",
    },
    "biweekly": {
        "label": "双周汇报", "root": "双周汇报",
        "skill": ".agents/skills/periodic-reports/SKILL.md",
        "ref": ".agents/skills/periodic-reports/references/biweekly.md",
        "template": "双周汇报/模板-双周汇报.md",
        "naming": "双周汇报/YYYY-MM-DD/YYYY-MM-DD-双周汇报-vN.md，本人要求时才导出同版本 .html",
    },
    "monthly": {
        "label": "月报", "root": "月报",
        "skill": ".agents/skills/periodic-reports/SKILL.md",
        "ref": ".agents/skills/periodic-reports/references/monthly.md",
        "template": "月报/模板-月报-AI游戏.md、月报/模板-月报-AI游戏引擎.md",
        "naming": "月报/YYYY-MM-AI游戏月报.md 与 YYYY-MM-AI游戏引擎月报.md",
    },
}

WEEKLY_RE = re.compile(r"^第(\d+)期-AI游戏引擎&AI游戏周报\.md$")
WEEKLY_H1 = re.compile(r"（(\d{4})\.(\d{2})\.(\d{2})\s*[-–—]\s*(\d{4})\.(\d{2})\.(\d{2})）")
BI_DIR_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
BI_FILE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-双周汇报(?:-v(\d+))?\.(md|html)$")
BI_SPAN_RE = re.compile(r"\*\*涵盖周期\*\*[：:]\s*(\d{4})\.(\d{2})\.(\d{2})\s*[-–—]\s*(\d{4})\.(\d{2})\.(\d{2})(?:（(.+?)）)?")
MONTH_RE = re.compile(r"^(\d{4})-(\d{2})-(AI游戏|AI游戏引擎)月报\.md$")


def docs_root() -> Path:
    return reports.reports_root().parent


def pid(kind: str, key: str) -> str:
    return "p" + hashlib.sha1(f"{kind}:{key}".encode("utf-8")).hexdigest()[:11]


def _h1(p: Path) -> str:
    m = re.search(r"^#\s+(.+)$", reports._read_text(p, 4000), re.M)
    return reports._strip_md(m.group(1)) if m else ""


def _ver(p: Path, version: int, ext: str, topic: str) -> dict:
    return {"file": p.name, "topic": topic, "version": version, "ext": ext, "mtime": p.stat().st_mtime}


def _base(kind: str, key: str, folder: Path, title: str, topic: str, start: str, end: str,
          versions: list[dict], extra: dict) -> dict:
    md = [v for v in versions if v["ext"] == "md"]
    main = md[0] if md else (versions[0] if versions else None)
    mtime = max([v["mtime"] for v in versions] or [folder.stat().st_mtime])
    root = docs_root()
    return {
        "id": pid(kind, key), "kind": kind, "kind_label": KINDS[kind]["label"], "key": key,
        "dir": str(folder.relative_to(root)) if folder.is_relative_to(root) else folder.name,
        "status": "done", "status_label": "已定稿",
        "start_date": start, "end_date": end,
        "topic": topic, "title": title or topic, "stage": "", "todos": 0,
        "main": main, "versions": versions,
        "max_version": max((v["version"] for v in versions), default=0),
        "editable": False,
        "mtime": mtime,
        "mtime_iso": datetime.fromtimestamp(mtime).astimezone().isoformat(timespec="minutes"),
        "has_readme": False, "has_verify_log": False,
        **extra,
    }


def _weekly() -> list[tuple[Path, dict]]:
    folder = docs_root() / KINDS["weekly"]["root"]
    out = []
    if not folder.is_dir():
        return out
    for p in folder.iterdir():
        m = WEEKLY_RE.match(p.name)
        if not m or not p.is_file():
            continue
        no = int(m.group(1))
        h1 = _h1(p)
        span = WEEKLY_H1.search(h1)
        start = f"{span.group(1)}-{span.group(2)}-{span.group(3)}" if span else ""
        end = f"{span.group(4)}-{span.group(5)}-{span.group(6)}" if span else ""
        topic = f"第 {no} 期周报"
        out.append((folder, _base("weekly", str(no), folder, h1, topic, start, end,
                                  [_ver(p, 0, "md", topic)], {"issue": no})))
    return out


def _biweekly() -> list[tuple[Path, dict]]:
    root = docs_root() / KINDS["biweekly"]["root"]
    out = []
    if not root.is_dir():
        return out
    for d in root.iterdir():
        if not d.is_dir() or not BI_DIR_RE.match(d.name):
            continue
        versions = []
        for p in d.iterdir():
            m = BI_FILE_RE.match(p.name)
            if m and p.is_file() and m.group(1) == d.name:
                versions.append(_ver(p, int(m.group(2) or 0), m.group(3), f"{d.name} 双周汇报"))
        if not versions:
            continue
        versions.sort(key=lambda v: (v["version"], v["ext"] == "md"), reverse=True)
        main = next((v for v in versions if v["ext"] == "md"), versions[0])
        text = reports._read_text(d / main["file"], 6000)
        span = BI_SPAN_RE.search(text)
        start = f"{span.group(1)}-{span.group(2)}-{span.group(3)}" if span else ""
        end = f"{span.group(4)}-{span.group(5)}-{span.group(6)}" if span else ""
        covers = span.group(7) if span and span.group(7) else ""
        topic = f"{d.name} 双周汇报"
        out.append((d, _base("biweekly", d.name, d, _h1(d / main["file"]), topic, start, end, versions,
                             {"meeting_date": d.name, "covers": covers,
                              "has_html": any(v["ext"] == "html" for v in versions)})))
    return out


def _monthly() -> list[tuple[Path, dict]]:
    folder = docs_root() / KINDS["monthly"]["root"]
    out = []
    if not folder.is_dir():
        return out
    for p in folder.iterdir():
        m = MONTH_RE.match(p.name)
        if not m or not p.is_file():
            continue
        y, mo, series = m.group(1), m.group(2), m.group(3)
        topic = f"{y}-{mo} {series}月报"
        nxt = datetime(int(y) + (mo == "12"), 1 if mo == "12" else int(mo) + 1, 1)
        end = (nxt.toordinal() - 1)
        end_s = datetime.fromordinal(end).strftime("%Y-%m-%d")
        out.append((folder, _base("monthly", f"{y}-{mo}-{series}", folder, _h1(p), topic, f"{y}-{mo}-01", end_s,
                                  [_ver(p, 0, "md", topic)], {"month": f"{y}-{mo}", "series": series,
                                                              "due": workdays.monthly_due(f"{y}-{mo}").isoformat()})))
    return out


_RAW = {"weekly": _weekly, "biweekly": _biweekly, "monthly": _monthly}
SCANNERS = {k: (lambda k=k: _apply_state(k, _RAW[k]())) for k in _RAW}


def list_items(kind: str) -> list[dict]:
    if kind not in SCANNERS:
        raise KeyError(kind)
    items = [d for _, d in SCANNERS[kind]()]
    if kind == "weekly":  # 期号最可靠；标题被改坏时周期可能读不出来
        items.sort(key=lambda d: d["issue"], reverse=True)
    else:
        items.sort(key=lambda d: (d["key"], d.get("series") or ""), reverse=True)
    return items


def find(rid: str) -> tuple[Path, dict]:
    if not rid.startswith("p"):
        raise KeyError(rid)
    for scan in SCANNERS.values():
        for folder, d in scan():
            if d["id"] == rid:
                return folder, d
    raise KeyError(rid)


def kinds_info() -> dict:
    root = docs_root()
    return {k: {"label": v["label"], "naming": v["naming"], "root": str(root / v["root"]),
                "exists": (root / v["root"]).is_dir()} for k, v in KINDS.items()}


# ====================================================================== 撰写：新建、定稿、写入范围（v1.10）
import json
import shutil
from datetime import date, timedelta

import mdpatch

STATE_LOCK = mdpatch.WRITE_LOCK


def _kind_root(kind: str) -> Path:
    return docs_root() / KINDS[kind]["root"]


def _state_file(kind: str) -> Path:
    return _kind_root(kind) / ".workbench" / "periodic.json"


def _read_state(kind: str) -> dict:
    try:
        d = json.loads(_state_file(kind).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _write_state(kind: str, st: dict) -> None:
    p = _state_file(kind)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(p)


def _open_keys(kind: str) -> set[str]:
    return set(_read_state(kind).get("open") or [])


def _apply_state(kind: str, items: list[tuple[Path, dict]]) -> list[tuple[Path, dict]]:
    opened = _open_keys(kind)
    latest = _latest_keys(kind, [d for _, d in items])
    for _, d in items:
        active = d["key"] in opened
        d["status"] = "active" if active else "done"
        d["status_label"] = "撰写中" if active else "已定稿"
        d["editable"] = active and bool(d["main"]) and d["main"]["ext"] == "md"
        d["is_latest"] = d["key"] in latest
        d["can_reopen"] = (not active) and d["key"] in latest
    return items


def _latest_keys(kind: str, descs: list[dict]) -> set[str]:
    """只有最新一期能重新打开编辑：周报取最大期号，双周取最新会议日期，月报取最新月份（两份都算）。"""
    if not descs:
        return set()
    if kind == "weekly":
        n = max(d["issue"] for d in descs)
        return {str(n)}
    if kind == "biweekly":
        return {max(d["key"] for d in descs)}
    m = max(d["month"] for d in descs)
    return {d["key"] for d in descs if d["month"] == m}


def _d(s: str) -> date:
    return date.fromisoformat(s)


def _dot(d: date) -> str:
    return d.strftime("%Y.%m.%d")


def _weekly_anchor() -> tuple[int, date] | None:
    """最新一期的期号与起始日（周五）。"""
    ws = [d for _, d in _weekly() if d["start_date"]]
    if not ws:
        return None
    top = max(ws, key=lambda d: d["issue"])
    return top["issue"], _d(top["start_date"])


def weekly_period(n: int) -> tuple[date, date] | None:
    a = _weekly_anchor()
    if not a:
        return None
    start = a[1] + timedelta(days=7 * (n - a[0]))
    return start, start + timedelta(days=6)


def biweekly_next(last: date) -> date:
    """下一次双周汇报的默认日期：上一次会议所在那周往后两周的周五。
    双周汇报惯例是每两周一次、周五开；某一期改期（如改到周三）只影响那一期，
    下一期仍回到「下下周的周五」，不以改期后的星期几顺延（本人 2026-12-21 定）。"""
    return last - timedelta(days=last.weekday()) + timedelta(days=14 + 4)


def suggest(kind: str) -> dict:
    """新建对话框的默认值。"""
    today = date.today()
    if kind == "weekly":
        n = max((d["issue"] for _, d in _weekly()), default=0) + 1
        per = weekly_period(n)
        return {"issue": n, "start": per[0].isoformat() if per else "", "end": per[1].isoformat() if per else ""}
    if kind == "biweekly":
        items = [d for _, d in _biweekly()]
        last = max((d["key"] for d in items), default="")
        nxt = biweekly_next(_d(last)) if last else today + timedelta(days=(4 - today.weekday()) % 7)
        while nxt < today:
            nxt += timedelta(days=14)
        return {"date": nxt.isoformat(), **biweekly_cover(nxt.isoformat())}
    first = today.replace(day=1)
    prev = (first - timedelta(days=1)).replace(day=1)
    have = {d["key"] for _, d in _monthly()}
    return {"month": prev.strftime("%Y-%m"), "series": [s for s in ("AI游戏", "AI游戏引擎") if f"{prev:%Y-%m}-{s}" not in have],
            "due": workdays.monthly_due(prev.strftime("%Y-%m")).isoformat()}


def biweekly_cover(meeting: str, start: str | None = None, end: str | None = None) -> dict:
    """双周汇报的涵盖周期：默认从上一次汇报涵盖期的次日起，到本次会议前一天止（会议推迟时窗口自然变长）。
    没有上一次汇报时，退回「会前结束的最近两期周报」。start / end 可由本人改写。"""
    md = _d(meeting)
    prev = [d for _, d in _biweekly() if d["key"] < md.isoformat() and d["end_date"]]
    if start:
        s = _d(start)
    elif prev:
        s = _d(max(prev, key=lambda d: d["key"])["end_date"]) + timedelta(days=1)
    else:
        a = _weekly_anchor()
        if not a:
            return {"cover_start": "", "cover_end": "", "issues": [], "partial": None, "prev": ""}
        n = a[0] + (md - a[1]).days // 7
        while weekly_period(n)[1] >= md:
            n -= 1
        s = weekly_period(n - 1)[0]
    e = _d(end) if end else md - timedelta(days=1)
    if e < s:
        raise ValueError("涵盖周期的结束日期早于开始日期")
    issues, partial = [], None
    a = _weekly_anchor()
    if a:
        n = a[0] + (s - a[1]).days // 7
        while True:
            ws, we = weekly_period(n)
            if ws > e:
                break
            if we >= s:
                issues.append(n)
                if we > e:
                    partial = n
            n += 1
    return {"cover_start": s.isoformat(), "cover_end": e.isoformat(), "issues": issues, "partial": partial,
            "prev": max(prev, key=lambda d: d["key"])["key"] if prev and not start else "",
            "label": _issues_label(issues, partial, e)}


def _issues_label(issues: list[int], partial: int | None, e: date) -> str:
    """「第 86、87 期周报及第 88 期截至 12.08 的资讯」"""
    full = [n for n in issues if n != partial]
    out = f"第 {'、'.join(map(str, full))} 期周报" if full else ""
    if partial:
        tail = f"第 {partial} 期截至 {e.month}.{e.day:02d} 的资讯"
        out = f"{out}及{tail}" if out else tail
    return out


def _template(rel: str) -> str:
    p = docs_root() / rel
    if not p.is_file():
        raise ValueError(f"找不到模板 {rel}")
    return p.read_text(encoding="utf-8")


def create(kind: str, body: dict) -> list[dict]:
    if kind not in KINDS:
        raise KeyError(kind)
    root = _kind_root(kind)
    if not root.is_dir():
        raise ValueError(f"找不到目录 {root}")
    made: list[str] = []
    with STATE_LOCK:
        if kind == "weekly":
            n = int(body.get("issue") or suggest("weekly")["issue"])
            per = weekly_period(n)
            if not per:
                raise ValueError("还没有任何一期周报，无法推算周期")
            p = root / f"第{n}期-AI游戏引擎&AI游戏周报.md"
            if p.exists():
                raise ValueError(f"{p.name} 已存在")
            t = _template("周报/模板-周报.md")
            t = t.replace("第 N 期（起始日期-结束日期）", f"第 {n} 期（{_dot(per[0])}-{_dot(per[1])}）", 1)
            t = t.replace("**期号**：第 N 期", f"**期号**：第 {n} 期", 1)
            t = re.sub(r"\*\*收录周期\*\*：YYYY\.MM\.DD - YYYY\.MM\.DD", f"**收录周期**：{_dot(per[0])} - {_dot(per[1])}", t, count=1)
            mdpatch._atomic_write(p, t)
            made.append(str(n))
        elif kind == "biweekly":
            ds = str(body.get("date") or "")
            try:
                md = _d(ds)
            except ValueError:
                raise ValueError("请填写会议日期，格式 YYYY-MM-DD")
            d = root / md.isoformat()
            if d.exists():
                raise ValueError(f"双周汇报/{d.name} 已存在")
            cov = biweekly_cover(md.isoformat(), body.get("cover_start") or None, body.get("cover_end") or None)
            if not cov["cover_start"]:
                raise ValueError("还没有任何一期周报或双周汇报，请手动填写涵盖周期")
            s, e = _dot(_d(cov["cover_start"])), _dot(_d(cov["cover_end"]))
            lab = cov["label"] or "同期信息库"
            t = _template("双周汇报/模板-双周汇报.md")
            t = t.replace("](../AGENTS.md)", "](../../AGENTS.md)").replace("](AGENTS.md)", "](../AGENTS.md)")
            t = t.replace("YYYY-MM-DD", md.isoformat())
            t = re.sub(r"覆盖 YYYY\.MM\.DD–YYYY\.MM\.DD（第 N、N\+1 期周报）", f"覆盖 {s}–{e}（{lab}）", t, count=1)
            t = t.replace("**汇报日期**：YYYY.MM.DD", f"**汇报日期**：{_dot(md)}", 1)
            t = re.sub(r"\*\*涵盖周期\*\*：YYYY\.MM\.DD - YYYY\.MM\.DD（第 N 期、第 N\+1 期周报）",
                       f"**涵盖周期**：{s} - {e}（{lab}）", t, count=1)
            d.mkdir()
            (d / "assets").mkdir()
            mdpatch._atomic_write(d / f"{md.isoformat()}-双周汇报-v1.md", t)
            made.append(md.isoformat())
        else:
            mo = str(body.get("month") or "")
            if not re.fullmatch(r"\d{4}-\d{2}", mo):
                raise ValueError("请选择月份，格式 YYYY-MM")
            series = [s for s in (body.get("series") or []) if s in ("AI游戏", "AI游戏引擎")]
            if not series:
                raise ValueError("请至少选择一份：AI 游戏或 AI 游戏引擎")
            for s in series:
                if (root / f"{mo}-{s}月报.md").exists():
                    raise ValueError(f"{mo}-{s}月报.md 已存在")
            for s in series:
                t = _template(f"月报/模板-月报-{s}.md").replace("{{年月}}", mo)
                mdpatch._atomic_write(root / f"{mo}-{s}月报.md", t)
                made.append(f"{mo}-{s}")
        st = _read_state(kind)
        st["open"] = sorted(set(st.get("open") or []) | set(made))
        _write_state(kind, st)
    return [d for _, d in SCANNERS[kind]() if d["key"] in made]


def set_open(rid: str, open_: bool) -> dict:
    folder, d = find(rid)
    kind = d["kind"]
    with STATE_LOCK:
        if open_ and not d.get("can_reopen"):
            raise ValueError("只有最新一期可以重新打开编辑，历史期次保持只读")
        st = _read_state(kind)
        keys = set(st.get("open") or [])
        (keys.add if open_ else keys.discard)(d["key"])
        st["open"] = sorted(keys)
        _write_state(kind, st)
    return find(rid)[1]


def agent_write_allowed(path: Path, rid: str) -> tuple[bool, str]:
    """Agent 经网站写文件：只能写撰写中那一期的稿件（双周还可写同目录的新版本与 assets/）。"""
    try:
        folder, d = find(rid)
        rp = path.resolve()
    except (KeyError, OSError):
        return False, "未找到当前报告"
    if d["status"] != "active":
        return False, f"{d['topic']}已定稿，只读"
    if d["kind"] in ("weekly", "monthly"):
        if rp != (folder / d["main"]["file"]).resolve():
            return False, f"只能写入本期文件 {d['main']['file']}"
        return True, ""
    try:
        rel = rp.relative_to(folder.resolve())
    except ValueError:
        return False, f"只能写入 双周汇报/{folder.name}/ 内的文件"
    if rel.parts and rel.parts[0] == ".workbench":
        return False, ".workbench 为工作台内部数据"
    if rel.parts and rel.parts[0] == "assets":
        return True, ""
    m = BI_FILE_RE.match(rp.name)
    if len(rel.parts) != 1 or not m or m.group(1) != folder.name:
        return False, f"文件名须为 {folder.name}-双周汇报-vN.md / .html，或放在 assets/ 下"
    if rp.exists() and int(m.group(2) or 0) < d["max_version"]:
        return False, f"历史版本只读，请改最新版 v{d['max_version']} 或另存新版本"
    return True, ""


def save_new_version(rid: str) -> dict:
    folder, d = find(rid)
    if d["kind"] != "biweekly" or d["status"] != "active":
        raise ValueError("只有撰写中的双周汇报可以另存新版本")
    with STATE_LOCK:
        nxt = d["max_version"] + 1
        dst = folder / f"{folder.name}-双周汇报-v{nxt}.md"
        if dst.exists():
            raise ValueError(f"{dst.name} 已存在")
        shutil.copy2(folder / d["main"]["file"], dst)
    return {"file": dst.name, "version": nxt}
