"""扫描 专项分析/ 目录：判定状态、阶段、主稿与版本。

状态以目录前缀【已完成】/【进行中】为准；主稿按 -vN 数字排序取最新，不信 README 里写的版本号。
专项页的「定稿」按钮走 finalize()：目录前缀改成【已完成】，历史旧版移到项目根 _待删除_日期/，清单留档 维护记录/；不改文件内容。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_REPORTS_ROOT = PROJECT_ROOT / "专项分析"

DIR_RE = re.compile(r"^【(已完成|进行中)】(\d{4}-\d{2}-\d{2})-(.+)$")
MAIN_RE = re.compile(r"^最终交付版-(.+?)(?:-v(\d+))?\.(md|html)$")
STATUS_KEY = {"已完成": "done", "进行中": "active"}
# 过程资料：专项目录里的「过程资料-<名称>.md」。不进最终报告正文，稿件页里开成可拖动的子页面看和改（本人 2026-12-16 提）
PROC_RE = re.compile(r"^过程资料-(.+)\.md$")
HIDDEN_DIRS = {".workbench", "assets", "数据", "审阅记录", "会话日志"}


def reports_root() -> Path:
    env = os.environ.get("WORKBENCH_REPORTS_ROOT")
    return Path(env).expanduser().resolve() if env else DEFAULT_REPORTS_ROOT


def report_id(dirname: str) -> str:
    """URL 友好的稳定 ID：目录名的短哈希（目录名含空格与全角括号）。"""
    return hashlib.sha1(dirname.encode("utf-8")).hexdigest()[:12]


def _read_text(p: Path, limit: int | None = None) -> str:
    try:
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            return f.read(limit) if limit else f.read()
    except OSError:
        return ""


def _strip_md(s: str) -> str:
    s = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", s)
    s = s.replace("**", "").replace("`", "")
    return re.sub(r"\s+", " ", s).strip()


def _readme_info(readme: str) -> dict:
    stage = ""
    m = re.search(r"^\|\s*当前阶段\s*\|\s*(.+?)\s*\|\s*$", readme, re.M)
    if m:
        stage = m.group(1)
    else:
        m = re.search(r"^\s*[-*]\s*\*\*专题状态\*\*[：:]\s*(.+)$", readme, re.M)
        if m:
            stage = m.group(1)
    title = ""
    m = re.search(r"^#\s+(.+)$", readme, re.M)
    if m:
        title = re.split(r"[｜|]", m.group(1))[0].strip()
    # 只数显式未勾选的任务框，避免把版本日志条目误算成待办
    todos = len(re.findall(r"^\s*[-*]\s*\[ \]", readme, re.M))
    return {"stage": _strip_md(stage)[:240], "title": title, "todos": todos}


def _versions(folder: Path) -> list[dict]:
    out = []
    for p in folder.iterdir():
        if not p.is_file():
            continue
        m = MAIN_RE.match(p.name)
        if not m:
            continue
        out.append({
            "file": p.name,
            "topic": m.group(1),
            "version": int(m.group(2)) if m.group(2) else 0,
            "ext": m.group(3),
            "mtime": p.stat().st_mtime,
        })
    out.sort(key=lambda v: (v["version"], v["ext"] == "md"), reverse=True)
    return out


def _proc_registry(folder: Path) -> list[str]:
    """登记成过程资料的已有文件（相对专项目录的路径），存在 .workbench/proc.json。"""
    try:
        data = json.loads((folder / ".workbench" / "proc.json").read_text(encoding="utf-8"))
        return [str(x) for x in data.get("files", [])]
    except (OSError, ValueError, AttributeError):
        return []


def _proc_path_ok(folder: Path, rel: str) -> bool:
    """专项目录里的一份 md，不在 .workbench 里，也不是主稿的某个版本。"""
    if not rel or "\\" in rel or rel.startswith("/") or not rel.endswith(".md"):
        return False
    parts = Path(rel).parts
    if any(x in ("..", ".") or x.startswith(".") for x in parts) or MAIN_RE.match(parts[-1]):
        return False
    try:
        p = (folder / rel).resolve()
        p.relative_to(folder.resolve())
    except (OSError, ValueError):
        return False
    return p.is_file()


def is_proc(folder: Path, rel: str) -> bool:
    """是不是这个专项的过程资料：根目录下的「过程资料-<名称>.md」，或登记过的已有文件。"""
    if not _proc_path_ok(folder, rel or ""):
        return False
    return bool(PROC_RE.match(rel)) or rel in _proc_registry(folder)


def proc_name(rel: str) -> str:
    m = PROC_RE.match(rel)
    return m.group(1) if m else Path(rel).stem


def proc_docs(folder: Path) -> list[dict]:
    out = []
    for p in folder.iterdir():
        if PROC_RE.match(p.name) and p.is_file():
            out.append({"file": p.name, "name": proc_name(p.name), "mtime": p.stat().st_mtime})
    for rel in _proc_registry(folder):
        if _proc_path_ok(folder, rel) and not any(o["file"] == rel for o in out):
            out.append({"file": rel, "name": proc_name(rel), "mtime": (folder / rel).stat().st_mtime})
    out.sort(key=lambda v: v["mtime"], reverse=True)
    return out


def proc_candidates(folder: Path) -> list[dict]:
    """专项目录里还没算作过程资料的 md（根目录和下一层子目录），供「添加已有文件」挑。"""
    have = {o["file"] for o in proc_docs(folder)}
    out = []
    for p in list(folder.glob("*.md")) + list(folder.glob("*/*.md")):
        rel = p.relative_to(folder).as_posix()
        if rel not in have and _proc_path_ok(folder, rel):
            out.append({"file": rel, "mtime": p.stat().st_mtime, "size": p.stat().st_size})
    out.sort(key=lambda v: v["mtime"], reverse=True)
    return out[:60]


def add_proc(folder: Path, desc: dict, rel: str) -> dict:
    """把专项目录里已有的一份 md 登记成过程资料：只记一笔，不移动、不改文件。"""
    if desc.get("kind"):
        raise ValueError("只有专项支持过程资料")
    if not _proc_path_ok(folder, rel):
        raise ValueError("只能添加这个专项目录里的 Markdown 文件（主稿的各个版本除外）")
    files = _proc_registry(folder)
    if rel not in files and not PROC_RE.match(rel):
        files.append(rel)
        d = folder / ".workbench"
        d.mkdir(exist_ok=True)
        tmp = d / ".proc.json.tmp"
        tmp.write_text(json.dumps({"files": files}, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(d / "proc.json")
    return {"file": rel, "name": proc_name(rel), "mtime": (folder / rel).stat().st_mtime}


def create_proc(folder: Path, desc: dict, name: str) -> dict:
    """在进行中专项里新建一份过程资料，只写一行标题。"""
    if desc.get("kind") or desc["status"] != "active":
        raise ValueError("只有进行中的专项能新建过程资料")
    name = re.sub(r"\s+", " ", name).strip()
    if not name:
        raise ValueError("请填写过程资料的名称")
    if len(name) > 40:
        raise ValueError(f"名称最多 40 个字，当前 {len(name)} 个")
    bad = sorted({c for c in name if c in BAD_TOPIC_CHARS or ord(c) < 32})
    if bad or name.startswith("."):
        raise ValueError("名称不能包含 / \\ : * ? \" < > | 这些字符（会用作文件名）")
    p = folder / f"过程资料-{name}.md"
    if p.exists():
        raise ValueError(f"已经有同名的过程资料：{p.name}")
    p.write_text(f"# {name}\n\n", encoding="utf-8")
    return {"file": p.name, "name": name, "mtime": p.stat().st_mtime}


def _fallback_html(folder: Path) -> list[dict]:
    """专题分享等无「最终交付版-」前缀的交付物：取目录下 HTML。"""
    out = []
    for p in folder.glob("*.html"):
        out.append({"file": p.name, "topic": p.stem, "version": 0, "ext": "html", "mtime": p.stat().st_mtime})
    out.sort(key=lambda v: v["mtime"], reverse=True)
    return out


def _latest_mtime(folder: Path) -> float:
    latest = folder.stat().st_mtime
    for p in folder.iterdir():
        if p.name.startswith(".") or p.name in HIDDEN_DIRS:
            continue
        try:
            latest = max(latest, p.stat().st_mtime)
        except OSError:
            pass
    return latest


def describe(folder: Path) -> dict | None:
    m = DIR_RE.match(folder.name)
    if not m or not folder.is_dir():
        return None
    status = STATUS_KEY[m.group(1)]
    readme = _read_text(folder / "README.md")
    info = _readme_info(readme)
    versions = _versions(folder) or _fallback_html(folder)
    md_versions = [v for v in versions if v["ext"] == "md"]
    main = None
    if md_versions:
        main = md_versions[0]
        # 同号 HTML 比 MD 更新时仍以 MD 为可编辑主稿
    elif versions:
        main = versions[0]
    title = ""
    if main and main["ext"] == "md":
        h1 = re.search(r"^#\s+(.+)$", _read_text(folder / main["file"], 4000), re.M)
        if h1:
            title = _strip_md(h1.group(1))
    mtime = _latest_mtime(folder)
    return {
        "id": report_id(folder.name),
        "dir": folder.name,
        "status": status,
        "status_label": m.group(1),
        "start_date": m.group(2),
        "topic": m.group(3),
        "title": title or info["title"] or m.group(3),
        "stage": info["stage"],
        "todos": info["todos"],
        "main": main,
        "versions": versions,
        "max_version": max((v["version"] for v in versions), default=0),
        "editable": status == "active" and bool(main) and main["ext"] == "md",
        "mtime": mtime,
        "mtime_iso": datetime.fromtimestamp(mtime).astimezone().isoformat(timespec="minutes"),
        "has_readme": bool(readme),
        "has_verify_log": (folder / "核验记录.md").is_file(),
        "proc": proc_docs(folder),
    }


def list_reports() -> list[dict]:
    root = reports_root()
    out = []
    if not root.is_dir():
        return out
    for p in sorted(root.iterdir()):
        try:
            d = describe(p)
        except OSError:
            d = None
        if d:
            out.append(d)
    out.sort(key=lambda r: (r["status"] != "active", -r["mtime"]))
    return out


def find(rid: str) -> tuple[Path, dict]:
    root = reports_root()
    if rid.startswith("p"):  # 周报 / 双周汇报 / 月报（periodic.pid 以 p 开头，专项 ID 是纯十六进制）
        import periodic
        return periodic.find(rid)
    for p in root.iterdir():
        if DIR_RE.match(p.name) and report_id(p.name) == rid:
            d = describe(p)
            if d:
                return p, d
    raise KeyError(rid)


def resolve_version_file(folder: Path, desc: dict, filename: str | None) -> dict:
    if not filename:
        if not desc["main"]:
            raise KeyError("该专项尚无主稿")
        return desc["main"]
    for v in desc["versions"]:
        if v["file"] == filename:
            return v
    if is_proc(folder, filename):
        return {"file": filename, "topic": proc_name(filename), "version": 0, "ext": "md", "mtime": (folder / filename).stat().st_mtime, "proc": True}
    raise KeyError(filename)


README_TEMPLATE = """# {topic}｜专题状态页

