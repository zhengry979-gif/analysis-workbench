"""企业微信智能文档：一键新建，并把最新版 Markdown 主稿写进去；之后再点就用最新稿覆盖同一份文档。

- 入口：GET  /api/reports/<id>/wecom[?plan=1]  现状（有没有建过、稿件有没有新改动、进度）；plan=1 另带写入前预检。
        POST /api/reports/<id>/wecom           {confirm, force, fresh} 启动一次后台同步，进度靠 GET 轮询。
  第一次新建必须带 confirm=文档标题（页面确认框里给本人看过的那个）；fresh=true 另建一份，旧文档保留不动；
  force=true 在「文档被人在线改过」时仍然覆盖。
- 通道：WorkBuddy 自带的 wecom-cli，有两份登录，哪份能用走哪份（_pick_route，先读一次再决定，一次同步只用一份）：
  own = 命令行自己的登录（~/.config/wecom，凭证自动续；但企业微信对机器人的文档权限有期限，到期要本人重新授权，错误码 850003；2026-12-17 授权页显示有效期一个月）；
  workbuddy = WorkBuddy 写在 ~/.workbuddy/cli-env/wecom-cli.sh 的临时凭证（约两小时，WorkBuddy 会自动续但不保证）。
  新建文档先试 own；已有文档先试上次写成功的那份。两份都不能用时，提示重新授权。
  凭证只在子进程里由命令行自己加载，这里不读取、不打印、不保存。
  命令行的原始输出带账号信息，一律不写日志、不传给前端，只取需要的字段。
- 绑定关系存 <专项目录>/.workbench/wecom-doc.json（周期报告按报告 id 分开记）：文档 id、链接、上次写入的稿件校验值、
  已上传图片的地址（按文件内容缓存，图没变就不重传）。
- 新建后先设权限（企业内需申请、企业外禁止）再写正文；权限没设成就停下，不写内容。以后更新不再改权限。
- 覆盖前先读在线版本，与上次写完时不一致就停下（status=conflict），由本人决定是否覆盖。
- SVG 用本机 Chrome 转成 PNG 上传；临时文件全部在系统临时目录，用完即删，不落在项目里。
- 测试：设了 WORKBENCH_REPORTS_ROOT 时拒绝真实写入，除非用 WORKBENCH_WECOM_CLI 指向一个假的命令行。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import traceback
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote

import mdpatch

HOME = Path.home()
ENV_FILE = HOME / ".workbuddy/cli-env/wecom-cli.sh"
CLI = HOME / ".workbuddy/binaries/node/cli-connector-packages/bin/wecom-cli"
CHROME = [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
          Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
          Path("/Applications/Chromium.app/Contents/MacOS/Chromium")]
AUTH_CODES = {896005, 850003, 853004, 40014, 42001, 41001}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".svg"}
JOBS: dict[str, dict] = {}
LOCK = threading.Lock()
CTX = threading.local()  # 本次同步用哪份登录


class WecomError(Exception):
    def __init__(self, message: str, code: str = "error", renew: str = ""):
        super().__init__(message)
        self.renew = renew
        self.message = message
        self.code = code


AUTH_MSG = "企业微信授权已过期。请重新授权后再点一次"


def _renew_link(out: dict) -> str:
    """权限到期时企业微信会给一个续期页面；只认它自己的域名。"""
    m = re.search(r"\((https://work\.weixin\.qq\.com/[^\s)]+)\)", str(out.get("help_message") or ""))
    return m.group(1) if m else ""


# ---------------------------------------------------------------- 绑定记录
def _key(desc: dict) -> str:
    return desc["id"] if desc.get("kind") else "main"  # 专项定稿后 id 会变，用固定键


def _store(folder: Path) -> Path:
    return mdpatch.workbench_dir(folder) / "wecom-doc.json"


def _load(folder: Path) -> dict:
    try:
        d = json.loads(_store(folder).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        # 读不出来时不能当成「没建过」，否则会重复建文档、丢掉原来的链接
        raise WecomError(f"文档绑定记录读不出来：{_store(folder).name}") from e


def _save_binding(folder: Path, key: str, binding: dict, retired: dict | None = None) -> None:
    with LOCK:
        d = _load(folder)
        d.setdefault("docs", {})[key] = binding
        if retired:
            d.setdefault("retired", []).append({k: retired.get(k) for k in ("docid", "url", "title", "created_at")} | {"key": key})
        p = _store(folder)
        p.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".wecom-", suffix=".tmp", dir=str(p.parent))
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=2)
        os.replace(tmp, p)


def _binding(folder: Path, desc: dict) -> dict | None:
    return (_load(folder).get("docs") or {}).get(_key(desc))


# ---------------------------------------------------------------- 命令行
def _fake_cli() -> str | None:
    return os.environ.get("WORKBENCH_WECOM_CLI")


def _check_ready() -> None:
    if _fake_cli():
        return
    if os.environ.get("WORKBENCH_REPORTS_ROOT"):
        raise WecomError("测试模式下不写真实的企业微信文档")
    if not CLI.exists():
        raise WecomError("没找到 WorkBuddy 的企业微信工具。请先在 WorkBuddy 的连接器里连接企业微信", "auth")


def _call(args: list[str], body: dict, cwd: str, timeout: int = 180) -> dict:
    payload = [*args, "--json", json.dumps(body, ensure_ascii=False)]
    route = getattr(CTX, "route", "workbuddy")
    # 去掉外面带进来的企业微信变量，免得两份登录混用
    env = {k: v for k, v in os.environ.items() if not k.startswith("WECOM_CLI_")}
    if _fake_cli():
        cmd = [_fake_cli(), *payload]
        env["FAKE_ROUTE"] = route
    else:
        nodes = sorted((HOME / ".workbuddy/binaries/node/versions").glob("*/bin"))
        env["PATH"] = os.pathsep.join([*(str(n) for n in nodes[-1:]), env.get("PATH", "")])
        # 内容只作参数传入，不拼进脚本；$0 是凭证文件，"$@" 是命令
        cmd = [str(CLI), *payload] if route == "own" else ["/bin/bash", "-c", '. "$0" && exec "$@"', str(ENV_FILE), str(CLI), *payload]
    try:
        r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired as e:
        raise WecomError("企业微信没有响应（超时），请稍后再点一次") from e
    except OSError as e:
        raise WecomError(f"企业微信工具启动不了：{e.strerror or e}") from e
    at = r.stdout.find("{")
    try:
        out = json.JSONDecoder().raw_decode(r.stdout[at:])[0] if at >= 0 else None
    except ValueError:
        out = None
    if not isinstance(out, dict):
        raise WecomError(f"企业微信工具没有返回结果（{' '.join(args)}，退出码 {r.returncode}）")
    err = out.get("error") if isinstance(out.get("error"), dict) else {}
    code = out.get("errcode") or err.get("code") or 0
    if code:
        msg = str(out.get("errmsg") or err.get("message") or "")
        if code in AUTH_CODES or "access token" in msg:
            raise WecomError(AUTH_MSG, "auth", _renew_link(out))
        msg = re.sub(r",?\s*(hint:|from ip|more info).*", "", msg)[:160]
        raise WecomError(f"企业微信返回错误 {code}：{msg}", "remote")
    if r.returncode != 0:
        raise WecomError(f"企业微信工具执行失败（{' '.join(args)}，退出码 {r.returncode}）")
    return out


def _pick_route(b: dict | None, tmp: str) -> None:
    """选一份现在能用的登录：已有文档就读一下这份文档，新建则做一次只读搜索。"""
    last = (b or {}).get("route") or ("workbuddy" if b else "own")
    renew, other = "", None
    for route in (last, "own" if last == "workbuddy" else "workbuddy"):
        if route == "workbuddy" and not _fake_cli() and not ENV_FILE.exists():
            continue
        CTX.route = route
        try:
            if b:
                _call(["smartpage", "pages", "get"], {"docid": b["docid"]}, tmp, 60)
            else:
                _call(["doc", "search"], {"keywords": ["报告"], "limit": 1}, tmp, 60)
            return
        except WecomError as e:
            renew = renew or e.renew
            if e.code != "auth":
                other = other or e
    # 有一份登录是有效的、只是读不到文档（被删或没权限），就报那个原因，不误导去重新授权
    raise other or WecomError(AUTH_MSG, "auth", renew)


def _read_page(docid: str, page_id: str, tmp: str) -> str:
    out = _call(["smartpage", "pages", "get"], {"docid": docid, "page_id": page_id, "content_type": "markdown"}, tmp)
    pages = out.get("pages") or []
    if not pages:
        raise WecomError("在线文档读不到内容，可能已被删除", "remote")
    p = pages[0]
    text = p.get("content_file_inner")
    if text is None and p.get("file_path"):
        text = (Path(tmp) / p["file_path"]).read_text(encoding="utf-8")
    if text is None:
        text = (p.get("content") or {}).get("markdown_content") or ""
    return text


# ---------------------------------------------------------------- Markdown 转换
IMG_MD = re.compile(r"!\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\)|[ ](?![\"']))+))(?:\s+[\"'][^\"']*[\"'])?\s*\)")
IMG_HTML = re.compile(r"<img\b[^>]*>", re.I)
LINK = re.compile(r"(?<!!)\[([^\]]+)\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+(?: [^()\"']+)*))\s*\)")
CODE = re.compile(r"(`+)(.+?)\1")
FENCE = re.compile(r"^\s*(?:>\s*)*(`{3,}|~{3,})\s*([\w-]*)")


def _attr(tag: str, name: str) -> str:
    m = re.search(rf"\b{name}\s*=\s*(\"([^\"]*)\"|'([^']*)')", tag, re.I)
    return (m.group(2) if m.group(2) is not None else m.group(3)) if m else ""


def _card_key_points(lines: list[str]) -> list[str]:
    """「核心要点」一节（连标题，到下一个同级或更高级标题为止）放进浅蓝背景块。标题须正好是这四个字，可带序号。"""
    out, i, fence = [], 0, ""
    while i < len(lines):
        ln = lines[i]
        fm = FENCE.match(ln)
        if fm and (not fence or (fm.group(1)[0] == fence[0] and len(fm.group(1)) >= len(fence) and not fm.group(2))):
            fence = "" if fence else fm.group(1)
        m = None if fence else re.match(r"(#{1,6})\s+(?:[（(]?[\d一二三四五六七八九十]+[）).、．]\s*)?\**核心要点\**\s*$", ln)
        if not m:
            out.append(ln)
            i += 1
            continue
        j, inner = i + 1, ""
        while j < len(lines):
            fm = FENCE.match(lines[j])
            if fm and (not inner or (fm.group(1)[0] == inner[0] and len(fm.group(1)) >= len(inner) and not fm.group(2))):
                inner = "" if inner else fm.group(1)
            elif not inner and re.match(r"#{1,%d}\s" % len(m.group(1)), lines[j]):
                break
            j += 1
        end = j
        while end > i + 1 and re.fullmatch(r"\s*(?:-{3,}|\*{3,}|_{3,})?\s*", lines[end - 1]):
            end -= 1  # 结尾的空行和分隔线留在背景块外面
        # <card> 是智能文档自己的写法，回读时显示为引用（> ），实际是带底色的背景块
        out += ['<card color="blue">', *(re.sub(r"^\s{0,3}>\s?", "", x) for x in lines[i:end]), "</card>", ""]
        out += lines[end:j]
        i = j
    return out


def convert(text: str, folder: Path) -> dict:
    """把主稿转成智能文档能显示的 Markdown。图片先留占位符 @@IMG<n>@@，上传后再换成地址。"""
    text = text.replace("\r\n", "\n")
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end > 0:
            text = text[end + 5:]
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    images: list[dict] = []
    count = {"mermaid": 0, "video": 0, "remote": 0}
    missing: list[str] = []
    title = ""
    solo = [False]  # 当前行是不是只有一张图

    def image(src: str, alt: str) -> str:
        src = src.strip()
        if re.match(r"https?://", src, re.I):
            count["remote"] += 1
            return f"![]({src})" + (f"\n\n{alt}" if alt and solo[0] else "")
        rel = unquote(src.split("?")[0].split("#")[0])
        p = (folder / rel).resolve()
        ext = p.suffix.lower()
        if ext in (".mp4", ".mov", ".webm"):
            count["video"] += 1
            return f"（视频：{alt or p.name}）"
        if ext not in IMAGE_EXT or not p.is_relative_to(folder.resolve()) or not p.is_file():
            missing.append(p.name)
            return f"（图片缺失：{alt or p.name}）"
        n = next((i for i, x in enumerate(images) if x["path"] == p), None)
        if n is None:
            n = len(images)
            images.append({"path": p, "alt": alt})
        return f"@@IMG{n}@@"

    def link(m: re.Match) -> str:
        url = (m.group(2) or m.group(3)).strip()
        if re.match(r"(https?|mailto):", url, re.I):
            return m.group(0)
        if re.search(r"\.(mp4|mov|webm)$", url.split("?")[0], re.I):
            count["video"] += 1
        return m.group(1)  # 本地文件和页内锚点在网上点不开，只留文字

    def inline(s: str) -> str:
        kept: list[str] = []

        def keep(m: re.Match) -> str:
            kept.append(m.group(0))
            return f"\x00{len(kept) - 1}\x00"
        s = CODE.sub(keep, s)
        s = IMG_HTML.sub(lambda m: image(_attr(m.group(0), "src"), _attr(m.group(0), "alt")), s)
        s = IMG_MD.sub(lambda m: image(m.group(2) or m.group(3), m.group(1)), s)
        s = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", s)
        s = re.sub(r"\[\[#?([^\]|]+)\]\]", r"\1", s)
        s = LINK.sub(link, s)
        # 主稿里的彩色重点句（<strong style="color:…">）保留为红色加粗
        s = re.sub(r"<strong\b[^>]*color\s*:[^>]*>(.*?)</strong>", "\x01\\1\x02", s, flags=re.I)
        s = re.sub(r"<(strong|b)\b[^>]*>(.*?)</\1>", r"**\2**", s, flags=re.I)
        s = re.sub(r"<(em|i)\b[^>]*>(.*?)</\1>", r"*\2*", s, flags=re.I)
        s = re.sub(r"<summary\b[^>]*>(.*?)</summary>", r"**\1**", s, flags=re.I)
        s = re.sub(r"<br\s*/?>", "\x03", s, flags=re.I)
        s = re.sub(r"</?[a-zA-Z][a-zA-Z0-9]*(?:\s[^<>]*)?/?>", "", s)
        s = s.replace("\x01", '<span style="color: red">**').replace("\x02", "**</span>").replace("\x03", "<br>")
        return re.sub(r"\x00(\d+)\x00", lambda m: kept[int(m.group(1))], s)

    lines = text.split("\n")
    out: list[str] = []
    fence = ""
    for i, ln in enumerate(lines):
        fm = FENCE.match(ln)
        if fence:
            out.append(ln)
            if fm and fm.group(1)[0] == fence[0] and len(fm.group(1)) >= len(fence) and not fm.group(2):
                fence = ""
            continue
        if fm:
            fence = fm.group(1)
            count["mermaid"] += fm.group(2).lower() == "mermaid"
            out.append(ln)
            continue
        if not title and re.match(r"^#\s+\S", ln) and not any(x.strip() for x in out):
            title = re.sub(r"[*`]", "", re.sub(r"<[^>]+>", "", ln[1:])).strip()
            continue
        ln = re.sub(r"^(\s*>\s*)\[!\w+\][+-]?\s*(.*)$", lambda m: f"{m.group(1)}**{m.group(2).strip()}**" if m.group(2).strip() else m.group(1), ln)
        solo[0] = bool(IMG_MD.fullmatch(ln.strip()))
        ln = inline(ln)
        # 整行斜体里的网页链接，写进智能文档后链接文字会丢（变成 △），这种行去掉斜体
        em = re.fullmatch(r"(\s*(?:>\s*)*)([*_])(?![*_\s])(.+?)(?<![*_\s])\2\s*", ln)
        if em and re.search(r"\]\(https?://", ln) and em.group(2) not in re.sub(r"\]\([^)]*\)", "", em.group(3)).replace("**", ""):
            ln = em.group(1) + em.group(3)
        alone = re.fullmatch(r"(\s*(?:>\s*)*)@@IMG(\d+)@@\s*", ln)
        out.append(ln)
        if alone:
            # 独占一行的图：把图题放到图下面；原文下一行已经写了图题就不重复
            alt = images[int(alone.group(2))]["alt"] if not IMG_MD.search(lines[i]) else IMG_MD.search(lines[i]).group(1)
            alt = alt.strip()
            nxt = next((x for x in lines[i + 1:i + 4] if x.strip(" >")), "")
            plain = re.sub(r"<[^>]+>|[*_>\s]", "", nxt)
            if alt and not re.match(r"[图表]\d", plain) and re.sub(r"\s", "", alt) not in plain:
                out += [alone.group(1).rstrip(), alone.group(1) + alt, alone.group(1).rstrip()]
    md = re.sub(r"\n{4,}", "\n\n\n", "\n".join(_card_key_points(out))).strip() + "\n"
    warnings = []
    if count["mermaid"]:
        warnings.append(f"{count['mermaid']} 张 Mermaid 图会以代码形式出现，需要的话请先转成图片")
    if count["video"]:
        warnings.append(f"{count['video']} 个视频不会上传，只留文字说明")
    if count["remote"]:
        warnings.append(f"{count['remote']} 张图引用外部网址，不另外上传，原网站限制外链时可能显示不出来")
    if missing:
        warnings.append(f"{len(missing)} 张图找不到文件：" + "、".join(missing[:3]) + ("等" if len(missing) > 3 else ""))
    return {"md": md, "images": images, "title": title, "warnings": warnings}


def _plain(s: str) -> str:
    """比对用：去掉图片、标签、标记和空白，只留文字。"""
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", s)
    s = re.sub(r"^([\s>]*(?:```+|~~~+)).*$", r"\1", s, flags=re.M)  # 代码块的语言标记回读时不带
    s = re.sub(r"<[^>]+>", "", s)
    s = re.sub(r"^[\s>]*(?:\d+[.)]|[-*+])\s+", "", s, flags=re.M)
    return re.sub(r"[\s*_~`|\\>#\-:]", "", s)


def _remote_sha(text: str) -> str:
    """在线版本的指纹：文字和图片顺序都算，图片地址去掉会变的参数。"""
    text = re.sub(r"(\]\(https?://[^)?]+)\?[^)]*\)", r"\1)", text)
    return hashlib.sha256(re.sub(r"\s+", "", text).encode("utf-8")).hexdigest()[:16]


# ---------------------------------------------------------------- 图片
def _svg_size(p: Path) -> tuple[int, int]:
    head = p.read_text(encoding="utf-8", errors="replace")
    tag = (re.search(r"<svg\b[^>]*>", head, re.S) or re.match("", "")).group(0)
    num = lambda v: float(m.group(1)) if (m := re.fullmatch(r"\s*([\d.]+)(?:px)?\s*", v or "")) else 0
    w, h = num(_attr(tag, "width")), num(_attr(tag, "height"))
    vb = re.split(r"[\s,]+", _attr(tag, "viewBox").strip())
    if not (w and h) and len(vb) == 4:
        vw, vh = float(vb[2]), float(vb[3])
        w, h = (w or (h * vw / vh if h else vw)), (h or (w * vh / vw if w else vh))
    return max(1, min(4000, round(w or 960))), max(1, min(8000, round(h or 540)))


def _svg_to_png(svg: Path, out: Path, tmp: str) -> None:
    chrome = next((c for c in CHROME if c.exists()), None)
    if not chrome:
        raise WecomError("转换 SVG 图表需要本机装有 Chrome")
    w, h = _svg_size(svg)
    proc = subprocess.Popen([str(chrome), "--headless=new", f"--user-data-dir={tmp}/chrome", "--no-first-run",
                             "--hide-scrollbars", "--force-device-scale-factor=2", f"--window-size={w},{h}",
                             f"--screenshot={out}", svg.as_uri()],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    try:
        # 新版 Chrome 截完图有时不退出，所以看文件写完没有，不等进程
        size, end = -1, time.time() + 40
        while time.time() < end:
            now = out.stat().st_size if out.exists() else 0
            if now and now == size:
                return
            if proc.poll() is not None and not now:
                break
            size = now
            time.sleep(0.4)
        raise WecomError(f"图表转换失败：{svg.name}")
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


# ---------------------------------------------------------------- 同步
def _latest(folder: Path, desc: dict) -> tuple[str, str]:
    main = desc.get("main") or {}
    if main.get("ext") != "md":
        raise WecomError("这份报告还没有 Markdown 主稿")
    return main["file"], mdpatch.read(folder / main["file"])


def _title(conv: dict, desc: dict) -> str:
    return (conv["title"] or desc.get("title") or desc["topic"])[:200]


def _job_key(folder: Path, desc: dict) -> str:
    return f"{folder.resolve()}|{_key(desc)}"


def running(folder: Path | None = None) -> bool:
    pre = f"{folder.resolve()}|" if folder else ""
    return any(j["status"] == "running" and k.startswith(pre) for k, j in list(JOBS.items()))


def status(folder: Path, desc: dict, plan: bool = False) -> dict:
    fname, text = _latest(folder, desc)
    b = _binding(folder, desc) or {}
    done = b.get("synced") or {}
    out = {"bound": bool(b), "url": b.get("url"), "title": b.get("title"), "synced_at": done.get("at"),
           "stale": bool(b) and done.get("sha") != mdpatch.sha(text), "file": fname,
           "job": JOBS.get(_job_key(folder, desc))}
    if plan:
        c = convert(text, folder)
        out["plan"] = {"title": _title(c, desc), "images": len(c["images"]), "warnings": c["warnings"]}
    return out


def start(folder: Path, desc: dict, body: dict) -> dict:
    _check_ready()
    _, text = _latest(folder, desc)
    fresh = body.get("fresh") is True
    if fresh or not _binding(folder, desc):
        if str(body.get("confirm") or "") != _title(convert(text, folder), desc):
            raise WecomError("新建文档前需要在页面上确认标题；标题刚改过的话请重新打开确认框", "confirm")
    k = _job_key(folder, desc)
    with LOCK:
        if (JOBS.get(k) or {}).get("status") == "running":
            return JOBS[k]
        job = JOBS[k] = {"id": f"{time.time():.3f}", "status": "running", "step": "准备稿件"}
    threading.Thread(target=_run, args=(folder, desc, job, body.get("force") is True, fresh), daemon=True).start()
    return job


def _run(folder: Path, desc: dict, job: dict, force: bool, fresh: bool) -> None:
    try:
        with tempfile.TemporaryDirectory(prefix="wb-wecom-", ignore_cleanup_errors=True) as tmp:
            done = _sync(folder, desc, job, force, fresh, tmp)
        job.update(done)
    except WecomError as e:
        job.update(status="conflict" if e.code == "conflict" else "error", code=e.code, message=e.message, renew=e.renew)
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        job.update(status="error", code="error", message=f"同步失败：{type(e).__name__}")


def _sync(folder: Path, desc: dict, job: dict, force: bool, fresh: bool, tmp: str) -> dict:
    key = _key(desc)
    fname, text = _latest(folder, desc)
    conv = convert(text, folder)
    title = _title(conv, desc)
    b = _binding(folder, desc)
    created = fresh or not b
    job["step"] = "检查授权"
    _pick_route(None if created else b, tmp)
    if created:
        job["step"] = "新建文档"
        r = _call(["smartpage", "create"], {"name": title}, tmp)
        if not r.get("docid") or not r.get("url"):
            raise WecomError("企业微信没有返回文档链接")
        old, b = b, {"docid": r["docid"], "url": r["url"], "title": title, "assets": {},
                     "created_at": datetime.now().astimezone().isoformat(timespec="seconds")}
        _save_binding(folder, key, b, old)  # 先记下来：后面哪一步失败，再点都接着写这一份，不会重复建
    if not b.get("perms_ok"):
        job["step"] = "设置权限"
        _call(["doc", "rules", "update"], {"docid": b["docid"], "enable_member_join_admin_check": False,
                                           "corp_internal_join_auth": "apply", "corp_external_join_auth": "deny"}, tmp)
        b["perms_ok"] = True
        _save_binding(folder, key, b)
    if not b.get("page_id"):
        pages = _call(["smartpage", "pages", "get"], {"docid": b["docid"]}, tmp).get("pages") or []
        if not pages:
            raise WecomError("在线文档里没有页面，可能已被删除", "remote")
        b["page_id"] = pages[0]["page_id"]
        _save_binding(folder, key, b)
    if b.get("remote_sha") and not force:
        job["step"] = "检查在线版本"
        if _remote_sha(_read_page(b["docid"], b["page_id"], tmp)) != b["remote_sha"]:
            raise WecomError("在线文档在上次写入后被人改过，覆盖会丢掉那些改动", "conflict")

    warnings = list(conv["warnings"])
    # 智能文档不会把文档名显示在页面里，正文第一行要自己带上标题
    md, failed, why = f"# {title}\n\n{conv['md']}", [], ""
    for n, im in enumerate(conv["images"]):
        job["step"] = f"上传图片 {n + 1}/{len(conv['images'])}"
        p: Path = im["path"]
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        url = b["assets"].get(digest)
        if not url:
            try:
                # 命令行只许读当前工作目录里的文件，所以原图也要先拷进临时目录
                up = Path(tmp) / f"{digest[:16]}{'.png' if p.suffix.lower() == '.svg' else p.suffix.lower()}"
                if p.suffix.lower() == ".svg":
                    _svg_to_png(p, up, tmp)
                else:
                    shutil.copyfile(p, up)
                url = _call(["smartpage", "images", "upload"], {"docid": b["docid"], "file_path": str(up)}, tmp, 300).get("url")
                if not url:
                    raise WecomError("没有返回图片地址")
                b["assets"][digest] = url
                _save_binding(folder, key, b)
            except WecomError as e:
                if e.code == "auth":
                    raise
                failed.append(p.name)
                why = why or e.message
        md = md.replace(f"@@IMG{n}@@", f"![]({url})" if url else f"（图片未能上传：{im['alt'] or p.name}）")
    if failed:
        warnings.append(f"{len(failed)} 张图没传上去：" + "、".join(failed[:3]) + ("等" if len(failed) > 3 else "") + f"。原因：{why}")

    job["step"] = "写入正文"
    body = Path(tmp) / "body.md"
    body.write_text(md, encoding="utf-8")
    if b.pop("remote_sha", None):  # 写到一半出错时旧指纹已不可信，清掉，免得下次误报「被人改过」
        _save_binding(folder, key, b)
    _call(["smartpage", "pages", "overwrite"], {"docid": b["docid"], "page_id": b["page_id"],
                                                "content_type": "markdown", "file_path": str(body)}, tmp, 300)
    if title != b.get("title"):
        _call(["doc", "names", "update"], {"docid": b["docid"], "new_name": title}, tmp)
        b["title"] = title

    job["step"] = "回读核对"
    want_img = len(re.findall(r"!\[[^\]]*\]\(", md))
    for wait in (2, 3, 5):
        time.sleep(0 if _fake_cli() else wait)
        back = _read_page(b["docid"], b["page_id"], tmp)
        got_img = len(re.findall(r"!\[[^\]]*\]\(|<image\b|<img\b", back))
        same = _plain(back) == _plain(md)
        if same and got_img == want_img:
            break
    if "<card" in back or "&lt;card" in back:
        warnings.append("「核心要点」的背景块没有生效，请打开核对")
    if not same:
        warnings.append("在线文档的文字和主稿不完全一致，请打开核对")
    if got_img != want_img:
        warnings.append(f"在线文档里有 {got_img} 张图，主稿应有 {want_img} 张，请打开核对")
    b["remote_sha"] = _remote_sha(back)
    b["route"] = CTX.route
    b["synced"] = {"file": fname, "sha": mdpatch.sha(text), "at": datetime.now().astimezone().isoformat(timespec="seconds"),
                   "images": want_img, "warnings": warnings}
    _save_binding(folder, key, b)
    return {"status": "done", "step": "", "url": b["url"], "created": created, "warnings": warnings}
