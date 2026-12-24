"""《每周一游》每周例行分析：扫描各期、读取底稿、收稿（上传压缩包按轮次存放）。

目录约定见 .agents/skills/weekly-game-deck/references/weekly-pages.md：
    每周一游/01_每周分析/NN期_YYYY-Www_游戏名/
        00_任务简报.md  01_资料与数据/  02_页面文案.md  03_视觉与网页/web-presentation/
        04_群消息草稿/  90_本期交付/
工作台新增一个目录：05_收稿/第N轮_YYYYMMDD-HHMM/（原包/、内容/、00_导入记录.json）。
审稿（wg_review.py）另写 .workbench/review.json；这里只读它判断最新一轮讨论过或通过了没有。
收稿只新增目录，不覆盖、不改动期目录里已有的任何文件。

演示稿（HTML）由独立端口的只读服务提供（见 server.py 的 DeckHandler），与工作台不同源：
上传来的网页脚本碰不到工作台的接口。
"""
from __future__ import annotations

import hashlib
import json
import re
import shutil
import stat
import time
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path, PurePosixPath

import reports

ROOT_NAME = "每周一游"
WEEKLY_NAME = "01_每周分析"
INBOX = "05_收稿"
DIR_RE = re.compile(r"^(\d{1,3})期_(\d{4})-W(\d{2})_(.+)$")
ROUND_RE = re.compile(r"^第(\d+)轮_(\d{8})-(\d{4})$")
WEEK_RE = re.compile(r"^(\d{4})-W(\d{2})$")
BAD_NAME = re.compile(r'[\x00-\x1f/\\:*?"<>|]')

MAX_UPLOAD = 6 * 1024 ** 3          # 单个上传 6 GB
MAX_EXTRACT = 12 * 1024 ** 3        # 解压后总量 12 GB
MAX_ENTRIES = 40000
SINGLE_EXT = {".pptx", ".pdf", ".html", ".htm", ".md", ".docx", ".key"}
SKIP_PARTS = {"__MACOSX", ".DS_Store", "Thumbs.db", ".git", "node_modules"}

DOCS = {
    "copy": ("页面文案", ["02_页面文案.md"]),
    "brief": ("任务简报", ["00_任务简报.md"]),
    "verify": ("核验记录", ["01_资料与数据/核验记录.md", "核验记录.md", "04_群消息草稿/核验记录.md"]),
    "push": ("群消息草稿", ["04_群消息草稿/body.md", "04_群消息草稿/publish-content.md"]),
}


def root() -> Path:
    return reports.reports_root().parent / ROOT_NAME / WEEKLY_NAME


def archive_root() -> Path:
    return reports.reports_root().parent / ROOT_NAME / "90_历史归档"


def issue_id(dirname: str) -> str:
    return "g" + hashlib.sha1(f"weekly-game:{dirname}".encode("utf-8")).hexdigest()[:11]


def _iso_monday(year: int, week: int) -> date | None:
    try:
        return date.fromisocalendar(year, week, 1)
    except ValueError:
        return None


def _rel(folder: Path, p: Path) -> str:
    return p.relative_to(folder).as_posix()


def _find_deck(base: Path, max_depth: int = 6) -> Path | None:
    """在 base 下找演示稿入口：优先带 slides/ 或含 slide 标记的 index.html，取最浅的一个。"""
    if not base.is_dir():
        return None
    best: tuple[int, int, str, Path] | None = None
    stack = [(base, 0)]
    seen = 0
    while stack:
        d, depth = stack.pop()
        try:
            entries = sorted(d.iterdir(), key=lambda x: x.name)
        except OSError:
            continue
        for e in entries:
            if e.name in SKIP_PARTS or e.name.startswith("."):
                continue
            seen += 1
            if seen > 20000:
                break
            if e.is_dir():
                if depth + 1 <= max_depth and e.name not in ("assets", "source-assets", "slides", "standalone"):
                    stack.append((e, depth + 1))
            elif e.suffix.lower() in (".html", ".htm"):
                is_index = e.name.lower() == "index.html"
                deckish = is_index and ((d / "slides").is_dir() or "slide" in reports._read_text(e, 6000).lower())
                rank = 0 if deckish else (1 if is_index else 2)
                cand = (rank, depth, e.as_posix(), e)
                if best is None or cand[:3] < best[:3]:
                    best = cand
    return best[3] if best else None