## 一、基本信息

| 项目 | 内容 |
| --- | --- |
| 专题名称 | {topic} |
| 开题日期 | {date} |
| 当前阶段 | 阶段 1（开题，由专项分析工作台新建） |
| 主稿 | {main} |
| 密级 | 内部 |

## 二、文件清单

| 文件 | 说明 |
| --- | --- |
| [README.md](README.md) | 专题状态页与跨机续作入口 |
| [核验记录.md](核验记录.md) | 一手源核验记录 |

## 三、版本日志与待办

- [ ] 明确分析范围与分析框架
"""

VERIFY_TEMPLATE = """# {topic}｜核验记录

| 序号 | 事实 / 数据 | 一手来源 | 核验日期 | 结论 |
| --- | --- | --- | --- | --- |
"""

MAIN_TEMPLATE = """# {topic}

## 核心要点

（待全文完成后最后撰写）

## 一、

### （一）

"""

BAD_TOPIC_CHARS = '/\\:*?"<>|'


def folder_topic(topic: str) -> str:
    """专题名 → 目录名用的短名。「【敏捷分析】Fable 5.2」这类分类前缀转成「敏捷分析-Fable 5.2」，
    目录名里只保留开头的【进行中】/【已完成】一对方括号，状态识别不受影响。"""
    name = re.sub(r"【([^】]*)】\s*", lambda m: f"{m.group(1).strip()}-" if m.group(1).strip() else "", topic)
    name = name.replace("【", "").replace("】", "")
    # 标题惯用「名称 - 20261208」结尾，目录名开头已有开题日期，末尾的日期不再重复
    name = re.sub(r"[\s\-–—_]*(?:20\d{2}[-./]?\d{2}[-./]?\d{2})\s*$", "", name)
    return re.sub(r"-{2,}", "-", name).strip(" -")


def create_report(topic: str, with_main: bool = True) -> dict:
    topic = re.sub(r"\s+", " ", topic).strip()
    if not topic:
        raise ValueError("请填写专题名称")
    if len(topic) > 80:
        raise ValueError(f"专题名称最多 80 个字，当前 {len(topic)} 个")
    bad = sorted({c for c in topic if c in BAD_TOPIC_CHARS or ord(c) < 32})
    if bad:
        shown = " ".join(c if ord(c) >= 32 else "控制字符" for c in bad)
        raise ValueError(f"专题名称不能包含 {shown}（会用作文件夹名）")
    name = folder_topic(topic)
    if not name or name.startswith("."):
        raise ValueError("专题名称除了方括号里的分类，还需要写正文名称")
    date = datetime.now().strftime("%Y-%m-%d")
    folder = reports_root() / f"【进行中】{date}-{name}"
    if folder.exists():
        raise ValueError(f"今天已经建过同名专项：{folder.name}")
    safe = re.sub(r"\s+", "_", name)
    main_name = f"最终交付版-{safe}-v1.md" if with_main else ""
    try:
        folder.mkdir(parents=True)
    except OSError as e:
        raise ValueError(f"无法在 {folder.parent} 新建文件夹：{e.strerror or e}") from e
    (folder / "assets").mkdir()
    (folder / "数据").mkdir()
    (folder / "README.md").write_text(README_TEMPLATE.format(topic=topic, date=date, main=f"[{main_name}]({main_name})" if main_name else "尚无"), encoding="utf-8")
    (folder / "核验记录.md").write_text(VERIFY_TEMPLATE.format(topic=topic), encoding="utf-8")
    if with_main:
        (folder / main_name).write_text(MAIN_TEMPLATE.format(topic=topic), encoding="utf-8")
    return describe(folder)


def finalize_target(folder: Path) -> Path:
    """定稿前的检查：只有进行中、已有主稿的专项能定稿；返回改名后的目录。"""
    m = DIR_RE.match(folder.name)
    if not m or m.group(1) != "进行中":
        raise ValueError("只有进行中的专项可以定稿")
    desc = describe(folder)
    if not desc or not desc["main"]:
        raise ValueError("这个专项还没有主稿，不能定稿")
    target = folder.with_name("【已完成】" + folder.name[len("【进行中】"):])
    if target.exists():
        raise ValueError(f"已经有同名的已完成专项：{target.name}")
    return target


def _stale_refs(root: Path, old_name: str, skip: Path) -> list[str]:
    """别的专项里还写着旧目录名（含链接里的 %20 写法）的 Markdown，只列出来，不改。"""
    from urllib.parse import quote
    needles = {old_name, old_name.replace(" ", "%20"), quote(old_name)}
    out = []
    for p in sorted(list(root.glob("*.md")) + list(root.glob("*/*.md"))):
        if skip in p.parents:
            continue
        text = _read_text(p)
        if any(n in text for n in needles):
            out.append(str(p.relative_to(root)))
    return out


def old_versions(folder: Path) -> list[dict]:
    """定稿时要清走的历史旧版：「最终交付版-」各版里，版本号低于最新版的全部文件。
    最新版本号的 md / html 都留下；最新的 Markdown 主稿即使版本号低于 HTML 也留下。"""
    vs = _versions(folder)
    if not vs:
        return []
    top = max(v["version"] for v in vs)
    md_top = max((v["version"] for v in vs if v["ext"] == "md"), default=None)
    return sorted((v for v in vs if v["version"] < top and not (v["ext"] == "md" and v["version"] == md_top)),
                  key=lambda v: (v["version"], v["ext"]))


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _archive_record(project: Path, now: datetime, topic: str, old_name: str, new_name: str,
                    kept: list[dict], removed: list[dict], trash_rel: str, readme_stale: list[str]) -> str:
    """按专项规范把清理清单（SHA-256）留档到 维护记录/YYYYMMDD-<专题>完结归档与旧版清理/，并登记索引。"""
    base = project / "维护记录"
    d = base / f"{now:%Y%m%d}-{topic}完结归档与旧版清理"
    if d.exists():
        d = base / f"{now:%Y%m%d}-{topic}完结归档与旧版清理-{now:%H%M%S}"
    d.mkdir(parents=True)
    row = lambda f, note: f"| `{f['file']}` | {f['bytes']:,} | `{f['sha256']}` | {note} |"
    lines = [
        f"# {topic} 完结归档与旧版清理记录", "",
        f"- **执行时间**：{now:%Y-%m-%d %H:%M}（本机时间）",
        "- **授权依据**：本人在专项分析工作台该专项页点击「定稿」并在确认框确认。",
        "- **涉及目录**：", f"  - 变更前：`专项分析/{old_name}/`", f"  - 变更后：`专项分析/{new_name}/`", "",
        "## 一、最终保留定稿件", "", "| 文件名 | 字节数 | SHA-256 | 说明 |", "| --- | ---: | --- | --- |",
        *[row(f, "最终定稿") for f in kept], "",
        "`README.md`、`核验记录*.md`、`审阅记录/`、`数据/`、`assets/` 与 `.workbench/` 等其余内容原样保留。", "",
        "## 二、已清理历史旧版清单（SHA-256 留证）", "",
    ]
    if removed:
        lines += ["| 文件名 | 字节数 | SHA-256 | 处置 |", "| --- | ---: | --- | --- |",
                  *[row(f, f"移到 `{trash_rel}/`") for f in removed], "",
                  f"旧版没有永久删除，放在项目根 `{trash_rel}/`，由本人确认后清空；要恢复就移回专项目录。", ""]
    else:
        lines += ["没有历史旧版需要清理。", ""]
    lines += ["## 三、遗留事项", ""]
    lines += ([f"- 专项 `README.md` 里还有 {len(readme_stale)} 处链接指向已清走的旧版：" + "、".join(f"`{x}`" for x in readme_stale) + "，未自动改。"]
              if readme_stale else ["- 专项 `README.md` 里没有指向已清走旧版的链接。"])
    lines += ["- 本记录由工作台自动生成；工作台没有核对正文里的素材引用，也没有改任何文件内容。", ""]
    (d / "完结归档记录.md").write_text("\n".join(lines), encoding="utf-8")
    idx = base / "README.md"
    try:
        text = idx.read_text(encoding="utf-8")
        at = text.index("\n## 二、")
        entry = f"| {now:%Y-%m-%d} | [{d.name}/]({d.name.replace(' ', '%20')}/完结归档记录.md) | {topic} 在工作台点「定稿」完结，清理历史旧版 {len(removed)} 个文件 |\n"
        idx.write_text(text[:at].rstrip("\n") + "\n" + entry + text[at:], encoding="utf-8")
    except (OSError, ValueError):
        pass
    return str(d.relative_to(project))


def finalize(folder: Path) -> dict:
    """定稿：按专项规范完结。①给保留件和待清旧版算 SHA-256，留档到 维护记录/；②把目录前缀【进行中】改成【已完成】；
    ③把历史旧版移到项目根 `_待删除_YYYYMMDD/专项分析/<目录名>/`（不永久删除）。不改任何文件内容。
    目录名变了，专项 ID 也跟着变，调用方要用返回的新 ID。"""
    target = finalize_target(folder)
    old_name = folder.name
    topic = DIR_RE.match(old_name).group(3)
    project = reports_root().parent
    now = datetime.now()
    olds = old_versions(folder)
    old_files = {v["file"] for v in olds}
    info = lambda v: {"file": v["file"], "bytes": (folder / v["file"]).stat().st_size, "sha256": _sha256(folder / v["file"])}
    try:
        removed = [info(v) for v in olds]
        kept = [info(v) for v in _versions(folder) if v["file"] not in old_files]
    except OSError as e:
        raise ValueError(f"读不了待清理的文件：{e.strerror or e}") from e
    readme = _read_text(folder / "README.md")
    from urllib.parse import quote
    readme_stale = [f for f in sorted(old_files) if f in readme or quote(f) in readme]
    trash = project / f"_待删除_{now:%Y%m%d}" / "专项分析" / target.name
    trash_rel = str(trash.relative_to(project))
    try:
        record = _archive_record(project, now, topic, old_name, target.name, kept, removed, trash_rel, readme_stale)
    except OSError as e:
        raise ValueError(f"维护记录写不进去，没有定稿：{e.strerror or e}") from e
    try:
        os.rename(folder, target)
    except OSError as e:
        raise ValueError(f"文件夹改名失败：{e.strerror or e}") from e
    moved, failed = [], []
    if removed:
        try:
            trash.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass
        for f in removed:
            dst = trash / f["file"]
            try:
                if dst.exists():
                    dst = trash / f"{now:%H%M%S}-{f['file']}"
                os.rename(target / f["file"], dst)
                moved.append(f["file"])
            except OSError:
                failed.append(f["file"])
    return {"report": describe(target), "old_id": report_id(old_name), "old_dir": old_name,
            "refs": _stale_refs(reports_root(), old_name, target),
            "cleaned": moved, "clean_failed": failed, "trash": trash_rel, "record": record, "readme_stale": readme_stale}
