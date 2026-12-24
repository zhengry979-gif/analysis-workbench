"""交稿箱：实习生经 Google Drive 共享文件夹交稿，工作台自动收进来；周报、月报在这里审稿。

交稿箱在项目根（专项分析/ 的上一级）的 交稿箱/ 下：<周报|月报|每周一游>/<期次文件夹>/第N轮/，约定见 交稿箱/00_交稿规范.md。
- 一轮算交完：有 00_交稿记录.json，且记录里每个文件都已同步到、大小和 SHA-256 都对上；没有记录（手动拖进来）时，10 分钟没有变化。
- 收稿只读交稿箱、只复制，不改不删交稿箱里的任何东西：
  每周一游进 每周一游/01_每周分析/<期>/05_收稿/第N轮_时间/内容/（沿用 weekly_game 的收稿格式，审稿用 wg_review）；
  周报、月报进 周报|月报/收稿/<期次文件夹>/第N轮_时间/（md 和 assets/ 原样）。
  来源写在各轮 00_导入记录.json 的 box 字段，按它去重，同一轮只收一次。
- 后台每分钟扫一次（start()），也可以 POST /api/submit-box/scan 立刻扫。
- 周报、月报审稿记录存 <收稿/期次文件夹>/.workbench/review.json，状态与每周一游审稿页相同：待审 / 已讨论 / 已通过。
  要点只给本人看，不写回交稿箱、不发消息。
- 「通过」把这一轮的 md 复制成正式稿（周报/第N期-AI游戏引擎&AI游戏周报.md，图片进 周报/assets/第N期/；
  月报/YYYY-MM-…月报.md，图片进 月报/assets/YYYY-MM-…/），并把这一期标成撰写中，之后在稿件页改和定稿。正式稿已存在时不覆盖。
"""
from __future__ import annotations

import difflib
import hashlib
import html as htmlmod
import json
import os
import re
import secrets
import shutil
import threading
import time
import traceback

import workdays
from datetime import date, datetime
from pathlib import Path

import mdpatch
import periodic
import weekly_game

BOX_NAME = "交稿箱"
CATS = {"周报": "weekly", "月报": "monthly", "每周一游": "weekly_game"}
KIND_LABEL = {"weekly": "周报", "monthly": "月报", "weekly_game": "每周一游"}
RECORD = "00_交稿记录.json"
IMPORT_RECORD = "00_导入记录.json"
INBOX = "收稿"  # 周报/收稿/、月报/收稿/
ROUND_RE = re.compile(r"^第(\d{1,3})轮$")
IN_ROUND_RE = re.compile(r"^第(\d+)轮_(\d{8})-(\d{4})$")
WEEKLY_DIR = re.compile(r"^第(\d{1,4})期$")
MONTHLY_DIR = re.compile(r"^(\d{4})-(\d{2})-(AI游戏|AI游戏引擎)月报$")
QUIET = 600         # 没有交稿记录时，10 分钟没有变化才收
STALE = 1800        # 有记录但 30 分钟后仍对不上，标为有问题
SCAN_EVERY = 60
MAX_FILES = 5000
MAX_BYTES = 4 * 1024 ** 3
IMG_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
IMG_MAX = 10 * 1024 * 1024
STATUS_LABEL = {"open": "待审", "returned": "已讨论", "approved": "已通过"}
STORE = ".workbench/review.json"
MAX_TEXT = 2000

LOCK = threading.RLock()
_HASH: dict[tuple, str] = {}
_LAST: dict = {"at": 0.0, "rounds": [], "imported": [], "error": ""}


class BoxError(ValueError):
    pass


def box_root() -> Path:
    return periodic.docs_root() / BOX_NAME


def _skip(name: str) -> bool:
    # Drive 的临时文件（.tmp.driveupload 等）、系统文件一律不碰
    return name.startswith(".") or name.startswith("~$") or name in {"Thumbs.db", "desktop.ini", "Icon\r", "__MACOSX"}


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _sha(p: Path, size: int, mtime: float) -> str:
    key = (str(p), size, mtime)
    if key not in _HASH:
        h = hashlib.sha256()
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        if len(_HASH) > 20000:
            _HASH.clear()
        _HASH[key] = h.hexdigest()
    return _HASH[key]


def _walk(base: Path) -> list[dict]:
    """一轮文件夹里的文件（相对路径、大小、修改时间），跳过隐藏文件和链接；根下的交稿记录不算。"""
    out, stack = [], [base]
    while stack:
        d = stack.pop()
        try:
            entries = list(d.iterdir())
        except OSError:
            continue
        for p in entries:
            if _skip(p.name) or p.is_symlink():
                continue
            if p.is_dir():
                stack.append(p)
                continue
            if not p.is_file() or (d == base and p.name in (RECORD, IMPORT_RECORD)):
                continue
            st = p.stat()
            out.append({"path": p.relative_to(base).as_posix(), "bytes": st.st_size, "mtime": st.st_mtime})
            if len(out) > MAX_FILES:
                raise BoxError(f"文件超过 {MAX_FILES} 个")
    return sorted(out, key=lambda f: f["path"])


