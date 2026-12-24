"""Agent 代理的安装检测、一键更新与模型列表刷新。

厂商出了新模型，通常要先把本机的 ACP 代理升到新版，代理才会把新模型报给工作台。这里把这几步收成一个动作：
1. 查代理已装版本和最新版本（npm ls -g / npm view），有新版就 npm i -g <包>@latest，并把 agents.json 里锁定的版本号改成装上的版本。
2. 临时连一次代理，读它报出的模型列表（不发消息、不占额度），交给 model_follow 记下各系列的最新版。
3. 返回哪些模型换了版本、代理还报了哪些白名单里没有的模型；后者由本人在页面上点「加入列表」才写进 agents.json。

只处理 agents.json 里 package 写成「npm 包名@版本」的代理（Claude、Codex）。Antigravity 和 WorkBuddy 不是 npm 包，
只做第 2、3 步，升级由它们自己的安装程序完成。
写 agents.json 前先把旧文件另存到 .state/agents.json.bak-时间。不接触任何登录凭据。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from pathlib import Path

import acp
import model_follow

AGENTS_FILE = acp.APP_DIR / "agents.json"
_PKG_RE = re.compile(r"^(@?[A-Za-z0-9._\-/]+)@([A-Za-z0-9._\-]+)$")
_LOCK = threading.Lock()          # 同一时间只跑一个更新
_LAST_PROBE: dict[str, list[dict]] = {}  # 代理 id → 最近一次读到的模型列表，「加入列表」只认这里面的


class UpdateError(Exception):
    pass


def _agent(agent_id: str) -> dict:
    a = next((x for x in acp.load_agents() if x["id"] == agent_id), None)
    if not a:
        raise UpdateError(f"未知代理 {agent_id}")
    return a


def _npm_pkg(agent: dict) -> tuple[str, str] | None:
    """(包名, 锁定版本)；不是 npm 包返回 None。"""
    m = _PKG_RE.match(str(agent.get("package") or ""))
    return (m.group(1), m.group(2)) if m else None


def _which(name: str) -> str | None:
    return shutil.which(name, path=acp._search_path())


def _run(args: list[str], timeout: int) -> subprocess.CompletedProcess:
    env = {**os.environ, "PATH": acp._search_path(), "NO_COLOR": "1", "npm_config_update_notifier": "false", "npm_config_fund": "false"}
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, env=env)


def _installed_version(npm: str, name: str) -> str:
    try:
        r = _run([npm, "ls", "-g", name, "--depth=0", "--json"], 40)
        return str((((json.loads(r.stdout or "{}").get("dependencies") or {}).get(name) or {}).get("version")) or "")
    except (OSError, ValueError, subprocess.SubprocessError):
        return ""


def _latest_version(npm: str, name: str) -> tuple[str, str]:
    """(最新版本, 出错说明)。要联网。"""
    try:
        r = _run([npm, "view", name, "version"], 40)
    except subprocess.TimeoutExpired:
        return "", "查询最新版本超时，检查网络后重试"
    except OSError as e:
        return "", str(e)
    v = (r.stdout or "").strip().splitlines()[-1].strip() if (r.stdout or "").strip() else ""
    if r.returncode != 0 or not re.match(r"^\d[\w.\-]*$", v):
        return "", "没查到最新版本：" + ((r.stderr or "").strip().splitlines() or ["未知错误"])[-1][:160]
    return v, ""


def _login_line(agent: dict) -> str:
    return " ".join([agent.get("login_cmd") or agent["command"], *agent.get("login_args", [])])


def status(versions: bool = False) -> dict:
    """连接引导和更新面板用。versions=True 时才去查已装版本和最新版本（要几秒，且要联网）。"""
    npm = _which("npm")
    out = []
    for a in acp.load_agents():
        pkg = _npm_pkg(a)
        row = {
            "id": a["id"], "name": a["name"], "vendor": a.get("vendor"), "quota": a.get("quota"),
            "installed": bool(acp.resolve_command(a)), "command": a["command"],
            "kind": "npm" if pkg else "app" if a["id"] == "workbuddy" else "manual",
            "install_cmd": f"npm i -g {a['package']}" if pkg else "",
            "install_url": "" if pkg else str(a.get("package") or ""),
            "login_cmd": _login_line(a), "pinned": pkg[1] if pkg else "",
        }
        if versions and pkg and npm:
            row["version"] = _installed_version(npm, pkg[0])
            row["latest"], row["latest_error"] = _latest_version(npm, pkg[0])
            row["has_update"] = bool(row["latest"] and row["version"] and row["latest"] != row["version"])
        out.append(row)
    return {"npm": bool(npm), "node": bool(_which("node")), "agents": out}


def _probe(agent: dict) -> tuple[list[dict], str]:
    """临时连一次代理读模型列表。不进 Manager、不发消息、不落盘。返回 (模型列表, 出错说明)。"""
    s = acp.ChatSession(agent, None, None, "读取模型列表")
    try:
        s._boot()  # 同步执行：initialize → session/new，model_follow.note 在里面被调用
        if s.status == "error":
            return [], s.error or "代理没有连上"
        opts: list[dict] = []
        for o in s.config_options or []:
            if isinstance(o, dict) and o.get("category") == "model":
                opts = [{"value": str(x.get("value")), "name": str(x.get("name") or x.get("value"))}
                        for x in acp._flat_options(o) if isinstance(x, dict) and x.get("value")]
        if not opts:
            for m in ((s.models or {}).get("availableModels") or []):
                if m.get("modelId"):
                    opts.append({"value": str(m["modelId"]), "name": str(m.get("name") or m["modelId"])})
        return opts, "" if opts else "代理连上了，但没有报出模型列表"
    finally:
        s.close()


def _update_cli(agent: dict) -> str:
    """代理用的是本机 Claude Code（agents.json 的 env.CLAUDE_CODE_EXECUTABLE）时，先把它升到最新：新的 Claude 型号由它决定。返回出错说明。"""
    exe = str((agent.get("env") or {}).get("CLAUDE_CODE_EXECUTABLE") or "")
    if not exe:
        return ""
    try:
        r = _run([exe, "update"], 300)
    except (OSError, subprocess.SubprocessError) as e:
        return f"Claude Code 没有升级成功：{str(e)[:160]}"
    if r.returncode != 0:
        return "Claude Code 没有升级成功：" + ((r.stderr or r.stdout or "").strip().splitlines() or ["未知错误"])[-1][:160]
    return ""


def _write_agents(mutate) -> None:
    data = json.loads(AGENTS_FILE.read_text(encoding="utf-8"))
    mutate(data)
    bak = model_follow.STATE_FILE.parent
    bak.mkdir(parents=True, exist_ok=True)
    shutil.copy2(AGENTS_FILE, bak / f"agents.json.bak-{time.strftime('%Y%m%d-%H%M%S')}")
    tmp = AGENTS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, AGENTS_FILE)


def _whitelist(agent_id: str) -> list[dict]:
    return [m for m in acp.load_models() if m.get("agent") == agent_id]


def _unlisted(agent_id: str, opts: list[dict]) -> list[dict]:
    """代理报了、白名单里没有的模型。同系列的旧版本（已被自动跟随盖掉）不算。"""
    if agent_id == "workbuddy":  # 账号里有哪些就列哪些，不走白名单
        return []
    wl = _whitelist(agent_id)
    values = {m["value"] for m in wl} | {m.get("listed_value") for m in wl}
    fams = {p[0] for p in (model_follow.parse(m["value"]) for m in wl) if p}
    best = model_follow.latest_by_family(opts)
    out = []
    for o in opts:
        if o["value"] in values:
            continue
        p = model_follow.parse(o["value"])
        if p and (p[0] in fams or best.get(p[0], {}).get("value") != o["value"]):
            continue  # 已登记系列的其他版本，或同一新系列里的旧版本
        out.append(o)
    return out


def update(agent_id: str, manager: "acp.Manager") -> dict:
    agent = _agent(agent_id)
    if any(s.agent["id"] == agent_id and s.busy for s in list(manager.sessions.values())):
        raise UpdateError(f"{agent['name']} 正在回复，等它说完再更新")
    if not _LOCK.acquire(blocking=False):
        raise UpdateError("已经有一个更新在进行，等它结束")
    try:
        res: dict = {"agent": agent_id, "name": agent["name"], "updated": False, "from_version": "", "to_version": "",
                     "changed": [], "unlisted": [], "probe_error": "", "note": ""}
        before = {m["id"]: m["name"] for m in _whitelist(agent_id)}
        pkg = _npm_pkg(agent)
        if pkg:
            npm = _which("npm")
            if not npm:
                raise UpdateError("本机没有找到 npm，先安装 Node.js")
            name = pkg[0]
            cur = _installed_version(npm, name)
            latest, err = _latest_version(npm, name)
            if err:
                raise UpdateError(err)
            res["from_version"], res["to_version"] = cur, cur
            if cur != latest:
                try:
                    r = _run([npm, "i", "-g", f"{name}@{latest}"], 600)
                except subprocess.TimeoutExpired:
                    raise UpdateError("安装超过 10 分钟没有结束，已放弃。检查网络后重试") from None
                if r.returncode != 0:
                    tail = " ".join((r.stderr or r.stdout or "").strip().splitlines()[-3:])[:300]
                    raise UpdateError(f"安装失败：{tail or '未知错误'}")
                now = _installed_version(npm, name) or latest
                res.update(updated=True, to_version=now)
                if now != pkg[1]:
                    def pin(data):
                        for a in data.get("agents", []):
                            if a.get("id") == agent_id:
                                a["package"] = f"{name}@{now}"
                    _write_agents(pin)
                    agent = _agent(agent_id)
        else:
            res["note"] = (f"{agent['name']} 由它的桌面版自己更新；模型列表每次连接都会刷新，在模型菜单的 WorkBuddy 一栏里选" if agent_id == "workbuddy"
                           else f"{agent['name']} 的命令行由它自己的安装程序升级，这里只刷新模型列表")
        if not acp.resolve_command(agent):
            raise UpdateError(f"本机没有找到 {agent['command']}，先按引导安装")
        res["note"] = _update_cli(agent) or res["note"]
        opts, perr = _probe(agent)
        res["probe_error"] = perr
        if opts:
            _LAST_PROBE[agent_id] = opts
            after = {m["id"]: m["name"] for m in _whitelist(agent_id)}
            res["changed"] = [{"from": before[k], "to": v} for k, v in after.items() if k in before and before[k] != v]
            res["unlisted"] = _unlisted(agent_id, opts)
        res["open_chats"] = sum(1 for s in list(manager.sessions.values()) if s.agent["id"] == agent_id and s.status != "closed")
        return res
    finally:
        _LOCK.release()


def add_model(agent_id: str, value: str) -> dict:
    """把代理报出的一个新模型加进白名单。只认最近一次刷新读到的模型。"""
    agent = _agent(agent_id)
    opt = next((o for o in _LAST_PROBE.get(agent_id, []) if o["value"] == value), None)
    if not opt:
        raise UpdateError("这个模型不在刚才读到的列表里，先点一次更新")
    added: dict = {}

    def mutate(data):
        models = data.setdefault("models", [])
        if any(m.get("agent") == agent_id and m.get("value") == value for m in models):
            raise UpdateError("模型列表里已经有它了")
        sib = next((m for m in reversed(models) if m.get("agent") == agent_id), None)
        mid, n = value, 2
        while any(m.get("id") == mid for m in models):
            mid, n = f"{value}-{n}", n + 1
        entry = {
            "id": mid, "name": opt["name"], "vendor": (sib or {}).get("vendor") or agent.get("vendor") or "",
            "agent": agent_id, "value": value,
            "default_effort": (sib or {}).get("default_effort", "high"),
            "efforts": json.loads(json.dumps((sib or {}).get("efforts") or [])),  # 只作未连接时的展示兜底
        }
        idx = max((i for i, m in enumerate(models) if m.get("agent") == agent_id), default=len(models) - 1)
        models.insert(idx + 1, entry)
        added.update(entry)

    with _LOCK:
        _write_agents(mutate)
    return {"ok": True, "model": added}
