"""热点线索：读三路采集端写进热点库的每日线索，记录本人给每条线索定的去向。

- 热点库是一个 git 仓库的本机克隆，位置取 news-workflow/data/config.json 的 radar_pool.local_repo.macos，
  测试时可用环境变量 WORKBENCH_RADAR_REPO 指向副本。本模块只读热点库，除「同步」时的 clone / pull 外不写它。
- 去向记录存 news-workflow/data/workbench_triage.json（项目根取 专项分析/ 的上一级，测试副本同理），
  按事件键（canonical_event_key）一条；写入前把旧文件另存 .bak，再原子替换。
- 「不该推」回写（feedback_*）：本人在总览 Inbox 标了「不该推」的条目先攒在去向记录里（reason 以「不该推：」开头），
  本人看过清单点确认后，才逐条调用热点库自带的 scripts/radar_pool_cli.py feedback --action reject --push-git：
  把条目的 human_review 标为 rejected、把判例追加进 calibration/shared_rules.md 并推送 GitHub，三路采集端下一轮读到。
  除这一处和「同步」外本模块不写热点库；不要加不经确认清单的回写入口。
- 本模块不向任何群发消息，也不调用 sender.py。盖了「快讯」「周报」只是记下决定，成稿与发送仍按 sector-news-publishing 走。
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
from datetime import date, datetime, timedelta
from pathlib import Path

import reports

AGENTS = [("grok", "Grok", "X"), ("antigravity", "Antigravity", "全网"), ("workbuddy", "WorkBuddy", "公众号")]
AGENT_LABEL = {k: v for k, v, _ in AGENTS}
DESTS = ["快讯", "敏捷", "深度", "周报", "不发"]
REPORT_DESTS = {"敏捷": "敏捷分析", "深度": "深度分析"}
REASONS = ["旧闻翻炒无新进展", "仅早期概念演示无可玩版", "纯3D/美术资产管线", "通用模型常规更新无游戏落地",
           "世界模型/视频生成", "纯AI NPC/语音"]
PUSH_STARS = 3.0
RECENT_DAYS = 7
DEFAULT_REPO = "~/Documents/radar-pool"  # 热点库本机克隆的默认位置；优先读 news-workflow/data/config.json 或环境变量 WORKBENCH_RADAR_REPO
DEFAULT_URL = ""  # 热点库的 git 地址；在 news-workflow/data/config.json 的 radar_pool.repo_url 里配置
DEFAULT_SCHEDULE = {"grok": "0 8,10,12,14,16,18 * * 1-5", "antigravity": "25 8,12,18 * * 1-5", "workbuddy": "45 8,12,18 * * 1-5"}
FEEDBACK_PREFIX = "不该推："
_LOCK = threading.Lock()
_FILE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})_(grok|antigravity|workbuddy)\.json$")


class RadarError(Exception):
    pass


def project_root() -> Path:
    return reports.reports_root().parent


def _config() -> dict:
    try:
        cfg = json.loads((project_root() / "news-workflow" / "data" / "config.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    pool = (cfg.get("workspace") or {}).get("radar_pool") or cfg.get("radar_pool") or {}
    if not pool:
        for v in cfg.values():
            if isinstance(v, dict) and isinstance(v.get("radar_pool"), dict):
                pool = v["radar_pool"]
                break
    return pool if isinstance(pool, dict) else {}


def repo() -> Path:
    env = os.environ.get("WORKBENCH_RADAR_REPO")
    if env:
        return Path(env).expanduser()
    local = (_config().get("local_repo") or {}).get("macos")
    return Path(local or DEFAULT_REPO).expanduser()


def repo_url() -> str:
    return str(_config().get("repo_url") or DEFAULT_URL)


def _schedule() -> dict:
    """各端计划轮次 → {agent: [当天分钟数]}，从 cron 的「分 时」两段读。"""
    sch = _config().get("schedule") or {}
    out = {}
    for agent, _, _ in AGENTS:
        expr = str(sch.get(agent) or DEFAULT_SCHEDULE[agent]).split()
        try:
            minute = int(expr[0])
            out[agent] = [int(h) * 60 + minute for h in expr[1].split(",")]
        except (ValueError, IndexError):
            out[agent] = []
    return out


def _git(args: list[str], cwd: Path | None = None, timeout: int = 120) -> subprocess.CompletedProcess:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"}
    return subprocess.run(["git", *args], cwd=str(cwd) if cwd else None, env=env, capture_output=True, text=True, timeout=timeout)


def status() -> dict:
    r = repo()
    out = {"path": str(r), "exists": (r / "hotspots").is_dir(), "is_git": (r / ".git").exists(), "url": repo_url(), "last_commit": None}
    if out["is_git"]:
        try:
            p = _git(["log", "-1", "--format=%cI"], r, 15)
            out["last_commit"] = p.stdout.strip() or None
        except (OSError, subprocess.SubprocessError):
            pass
    return out


def sync() -> dict:
    """拉取热点库；本机还没有克隆时先克隆。只做 clone / pull --ff-only。"""
    r = repo()
    try:
        if (r / ".git").exists():
            p = _git(["pull", "--ff-only"], r)
            action = "pull"
        elif r.exists() and any(r.iterdir()):
            raise RadarError(f"{r} 已存在但不是 git 仓库，没有动它。请把热点库克隆到这个位置，或改 config.json 里的 radar_pool.local_repo.macos。")
        else:
            if not repo_url():
                raise RadarError("还没有配置热点库地址。在 news-workflow/data/config.json 的 radar_pool.repo_url 里填上 git 地址后再同步。")
            r.parent.mkdir(parents=True, exist_ok=True)
            p = _git(["clone", repo_url(), str(r)], None, 300)
            action = "clone"
    except FileNotFoundError:
        raise RadarError("这台电脑上找不到 git 命令。")
    except subprocess.TimeoutExpired:
        raise RadarError("连接 GitHub 超时，热点库没有更新。")
    if p.returncode != 0:
        msg = (p.stderr or p.stdout or "").strip().splitlines()
        raise RadarError("热点库没有同步成功：" + (next((m for m in msg if m.startswith(("fatal:", "error:"))), msg[-1]) if msg else "git 返回错误") + "。常见原因是没联网、这台电脑没有登录 GitHub，或本机克隆里有没提交的改动。")
    return {"ok": True, "action": action, **status()}


# ---------------------------------------------------------------- 去向记录
def _triage_path() -> Path:
    return project_root() / "news-workflow" / "data" / "workbench_triage.json"


def _load_triage() -> dict:
    p = _triage_path()
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"schema_version": 1, "events": {}}
    except (OSError, json.JSONDecodeError) as e:
        raise RadarError(f"去向记录 {p.name} 读不出来（{e}），没有覆盖它。旁边的 .bak 是上一次写入前的版本。")
    data.setdefault("events", {})
    return data


def _save_triage(data: dict) -> None:
    p = _triage_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    if p.exists():
        p.with_suffix(".json.bak").write_bytes(p.read_bytes())
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


# ---------------------------------------------------------------- 读热点库
def _day_files() -> dict:
    """{日期: {agent: Path}}"""
    out: dict = {}
    hot = repo() / "hotspots"
    if not hot.is_dir():
        return out
    for p in hot.glob("*/*.json"):
        m = _FILE_RE.match(p.name)
        if m:
            out.setdefault(m.group(1), {})[m.group(2)] = p
    return out


def _read(p: Path) -> dict:
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _stars(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def _window_start() -> str:
    """本期周报窗口（周五至周四）的第一天。待筛只算这一天及之后采集到的线索。"""
    return _issue(date.today())["start"]


def _state(ev: dict, rec: dict | None, floor: str = "") -> str:
    """pending 没筛｜done 已在工作台定去向｜reviewed 旧日审台已有结论｜low 只留底｜archived 过期留档
    archived：本期周报窗口之前采集、当时没筛的（本人 2026-12-16 定：不再算待筛、不在 Inbox 显示，但不删，线索页按日期仍能翻到并补办）。"""
    if rec:
        return "done"
    if ev["review"]["status"] in ("approved", "regraded", "rejected"):
        return "reviewed"
    if ev["stars"] < PUSH_STARS:
        return "low"
    if floor and ev["date"] < floor:
        return "archived"
    return "pending"


def _suggest(stars: float) -> list[str]:
    if stars >= 5:
        return ["快讯", "周报"]
    if stars >= 3:
        return ["周报"]
    return []


def _events(day: str, files: dict, triage: dict, floor: str = "") -> list[dict]:
    """把同一天三路的条目按事件键归并，每个事件一条，取星级最高的那条做主条。"""
    groups: dict = {}
    for agent, p in files.items():
        for it in _read(p).get("items") or []:
            if not isinstance(it, dict):
                continue
            key = str(it.get("canonical_event_key") or it.get("id") or "")
            if key:
                groups.setdefault(key, []).append({**it, "agent": it.get("agent") or agent})
    out = []
    for key, its in groups.items():
        its.sort(key=lambda i: (-_stars(i.get("ai_stars")), str(i.get("created_at") or "")))
        lead = its[0]
        hr = next((i["human_review"] for i in its if isinstance(i.get("human_review"), dict) and i["human_review"].get("status") not in (None, "pending")),
                  lead.get("human_review") if isinstance(lead.get("human_review"), dict) else {})
        sources, seen = [], set()
        for i in its:
            for name, url in [(i.get("source_name"), i.get("source_url"))] + [("", u) for u in (i.get("primary_urls") or [])]:
                if isinstance(url, str) and url.startswith(("http://", "https://")) and url not in seen:
                    seen.add(url)
                    sources.append({"name": str(name or ""), "url": url})
        ev = {
            "key": key, "date": day, "title": str(lead.get("title") or key), "category": str(lead.get("category") or ""),
            "stars": _stars(lead.get("ai_stars")), "why": str(lead.get("ai_rating_reason") or ""),
            "summary": str(lead.get("compressed_summary") or ""), "event_date": str(lead.get("event_date") or ""),
            "published_at": str(lead.get("published_at") or ""), "created_at": str(lead.get("created_at") or ""),
            "ids": [str(i.get("id") or "") for i in its],
            "agents": sorted({str(i["agent"]) for i in its}, key=lambda a: [x[0] for x in AGENTS].index(a) if a in AGENT_LABEL else 9),
            "sources": sources[:12], "ref": lead.get("cross_source_ref"),
            "review": {"status": str(hr.get("status") or "pending"), "final_stars": hr.get("final_stars"), "reason": hr.get("feedback_reason")},
        }
        # 采集端按周报写作结构给的字段（2026-12-21 起，可选）：取同一事件里最先给出的那条
        for f in ("weekly_title", "event_brief", "key_points", "subject_region", "suggested_type", "review_notes"):
            v = next((i.get(f) for i in its if i.get(f)), None)
            if v:
                ev[f] = v
        rec = triage["events"].get(key)
        ev["decision"] = rec
        ev["state"] = _state(ev, rec, floor)
        ev["suggest"] = _suggest(ev["stars"])
        out.append(ev)
    out.sort(key=lambda e: (-e["stars"], e["created_at"]))
    return out


def _runs(day: str, files: dict) -> list[dict]:
    sch = _schedule()
    out = []
    for agent, label, scope in AGENTS:
        runs = []
        for r in (_read(files[agent]).get("runs") or []) if agent in files else []:
            m = re.match(r"\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2})", str(r.get("run_at") or ""))
            if m:
                runs.append({"minute": int(m.group(1)) * 60 + int(m.group(2)), "added": int(r.get("added_count") or 0),
                             "pushed": int(r.get("pushed_count") or 0), "status": str(r.get("wecom_status") or "")})
        out.append({"agent": agent, "label": label, "scope": scope, "runs": runs, "planned": sch.get(agent, []), "has_file": agent in files})
    return out


def _issue(today: date) -> dict:
    """本期周报：周五至周四。期号从 信息库/第N期_起-止.md 里找覆盖今天的那一期。"""
    start = today - timedelta(days=(today.weekday() - 4) % 7)
    end = start + timedelta(days=6)
    no = None
    lib = project_root() / "信息库"
    if lib.is_dir():
        for p in lib.glob("第*期_*.md"):
            m = re.match(r"第(\d+)期_(\d{4})\.(\d{2})\.(\d{2})-", p.name)
            if m and date(int(m.group(2)), int(m.group(3)), int(m.group(4))) == start:
                no = int(m.group(1))
    return {"no": no, "start": start.isoformat(), "end": end.isoformat()}


def overview(today: date | None = None) -> dict:
    """总览与导航用：最近几天的没筛条数、今天的推送轮次、本期周报已选、已定去向的快讯。"""
    today = today or date.today()
    st = status()
    triage = _load_triage()
    files = _day_files()
    days = []
    recent_pending: list[dict] = []
    issue = _issue(today)
    floor = issue["start"]  # 只算本期周报窗口内的；更早没筛的自动留档（state=archived）
    for d in sorted(files, reverse=True):
        evs = _events(d, files[d], triage, floor)
        pend = [e for e in evs if e["state"] == "pending"]
        days.append({"date": d, "total": len(evs), "pending": len(pend), "archived": sum(1 for e in evs if e["state"] == "archived"),
                     "agents": sorted(files[d])})
        if d >= floor:
            recent_pending += pend
    recent_pending.sort(key=lambda e: (e["date"], e["stars"]), reverse=True)
    tkey = today.isoformat()
    picked = {"AI 游戏": [], "AI 游戏引擎": []}
    flashes, last_file = [], {}
    for key, rec in triage["events"].items():
        dests = rec.get("dests") or []
        if "周报" in dests and issue["start"] <= str(rec.get("decided_at", ""))[:10] <= issue["end"]:
            # date、url 给总览 Weekly Picks 列标题用：事件日期（没有就用推来那天）和第一条来源链接
            picked.setdefault(rec.get("category") or "其他", []).append({"key": key, "title": rec.get("title", ""),
                                                                        "date": rec.get("event_date") or rec.get("date", ""),
                                                                        "url": ((rec.get("sources") or [{}])[0] or {}).get("url", "")})
        if "快讯" in dests:
            flashes.append({"key": key, "title": rec.get("title", ""), "idea": rec.get("idea", ""), "date": rec.get("date", ""),
                            "decided_at": rec.get("decided_at", "")})
    for agent, _, _ in AGENTS:
        ds = [d for d in files if agent in files[d]]
        last_file[agent] = max(ds) if ds else None
    flashes.sort(key=lambda f: f["decided_at"], reverse=True)
    return {
        "repo": st, "today": tkey, "days": days, "recent_days": RECENT_DAYS,
        "pending": len(recent_pending), "pending_older": 0,  # 窗口之前的不再算待筛
        "archived": sum(d["archived"] for d in days),
        "pending_top": recent_pending[:6],
        "today_total": next((d["total"] for d in days if d["date"] == tkey), 0),
        "today_pending": next((d["pending"] for d in days if d["date"] == tkey), 0),
        "runs": _runs(tkey, files.get(tkey, {})), "last_file": last_file,
        "issue": issue, "picked": picked, "flashes": flashes[:8],
        "feedback_pending": sum(1 for rec in triage["events"].values() if _needs_feedback(rec)),
        "dests": DESTS, "reasons": REASONS,
    }


def day(d: str | None) -> dict:
    files = _day_files()
    if not files:
        return {"date": d, "items": [], "dates": [], "repo": status()}
    dates = sorted(files)
    if not d or d not in files:
        d = dates[-1]
    i = dates.index(d)
    floor = _window_start()
    return {"date": d, "items": _events(d, files[d], _load_triage(), floor), "dates": dates, "window_start": floor,
            "prev": dates[i - 1] if i > 0 else None, "next": dates[i + 1] if i + 1 < len(dates) else None,
            "runs": _runs(d, files[d]), "dests": DESTS, "reasons": REASONS, "issue": _issue(date.fromisoformat(d)), "repo": status()}



def feed() -> dict:
    """热点资讯页（v1.50）：全部日期的条目排成一页，日期新的在前，同一天里按星级从高到低。"""
    files = _day_files()
    if not files:
        return {"items": [], "dates": [], "repo": status()}
    triage = _load_triage()
    floor = _window_start()
    items = []
    for d in sorted(files, reverse=True):
        items += _events(d, files[d], triage, floor)
    return {"items": items, "dates": sorted(files), "window_start": floor, "dests": DESTS, "reasons": REASONS,
            "issue": _issue(date.today()), "repo": status()}


def _find(key: str, d: str) -> dict:
    files = _day_files()
    if d not in files:
        raise KeyError(d)
    for ev in _events(d, files[d], {"events": {}}):
        if ev["key"] == key:
            return ev
    raise KeyError(key)


def default_topic(kind: str, title: str) -> str:
    """专项标题惯用「【分类】名称 - 日期」；线索标题常带冒号和长句，这里取冒号前的主干并去掉不能做文件夹名的字符。"""
    head = re.split(r"[：:]", title, maxsplit=1)[0]
    head = re.sub(r'[/\\:*?"<>|]', " ", head)
    head = re.sub(r"\s+", " ", head).strip()
    stamp = datetime.now().strftime("%Y%m%d")
    prefix, suffix = f"【{REPORT_DESTS[kind]}】", f" - {stamp}"
    return prefix + head[: 80 - len(prefix) - len(suffix)].rstrip() + suffix


def decide(key: str, d: str, dests: list, idea: str = "", reason: str = "", stars=None, topics: dict | None = None) -> dict:
    """记下一条线索的去向。盖了「敏捷」「深度」时顺手开题建专项目录，把线索的来源写进专项 README。"""
    dests = [x for x in DESTS if x in (dests or [])]
    if "不发" in dests and len(dests) > 1:
        raise ValueError("「不发」不能和别的去向一起选")
    with _LOCK:
        ev = _find(key, d)
        triage = _load_triage()
        if key in triage["events"]:
            raise ValueError("这条已经定过去向，先撤回再改")
        final = ev["stars"] if stars in (None, "") else float(stars)
        if not (0.5 <= final <= 5 and final * 2 == int(final * 2)):
            raise ValueError("星级应在 0.5 到 5 之间，半星一档")
        rec = {
            "date": d, "title": ev["title"], "category": ev["category"], "event_date": ev["event_date"], "ids": ev["ids"],
            "dests": dests, "idea": str(idea or "").strip()[:500], "reason": str(reason or "").strip()[:200],
            "ai_stars": ev["stars"], "stars": final, "sources": ev["sources"][:6],
            "decided_at": datetime.now().astimezone().isoformat(timespec="seconds"), "decided_by": "workbench", "reports": {},
        }
        for kind in REPORT_DESTS:
            if kind in dests:
                topic = str((topics or {}).get(kind) or "").strip() or default_topic(kind, ev["title"])
                desc = reports.create_report(topic, True)
                folder, _ = reports.find(desc["id"])
                _seed_readme(folder, ev, rec)
                rec["reports"][kind] = {"id": desc["id"], "title": desc.get("title") or topic, "folder": folder.name}
        triage["events"][key] = rec
        _save_triage(triage)
    return {"ok": True, "decision": rec}


def _seed_readme(folder: Path, ev: dict, rec: dict) -> None:
    p = folder / "README.md"
    lines = ["", "## 线索来源（由工作台从热点库带入，待一手源核验）", "",
             f"- 线索：{ev['title']}", f"- 栏目与事件日期：{ev['category']}，{ev['event_date']}",
             f"- 热点库条目：{'、'.join(ev['ids'])}（{ev['date']}，{'、'.join(AGENT_LABEL.get(a, a) for a in ev['agents'])}）",
             f"- AI 预评：{ev['stars']:g} 星。{ev['why']}"]
    if rec.get("idea"):
        lines.append(f"- 本人思路：{rec['idea']}")
    lines += ["- 来源链接："] + [f"  - {s['name'] + '：' if s['name'] else ''}{s['url']}" for s in ev["sources"]]
    lines += ["", "### 采集端压缩摘要（未核验，勿直接引用）", "", ev["summary"], ""]
    with p.open("a", encoding="utf-8") as f:
        f.write("\n".join(lines))


def undo(key: str) -> dict:
    with _LOCK:
        triage = _load_triage()
        rec = triage["events"].pop(key, None)
        if rec is None:
            raise KeyError(key)
        _save_triage(triage)
    return {"ok": True, "kept_reports": list((rec.get("reports") or {}).values())}


def rename_report(old_folder: str, desc: dict) -> int:
    """专项定稿后目录名和 ID 都变了：把去向记录里「已开题」指向它的条目改到新 ID，返回改了几条。"""
    with _LOCK:
        data = _load_triage()
        n = 0
        for rec in data["events"].values():
            for made in (rec.get("reports") or {}).values():
                if isinstance(made, dict) and made.get("folder") == old_folder:
                    made["id"], made["folder"] = desc["id"], desc["dir"]
                    n += 1
        if n:
            _save_triage(data)
        return n


# ---------------------------------------------------------------- 「不该推」回写采集端的校准判例
def _needs_feedback(rec: dict) -> bool:
    return str(rec.get("reason") or "").startswith(FEEDBACK_PREFIX) and not rec.get("fed_back_at")


def feedback_pending() -> dict:
    """本人标了「不该推」、还没回写热点库的条目，供确认清单用。"""
    triage = _load_triage()
    items = []
    for key, rec in triage["events"].items():
        if _needs_feedback(rec):
            items.append({"key": key, "title": rec.get("title", ""), "date": rec.get("date", ""), "category": rec.get("category", ""),
                          "ids": rec.get("ids") or [], "ai_stars": rec.get("ai_stars"),
                          "reason": str(rec.get("reason"))[len(FEEDBACK_PREFIX):], "decided_at": rec.get("decided_at", "")})
    items.sort(key=lambda i: i["decided_at"])
    return {"items": items, "repo": status()}


def feedback_apply(items: list) -> dict:
    """把确认过的「不该推」逐条回写热点库并推送。items: [{key, reason}]，reason 是本人在清单里看过（可改过）的那句原因。
    先拉取最新；某一条失败就停下，已成功的照常记下，返回里说明停在哪条、为什么。"""
    r = repo()
    cli = r / "scripts" / "radar_pool_cli.py"
    if not (r / ".git").exists() or not cli.is_file():
        raise RadarError(f"热点库本机克隆不完整（{r}），没有回写。先在线索页点「同步」。")
    want = {}
    for it in items or []:
        key, reason = str((it or {}).get("key") or ""), re.sub(r"\s+", " ", str((it or {}).get("reason") or "")).strip()
        if not key or not reason:
            raise ValueError("每条都要有一句原因")
        want[key] = reason[:200]
    if not want:
        raise ValueError("没有要回写的条目")
    sync()
    done, failed = [], None
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "PYTHONUTF8": "1"}
    with _LOCK:
        triage = _load_triage()
        for key, reason in want.items():
            rec = triage["events"].get(key)
            if not rec or not _needs_feedback(rec):
                continue
            results, err = [], ""
            for item_id in rec.get("ids") or []:
                try:
                    p = subprocess.run([sys.executable, "-X", "utf8", str(cli), "feedback", "--repo", str(r), "--item-id", item_id,
                                        "--action", "reject", "--reason", reason, "--push-git"],
                                       capture_output=True, text=True, timeout=180, env=env, cwd=str(r))
                except subprocess.TimeoutExpired:
                    err = "推送 GitHub 超时"
                    break
                try:
                    out = json.loads(p.stdout or "{}")
                except json.JSONDecodeError:
                    out = {}
                if p.returncode != 0 or not out.get("ok"):
                    try:
                        err = json.loads(p.stderr or "{}").get("error", "")
                    except json.JSONDecodeError:
                        err = ""
                    err = err or (p.stderr or p.stdout or "热点库的反馈命令没有成功").strip().splitlines()[-1][:300]
                    break
                results.append({"item_id": item_id, "git": out.get("git_status"), "rule": out.get("appended_rule")})
            if results:
                rec["feedback"] = {"reason": reason, "results": results}
            if err:
                failed = {"key": key, "title": rec.get("title", ""), "error": err}
                break
            rec["fed_back_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
            rec["reason"] = FEEDBACK_PREFIX + reason
            done.append({"key": key, "title": rec.get("title", ""), "results": results})
        if done or failed:
            _save_triage(triage)
    return {"ok": failed is None, "done": done, "failed": failed, "left": feedback_pending()["items"]}