def _issue_key(kind: str, name: str) -> dict | None:
    if kind == "weekly":
        m = WEEKLY_DIR.match(name)
        return {"issue": int(m.group(1))} if m else None
    if kind == "monthly":
        m = MONTHLY_DIR.match(name)
        return {"month": f"{m.group(1)}-{m.group(2)}", "series": m.group(3)} if m else None
    m = weekly_game.DIR_RE.match(name)
    return {"issue": int(m.group(1)), "week": f"{m.group(2)}-W{m.group(3)}", "name": m.group(4)} if m else None


NAME_HINT = {"weekly": "第N期", "monthly": "YYYY-MM-AI游戏月报 或 YYYY-MM-AI游戏引擎月报",
             "weekly_game": "NN期_YYYY-Www_游戏名"}


# ====================================================================== 扫交稿箱
def _box_rounds() -> list[dict]:
    root = box_root()
    out = []
    if not root.is_dir():
        return out
    for cat, kind in CATS.items():
        cdir = root / cat
        if not cdir.is_dir():
            continue
        for idir in sorted(cdir.iterdir()):
            if _skip(idir.name) or not idir.is_dir():
                continue
            key = _issue_key(kind, idir.name)
            for rdir in sorted(idir.iterdir()):
                m = ROUND_RE.match(rdir.name)
                if not m or not rdir.is_dir():
                    continue
                out.append({"kind": kind, "kind_label": KIND_LABEL[kind], "issue_dir": idir.name, "key": key,
                            "box_round": int(m.group(1)), "src": f"{cat}/{idir.name}/{rdir.name}", "_dir": rdir})
    return out


def _judge(r: dict, now: float) -> None:
    """给交稿箱里的一轮定状态：ready 可以收 / waiting 等它稳定 / syncing 还在同步 / bad 有问题 / empty 空的。"""
    rdir: Path = r["_dir"]
    r.update(state="", reason="", files=0, bytes=0, newest=0.0, record=None, extra=[])
    if r["key"] is None:
        r.update(state="bad", reason=f"期次文件夹名「{r['issue_dir']}」不对，应为「{NAME_HINT[r['kind']]}」")
        return
    try:
        files = _walk(rdir)
    except BoxError as e:
        r.update(state="bad", reason=str(e))
        return
    rec_p = rdir / RECORD
    newest = max([f["mtime"] for f in files] + [rdir.stat().st_mtime] + ([rec_p.stat().st_mtime] if rec_p.is_file() else []))
    total = sum(f["bytes"] for f in files)
    r.update(files=len(files), bytes=total, newest=newest, _files=files)
    if total > MAX_BYTES:
        r.update(state="bad", reason="这一轮超过 4 GB")
        return
    age = now - newest
    if rec_p.is_file():
        try:
            rec = json.loads(rec_p.read_text(encoding="utf-8"))
            listed = rec.get("files") if isinstance(rec, dict) else None
            if not isinstance(listed, list):
                raise ValueError
        except (OSError, ValueError):
            r.update(state="syncing" if age < STALE else "bad", reason="交稿记录读不出来" + ("，等同步" if age < STALE else ""))
            return
        have = {f["path"]: f for f in files}
        missing, wrong, paths = [], [], set()
        for item in listed:
            path = str((item or {}).get("path") or "").replace("\\", "/").lstrip("/")
            if not path or ".." in path.split("/"):
                r.update(state="bad", reason=f"交稿记录里的路径不对：{path or '（空）'}")
                return
            paths.add(path)
            f = have.get(path)
            if not f:
                missing.append(path)
                continue
            try:
                ok = int(item.get("bytes", -1)) == f["bytes"]
            except (TypeError, ValueError):
                ok = False
            sha = str(item.get("sha256") or "").lower()
            if ok and sha:
                ok = _sha(rdir / path, f["bytes"], f["mtime"]) == sha
            if not ok:
                wrong.append(path)
        r["record"] = {k: rec.get(k) for k in ("kind", "issue", "round", "submitted_at", "submitter", "note") if k in rec}
        r["extra"] = [p for p in have if p not in paths][:20]
        if not missing and not wrong:
            r["state"] = "ready"
        elif age < STALE:
            r.update(state="syncing", reason=f"还在同步：{len(missing) + len(wrong)} 个文件没到齐")
        else:
            bad = (missing + wrong)[:3]
            r.update(state="bad", reason=f"交稿记录里 {len(missing)} 个文件没有、{len(wrong)} 个对不上（{'、'.join(bad)}）")
        return
    if not files:
        r["state"] = "empty"
    elif age < QUIET:
        r.update(state="waiting", reason=f"{int(age // 60)} 分钟前还有变化，满 10 分钟没变再收")
    else:
        r["state"] = "ready"