def _slide_count(index: Path) -> int:
    slides = index.parent / "slides"
    n = 0
    if slides.is_dir():
        n = sum(1 for p in slides.iterdir() if p.suffix.lower() == ".html")
    if not n:
        n = len(re.findall(r'<section[^>]*class="[^"]*\bslide\b', reports._read_text(index)))
    return n


def _files_of(base: Path, exts: tuple[str, ...], max_depth: int = 4) -> list[Path]:
    out: list[Path] = []
    if not base.is_dir():
        return out
    stack = [(base, 0)]
    while stack:
        d, depth = stack.pop()
        try:
            entries = list(d.iterdir())
        except OSError:
            continue
        for e in entries:
            if e.name in SKIP_PARTS or e.name.startswith("."):
                continue
            if e.is_dir():
                if depth + 1 <= max_depth and e.name not in ("assets", "source-assets", "node_modules"):
                    stack.append((e, depth + 1))
            elif e.suffix.lower() in exts:
                out.append(e)
    return sorted(out, key=lambda p: (len(p.relative_to(base).parts), p.name))


def _file_info(folder: Path, p: Path) -> dict:
    st = p.stat()
    return {"name": p.name, "rel": _rel(folder, p), "size": st.st_size, "mtime": st.st_mtime}


def _rounds(folder: Path) -> list[dict]:
    inbox = folder / INBOX
    out = []
    if not inbox.is_dir():
        return out
    for d in inbox.iterdir():
        m = ROUND_RE.match(d.name)
        if not m or not d.is_dir():
            continue
        content = d / "内容"
        rec = {}
        try:
            rec = json.loads((d / "00_导入记录.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            pass
        deck = _find_deck(content)
        pdfs = _files_of(content, (".pdf",))
        pptx = _files_of(content, (".pptx",))
        copy = next((p for p in _files_of(content, (".md",)) if "页面文案" in p.name), None)
        ts = datetime.strptime(m.group(2) + m.group(3), "%Y%m%d%H%M")
        out.append({
            "n": int(m.group(1)), "dir": d.name, "rel": _rel(folder, d),
            "at": ts.isoformat(timespec="minutes"), "at_ts": ts.timestamp(),
            "source": rec.get("source_name", ""), "files": rec.get("file_count", 0), "bytes": rec.get("total_bytes", 0),
            "note": rec.get("note", ""), "backfill": bool(rec.get("backfill")), "checks": rec.get("checks") or [],
            "deck": {"rel": _rel(folder, deck), "slides": _slide_count(deck)} if deck else None,
            "pdf": [_file_info(folder, p) for p in pdfs[:5]],
            "pptx": [_file_info(folder, p) for p in pptx[:5]],
            "copy": _rel(folder, copy) if copy else None,
        })
    return sorted(out, key=lambda r: r["n"])


def _archive_pdf(issue: int) -> Path | None:
    """早期只留了 PPTX 的期次，归档里有一份 PDF 可以直接看。"""
    base = archive_root()
    if not base.is_dir():
        return None
    for d in sorted(base.iterdir()):
        if d.is_dir() and d.name.startswith("各期最新完整交付汇总"):
            for p in sorted(d.glob(f"【每周一游】{issue:02d}期*.pdf")):
                return p
    return None


def _review_status(folder: Path, n: int) -> str:
    """审稿页记下的这一轮状态：open 待审 / returned 已讨论 / approved 已通过。"""
    try:
        data = json.loads((folder / ".workbench" / "review.json").read_text(encoding="utf-8"))
        return str(data.get("rounds", {}).get(str(n), {}).get("status") or "open")
    except (OSError, ValueError, AttributeError):
        return "open"


def _describe(folder: Path) -> dict | None:
    m = DIR_RE.match(folder.name)
    if not m:
        return None
    issue, year, week, name = int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4)
    monday = _iso_monday(year, week)
    has = {k: next((c for c in cands if (folder / c).is_file()), None) for k, (_, cands) in DOCS.items()}
    delivery = folder / "90_本期交付"
    deck = _find_deck(delivery, 2) if delivery.is_dir() else None
    if not deck:
        deck = _find_deck(folder / "03_视觉与网页" / "web-presentation", 1)
    pptx = [_file_info(folder, p) for p in _files_of(delivery, (".pptx",), 1)]
    rounds = _rounds(folder)
    arch = None if deck else _archive_pdf(issue)
    # 瘦身后已交付期次不再留 PPTX，改由 90_本期交付/00_交付记录.json 标明已交付
    delivered = bool(pptx) or (delivery / "00_交付记录.json").is_file()

    if rounds and not delivered and rounds[-1]["backfill"]:
        # 已发布期次事后补录的网页稿（导入记录里 backfill 为 true），不算待验收
        status, label = "done", "已发布，补录网页稿"
    elif rounds and not delivered:
        rv = _review_status(folder, rounds[-1]["n"])
        if rv == "returned":
            status, label = "returned", f"第 {rounds[-1]['n']} 轮已讨论，等修改稿"
        elif rv == "approved":
            status, label = "approved", f"第 {rounds[-1]['n']} 轮已通过，待交付"
        else:
            status, label = "review", f"待验收，第 {rounds[-1]['n']} 轮"
    elif delivered:
        status, label = "done", "已交付"
    elif arch:
        status, label = "done", "已交付，归档 PDF"
    elif deck:
        status, label = "active", "有演示稿，未交付"
    elif has["brief"] or has["copy"]:
        status, label = "active", "已立项"
    elif has["push"]:
        status, label = "partial", "仅群消息草稿"
    else:
        status, label = "partial", "空目录"

    mt = [folder.stat().st_mtime]
    for rel in filter(None, has.values()):
        mt.append((folder / rel).stat().st_mtime)
    if deck:
        mt.append(deck.stat().st_mtime)
    mt += [p["mtime"] for p in pptx] + [r["at_ts"] for r in rounds]
    mtime = max(mt)
    return {
        "id": issue_id(folder.name), "kind": "weekly_game", "kind_label": "每周一游", "key": folder.name,
        "dir": f"{ROOT_NAME}/{WEEKLY_NAME}/{folder.name}",
        "issue": issue, "year": year, "week": week, "week_label": f"{year}-W{week:02d}", "name": name,
        "title": f"第 {issue} 期｜{name}", "topic": name,
        "week_start": monday.isoformat() if monday else "",
        "week_end": (monday + timedelta(days=6)).isoformat() if monday else "",
        "status": status, "status_label": label,
        "docs": {k: {"label": DOCS[k][0], "rel": rel} for k, rel in has.items() if rel},
        "deck": {"rel": _rel(folder, deck), "slides": _slide_count(deck),
                 "final": delivery in deck.parents} if deck else None,
        "archive_pdf": arch.name if arch else None,
        "pptx": pptx, "rounds": rounds,
        "mtime": mtime, "mtime_iso": datetime.fromtimestamp(mtime).astimezone().isoformat(timespec="minutes"),
    }


def _scan() -> list[tuple[Path, dict]]:
    base = root()
    out = []
    if not base.is_dir():
        return out
    for d in base.iterdir():
        if d.is_dir():
            desc = _describe(d)
            if desc:
                out.append((d, desc))
    return sorted(out, key=lambda x: (-x[1]["issue"], x[1]["key"]))


def list_issues() -> list[dict]:
    return [d for _, d in _scan()]


def find(gid: str) -> tuple[Path, dict]:
    for folder, desc in _scan():
        if desc["id"] == gid:
            return folder, desc
    raise KeyError(gid)


def suggest() -> dict:
    items = list_issues()
    y, w, _ = date.today().isocalendar()
    return {"issue": max((d["issue"] for d in items), default=0) + 1, "week": f"{y}-W{w:02d}"}


def info() -> dict:
    base = root()
    return {"root": f"{ROOT_NAME}/{WEEKLY_NAME}", "exists": base.is_dir(),
            "skill": ".agents/skills/weekly-game-deck/SKILL.md",
            "naming": f"{ROOT_NAME}/{WEEKLY_NAME}/NN期_YYYY-Www_游戏名/"}


def safe_path(folder: Path, rel: str) -> Path | None:
    p = (folder / rel).resolve()
    try:
        parts = p.relative_to(folder.resolve()).parts
    except ValueError:
        return None
    if ".workbench" in parts or any(x.startswith(".") for x in parts):
        return None
    return p


def resolve_file(gid: str, rel: str) -> Path | None:
    """演示稿服务用：只放行本期目录里的文件；`@archive/` 前缀指向归档 PDF。"""
    folder, desc = find(gid)
    if rel.startswith("@archive/"):
        if desc.get("archive_pdf") and rel[9:] == desc["archive_pdf"]:
            return _archive_pdf(desc["issue"])
        return None
    return safe_path(folder, rel)


def doc_source(gid: str, name: str, round_n: int | None = None) -> tuple[Path, dict, Path, str]:
    """返回（期目录, 描述, Markdown 文件, 显示名）。"""
    folder, desc = find(gid)
    if round_n:
        r = next((x for x in desc["rounds"] if x["n"] == round_n), None)
        if not r or not r.get("copy") or name != "copy":
            raise KeyError(name)
        return folder, desc, folder / r["copy"], f"第 {round_n} 轮｜页面文案"
    d = desc["docs"].get(name)
    if not d:
        raise KeyError(name)
    return folder, desc, folder / d["rel"], d["label"]


# ---------------------------------------------------------------- 收稿
def _clean_filename(name: str) -> str:
    name = PurePosixPath(str(name or "").replace("\\", "/")).name
    name = BAD_NAME.sub("_", name).strip(" .")
    return name[:120] or "稿件"


def _zip_name(zi: zipfile.ZipInfo) -> str:
    """没打 UTF-8 标记的条目名被 zipfile 按 cp437 解码：还原字节后按 UTF-8 / GBK 试。"""
    name = zi.filename
    if zi.flag_bits & 0x800:
        return name
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name
    for enc in ("utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return name


def _safe_parts(name: str) -> list[str] | None:
    name = name.replace("\\", "/")
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        return None
    parts = [p for p in name.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        return None
    if any(p in SKIP_PARTS or p.startswith("._") for p in parts):
        return []
    return [BAD_NAME.sub("_", p)[:200] for p in parts]


def _extract(zpath: Path, dest: Path) -> tuple[list[dict], int, int]:
    files, total, skipped = [], 0, 0
    with zipfile.ZipFile(zpath) as zf:
        infos = zf.infolist()
        if len(infos) > MAX_ENTRIES:
            raise ValueError(f"压缩包里有 {len(infos)} 个条目，超过上限 {MAX_ENTRIES}")
        if sum(i.file_size for i in infos) > MAX_EXTRACT:
            raise ValueError("解压后超过 12 GB，请拆开或去掉不需要的素材后再传")
        droot = dest.resolve()
        for zi in infos:
            if zi.is_dir():
                continue
            if stat.S_ISLNK(zi.external_attr >> 16):
                skipped += 1
                continue
            parts = _safe_parts(_zip_name(zi))
            if parts is None:
                raise ValueError(f"压缩包里有越出目录的路径，已拒收：{zi.filename[:80]}")
            if not parts:
                skipped += 1
                continue
            target = dest.joinpath(*parts)
            if droot not in target.resolve().parents:
                raise ValueError(f"压缩包里有越出目录的路径，已拒收：{zi.filename[:80]}")
            target.parent.mkdir(parents=True, exist_ok=True)
            h = hashlib.sha256()
            n = 0
            with zf.open(zi) as src, open(target, "wb") as out:
                while chunk := src.read(1024 * 1024):
                    n += len(chunk)
                    total += len(chunk)
                    if total > MAX_EXTRACT:
                        raise ValueError("解压后超过 12 GB，已中止")
                    h.update(chunk)
                    out.write(chunk)
            files.append({"path": "/".join(parts), "bytes": n, "sha256": h.hexdigest()})
    return files, total, skipped


def _new_issue_dir(no: int, week: str, name: str) -> Path:
    if not 1 <= no <= 999:
        raise ValueError("期号应为 1–999 的整数")
    m = WEEK_RE.match(week or "")
    if not m or not _iso_monday(int(m.group(1)), int(m.group(2))):
        raise ValueError("工作周格式应为 YYYY-Www，例如 2026-W50")
    name = re.sub(r"\s+", "_", BAD_NAME.sub("", name or "").strip(" ._"))[:40]
    if not name:
        raise ValueError("请填写游戏名")
    for d in list_issues():
        if d["issue"] == no:
            raise ValueError(f"第 {no} 期已经存在（{d['name']}），请直接选这一期")
    base = root()
    if not base.is_dir():
        raise ValueError(f"没找到目录 {ROOT_NAME}/{WEEKLY_NAME}")
    folder = base / f"{no:02d}期_{week}_{name}"
    folder.mkdir()
    return folder


def receive(target: str, filename: str, stream, length: int, *, no: int = 0, week: str = "", name: str = "",
            note: str = "") -> dict:
    """收一份稿：target 是已有期次的 id，或 "new"（按 no / week / name 新建期目录）。"""
    if length <= 0:
        raise ValueError("空文件")
    if length > MAX_UPLOAD:
        raise ValueError("单个文件不能超过 6 GB")
    fname = _clean_filename(filename)
    ext = Path(fname).suffix.lower()
    if ext != ".zip" and ext not in SINGLE_EXT:
        raise ValueError("请上传 .zip 压缩包，或单个 .pptx / .pdf / .html / .md 文件")

    created = False
    if target == "new":
        folder = _new_issue_dir(no, week, name)
        created = True
    else:
        folder, _ = find(target)
    inbox = folder / INBOX
    inbox.mkdir(exist_ok=True)
    n = max([int(m.group(1)) for d in inbox.iterdir() if (m := ROUND_RE.match(d.name))] or [0]) + 1
    rdir = inbox / f"第{n}轮_{time.strftime('%Y%m%d-%H%M')}"
    tmp = inbox / f".收稿中-{n}"
    if tmp.exists():
        shutil.rmtree(tmp)
    (tmp / "内容").mkdir(parents=True)
    try:
        dest = (tmp / "原包" / fname) if ext == ".zip" else (tmp / "内容" / fname)
        dest.parent.mkdir(exist_ok=True)
        h = hashlib.sha256()
        left = length
        with open(dest, "wb") as f:
            while left > 0:
                chunk = stream.read(min(1024 * 1024, left))
                if not chunk:
                    break
                h.update(chunk)
                f.write(chunk)
                left -= len(chunk)
        if left:
            raise ValueError("上传中断，请重试")
        if ext == ".zip":
            if not zipfile.is_zipfile(dest):
                raise ValueError("这不是有效的 zip 压缩包")
            files, total, skipped = _extract(dest, tmp / "内容")
            if not files:
                raise ValueError("压缩包里没有可用的文件")
            # 只有一层外壳目录时保持原样，不做改名或上提
        else:
            files, total, skipped = [{"path": fname, "bytes": length, "sha256": h.hexdigest()}], length, 0
        record = {
            "round": n, "received_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "source_name": fname, "source_bytes": length, "source_sha256": h.hexdigest(),
            "file_count": len(files), "total_bytes": total, "skipped_entries": skipped,
            "note": str(note or "")[:500],
            "content_changes": "无正文修改；跳过 macOS 元数据与符号链接；修复 ZIP 中文路径解码。",
            "files": files,
        }
        (tmp / "00_导入记录.json").write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.rename(rdir)
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        try:
            inbox.rmdir()  # 只在空的时候删得掉
            if created:
                folder.rmdir()
        except OSError:
            pass
        raise
    desc = _describe(folder)
    return {"issue": desc, "round": n, "created": created, "files": len(files), "bytes": total, "skipped": skipped}


def reveal_path(gid: str, round_n: int | None = None) -> Path:
    folder, desc = find(gid)
    if round_n:
        r = next((x for x in desc["rounds"] if x["n"] == round_n), None)
        if not r:
            raise KeyError(f"第 {round_n} 轮")
        return folder / r["rel"]
    return folder
