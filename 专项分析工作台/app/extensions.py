"""扩展（技能 / 插件 / 连接器）：把工作台里的 Claude 实际能用的扩展列出来，并管理本机插件。

数据源都在本机，全部经 Claude 代理自带的命令行（claude-agent-acp --cli …）读取或修改：
- 插件与插件市场：plugin list / install / uninstall / enable / disable / update、plugin marketplace …
- 连接器：mcp list（只读；账号连接器的添加和授权只能在 claude.ai 完成）
- 技能：直接扫描目录里的 SKILL.md（~/.claude/skills、账号同步下来的 ~/.claude/skills/synced、
  项目的 .claude/skills 与 .agents/skills、已启用插件自带的 skills/）

同步方向（Claude 官方约定）：在 claude.ai 账号里添加的技能、插件、连接器会自动下发到本机；
在本机安装的只留在这台电脑，不会回传账号。所以每一项都标明来源：account / local / project / plugin。

不读取、不返回任何凭据：登录状态只取「是否已登录」，连接器只取名称、地址的主机名和连接状态。
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

import acp
import reports

CUSTOMIZE_URL = "https://claude.ai/customize"
MIN_SYNC_VERSION = (2, 1, 273)   # 低于此版本的 Claude Code 不会同步账号里的技能和插件
PLUGIN_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}@[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
MCP_LINE_RE = re.compile(r"^(?P<name>.+?): (?P<target>.+) - (?P<status>[^\w\s].*)$")
PLUGIN_ACTIONS = {"install", "uninstall", "enable", "disable", "update"}
MARKET_ACTIONS = {"add", "remove", "update"}
SKILL_MAX = 400 * 1024

_LOCK = threading.Lock()
_CACHE: dict[str, tuple[float, object]] = {}
_WRITE_LOCK = threading.Lock()   # 安装、卸载、启停一次只跑一个，避免同时改 ~/.claude


class ExtError(RuntimeError):
    pass


# ------------------------------------------------------------ 命令行
def _agent() -> dict:
    a = next((x for x in acp.load_agents() if x.get("id") == "claude"), None)
    if not a:
        raise ExtError("agents.json 里没有 Claude 代理")
    return a


def cli_path() -> str | None:
    try:
        return acp.resolve_command(_agent())
    except ExtError:
        return None


def _cli(args: list[str], timeout: float = 60) -> tuple[int, str, str]:
    agent = _agent()
    cmd = acp.resolve_command(agent)
    if not cmd:
        raise ExtError(f"未找到 {agent['command']}，请先安装 Claude 代理（见 README「Agent 安装与登录」）")
    env = {k: v for k, v in os.environ.items() if k not in set(agent.get("strip_env") or [])}
    env.update({"PATH": acp._search_path(), "NO_COLOR": "1", "FORCE_COLOR": "0", "CI": "1"})
    cwd = reports.PROJECT_ROOT if reports.PROJECT_ROOT.is_dir() else Path.home()
    try:
        r = subprocess.run([cmd, "--cli", *args], capture_output=True, text=True, encoding="utf-8", errors="replace",
                           timeout=timeout, env=env, cwd=str(cwd), stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        raise ExtError(f"命令超时（{int(timeout)} 秒）：claude {' '.join(args[:3])}")
    except OSError as e:
        raise ExtError(f"无法运行 Claude 命令行：{e}")
    return r.returncode, ANSI_RE.sub("", r.stdout or ""), ANSI_RE.sub("", r.stderr or "")


def _json_out(text: str):
    """整段是 JSON 就整段解析；否则取最后一行 JSON（--json 的结果行前面可能有提示文字）。"""
    text = text.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line[:1] in "{[":
            try:
                return json.loads(line)
            except json.JSONDecodeError:
                continue
    return None


def _cached(key: str, ttl: float, fn, force: bool = False):
    now = time.time()
    with _LOCK:
        hit = _CACHE.get(key)
    if hit and not force and now - hit[0] < ttl:
        return hit[1]
    val = fn()
    with _LOCK:
        _CACHE[key] = (time.time(), val)
    return val


def _invalidate(*keys: str) -> None:
    with _LOCK:
        for k in keys or list(_CACHE):
            _CACHE.pop(k, None)


def _short(p: Path | str) -> str:
    s = str(p)
    home = str(Path.home())
    return "~" + s[len(home):] if s.startswith(home + os.sep) else s


# ------------------------------------------------------------ 状态
def _status() -> dict:
    path = cli_path()
    out = {"installed": bool(path), "version": "", "sync_supported": False, "logged_in": None,
           "sync": {"skills": True, "plugins": True}}
    if not path:
        return out
    try:
        _, so, _ = _cli(["--version"], timeout=20)
        m = re.search(r"(\d+)\.(\d+)\.(\d+)", so)
        if m:
            out["version"] = m.group(0)
            out["sync_supported"] = tuple(int(x) for x in m.groups()) >= MIN_SYNC_VERSION
        _, so, _ = _cli(["auth", "status", "--json"], timeout=20)
        st = _json_out(so)
        if isinstance(st, dict):   # 只取是否登录，其余字段（邮箱、组织等）不出本模块
            out["logged_in"] = bool(st.get("loggedIn"))
    except ExtError as e:
        out["error"] = str(e)
    try:
        cfg = json.loads((Path.home() / ".claude" / "settings.json").read_text(encoding="utf-8"))
        out["sync"] = {"skills": cfg.get("syncClaudeAiSkills") is not False,
                       "plugins": cfg.get("syncClaudeAiPlugins") is not False}
    except (OSError, json.JSONDecodeError, AttributeError):
        pass
    return out


# ------------------------------------------------------------ 技能
def _front_matter(text: str) -> dict:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    out, key = {}, None
    for line in text[3:end].splitlines():
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if val in (">", "|", ">-", "|-", ">+", "|+"):
                val = ""
            out[key] = val.strip("\"'") if val[:1] in "\"'" and val[-1:] == val[:1] else val
        elif key and line[:1] in " \t" and line.strip():
            out[key] = (out[key] + " " + line.strip()).strip()
    return out


def _skill_roots(plugins: list[dict]) -> list[tuple[str, Path, str]]:
    """(来源, 目录, 说明)。目录下每个含 SKILL.md 的子目录是一个技能。"""
    home = Path.home() / ".claude" / "skills"
    root = reports.PROJECT_ROOT
    roots = [("account", home / "synced", ""), ("local", home, ""),
             ("project", root / ".claude" / "skills", ".claude/skills"),
             ("project", root / ".agents" / "skills", ".agents/skills")]
    for p in plugins:
        if p.get("enabled") and p.get("install_path"):
            roots.append(("plugin", Path(p["install_path"]) / "skills", p["id"]))
    return roots


def _scan_skills(plugins: list[dict]) -> list[dict]:
    out, seen = [], set()
    for source, base, note in _skill_roots(plugins):
        try:
            dirs = sorted(d for d in base.iterdir() if d.is_dir() and not d.name.startswith("."))
        except OSError:
            continue
        for d in dirs:
            f = d / "SKILL.md"
            if source == "local" and d.name == "synced":
                continue
            if not f.is_file():
                continue
            key = str(f.resolve())
            if key in seen:
                continue
            seen.add(key)
            try:
                with f.open("r", encoding="utf-8", errors="replace") as fh:
                    fm = _front_matter(fh.read(16 * 1024))
                mtime = f.stat().st_mtime
            except OSError:
                continue
            out.append({"name": fm.get("name") or d.name, "dir": d.name, "description": fm.get("description", ""),
                        "source": source, "note": note, "path": str(f), "show_path": _short(d), "mtime": mtime})
    return out


def skill_text(path: str) -> dict:
    """读一个技能的 SKILL.md。只允许读上面扫描到的技能目录里的 SKILL.md。"""
    p = Path(path)
    if p.name != "SKILL.md":
        raise KeyError("技能")
    try:
        rp = p.resolve(strict=True)
    except OSError:
        raise KeyError("技能")
    ok = False
    for _, base, _ in _skill_roots(_plugins()):
        try:
            rb = base.resolve()
        except OSError:
            continue
        if rp.parent.parent == rb or (rb in rp.parents and len(rp.relative_to(rb).parts) == 2):
            ok = True
            break
    if not ok:
        raise KeyError("技能")
    with rp.open("r", encoding="utf-8", errors="replace") as fh:
        text = fh.read(SKILL_MAX)
    files = []
    try:
        for x in sorted(rp.parent.rglob("*")):
            if x.is_file() and x.name != "SKILL.md" and not any(s.startswith(".") for s in x.relative_to(rp.parent).parts):
                files.append(str(x.relative_to(rp.parent)))
                if len(files) >= 60:
                    break
    except OSError:
        pass
    return {"text": text, "files": files, "show_path": _short(rp.parent)}


# ------------------------------------------------------------ 插件
def _plugin_manifest(install_path: str) -> dict:
    try:
        d = json.loads((Path(install_path) / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _count(base: Path, pattern: str) -> int:
    try:
        return sum(1 for _ in base.glob(pattern))
    except OSError:
        return 0


def _plugins(force: bool = False) -> list[dict]:
    def load():
        rc, so, se = _cli(["plugin", "list", "--json"], timeout=60)
        data = _json_out(so)
        if not isinstance(data, list):
            raise ExtError((se or so).strip()[:300] or "读取插件列表失败")
        out = []
        for p in data:
            pid = str(p.get("id") or "")
            name, _, market = pid.partition("@")
            ip = p.get("installPath") or ""
            man = _plugin_manifest(ip) if ip else {}
            base = Path(ip) if ip else None
            synced = p.get("scope") == "synced" or market == "synced"
            out.append({
                "id": pid, "name": name, "marketplace": market, "version": str(p.get("version") or ""),
                "scope": p.get("scope") or "", "enabled": bool(p.get("enabled")),
                "source": "account" if synced else ("project" if p.get("scope") in ("project", "local") else "local"),
                "description": str(man.get("description") or p.get("description") or ""),
                "install_path": ip, "installed_at": p.get("installedAt"), "updated_at": p.get("lastUpdated"),
                "errors": [str(e)[:200] for e in (p.get("errors") or [])][:3],
                "parts": {
                    "skills": _count(base, "skills/*/SKILL.md"), "commands": _count(base, "commands/*.md"),
                    "agents": _count(base, "agents/*.md"),
                    "mcp": bool(man.get("mcpServers")) or (base / ".mcp.json").is_file(),
                    "hooks": bool(man.get("hooks")) or (base / "hooks" / "hooks.json").is_file(),
                } if base else {},
            })
        out.sort(key=lambda x: (x["source"] != "account", not x["enabled"], x["name"].lower()))
        return out
    return _cached("plugins", 20, load, force)


def _marketplaces(force: bool = False) -> dict:
    """命令行的文字清单最全（含内置目录和 claude.ai 上还没加到本机的市场），JSON 只给本机加过的。"""
    def load():
        _, so, _ = _cli(["plugin", "marketplace", "list"], timeout=60)
        configured, remote, section, cur = [], [], "configured", None
        for raw in so.splitlines():
            line = raw.strip()
            if not line:
                continue
            if re.match(r"^from claude\.ai", line, re.I):
                section, cur = "remote", None
                continue
            m = re.match(r"^[>❯•*-]\s+(.+)$", line)
            if m:
                cur = {"name": m.group(1).strip(), "source": ""}
                (configured if section == "configured" else remote).append(cur)
            elif cur is not None and line.lower().startswith("source:"):
                cur["source"] = line.split(":", 1)[1].strip()
            elif section == "remote" and not line.endswith(":") and NAME_RE.match(line.split()[0]):
                remote.append({"name": line.split()[0], "source": "claude.ai"})
        for mk in configured:
            mk["builtin"] = "built in" in mk["source"].lower()
            mk["account"] = "claude.ai" in mk["source"].lower()
        have = {m["name"] for m in configured}
        return {"configured": configured, "from_account": [m for m in remote if m["name"] not in have]}
    return _cached("markets", 60, load, force)


def _available(force: bool = False) -> list[dict]:
    def load():
        rc, so, se = _cli(["plugin", "list", "--json", "--available"], timeout=120)
        data = _json_out(so)
        if not isinstance(data, dict):
            raise ExtError((se or so).strip()[:300] or "读取插件市场失败")
        out = []
        for a in data.get("available") or []:
            src = a.get("source") if isinstance(a.get("source"), dict) else {}
            url = str(src.get("url") or src.get("repo") or "")
            if url and not url.startswith("http") and "/" in url:
                url = "https://github.com/" + url
            if src.get("path") and url.startswith("https://github.com/"):
                url = url.removesuffix(".git") + "/tree/HEAD/" + str(src["path"]).strip("/")
            out.append({"id": str(a.get("pluginId") or ""), "name": str(a.get("name") or ""),
                        "description": str(a.get("description") or ""), "marketplace": str(a.get("marketplaceName") or ""),
                        "version": str(a.get("version") or ""), "url": url if url.startswith("https://") else ""})
        return out
    return _cached("available", 900, load, force)


def available(q: str = "", market: str = "", offset: int = 0, limit: int = 60, force: bool = False) -> dict:
    """市场里还没装的插件。官方目录有几千个，所以在服务端筛选和分页。"""
    items = _available(force)
    counts: dict[str, int] = {}
    for a in items:
        counts[a["marketplace"]] = counts.get(a["marketplace"], 0) + 1
    words = [w for w in q.lower().split() if w]
    if market:
        items = [a for a in items if a["marketplace"] == market]
    if words:
        def score(a):
            name, hay = a["name"].lower(), f"{a['name']} {a['description']}".lower()
            if not all(w in hay for w in words):
                return None
            return (0 if name == q.lower().strip() else 1 if all(w in name for w in words) else 2)
        ranked = [(s, i, a) for i, a in enumerate(items) if (s := score(a)) is not None]
        ranked.sort(key=lambda t: (t[0], t[1]))
        items = [a for _, _, a in ranked]
    offset = max(0, offset)
    limit = max(1, min(limit, 200))
    return {"total": len(items), "offset": offset, "items": items[offset:offset + limit],
            "marketplaces": [{"name": k, "count": v} for k, v in sorted(counts.items(), key=lambda kv: -kv[1])]}


# ------------------------------------------------------------ 连接器
def connectors(force: bool = False) -> dict:
    """mcp list 会逐个探测连接，可能要十几秒，所以单独一个接口并缓存 5 分钟。"""
    def load():
        rc, so, se = _cli(["mcp", "list"], timeout=90)
        items = []
        for raw in so.splitlines():
            line = raw.strip()
            m = MCP_LINE_RE.match(line)
            if not m:
                continue
            name, target, status = m.group("name").strip(), m.group("target").strip(), m.group("status").strip()
            mark, _, label = status.partition(" ")
            low = label.lower()
            state = ("ok" if "connected" in low and "fail" not in low else
                     "auth" if "auth" in low else "pending" if "pending" in low or mark == "⏸" else
                     "off" if "disabled" in low else "bad")
            host = ""
            if target.startswith("http"):
                host = urlparse(target.split()[0]).hostname or ""
            if name.lower().startswith("claude.ai "):
                source, show = "account", name[10:].strip()
            elif name.startswith("plugin:"):
                bits = name.split(":")
                source, show = "plugin", bits[-1]
            else:
                source, show = "local", name
            items.append({"name": show, "raw_name": name, "source": source, "state": state,
                          "plugin": name.split(":")[1] if source == "plugin" and name.count(":") >= 2 else "",
                          "host": host, "kind": "remote" if host else "local"})
        items.sort(key=lambda x: (["account", "plugin", "local"].index(x["source"]), x["name"].lower()))
        note = ""
        if not items:
            txt = (so or se).strip()
            note = "没有配置任何连接器。" if "no mcp servers" in txt.lower() or not txt else txt.splitlines()[-1][:200]
        return {"items": items, "note": note, "checked_at": time.time()}
    return _cached("connectors", 300, load, force)


# ------------------------------------------------------------ 总览
def overview(force: bool = False) -> dict:
    status = _cached("status", 120, _status, force)
    out = {"cli": status, "customize_url": CUSTOMIZE_URL, "project_root": _short(reports.PROJECT_ROOT),
           "plugins": [], "skills": [], "marketplaces": {"configured": [], "from_account": []}, "errors": []}
    if not status["installed"]:
        out["skills"] = _scan_skills([])
        return out
    for key, fn in (("plugins", _plugins), ("marketplaces", _marketplaces)):
        try:
            out[key] = fn(force)
        except ExtError as e:
            out["errors"].append(str(e))
    out["skills"] = _scan_skills(out["plugins"])
    out["plugins"] = [{k: v for k, v in p.items() if k != "install_path"} for p in out["plugins"]]
    return out


# ------------------------------------------------------------ 写操作（只动本机 ~/.claude）
def _result(rc: int, so: str, se: str, what: str) -> dict:
    res = _json_out(so)
    if not isinstance(res, dict):
        tail = [x.strip() for x in (so + "\n" + se).splitlines() if x.strip()]
        res = {"outcome": "ok" if rc == 0 else "failed", "message": tail[-1][:400] if tail else what}
    ok = res.get("outcome") == "ok" or bool(res.get("alreadyInGoalState"))
    out = {"ok": ok, "message": str(res.get("message") or "")[:600], "code": res.get("failureCode") or ""}
    sc = res.get("shownCommand")
    if isinstance(sc, dict) and SHA_RE.match(str(sc.get("sha256") or "")):
        # 这个插件靠运行一条命令来安装：把命令原样交给页面，让人看过再决定
        out["confirm"] = {"sha256": sc["sha256"], "command": str(sc.get("command") or sc.get("display") or "")[:2000]}
    return out


def plugin_action(action: str, plugin_id: str, accept: str | None = None) -> dict:
    if action not in PLUGIN_ACTIONS:
        raise ValueError("未知操作")
    if not PLUGIN_ID_RE.match(plugin_id or ""):
        raise ValueError("插件标识应为「名称@市场」")
    args = ["plugin", action, plugin_id, "--json"]
    if accept:
        if action not in ("install", "update") or not SHA_RE.match(accept):
            raise ValueError("确认码无效")
        args += ["--accept-command", accept]
    with _WRITE_LOCK:
        rc, so, se = _cli(args, timeout=420)
    _invalidate("plugins", "available", "connectors")
    return _result(rc, so, se, f"plugin {action}")


def marketplace_action(action: str, target: str, claudeai: bool = False) -> dict:
    if action not in MARKET_ACTIONS:
        raise ValueError("未知操作")
    target = (target or "").strip()
    if action == "add" and not claudeai:
        # owner/repo、git 或 https 地址；不接受本机路径，也不接受以 - 开头的参数
        if not re.match(r"^(https://[^\s]{4,300}|git@[^\s]{4,300}|[A-Za-z0-9][\w.-]{0,99}/[A-Za-z0-9][\w.-]{0,99}(#[\w./-]{1,100})?)$", target):
            raise ValueError("市场来源应为 GitHub 的「所有者/仓库」或 https 地址")
    elif not NAME_RE.match(target):
        raise ValueError("市场名称无效")
    args = ["plugin", "marketplace", action]
    if action == "add" and claudeai:
        args.append("--claudeai")
    args += [target] if action != "add" or claudeai else [target, "--json"]
    if action in ("remove", "update"):
        args.append("--json")
    with _WRITE_LOCK:
        rc, so, se = _cli(args, timeout=420)
    _invalidate("markets", "available", "plugins")
    return _result(rc, so, se, f"marketplace {action}")