def _imported_sources() -> dict[str, str]:
    """已经收过的交稿箱轮次 → 收到了哪里（相对项目根）。"""
    root = periodic.docs_root()
    out = {}
    for kind in ("weekly", "monthly"):
        base = periodic._kind_root(kind) / INBOX
        if not base.is_dir():
            continue
        for idir in base.iterdir():
            if not idir.is_dir() or _skip(idir.name):
                continue
            for rd in idir.iterdir():
                src = _read_json(rd / IMPORT_RECORD).get("box", {}).get("src") if IN_ROUND_RE.match(rd.name) else None
                if src:
                    out[src] = rd.relative_to(root).as_posix()
    for folder, desc in weekly_game._scan():
        for rnd in desc.get("rounds") or []:
            src = _read_json(folder / rnd["rel"] / IMPORT_RECORD).get("box", {}).get("src")
            if src:
                out[src] = (folder / rnd["rel"]).relative_to(root).as_posix() if (folder / rnd["rel"]).is_relative_to(root) else rnd["rel"]
    return out


def _read_json(p: Path) -> dict:
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _copy_files(src: Path, files: list[dict], dest: Path) -> list[dict]:
    out = []
    for f in files:
        s, d = src / f["path"], dest / f["path"]
        d.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(s, d)
        st = d.stat()
        out.append({"path": f["path"], "bytes": st.st_size, "sha256": _sha(d, st.st_size, st.st_mtime)})
    return out


def _box_info(r: dict) -> dict:
    rec = r.get("record") or {}
    return {"src": r["src"], "round": r["box_round"], "by_record": bool(r.get("record")),
            "submitter": str(rec.get("submitter") or "")[:60], "submitted_at": str(rec.get("submitted_at") or "")[:40],
            "note": str(rec.get("note") or "")[:500], "extra_files": r.get("extra") or []}


def _import(r: dict) -> str:
    """把交稿箱里的一轮复制进来，返回收到的位置（相对项目根）。"""
    files = r["_files"]
    box = _box_info(r)
    stamp = time.strftime("%Y%m%d-%H%M")
    if r["kind"] == "weekly_game":
        k = r["key"]
        hit = next(((f, d) for f, d in weekly_game._scan() if d.get("issue") == k["issue"]), None)
        folder = hit[0] if hit else weekly_game._new_issue_dir(k["issue"], k["week"], k["name"])
        inbox = folder / weekly_game.INBOX
        inbox.mkdir(exist_ok=True)
        n = max([int(m.group(1)) for d in inbox.iterdir() if (m := weekly_game.ROUND_RE.match(d.name))] or [0]) + 1
        rdir = inbox / f"第{n}轮_{stamp}"
        tmp = inbox / f".收稿中-{n}"
        content = tmp / "内容"
    else:
        folder = periodic._kind_root(r["kind"]) / INBOX / r["issue_dir"]
        folder.mkdir(parents=True, exist_ok=True)
        n = max([int(m.group(1)) for d in folder.iterdir() if (m := IN_ROUND_RE.match(d.name))] or [0]) + 1
        rdir = folder / f"第{n}轮_{stamp}"
        tmp = folder / f".收稿中-{n}"
        content = tmp
    if tmp.exists():
        shutil.rmtree(tmp)
    content.mkdir(parents=True)
    try:
        copied = _copy_files(r["_dir"], files, content)
        checks = _wg_checks(content) if r["kind"] == "weekly_game" else []
        who = box["submitter"]
        record = {
            "round": n, "received_at": _now_iso(),
            "source_name": f"交稿箱/{r['src']}", "source_bytes": r["bytes"], "source_sha256": "",
            "file_count": len(copied), "total_bytes": sum(f["bytes"] for f in copied), "skipped_entries": 0,
            "note": "，".join(x for x in (f"{who} 交" if who else "", box["note"]) if x)[:500],
            "content_changes": "从交稿箱原样复制，未改内容；跳过隐藏文件与链接。",
            "files": copied, "box": box, "checks": checks,
        }
        (tmp / IMPORT_RECORD).write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.rename(rdir)
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    return rdir.relative_to(periodic.docs_root()).as_posix()


