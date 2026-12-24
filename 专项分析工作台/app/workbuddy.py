"""本机 WorkBuddy 的接入：找到桌面版自带的命令行，给出启动方式，并负责登录。

- WorkBuddy 桌面版安装目录里带着一份命令行（cli/bin/codebuddy），支持官方文档写明的 ACP 模式（codebuddy --acp），
  用桌面版自己的程序当运行环境，所以同事只要装了 WorkBuddy 就能连，不用另装 Node 或命令行。
  桌面版不需要开着。没装桌面版、但装了官方命令行 codebuddy 的，用命令行自己的登录。
- 桌面版的登录信息是加密存放、只给它自己用的，这里不去读取。工作台用单独的数据目录（HOME_DIR，在项目外，权限 700），
  第一次用时在浏览器里登录一次，登录信息由 WorkBuddy 命令行自己保存；同一账号的积分是共用的。
  登录成功后留一个空标记文件 MARKER，用来在发消息前就提示「需要登录」；这里不读取任何凭据。
- 新版桌面版只带精简命令行，它的 ACP 要和本机服务一起启动（--serve，只监听 127.0.0.1，随机端口和随机口令）。
  启动时它会把口令打印在标准输出里，acp.py 对这个代理丢弃所有不是协议消息的输出，不记录、不显示。
- 账号里能用哪些模型由 WorkBuddy 决定，每次连接时把它报出的列表记到 MODELS_FILE，load_models 据此接在「WorkBuddy 默认」后面，
  不用逐个加进 agents.json。模型名带版本号的不自动跟随新版（model_follow 不管它），选哪个就用哪个。
- 安装目录里的路径不是 WorkBuddy 承诺不变的接口，它升级后如果连不上，先查 _find_app 和 launch。
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from urllib.parse import urlparse

HOME_DIR = Path(os.environ.get("WORKBENCH_WORKBUDDY_HOME") or (Path.home() / ".analysis-workbench" / "workbuddy"))
MARKER = HOME_DIR / ".workbench-signed-in"
LOGIN_TIMEOUT = 300
MODELS_FILE = Path(__file__).resolve().parent.parent / ".state" / "workbuddy-models.json"
_LOGIN_HOSTS = ("workbuddy.cn", "codebuddy.cn", "workbuddy.ai", "codebuddy.ai", "tencent.com", "qq.com")


def _windows_dirs() -> list[Path]:
    """Windows 上可能的安装目录：默认位置，加上注册表里登记的位置（装在 D 盘等处时靠它）。"""
    dirs = [Path(os.environ[v]) / sub / "WorkBuddy" for v, sub in
            (("LOCALAPPDATA", "Programs"), ("ProgramFiles", ""), ("LOCALAPPDATA", "")) if os.environ.get(v)]
    try:
        import winreg
    except ImportError:
        return dirs
    base = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
    for root, path in ((winreg.HKEY_CURRENT_USER, base), (winreg.HKEY_LOCAL_MACHINE, base),
                       (winreg.HKEY_LOCAL_MACHINE, base.replace("Software", r"Software\WOW6432Node", 1))):
        try:
            with winreg.OpenKey(root, path) as key:
                for i in range(winreg.QueryInfoKey(key)[0]):
                    try:
                        with winreg.OpenKey(key, winreg.EnumKey(key, i)) as sub:
                            if not str(winreg.QueryValueEx(sub, "DisplayName")[0]).startswith("WorkBuddy"):
                                continue
                            for name in ("InstallLocation", "DisplayIcon"):
                                try:
                                    v = str(winreg.QueryValueEx(sub, name)[0]).split(",")[0].strip().strip('"')
                                except OSError:
                                    continue
                                if v:
                                    dirs.append(Path(v).parent if v.lower().endswith((".exe", ".ico")) else Path(v))
                    except OSError:
                        continue
        except OSError:
            continue
    return dirs


def _find_app() -> tuple[Path, Path] | None:
    """(运行程序, 命令行脚本)。WORKBENCH_WORKBUDDY_APP 可指定安装位置。"""
    custom = os.environ.get("WORKBENCH_WORKBUDDY_APP")
    if sys.platform == "darwin":
        roots = [Path(custom)] if custom else [Path("/Applications/WorkBuddy.app"), Path.home() / "Applications/WorkBuddy.app"]
        pairs = [(r / "Contents/MacOS/Electron", r / "Contents/Resources") for r in roots]
    elif os.name == "nt":
        pairs = [(r / "WorkBuddy.exe", r / "resources") for r in ([Path(custom)] if custom else _windows_dirs())]
    else:
        pairs = [(r / "workbuddy", r / "resources") for r in [Path(custom or "/opt/WorkBuddy")]]
    for exe, res in pairs:
        cli = res / "app.asar.unpacked/cli/bin/codebuddy"
        if exe.is_file() and cli.is_file():
            return exe, cli
    return None


def resolve(search_path: str) -> str | None:
    """装了就返回程序路径，没装返回 None。"""
    app = _find_app()
    return str(app[0]) if app else shutil.which("codebuddy", path=search_path)


def launch(search_path: str, env: dict[str, str]) -> list[str]:
    """返回启动命令，并就地改好环境变量 env。"""
    app = _find_app()
    if not app:
        cmd = shutil.which("codebuddy", path=search_path)
        if not cmd:
            raise RuntimeError("没有找到 WorkBuddy，请先安装桌面版")
        return [cmd, "--acp"]
    exe, cli = app
    HOME_DIR.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        os.chmod(HOME_DIR, 0o700)
    for k in [k for k in env if k.startswith(("CODEBUDDY_", "WORKBUDDY_", "ACC_PRODUCT_"))]:
        del env[k]  # 工作台若是从 WorkBuddy 里启动的，别把它的运行环境带进来
    env.update({"ELECTRON_RUN_AS_NODE": "1", "WORKBUDDY_CONFIG_DIR": str(HOME_DIR), "CODEBUDDY_CONFIG_DIR": str(HOME_DIR)})
    args = ["--acp"]
    dist = cli.parent.parent / "dist"
    if (dist / "codebuddy-lite-wb.mjs").is_file() and not any((dist / f).is_file() for f in ("codebuddy.js", "codebuddy-headless.js")):
        env["CODEBUDDY_FORCE_LITE_WB_BUNDLE"] = "1"
        args += ["--serve", "--host", "127.0.0.1", "--port", "0", "--auth", "password"]
    return [str(exe), "-r", str(Path(__file__).with_name("workbuddy_exit.cjs")), str(cli), *args]


def signed_in() -> bool:
    """用桌面版自带命令行时看登录标记；用独立命令行时不判断，由它自己报。"""
    return not _find_app() or MARKER.is_file()


def forget() -> None:
    """登录失效时去掉标记，下次连接直接提示登录。"""
    MARKER.unlink(missing_ok=True)


# ------------------------------------------------------------ 模型
def note_models(options: list[dict], current: str = "") -> None:
    """连接后调用：记下这个账号能用的模型。出错不影响对话。"""
    try:
        rows = []
        for o in options or []:
            if not isinstance(o, dict) or not o.get("value"):
                continue
            meta = o.get("_meta") if isinstance(o.get("_meta"), dict) else {}
            rate = re.fullmatch(r"x(\d+(?:\.\d+)?)", str(meta.get("credits") or ""))
            rows.append({"value": str(o["value"]), "name": re.sub(r"\s+", " ", str(o.get("name") or o["value"])).strip(),
                         "rate": float(rate.group(1)) if rate else None,
                         "efforts": [{"value": str(e["value"]), "name": str(e.get("name") or e["value"])}
                                     for e in meta.get("effortOptions") or [] if isinstance(e, dict) and e.get("value")]})
        if not rows:
            return
        default = "auto" if any(r["value"] == "auto" for r in rows) else str(current or rows[0]["value"])
        data = {"default": default, "models": rows}
        if data == _read_models():
            return
        MODELS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = MODELS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, MODELS_FILE)
    except Exception:  # noqa: BLE001
        pass


def _read_models() -> dict:
    try:
        data = json.loads(MODELS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) and isinstance(data.get("models"), list) else {}
    except (OSError, ValueError):
        return {}


def with_models(models: list[dict]) -> list[dict]:
    """白名单 → 在「WorkBuddy 默认」后面接上账号里的其他模型（more=True，页面收在二级列表里）。没连过时原样返回。"""
    data = _read_models()
    i = next((n for n, m in enumerate(models) if m.get("agent") == "workbuddy" and not m.get("value")), None)
    if not data or i is None:
        return models
    by_value = {r["value"]: r for r in data["models"]}
    base = {**models[i], "value": data["default"]}
    base["efforts"] = (by_value.get(data["default"]) or {}).get("efforts") or base.get("efforts") or []
    listed = {m.get("value") for m in models if m.get("agent") == "workbuddy"} | {data["default"]}
    more = []
    for r in data["models"]:
        if r["value"] in listed:
            continue
        effs = [e["value"] for e in r["efforts"]]
        more.append({"id": f"workbuddy:{r['value']}", "name": r["name"], "vendor": base.get("vendor"), "agent": "workbuddy",
                     "value": r["value"], "efforts": r["efforts"], "rate": r["rate"], "more": True,
                     "default_effort": "high" if "high" in effs or not effs else effs[-1]})
    return [*models[:i], base, *more, *models[i + 1:]]


# ------------------------------------------------------------ 登录
_LOCK = threading.Lock()
_JOB: dict = {"state": "idle", "url": "", "error": ""}  # state：idle / waiting / ok / error
_SESSION = None


def login_status() -> dict:
    return dict(_JOB)


def start_login(agent: dict) -> dict:
    """在后台登录：WorkBuddy 命令行打开它的登录页，由本人在浏览器里登录（微信、手机号、iOA 等都在那一页选）。
    重复点会取消上一次、重新开始。"""
    global _JOB, _SESSION
    import acp

    job = {"state": "waiting", "url": "", "error": ""}

    class LoginSession(acp.ChatSession):
        def _dispatch(self, msg: dict) -> None:
            if msg.get("method") == "_codebuddy.ai/authUrl":
                url = str((msg.get("params") or {}).get("authUrl") or "")
                u = urlparse(url)
                if u.scheme == "https" and any(u.hostname == h or (u.hostname or "").endswith("." + h) for h in _LOGIN_HOSTS):
                    job["url"] = url
                return
            super()._dispatch(msg)

    s = LoginSession(agent, None, None, "登录 WorkBuddy")
    with _LOCK:
        old, _SESSION, _JOB = _SESSION, s, job
    if old:
        old.close()

    def run():
        try:
            s.spawn()
            s.request("authenticate", {"methodId": agent["browser_login"]}, timeout=LOGIN_TIMEOUT)
            if _find_app():
                MARKER.touch(mode=0o600)
            job.update(state="ok", url="")
        except Exception as e:  # noqa: BLE001
            msg = "等了 5 分钟没有完成授权" if "超时" in str(e) else "没有登录成功"
            job.update(state="error", url="", error=msg + "，请再试一次")
        finally:
            s.close()

    threading.Thread(target=run, name="workbuddy-login", daemon=True).start()
    return dict(job)