def sync() -> dict:
    """扫一遍交稿箱，把交完、还没收过的轮次收进来。"""
    with LOCK:
        now = time.time()
        rounds = _box_rounds()
        done = _imported_sources()
        got = []
        for r in rounds:
            if r["src"] in done:
                r.update(state="imported", reason="", to=done[r["src"]])
                continue
            _judge(r, now)
            if r["state"] != "ready":
                continue
            try:
                r.update(state="imported", to=_import(r))
                got.append(r["src"])
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                r.update(state="bad", reason=f"收稿出错：{e}")
        _LAST.update(at=now, rounds=[{k: v for k, v in r.items() if not k.startswith("_")} for r in rounds],
                     imported=got, error="")
        if got:
            print(f"交稿箱：收进 {len(got)} 轮（{'、'.join(got)}）", flush=True)
        return dict(_LAST)


def _loop():
    time.sleep(5)
    while True:
        try:
            sync()
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            _LAST.update(at=time.time(), error=str(e))
        time.sleep(SCAN_EVERY)


_STARTED = False


def start() -> None:
    global _STARTED
    if _STARTED:
        return
    _STARTED = True
    threading.Thread(target=_loop, name="submit-box", daemon=True).start()


def overview() -> dict:
    root = box_root()
    rounds = _LAST.get("rounds") or []
    return {
        "box": {"exists": root.is_dir(), "dir": BOX_NAME, "last_scan": _LAST.get("at") or 0, "error": _LAST.get("error", ""),
                "rounds": rounds, "pending": [r for r in rounds if r["state"] in ("waiting", "syncing", "bad")]},
        "items": md_items(),
    }


# ====================================================================== 每周一游：收稿时的检查
REF_RE = re.compile(r"""(?:src|href|poster)\s*=\s*["']([^"'#?]+)[^"']*["']|url\(\s*["']?([^"')#?]+)""", re.I)


def _wg_checks(content: Path) -> list[dict]:
    out = []
    deck = weekly_game._find_deck(content)
    if not deck:
        pptx = weekly_game._files_of(content, (".pptx",))
        out.append({"level": "error", "text": "没有网页演示稿（index.html）" + ("，只交了 PPTX" if pptx else "")})
    else:
        missing: dict[str, str] = {}  # 找不到的文件 → 第一次在哪引用
        base = deck.parent
        pages = [deck] + sorted((base / "slides").glob("*.html")) if (base / "slides").is_dir() else [deck]
        for page in pages + sorted(base.glob("*.css")):
            try:
                text = page.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            # 模板的 slides/NN.html 带 <base href="../">：引用相对 <base> 和相对页面本身，两处有一处找得到就算在
            bm = re.search(r"<base\b[^>]*\bhref\s*=\s*[\"']([^\"']+)", text, re.I)
            dirs = [page.parent] + ([page.parent / bm.group(1)] if bm and not re.match(r"^[a-z]+:|^/", bm.group(1), re.I) else [])
            for m in REF_RE.finditer(text):
                ref = (m.group(1) or m.group(2) or "").strip()
                if not ref or re.match(r"^(https?:|data:|mailto:|javascript:|//|\$\{|\{\{)", ref, re.I):
                    continue
                if ref.startswith("/") or re.match(r"^[A-Za-z]:[\\/]|^file:", ref):
                    missing.setdefault(ref, f"{ref[:60]}（本机路径）")
                    continue
                if not any((d / ref).exists() for d in dirs):
                    missing.setdefault(str((dirs[-1] / ref).resolve()), ref[:60])
        if missing:
            names = list(missing.values())
            out.append({"level": "error", "text": f"{len(names)} 个引用的文件找不到：" + "、".join(names[:5]) + ("…" if len(names) > 5 else "")})
    if not any("页面文案" in p.name for p in weekly_game._files_of(content, (".md",))):
        out.append({"level": "warn", "text": "没有 02_页面文案.md"})
    return out


# ====================================================================== 周报、月报：收稿列表与审稿
def sid(kind: str, issue_dir: str) -> str:
    return "s" + hashlib.sha1(f"{kind}:{issue_dir}".encode("utf-8")).hexdigest()[:11]


def _expected_md(kind: str, issue_dir: str) -> str:
    if kind == "weekly":
        return f"第{WEEKLY_DIR.match(issue_dir).group(1)}期-AI游戏引擎&AI游戏周报.md"
    return f"{issue_dir}.md"


def _md_folders():
    for kind in ("weekly", "monthly"):
        base = periodic._kind_root(kind) / INBOX
        if not base.is_dir():
            continue
        for idir in base.iterdir():
            if idir.is_dir() and not _skip(idir.name) and _issue_key(kind, idir.name):
                yield kind, idir


def _md_rounds(folder: Path) -> list[dict]:
    out = []
    for d in folder.iterdir():
        m = IN_ROUND_RE.match(d.name)
        if not m or not d.is_dir():
            continue
        rec = _read_json(d / IMPORT_RECORD)
        box = rec.get("box") or {}
        ts = datetime.strptime(m.group(2) + m.group(3), "%Y%m%d%H%M")
        out.append({"n": int(m.group(1)), "dir": d.name, "at": ts.isoformat(timespec="minutes"),
                    "box_round": box.get("round"), "submitter": box.get("submitter", ""), "note": box.get("note", ""),
                    "submitted_at": box.get("submitted_at", ""), "src": box.get("src", "")})
    return sorted(out, key=lambda r: r["n"])


def _official(kind: str, issue_dir: str) -> tuple[Path, str, str]:
    """正式稿路径、periodic 里的 key、图片子目录名。"""
    root = periodic._kind_root(kind)
    k = _issue_key(kind, issue_dir)
    if kind == "weekly":
        n = k["issue"]
        return root / f"第{n}期-AI游戏引擎&AI游戏周报.md", str(n), f"第{n}期"
    key = f"{k['month']}-{k['series']}"
    return root / f"{issue_dir}.md", key, key


def _due(kind: str, issue_dir: str) -> str:
    k = _issue_key(kind, issue_dir)
    if kind == "weekly":
        per = periodic.weekly_period(k["issue"])
        return per[1].isoformat() if per else ""
    return workdays.monthly_due(k["month"]).isoformat()  # 次月第 5 个工作日


def md_items() -> list[dict]:
    out = []
    for kind, folder in _md_folders():
        rounds = _md_rounds(folder)
        if not rounds:
            continue
        data = _load(folder)
        _round_labels(data, rounds)
        last = rounds[-1]
        off, key, _ = _official(kind, folder.name)
        promoted = data.get("promoted") or None
        md = _pick_md(folder / last["dir"], kind, folder.name)[0]
        title = ""
        if md:
            m = re.search(r"^#\s+(.+)$", reports_read(md, 3000), re.M)
            title = m.group(1).strip() if m else ""
        out.append({
            "id": sid(kind, folder.name), "kind": kind, "kind_label": KIND_LABEL[kind], "issue_dir": folder.name,
            "label": _label(kind, folder.name), "title": title, "rounds": rounds, "latest": last["n"],
            "status": last["status"], "status_label": last["status_label"], "promoted": promoted,
            "official_exists": off.is_file(), "pid": periodic.pid(kind, key), "due": _due(kind, folder.name),
            "mtime": (folder / last["dir"]).stat().st_mtime,
        })
    out.sort(key=lambda d: d["mtime"], reverse=True)
    return out


def reports_read(p: Path, limit: int) -> str:
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            return f.read(limit)
    except OSError:
        return ""


def _label(kind: str, issue_dir: str) -> str:
    k = _issue_key(kind, issue_dir)
    if kind == "weekly":
        return f"第 {k['issue']} 期周报"
    return f"{int(k['month'][5:])} 月{k['series']}月报"


def _find_item(s: str) -> tuple[str, Path]:
    for kind, folder in _md_folders():
        if sid(kind, folder.name) == s:
            return kind, folder
    raise KeyError(s)


def _pick_md(rdir: Path, kind: str, issue_dir: str) -> tuple[Path | None, list[Path]]:
    mds = sorted(p for p in rdir.iterdir() if p.is_file() and p.suffix.lower() == ".md" and not p.name.startswith(("00_", ".")))
    want = _expected_md(kind, issue_dir)
    main = next((p for p in mds if p.name == want), mds[0] if mds else None)
    return main, mds


IMG_MD_RE = re.compile(r"!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
IMG_TAG_RE = re.compile(r"<img\b[^>]*?\bsrc\s*=\s*[\"']([^\"']+)[\"']", re.I)


def _md_checks(kind: str, issue_dir: str, rdir: Path, main: Path | None, mds: list[Path], text: str) -> list[dict]:
    out = []
    want = _expected_md(kind, issue_dir)
    if not mds:
        return [{"level": "error", "text": "这一轮没有正文 md"}]
    if len(mds) > 1:
        out.append({"level": "error", "text": f"正文 md 不止一个（{'、'.join(p.name for p in mds)}），按「{main.name}」看"})
    if main.name != want:
        out.append({"level": "warn", "text": f"正文文件名应为「{want}」，交来的是「{main.name}」"})
    h1 = re.search(r"^#\s+(.+)$", text, re.M)
    if kind == "weekly":
        n = _issue_key(kind, issue_dir)["issue"]
        if not h1 or not re.search(rf"第\s*{n}\s*期", h1.group(1)):
            out.append({"level": "warn", "text": f"标题里没写「第 {n} 期」"})
    refs = [m.group(1) for m in IMG_MD_RE.finditer(text)] + [m.group(1) for m in IMG_TAG_RE.finditer(text)]
    web, local, pasted, missing, outside, big, badext = [], [], 0, [], [], [], []
    used = set()
    for ref in refs:
        if ref.startswith("data:"):
            pasted += 1
        elif re.match(r"^https?://", ref, re.I):
            web.append(ref)
        elif ref.startswith(("/", "~", "file:")) or re.match(r"^[A-Za-z]:[\\/]", ref):
            local.append(ref)
        else:
            rel = ref[2:] if ref.startswith("./") else ref
            from urllib.parse import unquote
            rel = unquote(rel)
            p = (rdir / rel)
            try:
                p.resolve().relative_to(rdir.resolve())
            except ValueError:
                local.append(ref)
                continue
            if not p.is_file():
                missing.append(rel)
                continue
            used.add(p.resolve())
            if not rel.startswith("assets/"):
                outside.append(rel)
            if p.suffix.lower() not in IMG_EXT:
                badext.append(rel)
            elif p.stat().st_size > IMG_MAX:
                big.append(rel)
    if missing:
        out.append({"level": "error", "text": f"{len(missing)} 张图在 assets 里找不到：" + "、".join(missing[:4]) + ("…" if len(missing) > 4 else "")})
    if local:
        out.append({"level": "error", "text": f"{len(local)} 张图用了本机路径：" + "、".join(x[:50] for x in local[:3])})
    if web:
        out.append({"level": "error", "text": f"{len(web)} 张图是网页链接（会失效，审稿页不加载）：" + "、".join(x[:60] for x in web[:2]) + ("…" if len(web) > 2 else "")})
    if pasted:
        out.append({"level": "error", "text": f"{pasted} 张图是直接粘贴进 md 的"})
    if outside:
        out.append({"level": "warn", "text": "图片没放在 assets/ 里：" + "、".join(outside[:4])})
    if badext:
        out.append({"level": "warn", "text": "图片格式不是 png/jpg/gif/webp：" + "、".join(badext[:4])})
    if big:
        out.append({"level": "warn", "text": "图片超过 10 MB：" + "、".join(big[:4])})
    adir = rdir / "assets"
    if adir.is_dir():
        unused = [p.name for p in adir.rglob("*") if p.is_file() and not _skip(p.name) and p.resolve() not in used]
        if unused:
            out.append({"level": "info", "text": f"assets 里有 {len(unused)} 个文件正文没用到：" + "、".join(unused[:4]) + ("…" if len(unused) > 4 else "")})
    return out


# ---------------------------------------------------------------- 审稿记录（与 wg_review 同形）
def _load(folder: Path) -> dict:
    d = _read_json(folder / STORE)
    d.setdefault("rounds", {})
    return d


def _save(folder: Path, data: dict) -> None:
    p = folder / STORE
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(f".review-{secrets.token_hex(4)}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


def _round_labels(data: dict, rounds: list[dict]) -> None:
    """轮次条上的状态。后面已经有新一轮、自己还是待审的，显示「没审」（实习生没等讨论就交了下一轮）。"""
    last = rounds[-1]["n"] if rounds else 0
    for r in rounds:
        st = _rec(data, r["n"])["status"]
        if st == "open" and r["n"] != last:
            r.update(status="skipped", status_label="没审")
        else:
            r.update(status=st, status_label=STATUS_LABEL[st])


def _rec(data: dict, n: int) -> dict:
    r = data["rounds"].setdefault(str(n), {})
    r.setdefault("status", "open")
    r.setdefault("comments", [])
    r.setdefault("checks", {})
    if r["status"] not in STATUS_LABEL:
        r["status"] = "open"
    return r


def _diff(old: str, new: str) -> dict:
    """按行比上一轮：changed 是这一轮改过或新增的行号（1 起）；ops 给「改动」视图，行内用 <del>/<ins> 标字。"""
    a, b = old.splitlines(), new.splitlines()
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    changed, ops, add, rm = [], [], 0, 0
    esc = htmlmod.escape
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            ops.append({"t": "eq", "n": sum(1 for x in b[j1:j2] if x.strip()), "line": j1 + 1})
            continue
        changed.extend(range(j1 + 1, j2 + 1))
        olds, news = a[i1:i2], b[j1:j2]
        rm += sum(1 for x in olds if x.strip())
        add += sum(1 for x in news if x.strip())
        rows = []
        pairs = list(zip(olds, news)) if tag == "replace" else []
        for x, y in pairs:
            cm = difflib.SequenceMatcher(None, x, y, autojunk=False)
            if cm.ratio() < 0.35:
                rows.append({"old": esc(x), "new": esc(y)})
                continue
            ox, ny = [], []
            for t2, p1, p2, q1, q2 in cm.get_opcodes():
                if t2 == "equal":
                    ox.append(esc(x[p1:p2]))
                    ny.append(esc(y[q1:q2]))
                else:
                    if p2 > p1:
                        ox.append(f"<del>{esc(x[p1:p2])}</del>")
                    if q2 > q1:
                        ny.append(f"<ins>{esc(y[q1:q2])}</ins>")
            rows.append({"old": "".join(ox), "new": "".join(ny), "inline": True})
        for x in olds[len(pairs):]:
            if x.strip():
                rows.append({"old": esc(x), "new": None})
        for y in news[len(pairs):]:
            if y.strip():
                rows.append({"old": None, "new": esc(y)})
        rows = [r for r in rows if (r["old"] or "").strip() or (r["new"] or "").strip()]
        if rows:
            ops.append({"t": "chg", "line": j1 + 1, "rows": rows})
    return {"changed": changed, "ops": ops, "added": add, "removed": rm}


def state(s: str, n: int | None, asset_host: str = "", deck_port: int = 0) -> dict:
    kind, folder = _find_item(s)
    rounds = _md_rounds(folder)
    if not rounds:
        raise BoxError("这一期还没收到稿")
    latest = rounds[-1]["n"]
    n = n or latest
    rnd = next((r for r in rounds if r["n"] == n), None)
    if not rnd:
        raise BoxError(f"没有第 {n} 轮")
    data = _load(folder)
    _round_labels(data, rounds)
    rec = _rec(data, n)
    rdir = folder / rnd["dir"]
    main, mds = _pick_md(rdir, kind, folder.name)
    text = mdpatch.read(main) if main else ""
    base = f"http://{asset_host}:{deck_port}/sb/{s}/{rnd['dir']}/" if deck_port else ""
    import mdrender
    html, heads = mdrender.render(text, base) if text else ("", [])
    checks = _md_checks(kind, folder.name, rdir, main, mds, text)
    prev_round = next((x for x in reversed(rounds) if x["n"] < n), None)
    prev, diff = None, None
    if prev_round:
        pmain = _pick_md(folder / prev_round["dir"], kind, folder.name)[0]
        ptext = mdpatch.read(pmain) if pmain else ""
        diff = _diff(ptext, text)
        prec = _rec(data, prev_round["n"])
        flat = re.sub(r"\s+", "", text)
        items = []
        for c in prec["comments"]:
            q = re.sub(r"\s+", "", c.get("quote") or "")
            items.append({**c, "check": rec["checks"].get(c["id"], ""),
                          "still": (q in flat) if q else None})
        prev = {"n": prev_round["n"], "status": prec["status"], "comments": items}
    off, key, _ = _official(kind, folder.name)
    promoted = data.get("promoted") or None
    root = periodic.docs_root()
    return {
        "item": {"id": s, "kind": kind, "kind_label": KIND_LABEL[kind], "issue_dir": folder.name,
                 "label": _label(kind, folder.name), "pid": periodic.pid(kind, key),
                 "official": off.relative_to(root).as_posix(), "official_exists": off.is_file(),
                 "dir": folder.relative_to(root).as_posix()},
        "rounds": rounds,
        "round": {**rnd, "status": rec["status"], "status_label": STATUS_LABEL[rec["status"]],
                  "decided_at": rec.get("decided_at", ""), "md": main.name if main else "",
                  "lines": text.count("\n") + 1 if text else 0},
        "latest": n == latest,
        "editable": n == latest and rec["status"] == "open" and not promoted,
        "promoted": promoted,
        "html": html, "headings": heads, "checks": checks, "diff": diff,
        "comments": rec["comments"], "prev": prev,
    }


def act(s: str, body: dict) -> dict:
    action = str(body.get("action") or "")
    kind, folder = _find_item(s)
    with LOCK:
        rounds = _md_rounds(folder)
        if not rounds:
            raise BoxError("这一期还没收到稿")
        latest = rounds[-1]["n"]
        n = int(body.get("n") or latest)
        if n not in {r["n"] for r in rounds}:
            raise BoxError(f"没有第 {n} 轮")
        data = _load(folder)
        rec = _rec(data, n)
        promoted = data.get("promoted")
        is_latest = n == latest
        added = None

        def need_open():
            if not is_latest:
                raise BoxError("只能在最新一轮上记要点")
            if promoted:
                raise BoxError("已经转为正式稿，审稿记录只读")
            if rec["status"] != "open":
                raise BoxError(f"第 {n} 轮{STATUS_LABEL[rec['status']]}，要改先点「重新打开」")

        if action == "add":
            need_open()
            text = str(body.get("text") or "").strip()[:MAX_TEXT]
            if not text:
                raise BoxError("要点是空的")
            c = {"id": secrets.token_hex(5), "text": text, "quote": str(body.get("quote") or "").strip()[:600],
                 "line": int(body.get("line") or 0), "at": _now_iso()}
            rec["comments"].append(c)
            added = c
        elif action in ("edit", "delete"):
            need_open()
            c = next((x for x in rec["comments"] if x["id"] == body.get("id")), None)
            if not c:
                raise BoxError("找不到这条要点")
            if action == "delete":
                rec["comments"].remove(c)
            else:
                text = str(body.get("text") or "").strip()[:MAX_TEXT]
                if not text:
                    raise BoxError("要点是空的")
                c["text"] = text
        elif action == "check":
            need_open()
            v = str(body.get("check") or "")
            if v not in ("done", "todo", ""):
                raise BoxError("勾选值不对")
            if v:
                rec["checks"][str(body.get("id"))] = v
            else:
                rec["checks"].pop(str(body.get("id")), None)
        elif action == "return":
            need_open()
            rec.update(status="returned", decided_at=_now_iso())
        elif action == "approve":
            need_open()
            data["promoted"] = _promote(kind, folder, rounds[-1]["dir"], n)
            rec.update(status="approved", decided_at=_now_iso())
        elif action == "reopen":
            if not is_latest:
                raise BoxError("只能重新打开最新一轮")
            if promoted:
                raise BoxError("已经转为正式稿，不能重新打开；之后在稿件页里改")
            rec.update(status="open", decided_at="")
        else:
            raise BoxError("未知操作")
        _save(folder, data)
    out = state(s, n, body.get("_host", ""), int(body.get("_deck_port") or 0))
    out["deck_port"] = int(body.get("_deck_port") or 0)
    if added:
        out["comment"] = added
    return out


ASSET_REF_RE = re.compile(r"(\]\(\s*<?|<img\b[^>]*?\bsrc\s*=\s*[\"'])(?:\./)?assets/")


def _promote(kind: str, folder: Path, rdir_name: str, n: int) -> dict:
    """通过：把这一轮的 md 复制成正式稿、图片进 assets/<子目录>/，标成撰写中。不覆盖任何已有文件。"""
    rdir = folder / rdir_name
    main, _ = _pick_md(rdir, kind, folder.name)
    if not main:
        raise BoxError("这一轮没有正文 md，转不了正式稿")
    off, key, sub = _official(kind, folder.name)
    root = periodic.docs_root()
    with periodic.STATE_LOCK:
        if off.exists():
            raise BoxError(f"{off.relative_to(root).as_posix()} 已经有了。先把它改名或移走，再点「通过」。")
        text = mdpatch.read(main)
        text = ASSET_REF_RE.sub(lambda m: f"{m.group(1)}./assets/{sub}/", text)
        src_assets = rdir / "assets"
        dest_assets = off.parent / "assets" / sub
        plan = []
        if src_assets.is_dir():
            for p in sorted(src_assets.rglob("*")):
                if not p.is_file() or _skip(p.name) or p.is_symlink():
                    continue
                d = dest_assets / p.relative_to(src_assets)
                if d.exists():
                    st, sd = p.stat(), d.stat()
                    if _sha(p, st.st_size, st.st_mtime) != _sha(d, sd.st_size, sd.st_mtime):
                        raise BoxError(f"{d.relative_to(root).as_posix()} 已有同名但内容不同的图片，没有转。先处理这张图再点「通过」。")
                    continue
                plan.append((p, d))
        for p, d in plan:
            d.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, d)
        mdpatch._atomic_write(off, text)
        st = periodic._read_state(kind)
        opened = list(st.get("open") or [])
        if key not in opened:
            opened.append(key)
        st["open"] = opened
        periodic._write_state(kind, st)
    return {"round": n, "file": off.relative_to(root).as_posix(), "images": len(plan), "at": _now_iso(),
            "pid": periodic.pid(kind, key)}


def resolve_image(s: str, rel: str) -> Path | None:
    """演示稿端口 /sb/<id>/<轮次目录>/<相对路径>：只给收稿目录里的图片。"""
    try:
        _, folder = _find_item(s)
    except KeyError:
        return None
    rel = rel.replace("\\", "/")
    parts = [x for x in rel.split("/") if x]
    if not parts or not IN_ROUND_RE.match(parts[0]) or any(x in ("..", ".") or x.startswith(".") for x in parts):
        return None
    p = folder.joinpath(*parts)
    try:
        p.resolve().relative_to(folder.resolve())
    except ValueError:
        return None
    if p.suffix.lower() not in IMG_EXT or not p.is_file():
        return None
    return p
