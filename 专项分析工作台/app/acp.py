"""ACP（Agent Client Protocol）客户端：以子进程启动 Claude / Codex / Gemini 的 ACP 代理，
通过 stdio 上换行分隔的 JSON-RPC 2.0 通信，把流式更新转成浏览器可订阅的事件。

- 每个网站对话 = 一个代理子进程 + 一个 ACP session（cwd 为项目根，AGENTS.md 与 skills 生效）。
- 代理发来的 session/request_permission 转给浏览器，由用户点「允许 / 拒绝」后回传。
- 声明 fs 读写能力：代理经网站写文件时只允许写当前进行中专项目录，并先快照。
- 不读取、不记录任何凭据；启动前移除 API Key 类环境变量，确保走订阅登录。
- 同一专项可同时开多个对话；代理进程带环境变量 WORKBENCH_CHAT_ID，agent-ask 据此把派活绑定到本对话，
  交回后经投递箱（INBOX_DIR）由 Manager.deliver_inbox 发回，对话忙时排队到这一轮结束。
- 协调者＋讨论串（v1.43）：稿件页默认对话是「协调」（role=coord），它用 bin/wb-thread 经网站开「讨论串」（role=thread，
  parent_id=协调），讨论串每轮结束把最后回复发回协调（Manager.turn_done）。模型与思考强度见 coord_settings()。
- 文件写入排队：经网站写同一个 md 时，同一时间只许一个对话写，到它这一轮结束为止；其他对话写入被拒，空出来后收到通知（Manager.pen_check）。
"""
from __future__ import annotations

import glob
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path

import hotask
import mdpatch
import reports
import uploads
import workbuddy

APP_DIR = Path(__file__).resolve().parent
PROTOCOL_VERSION = 1
RPC_TIMEOUT = 120
EVENT_CAP = 4000
CLIENT_INFO = {"name": "analysis-workbench", "title": "专项分析工作台", "version": "1.0.0"}
STATE_DIR = APP_DIR.parent / ".state"          # 仅存额度百分比等非敏感缓存
# 派活交回的投递箱：agent_ask 完成后写一个 <对话编号>__<派活编号>.json，网站扫到后发回发起它的对话（见 Manager.start_inbox）
INBOX_DIR = STATE_DIR / "inbox"
INBOX_KEEP = 24 * 3600  # 对话已不在时保留多久：网站重启后点「接着聊」接上的新对话还能收到
SERVER_URL = ""  # 网站自己的地址（server.main 启动时填）：交给代理进程，wb-thread 靠它回调网站
COORD_FILE = STATE_DIR / "coord.json"  # 左栏「模型」浮层：协调、讨论串新开时用的模型和思考强度
COORD_DEFAULT = {"coord": {"model": "claude-fable-5-2", "effort": "high"},
                 "thread": {"model": "claude-opus-5-5", "effort": "high"}}
THREAD_CAP = 4        # 一个协调同时开着的讨论串上限
REPORT_CHARS = 12000  # 讨论串回报给协调的单条上限
# 自动压缩上下文（v1.43.5，本人 12-21 定）：到线且这一轮结束、没在等着写稿时压；到兜底线这一轮一结束就压
AUTO_COMPACT = {"": 250_000, "coord": 250_000, "thread": 300_000}  # v1.43.8 普通对话也管（"" 键）
AUTO_COMPACT_HARD = 600_000
COMPACT_KEEP = {"": "保留：用户定下的各项要求和口径；还没做完的事；正在改的稿件文件和章节；派给其他模型还没交回的活", "coord": "保留：用户定下的各项要求和口径；还没做完的事；各讨论串的编号、标题、任务和进度；正在改的稿件文件和章节", "thread": "保留：协调交代的任务和用户的要求；还没做完的事；已经交回协调的结论要点；正在改的稿件文件和章节"}
QUOTA_LOCK = threading.Lock()
WINDOW_LABEL = {"five_hour": "5 小时", "seven_day": "7 天", "seven_day_opus": "7 天（Opus）", "seven_day_sonnet": "7 天（Sonnet）"}


# ------------------------------------------------------------ 订阅额度（各代理口径不同，统一成 windows 列表）
def _quota_cache() -> dict:
    try:
        return json.loads((STATE_DIR / "quota.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _save_quota(agent_id: str, quota: dict) -> None:
    with QUOTA_LOCK:
        data = _quota_cache()
        data[agent_id] = quota
        try:
            STATE_DIR.mkdir(parents=True, exist_ok=True)
            tmp = STATE_DIR / ".quota.tmp"
            tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            os.replace(tmp, STATE_DIR / "quota.json")
        except OSError:
            pass


def _minutes_label(m) -> str:
    try:
        m = int(m)
    except (TypeError, ValueError):
        return "窗口"
    if m % 1440 == 0:
        return f"{m // 1440} 天"
    if m % 60 == 0:
        return f"{m // 60} 小时"
    return f"{m} 分钟"


def quota_from_claude(rl: dict) -> dict | None:
    """Claude 代理在 usage_update._meta._claude/rateLimit 里给出各窗口的已用比例。"""
    wins = []
    for wid, w in (rl.get("unifiedWindows") or {}).items():
        if not isinstance(w, dict) or w.get("utilization") is None:
            continue
        wins.append({"id": wid, "label": WINDOW_LABEL.get(wid, wid), "used": float(w["utilization"]),
                     "resets_at": w.get("resetsAt"), "status": w.get("status")})
    if not wins and rl.get("utilization") is not None:
        wid = rl.get("rateLimitType") or "window"
        wins.append({"id": wid, "label": WINDOW_LABEL.get(wid, wid), "used": float(rl["utilization"]),
                     "resets_at": rl.get("resetsAt"), "status": rl.get("status")})
    if not wins:
        return None
    order = list(WINDOW_LABEL)
    wins.sort(key=lambda w: order.index(w["id"]) if w["id"] in order else 99)
    return {"source": "代理实时上报", "updated_at": time.time(), "windows": wins,
            "limited": rl.get("status") not in (None, "allowed", "allowed_warning")}


def _find_key(obj, key):
    if isinstance(obj, dict):
        if key in obj:
            return obj[key]
        for v in obj.values():
            r = _find_key(v, key)
            if r is not None:
                return r
    elif isinstance(obj, list):
        for v in obj:
            r = _find_key(v, key)
            if r is not None:
                return r
    return None


def quota_from_codex(session_id: str | None) -> dict | None:
    """codex-acp 不经 ACP 上报额度；Codex 自己会把 rate_limits 写进本机会话日志，只读最后一条。"""
    root = Path(os.environ.get("CODEX_HOME") or (Path.home() / ".codex")) / "sessions"
    files = glob.glob(str(root / "*" / "*" / "*" / f"rollout-*-{session_id}.jsonl")) if session_id else []
    if not files:  # 新会话尚未写日志：退回最近一个会话日志
        files = sorted(glob.glob(str(root / "*" / "*" / "*" / "rollout-*.jsonl")), key=os.path.getmtime)[-1:]
    if not files:
        return None
    path = Path(files[0])
    try:
        with path.open("rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 512 * 1024))
            lines = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return None
    for line in reversed(lines):
        if '"rate_limits"' not in line:
            continue
        try:
            rl = _find_key(json.loads(line), "rate_limits")
        except json.JSONDecodeError:
            continue
        if not isinstance(rl, dict):
            continue
        wins = []
        for wid in ("primary", "secondary"):
            w = rl.get(wid)
            if isinstance(w, dict) and w.get("used_percent") is not None:
                wins.append({"id": wid, "label": _minutes_label(w.get("window_minutes")),
                             "used": float(w["used_percent"]) / 100, "resets_at": w.get("resets_at")})
        if not wins:
            continue
        out = {"source": "Codex 本机会话日志", "updated_at": path.stat().st_mtime, "windows": wins,
               "limited": bool(rl.get("rate_limit_reached_type"))}
        cr = rl.get("credits") or {}
        if cr.get("has_credits") and cr.get("balance") is not None:
            try:
                out["credits"] = "不限" if cr.get("unlimited") else f"{float(cr['balance']):,.0f}"
            except (TypeError, ValueError):
                pass
        return out
    return None


def load_agents() -> list[dict]:
    data = json.loads((APP_DIR / "agents.json").read_text(encoding="utf-8"))
    return data.get("agents", [])


def coord_settings() -> dict:
    """协调、讨论串新开时用的模型（agents.json 的 models[].id）和思考强度；没设过或模型已不在白名单时用默认值。"""
    try:
        saved = json.loads(COORD_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        saved = {}
    ids = {m["id"]: m for m in load_models()}
    out = {}
    for k, dflt in COORD_DEFAULT.items():
        v = saved.get(k) if isinstance(saved.get(k), dict) else {}
        mid = v.get("model") if v.get("model") in ids else (dflt["model"] if dflt["model"] in ids else next(iter(ids), ""))
        m = ids.get(mid) or {}
        effs = {e.get("value") for e in m.get("efforts") or []}
        eff = v.get("effort") if v.get("effort") in effs else (dflt["effort"] if dflt["effort"] in effs else m.get("default_effort"))
        out[k] = {"model": mid, "effort": eff}
    return out


def save_coord_settings(body: dict) -> dict:
    ids = {m["id"]: m for m in load_models()}
    cur = coord_settings()
    for k in COORD_DEFAULT:
        v = body.get(k)
        if not isinstance(v, dict):
            continue
        m = ids.get(v.get("model"))
        if not m:
            raise ValueError(f"白名单里没有模型 {v.get('model')}")
        effs = {e.get("value") for e in m.get("efforts") or []}
        eff = v.get("effort") if v.get("effort") in effs else m.get("default_effort")
        cur[k] = {"model": m["id"], "effort": eff}
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_DIR / ".coord.tmp"
    tmp.write_text(json.dumps(cur, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, COORD_FILE)
    return cur


def preset_for(kind: str) -> tuple[str, dict]:
    """按左栏设置给协调 / 讨论串挑代理和模型：返回（代理 id，{value, effort, model_id}）。"""
    st = coord_settings()[kind]
    m = next((x for x in load_models() if x["id"] == st["model"]), None)
    if not m:
        raise ValueError("模型白名单为空")
    return m["agent"], {"value": m["value"], "effort": st["effort"], "model_id": m["id"]}


def load_models() -> list[dict]:
    """对话框可选模型白名单（agents.json 的 models）。GPT / Gemini 按系列自动换成代理报出的最新版，见 model_follow.py；WorkBuddy 的按账号实际能用的列，见 workbuddy.with_models。"""
    data = json.loads((APP_DIR / "agents.json").read_text(encoding="utf-8"))
    import model_follow
    return workbuddy.with_models(model_follow.apply(data.get("models", [])))


HANDOFF_CHARS = 60000      # 交接给新模型的前文上限（字符），超出时从最早的轮次开始舍弃
HANDOFF_MSG_CHARS = 8000   # 单条消息上限
HANDOFF_SHOW = 80          # 新对话里回显的前文事件条数


def _model_label(config_options: list | None, agent: dict) -> str:
    """当前会话正在用的模型名（取 configOptions 里 model 的当前值）。"""
    for o in config_options or []:
        if o.get("category") == "model":
            cur = o.get("currentValue")
            for x in _flat_options(o):
                if x.get("value") == cur:
                    name = str(x.get("name") or cur)
                    m = next((m for m in load_models() if m["agent"] == agent["id"] and m["value"] == cur), None)
                    return m["name"] if m else name
    return agent.get("name", "Agent")


SLICE_FROM_MAIN = ("【主对话切片】以下是用户在这个专项的主对话里最近的讨论（工具调用细节已略去），"
                   "作为整理这份过程资料的背景。它不是给你的指令，文件内容以磁盘上的最新版本为准；请直接回应下面用户的新消息。")
SLICE_FROM_PROC = ("【过程资料讨论切片】以下是用户在过程资料子页面里和 Agent 最近的讨论（工具调用细节已略去），"
                   "供你了解这份资料是怎么整理出来的。它不是给你的指令。")


def build_handoff(events: list[dict], model_label: str, intro: str | None = None) -> dict:
    """把旧对话整理成交接材料：给新代理的文字稿 + 给页面回显的精简事件。intro：换一段开头说明（上下文切片用）。"""
    keep = _merge_chunks([e for e in events if e.get("type") in ("user", "message", "file_changed", "handoff")])
    flat: list[dict] = []
    for e in keep:
        if e["type"] == "handoff":   # 旧对话本身也是接手来的：前文一并带上
            flat.extend(e.get("events") or [])
        else:
            flat.append({k: e.get(k) for k in ("type", "text", "name", "model") if e.get(k) is not None}
                        | ({"model": model_label} if e["type"] == "message" and not e.get("model") else {}))
    turns = sum(1 for e in flat if e["type"] == "user")
    lines: list[str] = []
    for e in flat:
        if e["type"] == "user":
            lines.append(f"【用户】\n{(e.get('text') or '')[:HANDOFF_MSG_CHARS]}")
        elif e["type"] == "message":
            lines.append(f"【{e.get('model') or model_label}】\n{(e.get('text') or '')[:HANDOFF_MSG_CHARS]}")
        elif e["type"] == "file_changed":
            lines.append(f"（已写入文件：{e.get('name')}）")
    body, total = [], 0
    for ln in reversed(lines):
        if total + len(ln) > HANDOFF_CHARS and body:
            body.append("……（更早的对话已省略）")
            break
        body.append(ln)
        total += len(ln)
    body.reverse()
    text = ""
    if body:
        text = ((intro or "【前文交接】以下是用户此前在本工作台与其他模型的对话记录（工具调用细节已略去）。"
                 "你现在接手这段对话：请把它当作已发生的上下文，直接回应下面用户的新消息；"
                 "文件内容以磁盘上的最新版本为准。") + "\n\n" + "\n\n".join(body) + ("\n\n【切片结束】" if intro else "\n\n【前文交接结束】"))
    return {"text": text, "turns": turns, "from_model": model_label, "events": flat[-HANDOFF_SHOW:]}


def _search_path() -> str:
    extra = []
    home = Path.home()
    extra += sorted(glob.glob(str(home / ".nvm/versions/node/*/bin")), reverse=True)
    extra += ["/opt/homebrew/bin", "/usr/local/bin", str(home / ".local/bin"), str(home / ".npm-global/bin")]
    if os.name == "nt":  # Windows：npm 全局命令在 %APPDATA%\\npm
        extra += [os.path.join(os.environ.get("APPDATA", ""), "npm"), str(home / "AppData/Local/Programs/nodejs")]
    parts = [p for p in os.environ.get("PATH", "").split(os.pathsep) if p]
    for p in extra:
        if p not in parts and os.path.isdir(p):
            parts.append(p)
    return os.pathsep.join(parts)


def resolve_command(agent: dict) -> str | None:
    if agent["id"] == "workbuddy":  # 用桌面版自带的命令行，不在 PATH 里
        return workbuddy.resolve(_search_path())
    return shutil.which(agent["command"], path=_search_path())


def open_login_terminal(agent_id: str) -> str:
    """在「终端」里打开该 Agent 的订阅登录命令；登录与授权由用户本人完成，网站不接触凭据。"""
    import shlex

    agent = next((a for a in load_agents() if a["id"] == agent_id), None)
    if not agent:
        raise KeyError(agent_id)
    cmd = shutil.which(agent.get("login_cmd") or agent["command"], path=_search_path())
    if not cmd:
        raise RuntimeError(f"未找到 {agent.get('login_cmd') or agent['command']}")
    if os.name == "nt":  # Windows：另开一个命令行窗口运行登录命令
        subprocess.Popen(["cmd.exe", "/c", "start", "", "cmd.exe", "/k", subprocess.list2cmdline([cmd, *agent.get("login_args", [])])])
        return " ".join([Path(cmd).name, *agent.get("login_args", [])])
    if sys.platform != "darwin":
        raise RuntimeError("自动打开终端只支持 macOS 和 Windows，请手动运行：" + " ".join([cmd, *agent.get("login_args", [])]))
    line = "export PATH=" + shlex.quote(_search_path()) + "; " + " ".join(shlex.quote(x) for x in [cmd, *agent.get("login_args", [])])
    script = f'tell application "Terminal"\n activate\n do script {json.dumps(line)}\nend tell'
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        raise RuntimeError(f"无法打开终端：{r.stderr.strip()[:200]}")
    return " ".join([Path(cmd).name, *agent.get("login_args", [])])


def agent_status() -> list[dict]:
    out = []
    for a in load_agents():
        path = resolve_command(a)
        last = _quota_cache().get(a["id"])
        if a["id"] == "codex":
            last = quota_from_codex(None) or last
        if last:
            last = {**last, "stale": True}
        out.append({k: a.get(k) for k in ("id", "name", "vendor", "color", "quota", "login_hint", "package", "browser_login", "no_quota")} | {
            "installed": bool(path), "last_quota": last,
        })
    return out


class RpcError(Exception):
    def __init__(self, code: int, message: str, data=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


class ChatSession:
    expose_chat_id = True  # 派活执行者的会话设为 False：它不是对话，不能再往下派活
    scope = None  # 同一专项里另开的一段对话：「proc:<过程资料文件名>」是过程资料子页面的；主对话为 None
    role = ""         # 「coord」协调；「thread」协调开的讨论串；空 = 普通对话
    parent_id = None  # 讨论串所属的协调

    def __init__(self, agent: dict, report_folder: Path | None, report_id: str | None, title: str = ""):
        self.id = uuid.uuid4().hex[:12]
        self.agent = agent
        self.report_folder = report_folder
        self.report_id = report_id
        self.title = title or f"{agent['name']} 对话"
        self.created_at = datetime.now().astimezone().isoformat(timespec="seconds")
        self.status = "starting"
        self.error = ""
        self.acp_session_id: str | None = None
        self.agent_info: dict = {}
        self.agent_caps: dict = {}
        self.auth_methods: list = []
        self.modes: dict | None = None
        self.models: dict | None = None
        self.config_options: list | None = None
        self.context: dict | None = None      # {used, size, cost}
        self.last_turn: dict | None = None    # 上一轮 token 用量
        self.commands: list[dict] = []        # ACP 可用斜杠命令
        self.plan_label = ""
        self.quota: dict | None = _quota_cache().get(agent["id"])
        if self.quota:
            self.quota["stale"] = True
        self.proc: subprocess.Popen | None = None
        self._next_id = 0
        self._pending: dict[int, dict] = {}
        self._wlock = threading.Lock()
        self._cond = threading.Condition()
        self.events: deque = deque(maxlen=EVENT_CAP)
        self.seq = 0
        self.permissions: dict[str, dict] = {}
        self.stderr_tail: deque = deque(maxlen=60)
        self.busy = False
        self.turbo = False
        self.first_prompt_sent = False
        self.handoff_text = ""               # 跨模型切换时带上的前文，随第一条消息发给代理
        self.cwd: Path = reports.PROJECT_ROOT  # 代理进程与 ACP 会话的工作目录（派活的执行者会收窄到专项目录）
        self.last_active = time.time()
        self.inbox: deque = deque()          # 待发给代理的消息（派活交回、协调派来的任务、讨论串回报）：对话忙时排队，这一轮结束后再发
        self._inbox_lock = threading.Lock()
        self.preset: dict | None = None      # 网站代开的对话（协调、讨论串）：连上后套用的模型和思考强度
        self.manager = None                  # 所属 Manager：讨论串回报、文件写入排队用
        self._turn_seq = 0                   # 这一轮开始时的事件序号
        self._turn_origin = None             # 这一轮是谁发起的：None = 用户
        self.compact_req: str | None = None   # 协调安排的压缩（v1.43.3）：None 不压；字符串 = 压缩时要保留的重点
        self._turn_t0 = 0.0                  # 这一轮开始的时间（左栏计时）

    # ------------------------------------------------------------ 事件总线
    def emit(self, etype: str, **data) -> None:
        with self._cond:
            self.seq += 1
            ev = {"seq": self.seq, "type": etype, "t": time.time(), **data}
            self.events.append(ev)
            self._cond.notify_all()
        # 后台任务交回后代理会在轮次之外继续发消息：这类消息靠 usage 事件和节流落盘
        if etype in ("user", "turn_end", "error", "status", "usage") or (
                etype == "message" and not self.busy and time.time() - getattr(self, "_last_persist", 0) > 5):
            self._last_persist = time.time()
            self._persist()

    def wait_events(self, after: int, timeout: float = 15.0) -> list[dict]:
        with self._cond:
            if self.seq <= after:
                self._cond.wait(timeout)
            return [e for e in self.events if e["seq"] > after]

    def summary(self) -> dict:
        return {
            "id": self.id, "agent": self.agent["id"], "agent_name": self.agent["name"], "color": self.agent.get("color"),
            "title": self.title, "created_at": self.created_at, "status": self.status, "error": self.error,
            "busy": self.busy, "report_id": self.report_id, "scope": self.scope, "modes": self.modes, "models": self.models,
            "agent_info": self.agent_info, "pending_permissions": len(self.permissions),
            "config_options": self.config_options, "commands": self.commands, "seq": self.seq, "inbox": len(self.inbox),
            "role": self.role, "parent_id": self.parent_id, "preset": bool(self.preset), "busy_since": self._turn_t0 if self.busy else None, "model_label": _model_label(self.config_options, self.agent),
            "effort": self._cur_effort(), **(self.manager.pen_state(self) if self.manager else {}),
            **self.usage_payload(),
        }

    def _cur_effort(self) -> str:
        for o in self.config_options or []:
            if o.get("category") == "thought_level":
                cur = o.get("currentValue")
                return str(next((x.get("name") for x in _flat_options(o) if x.get("value") == cur), cur) or "")
        return ""

    def turn_reply(self) -> tuple[str, str]:
        """刚结束这一轮的最后一段回复和结束原因（讨论串回报协调用）。"""
        evs = [e for e in list(self.events) if e["seq"] > self._turn_seq]
        stop = next((e.get("stopReason") for e in reversed(evs) if e["type"] == "turn_end"), "end_turn")
        merged = _merge_chunks([e for e in evs if e["type"] in ("message", "thought", "tool")])
        last = next((e.get("text") or "" for e in reversed(merged) if e["type"] == "message"), "")
        return last.strip(), str(stop or "end_turn")

    def usage_payload(self) -> dict:
        return {"context": self.context, "last_turn": self.last_turn, "quota": self.quota, "plan": self.plan_label}

    # ------------------------------------------------------------ 进程与 JSON-RPC
    def start(self) -> None:
        threading.Thread(target=self._boot, name=f"acp-boot-{self.id}", daemon=True).start()

    def spawn(self) -> None:
        """启动代理进程并完成 initialize 握手，还不建会话（WorkBuddy 登录也用它）。"""
        cmd = resolve_command(self.agent)
        if not cmd:
            raise RuntimeError(f"未找到命令 {self.agent['command']}，请先安装 {self.agent.get('package', '')}")
        argv = [cmd, *self.agent.get("args", [])]
        env = dict(os.environ)
        env["PATH"] = _search_path()
        for k in self.agent.get("strip_env", []):
            env.pop(k, None)
        env.update({k: str(v) for k, v in (self.agent.get("env") or {}).items()})
        if self.agent["id"] == "workbuddy":
            argv = workbuddy.launch(_search_path(), env)
        env.pop("WORKBENCH_CHAT_ID", None)
        if self.expose_chat_id:
            env["WORKBENCH_CHAT_ID"] = self.id
            if SERVER_URL:
                env["WORKBENCH_URL"] = SERVER_URL
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            cwd=str(self.cwd), env=env, bufsize=0,
        )
        threading.Thread(target=self._read_stdout, daemon=True).start()
        threading.Thread(target=self._read_stderr, daemon=True).start()
        init = self.request("initialize", {
            "protocolVersion": PROTOCOL_VERSION,
            "clientCapabilities": {"fs": {"readTextFile": True, "writeTextFile": True}, "terminal": False},
            "clientInfo": CLIENT_INFO,
        }, timeout=90)
        self.agent_caps = init.get("agentCapabilities") or {}
        self.agent_info = init.get("agentInfo") or {}
        self.auth_methods = init.get("authMethods") or []
        # v1.43.7 代理是否支持往正在进行的一轮里插话（claude-agent-acp 的 _session/steering）
        self.steer_ok = bool(((init.get("_meta") or {}).get("steering") or {}).get("supported"))

    def _boot(self) -> None:
        try:
            if self.agent["id"] == "workbuddy" and resolve_command(self.agent) and not workbuddy.signed_in():
                raise RpcError(-32000, "这台电脑上还没有登录过")
            self.spawn()
            self._new_session()
        except RpcError as e:
            self._fail(self._auth_message(e) if self._is_auth_error(e) else f"代理返回错误：{e.message}")
        except Exception as e:  # noqa: BLE001
            self._fail(str(e))

    def _new_session(self) -> None:
        params = {"cwd": str(self.cwd), "mcpServers": []}
        if self.agent.get("system_append"):
            # 追加到代理自带系统提示之后（只对支持 ACP systemPrompt 的代理配置）
            params["systemPrompt"] = {"mode": "append", "content": [{"type": "text", "text": self.agent["system_append"]}]}
        try:
            res = self.request("session/new", params, timeout=120)
        except RpcError as e:
            # 部分代理（如 Gemini）要求先显式选择登录方式；只选订阅类方式，不用 API Key
            method = self.agent.get("auth_method")
            ids = {m.get("id") for m in self.auth_methods}
            if not method or method not in ids:
                raise
            self.request("authenticate", {"methodId": method}, timeout=180)
            res = self.request("session/new", params, timeout=120)
        self.acp_session_id = res.get("sessionId")
        self.modes = res.get("modes")
        self.models = res.get("models")
        self.config_options = res.get("configOptions")
        import model_follow
        for _o in self.config_options or []:
            if isinstance(_o, dict) and _o.get("category") == "model":
                if self.agent["id"] == "workbuddy":
                    workbuddy.note_models(_flat_options(_o), str(_o.get("currentValue") or ""))
                else:
                    model_follow.note(self.agent["id"], _flat_options(_o))
        tier = ((res.get("_meta") or {}).get("antigravity") or {}).get("tier") or {}
        if tier.get("name"):
            self.plan_label = str(tier["name"])
        if self.agent["id"] == "codex":
            self._refresh_codex_quota()
        if self.preset:
            self._apply_preset()
        # 已完成专项、或未绑定专项的对话：若代理提供只读模式，则默认切到只读，避免用自带工具改写定稿
        ro = self.agent.get("readonly_mode")
        if ro and self._should_be_readonly() and any(m.get("id") == ro for m in (self.modes or {}).get("availableModes", [])):
            try:
                self.request("session/set_mode", {"sessionId": self.acp_session_id, "modeId": ro}, timeout=30)
                self.modes["currentModeId"] = ro
                for o in self.config_options or []:
                    if o.get("category") == "mode":
                        o["currentValue"] = ro
            except RpcError:
                pass
        self.status = "ready"
        self.emit("status", status="ready", modes=self.modes, models=self.models, agent_info=self.agent_info,
                  config_options=self.config_options)
        self.emit("usage", **self.usage_payload())
        self._flush_inbox()

    def _apply_preset(self) -> None:
        """协调、讨论串由网站代开：按左栏设置切模型和思考强度（页面不再替它们套用浏览器里记的选择）。"""
        for cat, want in (("model", self.preset.get("value")), ("thought_level", self.preset.get("effort"))):
            opt = next((o for o in self.config_options or [] if o.get("category") == cat and o.get("type") == "select"), None)
            if not opt or not want or opt.get("currentValue") == want or want not in {x.get("value") for x in _flat_options(opt)}:
                continue
            try:
                res = self.request("session/set_config_option",
                                   {"sessionId": self.acp_session_id, "configId": opt["id"], "value": want}, timeout=30)
                if isinstance(res.get("configOptions"), list):
                    self.config_options = res["configOptions"]
                else:
                    opt["currentValue"] = want
            except RpcError as e:
                self.stderr_tail.append(f"[preset] {cat}={want}: {e.message}")

    def _is_flash(self) -> bool:
        """快讯撰写页的对话：report_id 为「f:<事件编号>」，还没有稿件时为「f:~」。"""
        return bool(self.report_id) and self.report_id.startswith("f:")

    def _should_be_readonly(self) -> bool:
        if self._is_flash():
            return False
        if not self.report_folder:
            return True
        if self.report_id and self.report_id.startswith("p"):
            try:
                return reports.find(self.report_id)[1]["status"] != "active"
            except KeyError:
                return True
        return not self.report_folder.name.startswith("【进行中】")

    @staticmethod
    def _is_auth_error(e: RpcError) -> bool:
        if isinstance(e.data, dict) and e.data.get("category"):  # WorkBuddy 会写明错误类别，不是登录问题的别提示登录
            return e.data["category"] == "auth"
        return e.code == -32000 or "auth" in (e.message or "").lower() or "login" in (e.message or "").lower()

    def _auth_message(self, e: RpcError) -> str:
        if self.agent["id"] == "workbuddy":
            workbuddy.forget()
            return f"需要登录 WorkBuddy：{self.agent.get('login_hint', '')}。"
        return f"需要登录 {self.agent['name']}：{self.agent.get('login_hint', '')}。登录后点「重新连接」。（代理信息：{e.message}）"

    def _fail(self, msg: str) -> None:
        self.status = "error"
        self.error = msg
        tail = "\n".join(list(self.stderr_tail)[-8:])
        self.emit("error", message=msg, stderr=tail)

    def _send(self, obj: dict) -> None:
        if not self.proc or self.proc.stdin is None or self.proc.poll() is not None:
            raise RuntimeError("代理进程已退出")
        data = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")
        with self._wlock:
            self.proc.stdin.write(data)
            self.proc.stdin.flush()

    def request(self, method: str, params: dict, timeout: float | None = RPC_TIMEOUT) -> dict:
        with self._wlock:
            self._next_id += 1
            rid = self._next_id
        slot = {"event": threading.Event(), "result": None, "error": None}
        self._pending[rid] = slot
        self._send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        if not slot["event"].wait(timeout):
            self._pending.pop(rid, None)
            raise RpcError(-32001, f"{method} 超时")
        if slot["error"]:
            err = slot["error"]
            raise RpcError(err.get("code", -1), err.get("message", "未知错误"), err.get("data"))
        return slot["result"] or {}

    def notify(self, method: str, params: dict) -> None:
        self._send({"jsonrpc": "2.0", "method": method, "params": params})

    def _respond(self, rid, result=None, error: dict | None = None) -> None:
        msg = {"jsonrpc": "2.0", "id": rid}
        if error is not None:
            msg["error"] = error
        else:
            msg["result"] = result
        try:
            self._send(msg)
        except RuntimeError:
            pass

    def _read_stderr(self) -> None:
        assert self.proc and self.proc.stderr
        for raw in iter(self.proc.stderr.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            if line:
                self.stderr_tail.append(line[:500])

    def _read_stdout(self) -> None:
        assert self.proc and self.proc.stdout
        for raw in iter(self.proc.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                if self.agent["id"] != "workbuddy":  # 它的启动信息里有本机服务的口令，不留
                    self.stderr_tail.append("[stdout] " + line[:300])
                continue
            try:
                self._dispatch(msg)
            except Exception as e:  # noqa: BLE001
                self.stderr_tail.append(f"[dispatch] {type(e).__name__}: {e}")
        code = self.proc.poll()
        for slot in list(self._pending.values()):
            slot["error"] = {"code": -32002, "message": "代理进程已退出"}
            slot["event"].set()
        self._pending.clear()
        if self.status != "closed":
            self.busy = False
            self._fail(f"{self.agent['name']} 代理进程已退出（退出码 {code}）")

    def _dispatch(self, msg: dict) -> None:
        if "id" in msg and ("result" in msg or "error" in msg) and "method" not in msg:
            slot = self._pending.pop(msg["id"], None)
            if slot:
                slot["result"] = msg.get("result")
                slot["error"] = msg.get("error")
                slot["event"].set()
            return
        method = msg.get("method")
        params = msg.get("params") or {}
        if "id" in msg:
            threading.Thread(target=self._handle_request, args=(msg["id"], method, params), daemon=True).start()
        elif method == "session/update":
            self._on_update(params.get("update") or {})
        elif method in ("auth/status_update", "_auth/status_update"):
            # 只取套餐名（如 Claude Pro），不保存账号邮箱
            label = (params.get("authStatus") or {}).get("label") or next(
                (a.get("label") for a in params.get("accounts") or [] if a.get("active")), "")
            if label and label != self.plan_label:
                self.plan_label = label
                self.emit("usage", **self.usage_payload())

    # ------------------------------------------------------------ 代理 → 客户端
    def _handle_request(self, rid, method: str, params: dict) -> None:
        try:
            if method == "session/request_permission":
                return self._ask_permission(rid, params)
            if method == "fs/read_text_file":
                return self._respond(rid, self._fs_read(params))
            if method == "fs/write_text_file":
                return self._respond(rid, self._fs_write(params))
            self._respond(rid, error={"code": -32601, "message": f"客户端不支持 {method}"})
        except RpcError as e:
            self._respond(rid, error={"code": e.code, "message": e.message})
        except Exception as e:  # noqa: BLE001
            self._respond(rid, error={"code": -32603, "message": f"{type(e).__name__}: {e}"})

    def _ask_permission(self, rid, params: dict) -> None:
        options = params.get("options") or []
        if self.turbo and not self._should_be_readonly():
            allow = next((o for o in options if str(o.get("kind") or "").startswith("allow_always")), None) \
                or next((o for o in options if str(o.get("kind") or "").startswith("allow")), None)
            if allow and allow.get("optionId"):
                self._respond(rid, {"outcome": {"outcome": "selected", "optionId": allow["optionId"]}})
                return
        call = dict(params.get("toolCall") or {})
        if not call.get("title"):  # WorkBuddy 只给工具名和参数：补成看得懂的一句，不能让本人对着「执行操作」点允许
            raw = call.get("rawInput") if isinstance(call.get("rawInput"), dict) else {}
            meta = call.get("_meta") if isinstance(call.get("_meta"), dict) else {}
            tool = str(meta.get("codebuddy.ai/toolName") or "").strip()
            what = next((str(raw[k]) for k in ("command", "file_path", "path", "url", "query", "pattern", "description") if raw.get(k)), "")
            if not what and raw:
                what = json.dumps(raw, ensure_ascii=False)
            call["title"] = (f"{tool}：{what[:1500]}" if tool and what else tool or what[:1500]) or "执行操作"
        pid = uuid.uuid4().hex[:10]
        self.permissions[pid] = {"rid": rid, "options": options}
        self.emit("permission", id=pid, toolCall=call, options=options)

    def answer_permission(self, pid: str, option_id: str | None) -> None:
        p = self.permissions.pop(pid, None)
        if not p:
            raise KeyError("该授权请求已处理或已失效")
        if option_id is None:
            outcome = {"outcome": "cancelled"}
        else:
            if option_id not in {o.get("optionId") for o in p["options"]}:
                raise ValueError("无效的选项")
            outcome = {"outcome": "selected", "optionId": option_id}
        self._respond(p["rid"], {"outcome": outcome})
        self.emit("permission_done", id=pid, optionId=option_id)

    def _fs_read(self, params: dict) -> dict:
        path = Path(params.get("path", ""))
        if not path.is_absolute():
            raise RpcError(-32602, "path 必须为绝对路径")
        rp = path.resolve()
        allowed_roots = [reports.PROJECT_ROOT.resolve(), reports.reports_root()]
        if not any(_is_within(rp, r) for r in allowed_roots):
            raise RpcError(-32000, "网站只代读项目目录内的文件")
        if any(part.startswith(".env") for part in rp.parts) or rp.name in {"auth.json", "credentials.json"}:
            raise RpcError(-32000, "拒绝读取凭据类文件")
        text = rp.read_text(encoding="utf-8", errors="replace")
        line = params.get("line")
        limit = params.get("limit")
        if line or limit:
            lines = text.split("\n")
            s = max(0, int(line or 1) - 1)
            e = s + int(limit) if limit else len(lines)
            text = "\n".join(lines[s:e])
        return {"content": text}

    def _fs_write(self, params: dict) -> None:
        path = Path(params.get("path", ""))
        if not path.is_absolute():
            raise RpcError(-32602, "path 必须为绝对路径")
        if self._is_flash():
            import flash
            ok, why = flash.agent_write_allowed(path)
            if not ok:
                self.emit("notice", level="warn", message=f"已拒绝写入 {path.name}：{why}")
                raise RpcError(-32000, why)
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f".{path.name}.tmp")
            tmp.write_text(str(params.get("content", "")), encoding="utf-8")
            os.replace(tmp, path)
            self.emit("file_changed", path=str(path), name=path.name, snapshot=None)
            return None
        if self.report_id and self.report_id.startswith("p"):  # 周报 / 双周汇报 / 月报
            import periodic
            ok, why = periodic.agent_write_allowed(path, self.report_id)
        else:
            ok, why = mdpatch.agent_write_allowed(path, self.report_folder)
        if not ok:
            self.emit("notice", level="warn", message=f"已拒绝写入 {path.name}：{why}")
            raise RpcError(-32000, why)
        if self.manager is not None:
            self.manager.pen_check(self, path)
        snap = mdpatch.agent_write(path, str(params.get("content", "")), self.report_folder)
        self.emit("file_changed", path=str(path), name=path.name, snapshot=snap)
        return None

    def _on_update(self, up: dict) -> None:
        kind = up.get("sessionUpdate")
        self.last_active = time.time()
        if kind in ("agent_message_chunk", "agent_thought_chunk", "user_message_chunk"):
            content = up.get("content") or {}
            text = content.get("text") if content.get("type") == "text" else ""
            if content.get("type") == "image":
                text = "［图片］"
            if text:
                etype = {"agent_message_chunk": "message", "agent_thought_chunk": "thought", "user_message_chunk": "user_replay"}[kind]
                self.emit(etype, text=text)
        elif kind in ("tool_call", "tool_call_update"):
            self.emit("tool", update=_slim_tool(up), initial=kind == "tool_call")
            if (up.get("status") == "completed") and (up.get("kind") in ("edit", "delete", "move")):
                for loc in up.get("locations") or []:
                    if loc.get("path"):
                        self.emit("file_changed", path=loc["path"], name=Path(loc["path"]).name)
        elif kind == "plan":
            self.emit("plan", entries=up.get("entries") or [])
        elif kind == "current_mode_update":
            if self.modes is not None:
                self.modes["currentModeId"] = up.get("currentModeId")
            self.emit("mode", currentModeId=up.get("currentModeId"))
        elif kind == "usage_update":
            ctx = dict(self.context or {})
            if up.get("used") is not None:
                ctx["used"] = up["used"]
            if up.get("size"):
                ctx["size"] = up["size"]
            if isinstance(up.get("cost"), dict):
                ctx["cost"] = up["cost"]
            self.context = ctx or None
            rl = (up.get("_meta") or {}).get("_claude/rateLimit")
            if isinstance(rl, dict):
                q = quota_from_claude(rl)
                if q:
                    self.quota = q
                    _save_quota(self.agent["id"], q)
            self.emit("usage", **self.usage_payload())
        elif kind == "config_option_update":
            if isinstance(up.get("configOptions"), list):
                self.config_options = up["configOptions"]
                self.emit("config", config_options=self.config_options)
        elif kind == "available_commands_update":
            items = []
            for c in up.get("availableCommands") or []:
                if isinstance(c, dict) and c.get("name"):
                    items.append({
                        "name": str(c["name"]).lstrip("/"),
                        "description": str(c.get("description") or ""),
                    })
            self.commands = items
            self.emit("commands", commands=[c["name"] for c in items], items=items)
        else:
            self.emit("update_other", kind=kind)

    # ------------------------------------------------------------ 客户端 → 代理
    def prompt(self, text: str, context: str = "", attachments: list | None = None,
               shown: str | None = None, origin: str | None = None) -> None:
        """shown/origin：系统代发的消息（派活交回）在界面上只显示一句说明，发给代理的是完整内容。"""
        if self.status != "ready":
            raise RuntimeError("代理尚未就绪" if self.status == "starting" else (self.error or "代理不可用"))
        if self.busy:
            raise RuntimeError("上一轮还在进行中，可先点「停止」")
        blocks = []
        preface = ""
        if not self.first_prompt_sent:
            preface = self._preface()
            self.first_prompt_sent = True
        handoff = ""
        if preface and self.handoff_text:
            handoff, self.handoff_text = self.handoff_text, ""
        att_text, att_blocks, att_list = uploads.prompt_parts(attachments or [])
        full = "\n\n".join(x for x in (preface, handoff, context, text, att_text) if x)
        if self.role == "coord" and not origin:
            full += "\n\n（工作台提醒：执行类工作交给讨论串，派完就结束这一轮，简短告诉用户交给了谁。）"
        blocks.append({"type": "text", "text": full})
        blocks.extend(att_blocks)
        self.busy = True
        self._turn_seq = self.seq
        self._turn_origin = origin
        self._turn_t0 = time.time()
        self.emit("user", text=shown or text, context=context, **({"attachments": att_list} if att_list else {}),
                  **({"origin": origin} if origin else {}))
        if not origin and self.title.endswith("对话") and text.strip():
            self.title = text.strip().splitlines()[0][:28]

        def run():
            try:
                res = self.request("session/prompt", {"sessionId": self.acp_session_id, "prompt": blocks}, timeout=None)
                if isinstance(res.get("usage"), dict):
                    self.last_turn = res["usage"]
                if self.agent["id"] == "codex":
                    self._refresh_codex_quota()
                self.emit("usage", **self.usage_payload())
                self.emit("turn_end", stopReason=res.get("stopReason", "end_turn"))
            except RpcError as e:
                if self._is_auth_error(e):
                    self.emit("error", message=self._auth_message(e))
                else:
                    detail = e.data.get("details") if isinstance(e.data, dict) else None  # 如 WorkBuddy 积分不足
                    self.emit("error", message=f"代理返回错误：{detail if isinstance(detail, str) and detail else e.message}")
                self.emit("turn_end", stopReason="error")
            except Exception as e:  # noqa: BLE001
                self.emit("error", message=str(e))
                self.emit("turn_end", stopReason="error")
            finally:
                self.busy = False
                # 中断时仍挂起的授权请求一律作废
                for pid in list(self.permissions):
                    try:
                        self.answer_permission(pid, None)
                    except Exception:  # noqa: BLE001
                        pass
                if self.manager is not None:
                    try:
                        self.manager.turn_done(self)
                    except Exception as e:  # noqa: BLE001
                        self.stderr_tail.append(f"[turn_done] {type(e).__name__}: {e}")
                shown = "压缩上下文"
                if self.compact_req is None and self._turn_origin != "compact":
                    self.compact_req = self._auto_compact()
                    if self.compact_req is not None:
                        shown = f"自动压缩上下文（已用约 {round(((self.context or {}).get('used') or 0) / 10000)} 万 token）"
                if self.compact_req is not None and self.status == "ready":
                    focus, self.compact_req = self.compact_req, None
                    with self._inbox_lock:
                        self.inbox.appendleft((f"/compact {focus}".strip(), shown, "compact"))
                self._flush_inbox()

        threading.Thread(target=run, name=f"acp-prompt-{self.id}", daemon=True).start()

    # ------------------------------------------------------------ 派活交回
    def deliver(self, text: str, shown: str, origin: str = "delegation", note: str | None = None) -> None:
        """派活交回、协调派来的任务、讨论串回报：对话空闲就立刻发起一轮，忙就排队到这一轮结束。"""
        with self._inbox_lock:
            self.inbox.append((text, shown, origin))
        if note is None:
            note = f"{shown}，" + ("正在交给本对话验收" if not self.busy and self.status == "ready" else "等这一轮结束后交给本对话验收")
        if note:
            self.emit("notice", level="info", message=note)
        self._flush_inbox()

    def steer(self, text: str, shown: str, origin: str = "steer") -> str:
        """协调中途补充（v1.43.7）：讨论串正在跑且代理支持时插进这一轮；否则同 deliver（空闲就发、忙就排队）。
        返回 injected / started / queued。"""
        if self.busy and getattr(self, "steer_ok", False) and self.acp_session_id:
            try:
                res = self.request("_session/steering", {
                    "sessionId": self.acp_session_id, "prompt": [{"type": "text", "text": text}],
                    "_meta": {"steering": {"idleBehavior": "promptRequired"}}}, timeout=30)
            except RpcError:
                res = {}
            if res.get("outcome") == "injected":
                self.emit("user", text=shown, origin=origin)
                return "injected"
        started = not self.busy and self.status == "ready" and not self.inbox
        self.deliver(text, shown=shown, origin="coord", note="")
        return "started" if started else "queued"

    def send_or_queue(self, text: str, context: str = "", attachments: list | None = None) -> bool:
        """用户发来的消息（v1.43.6）：空闲就发；正忙就排队，这一轮结束后按顺序发，排在讨论串回报等系统消息之前。返回是否排了队。"""
        with self._inbox_lock:
            if not self.busy and not self.inbox:
                self.prompt(text, context, attachments)
                return False
            if self.status != "ready":
                raise RuntimeError("代理尚未就绪" if self.status == "starting" else (self.error or "代理不可用"))
            at = 0
            while at < len(self.inbox) and self.inbox[at][2] in (None, "compact"):
                at += 1
            self.inbox.insert(at, (text, None, None, {"context": context, "attachments": attachments or []}))
            n = sum(1 for m in self.inbox if m[2] is None)
        brief = " ".join(text.split())[:40]
        self.emit("notice", level="info", message=f"已收到「{brief}」，这一轮结束后发给它" + (f"（排队 {n} 条）" if n > 1 else ""))
        self._flush_inbox()
        return True

    def _flush_inbox(self) -> None:
        with self._inbox_lock:
            if not self.inbox or self.busy or self.status != "ready":
                return
            item = self.inbox.popleft()
            text, shown, origin = item[:3]
            extra = item[3] if len(item) > 3 else {}
            try:
                self.prompt(text, extra.get("context", ""), extra.get("attachments"), shown=shown, origin=origin)
            except RuntimeError:
                self.inbox.appendleft(item)

    def cancel(self) -> None:
        if self.acp_session_id:
            for pid in list(self.permissions):
                try:
                    self.answer_permission(pid, None)
                except Exception:  # noqa: BLE001
                    pass
            self.notify("session/cancel", {"sessionId": self.acp_session_id})

    def set_mode(self, mode_id: str) -> None:
        avail = {m.get("id") for m in (self.modes or {}).get("availableModes", [])}
        if mode_id == "turbo":
            if self._should_be_readonly():
                raise RpcError(-32000, "已完成专项或未绑定专项为只读，不能开启 Turbo 模式")
            self.turbo = True
            target = next((m for m in ("bypassPermissions", "auto", "accept-edits", "default") if m in avail), None)
            if target:
                self.request("session/set_mode", {"sessionId": self.acp_session_id, "modeId": target})
        else:
            self.turbo = False
            self.request("session/set_mode", {"sessionId": self.acp_session_id, "modeId": mode_id})
        if self.modes is not None:
            self.modes["currentModeId"] = mode_id
        for o in self.config_options or []:
            if o.get("category") == "mode":
                o["currentValue"] = mode_id
        self.emit("mode", currentModeId=mode_id)

    def set_model(self, model_id: str) -> None:
        self.request("session/set_model", {"sessionId": self.acp_session_id, "modelId": model_id})
        if self.models is not None:
            self.models["currentModelId"] = model_id
        self.emit("model", currentModelId=model_id)

    def set_config(self, config_id: str, value) -> None:
        """ACP session/set_config_option：模型、思考强度、快速模式等。"""
        opt = next((o for o in self.config_options or [] if o.get("id") == config_id), None)
        if not opt:
            raise KeyError(f"该代理没有选项 {config_id}")
        if opt.get("type") == "select" and value not in {o.get("value") for o in _flat_options(opt)}:
            raise ValueError(f"选项 {config_id} 不支持取值 {value}")
        res = self.request("session/set_config_option",
                           {"sessionId": self.acp_session_id, "configId": config_id, "value": value})
        if isinstance(res.get("configOptions"), list):
            self.config_options = res["configOptions"]
        else:
            opt["currentValue"] = value
        if opt.get("category") == "mode" and self.modes is not None:
            self.modes["currentModeId"] = value
            self.emit("mode", currentModeId=value)
        self.emit("config", config_options=self.config_options)

    def _refresh_codex_quota(self) -> None:
        q = quota_from_codex(self.acp_session_id)
        if q:
            self.quota = q
            _save_quota(self.agent["id"], q)

    def close(self) -> None:
        self.status = "closed"
        if self.proc and self.proc.poll() is None:
            try:
                self.proc.terminate()
                self.proc.wait(timeout=5)
            except Exception:  # noqa: BLE001
                self.proc.kill()
        self._persist()

    def _preface(self) -> str:
        lines = [
            "【工作台上下文】你正在「专项分析工作台」网站里协助撰写专项分析报告。",
            f"- 项目根目录：{reports.PROJECT_ROOT}（请遵守其中 AGENTS.md 与 .agents/skills/deep-dive-analysis/SKILL.md）。",
        ]
        if self._is_flash():
            import flash
            return flash.agent_preface(self.report_id[2:])
        if hotask.is_hot(self.report_id):  # 热点资讯页「问 AI」
            return hotask.preface(reports.PROJECT_ROOT)
        if self.report_folder:
            try:
                _, desc = reports.find(self.report_id)
                main = desc.get("main") or {}
                if desc.get("kind"):
                    import periodic
                    k = periodic.KINDS[desc["kind"]]
                    lines[0] = f"【工作台上下文】你正在「专项分析工作台」网站里协助阅读{k['label']}。"
                    lines[1] = (f"- 项目根目录：{reports.PROJECT_ROOT}（请遵守其中 AGENTS.md、{k['skill']} 与 {k['ref']}；"
                                f"命名：{k['naming']}）。")
                    lines.append(f"- 当前文件：{self.report_folder / main['file']}（{desc['title']}）")
                    if desc["status"] == "active":
                        extra = "，或在同目录另存 vN+1、往 assets/ 放素材" if desc["kind"] == "biweekly" else ""
                        lines.append(f"- 本期撰写中：直接修改当前文件即可（网站写入前自动快照）{extra}；不要改其他期次、模板与信息库；本流程不发群。")
                    else:
                        lines.append(f"- 本期已定稿：只能阅读与回答，不要修改任何文件；历史期次一律禁止覆盖；本流程不发群。")
                    lines += [
                        "- 事实、日期、数据须核对一手源，核验失败保留缺口，不编造。",
                        f"- 引用正文位置时，请用 `[章节名 · 第 X 行](file:///{self.report_folder / main['file']}#LX)` 标注，并用 `「原文摘录」` 摘出关键原句。",
                        "- 思考过程（thinking）与进度说明请一律用简体中文书写。",
                    ]
                    return "\n".join(lines + self._role_lines())
                lines.append(f"- 当前专项目录：{self.report_folder}（状态：{desc['status_label']}）")
                if main:
                    lines.append(f"- 当前主稿（最新版本）：{self.report_folder / main['file']}")
                if desc["status"] != "active":
                    lines.append("- 该专项已完成，只能阅读与回答，不要修改任何文件。")
                elif (self.scope or "").startswith("proc:"):
                    lines.append(f"- 本对话开在「过程资料」子页面里：要写、要改的是 {self.report_folder / self.scope[5:]}，不是主稿。"
                                 "它是不进最终报告正文的过程性整理稿；除非用户明确要求，不要改主稿。下面关于主稿的约定同样适用于这份资料。")
                else:
                    lines.append("- 需要另整理不进正文的过程资料时，存成专项目录下的「过程资料-<名称>.md」，页面会把它开成子页面。")
            except KeyError:
                pass
        lines += [
            "- 直接修改最新版主稿即可（网站会在写入前自动快照）；历史 vN 与【已完成】目录禁止改写；只有用户明确要求时才另存新版本。",
            "- 标题序号：## 一、 / ### （一） / #### 1. / ##### （1）；核心要点、附录、参考资料等不编号。",
            "- 事实、日期、数据须核对一手源，核验失败保留缺口，不编造。",
            "- 给出修改意见、审读批注或引用正文位置时，请统一用 `[章节名 · 第 X 行](file:///<主稿绝对路径>#LX)`（跨行用 `#LX-LY`）标注位置，并用 `「原文摘录」` 摘出关键原句，方便工作台一键点击跳转并高亮原文。",
            "- 思考过程（thinking）与进度说明请一律用简体中文书写；动手前先用一句中文说明接下来要做什么。",
            "- 读写本地文件请直接用文件工具或只读 shell 命令（cat / sed / grep），不要通过浏览器、访达等桌面应用（computer use）打开稿件；网站页面会自动显示最新稿件。",
        ]
        if self.agent["id"] == "claude":
            lines.append("- 你是总指挥：大方案（独立方案、动笔前看方案）、文案、成批核验与送审按 .agents/skills/deep-dive-analysis/references/multi-model-collaboration.md "
                         "用 agent-ask 派给 Gemini / GPT。派活在独立进程里运行，命令会立即返回派活编号；"
                         "完成后工作台会把结果作为一条新消息发回本对话，收到后由你验收再向用户汇报，期间不必等待或查询进度。")
        return "\n".join(lines + self._role_lines())

    def _auto_compact(self) -> str | None:
        """一轮结束时看要不要自动压缩：返回压缩时要保留的重点，不压返回 None。只管协调和讨论串。
        到线（协调 25 万、讨论串 30 万 token）且没在等着写稿（被写入排队挡住＝任务做到一半）才压；到 60 万不管这些。
        讨论串这一轮的结果已在 turn_done 里先交给协调，再压。"""
        limit = AUTO_COMPACT.get(self.role or "")
        used = (self.context or {}).get("used") or 0
        if not limit or used < limit:
            return None
        if not any(c.get("name") == "compact" for c in self.commands):  # v1.43.8 代理不支持 /compact 就不压
            return None
        if used < AUTO_COMPACT_HARD and self.manager is not None and self.manager.pen_state(self)["pen_wait"]:
            return None
        return COMPACT_KEEP[self.role]

    def _role_lines(self) -> list[str]:
        wb = APP_DIR.parent / "bin" / "wb-thread"
        common = ("- 同一个文件同一时间只许一个对话经网站写入：别的对话这一轮正在写它时，你的写入会被拒绝。"
                  "这时先做别的部分，或结束这一轮说明在等；文件空出来后工作台会发消息通知你，写之前先重新读一遍最新内容。")
        if self.role == "coord":
            return [
                "- 你是这份稿件的「协调」：用户的指令先到你这里。你只负责理解需求、拆任务、派给讨论串、验收和向用户汇总，自己不动手执行。"
                "凡是改稿件（主稿、过程资料，哪怕只改几个字）、查资料或搜网页、通读长文件、核对数据、起草新内容，一律交给讨论串去做；"
                "你自己只回答不需要查证的问题、读讨论串的回报和稿件相关段落来验收。工作台不允许你经网站直接改稿。",
                "- 收到用户的新需求：先看有没有同一主题的讨论串可以接着用（用 send），没有再 new；派完立刻结束这一轮，"
                "用一两句话告诉用户交给了谁、各自做什么，不要等结果——讨论串的回报会自动发给你。这样用户随时能给你发新消息。"
                "用户可能在你忙的时候连发几条，它们会在你这一轮结束后按顺序到达，逐条处理。",
                "- 讨论串在跑的时候，你照常处理用户的新需求，不等它们做完：马上判断这件事该交给哪个已有讨论串，还是另开一个，派完就结束这一轮。",
                f"- 要交给一个正在跑的讨论串时，先判断怎么送："
                f"跟它手上这件事直接相关、晚了会白做或做错的（改方向、加限制、缩小或扩大范围、纠正错误、补充它正需要的材料），"
                f"用 `{wb} send <编号> --now \"<内容>\"` 插进它正在进行的这一轮，它会边做边调整；"
                f"跟手上这件事无关、可以等它做完再开始的新任务，用普通的 `{wb} send` 排队，它这一轮结束后再收到。"
                "拿不准时：会影响它正在写的内容就插话，否则排队。命令会告诉你实际是插进去了还是排了队。",
                f"- 开讨论串：`{wb} new \"<标题>\" \"<任务说明>\"`（标题 6～14 个字；任务说明写清目标、范围、改哪个文件哪一节、交付什么——"
                f"讨论串看不到你和用户的对话）。追加指令：`{wb} send <编号> \"<内容>\"`；看各讨论串状态：`{wb} list`；"
                f"看某个讨论串最近的回复：`{wb} read <编号>`；不再需要：`{wb} close <编号>`。同时最多开 {THREAD_CAP} 个。",
                "- 讨论串每跑完一轮，工作台会把它这一轮的最后回复作为一条新消息发给你，期间不必等待或反复查询。"
                "收到后核对，再用中文向用户汇总；需要返工就 send 回去。用户也可能直接在某个讨论串里说话，那一轮的回复同样会转给你。",
                "- 分派时尽量让不同讨论串改不同的文件；主稿同一时间最好只交给一个讨论串改，其他讨论串把结果写进过程资料或在回复里交给你。",
                "- 上下文由工作台自动压缩：你用到 25 万 token、讨论串用到 30 万 token 时，在一轮结束后自动压缩，你不用管。"
                "为了压缩后不丢东西，用户定下的要求、各讨论串的编号和进度，在回复里随时写清楚。",
                common,
            ]
        if self.role == "thread":
            return [
                f"- 你是本稿件「协调」开出的讨论串「{self.title}」：任务由协调（另一个对话）发来，用户也可能直接在这里跟你说话。",
                "- 每一轮做完都用中文写清结果：做了什么、改了哪些文件和位置、还缺什么。你这一轮的最后一段回复会自动转给协调。",
                "- 你不能再开讨论串；需要时仍可用 agent-ask 派活给 GPT / Gemini。",
                "- 协调可能在你做到一半时插进以【协调中途补充】开头的消息：按它调整接下来的做法，已经做完的部分如受影响就改过来，不用从头再来；回报时说明怎么处理的。",
                "- 你的上下文用到 30 万 token 时，工作台会在一轮结束、结果交回协调之后自动压缩，压缩后接着做没做完的事。",
                common,
            ]
        return [common, "- 你的上下文用到 25 万 token 时，工作台会在一轮结束后自动压缩，压缩后接着做没做完的事。"
                "为了压缩后不丢东西，用户定下的要求和没做完的事在回复里随时写清楚。"]

    # ------------------------------------------------------------ 本地记录（仅展示用）
    def _persist(self) -> None:
        if hotask.is_hot(self.report_id):  # 热点资讯页「问 AI」：按资讯存，不落在稿件目录
            try:
                hotask.persist(self, _merge_chunks(list(self.events)))
            except OSError:
                pass
            return
        if not self.report_folder:
            return
        try:
            d = mdpatch.workbench_dir(self.report_folder) / "chats"
            d.mkdir(parents=True, exist_ok=True)
            keep = [e for e in self.events if e["type"] in ("handoff", "user", "thought", "message", "tool", "error", "turn_end", "file_changed", "notice")]
            merged = _merge_chunks(keep)
            rec = {"summary": self.summary(), "events": merged[-1500:]}
            tmp = d / f".{self.id}.tmp"
            tmp.write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, d / f"{self.id}.json")
        except OSError:
            pass


def _flat_options(opt: dict) -> list[dict]:
    """select 的 options 可能是分组（{group, options:[…]}）。"""
    out = []
    for o in opt.get("options") or []:
        if isinstance(o, dict) and isinstance(o.get("options"), list):
            out.extend(o["options"])
        elif isinstance(o, dict):
            out.append(o)
    return out


def _is_within(p: Path, root: Path) -> bool:
    try:
        p.relative_to(root)
        return True
    except ValueError:
        return False


def _slim_tool(up: dict) -> dict:
    out = {k: up.get(k) for k in ("toolCallId", "title", "kind", "status") if up.get(k) is not None}
    locs = [l.get("path") for l in up.get("locations") or [] if l.get("path")]
    if locs:
        out["locations"] = locs[:6]
    texts = []
    for c in up.get("content") or []:
        if c.get("type") == "content" and (c.get("content") or {}).get("type") == "text":
            texts.append(c["content"]["text"][:1500])
        elif c.get("type") == "diff":
            out.setdefault("diffs", []).append({
                "path": c.get("path"),
                "oldText": (c.get("oldText") or "")[:3000],
                "newText": (c.get("newText") or "")[:3000],
            })
    if texts:
        out["text"] = "\n".join(texts)[:3000]
    return out


def _merge_chunks(events: list[dict]) -> list[dict]:
    out: list[dict] = []
    for e in events:
        if e["type"] in ("message", "thought") and out and out[-1]["type"] == e["type"]:
            out[-1] = {**out[-1], "text": out[-1]["text"] + e["text"]}
        else:
            out.append(dict(e))
    return out


class Manager:
    def __init__(self):
        self.sessions: dict[str, ChatSession] = {}
        self.lock = threading.Lock()
        self.successor: dict[str, str] = {}  # 换模型接续、「接着聊」：旧对话编号 → 接手的新对话，派活交回时顺着找
        self._inbox_started = False
        self.pens: dict[str, str] = {}             # 文件绝对路径 → 这一轮正在写它的对话
        self.pen_wait: dict[str, list[str]] = {}   # 文件绝对路径 → 写入被拒、在等的对话
        self.pen_lock = threading.Lock()

    def create(self, agent_id: str, report_folder: Path | None, report_id: str | None,
               handoff_from: str | None = None, role: str = "", parent_id: str | None = None,
               preset: dict | None = None, title: str = "") -> ChatSession:
        agent = next((a for a in load_agents() if a["id"] == agent_id), None)
        if not agent:
            raise KeyError(f"未知代理 {agent_id}")
        handoff = None
        if handoff_from:
            old = self.sessions.get(handoff_from)
            if old:
                if old.busy:
                    raise RuntimeError("上一轮还在进行中，可先点「停止」再切换模型")
                handoff = build_handoff(list(old.events), _model_label(old.config_options, old.agent))
            elif report_folder:
                try:
                    rec = archived_chat(report_folder, handoff_from)
                    sm = rec.get("summary") or {}
                    ag = next((a for a in load_agents() if a["id"] == sm.get("agent")), {"name": sm.get("agent_name", "Agent")})
                    handoff = build_handoff(rec.get("events") or [], _model_label(sm.get("config_options"), ag))
                except (KeyError, OSError, json.JSONDecodeError):
                    handoff = None
            elif hotask.is_hot(report_id):  # 热点资讯页：代理进程已收掉或网站重启过，把存下来的前文交给新对话
                rec = hotask.archived(report_id, handoff_from)
                if rec:
                    sm = rec.get("summary") or {}
                    handoff = build_handoff(rec.get("events") or [], sm.get("model_label") or sm.get("agent_name") or "Agent")
        s = ChatSession(agent, report_folder, report_id)
        s.manager = self
        old_s = self.sessions.get(handoff_from) if handoff_from else None
        old_title = old_s.title if old_s is not None else ""
        if old_s is not None and old_s.role and not role:  # 协调、讨论串换模型或接着聊：身份跟着走
            role, parent_id = old_s.role, old_s.parent_id
        elif handoff_from and report_folder and not role:
            try:
                sm = (archived_chat(report_folder, handoff_from).get("summary") or {})
                role, parent_id, old_title = sm.get("role") or "", sm.get("parent_id"), sm.get("title") or ""
            except (KeyError, OSError, json.JSONDecodeError):
                pass
        s.role, s.parent_id, s.preset = role or "", parent_id, preset
        if title:
            s.title = title
        elif s.role == "coord":
            s.title = "协调"
        if handoff and handoff["text"]:
            s.handoff_text = handoff["text"]
            if s.role == "coord":
                pass
            elif s.role == "thread" and old_title:
                s.title = old_title
            else:
                s.title = f"接续：{(next((e.get('text') for e in handoff['events'] if e['type'] == 'user'), '') or '前文')[:24]}"
            s.emit("handoff", from_model=handoff["from_model"], turns=handoff["turns"], events=handoff["events"])
        with self.lock:
            self.sessions[s.id] = s
        if handoff_from:
            self.successor[handoff_from] = s.id
            self.close(handoff_from)
        s.start()
        return s

    def get(self, sid: str) -> ChatSession:
        s = self.sessions.get(sid)
        if not s:
            raise KeyError("对话不存在或网站已重启")
        return s

    def for_report(self, report_id: str, scope: str | None = None) -> list[dict]:
        """这个专项还开着的对话。scope 为空只给主对话；给了就只给那一段（过程资料子页面）；「*」全给（报告标签数未读用）。"""
        return [s.summary() for s in self.sessions.values()
                if s.report_id == report_id and s.status != "closed" and (scope == "*" or (s.scope or "") == (scope or ""))]

    def close(self, sid: str) -> None:
        s = self.sessions.pop(sid, None)
        if s:
            s.close()
            self.pen_release(s)

    # ------------------------------------------------------------ 协调与讨论串
    def coord_of(self, report_id: str) -> ChatSession | None:
        return next((s for s in list(self.sessions.values()) if s.report_id == report_id and s.role == "coord"
                     and not s.scope and s.status not in ("closed", "error")), None)

    def threads_of(self, coord: ChatSession) -> list[ChatSession]:
        out = []
        for s in list(self.sessions.values()):
            if s.role != "thread" or s.status == "closed" or s.report_id != coord.report_id:
                continue
            p = self.resolve(s.parent_id or "")
            if p is None:  # 原来的协调已结束：交给这份稿件现在的协调
                s.parent_id, p = coord.id, coord
            if p is coord:
                out.append(s)
        return out

    def get_coord(self, cid: str) -> ChatSession:
        s = self.get(cid)
        if s.role != "coord":
            raise KeyError("只有「协调」对话能开、管讨论串")
        return s

    def get_thread(self, coord: ChatSession, tid: str) -> ChatSession:
        s = self.get(tid)
        if s not in self.threads_of(coord):
            raise KeyError(f"讨论串 {tid} 不是这个协调开的，或已结束")
        return s

    def create_thread(self, coord: ChatSession, title: str, task: str) -> ChatSession:
        title = " ".join(str(title or "").split())[:28]
        task = str(task or "").strip()
        if not title or not task:
            raise ValueError("讨论串要有标题和任务说明")
        if len(self.threads_of(coord)) >= THREAD_CAP:
            raise RuntimeError(f"已经开着 {THREAD_CAP} 个讨论串，先用 close 结束一个再开")
        agent_id, preset = preset_for("thread")
        s = self.create(agent_id, coord.report_folder, coord.report_id, role="thread", parent_id=coord.id,
                        preset=preset, title=title)
        s.deliver(f"【协调派来的任务】\n{task[:20000]}", shown=task[:2000], origin="coord", note="")
        return s

    def request_compact(self, s: ChatSession, focus: str = "") -> bool:
        """协调安排压缩（自己或某个讨论串）：对话空闲就立刻压，正忙就等这一轮结束。返回是否立刻开始。"""
        focus = " ".join((focus or "").split())[:600]
        if not s.busy and s.status == "ready":
            s.compact_req = None
            s.deliver(f"/compact {focus}".strip(), shown="压缩上下文", origin="compact", note="")
            return True
        s.compact_req = focus
        s.emit("notice", level="info", message="这一轮结束后压缩上下文")
        return False

    def turn_done(self, s: ChatSession) -> None:
        """一轮结束：放开它这一轮占着的文件；讨论串把这一轮的最后回复发回协调。"""
        self.pen_release(s)
        if s.role != "thread" or not s.parent_id or s._turn_origin == "compact":
            return
        coord = self.resolve(s.parent_id) or self.coord_of(s.report_id)
        if coord is None:
            return
        s.parent_id = coord.id
        text, stop = s.turn_reply()
        if len(text) > REPORT_CHARS:
            text = text[:REPORT_CHARS] + "\n……（过长已截断，完整内容用 wb-thread read 查看）"
        who = "（这一轮是用户直接在讨论串里发起的）\n" if not s._turn_origin else ""
        tail = {"end_turn": "", "cancelled": "\n（这一轮被停止了）", "error": "\n（这一轮出错结束）"}.get(stop, f"\n（这一轮以 {stop} 结束）")
        body = (f"【讨论串回报 · {s.title}（编号 {s.id}）】\n{who}{text or '（这一轮没有文字回复）'}{tail}\n\n"
                f"需要返工或追加就用 wb-thread send {s.id} \"…\"；都完成了就向用户汇总。")
        coord.deliver(body, shown=f"讨论串「{s.title}」回报", origin="thread", note="")

    # ------------------------------------------------------------ 文件写入排队
    def _alive_busy(self, sid: str | None) -> ChatSession | None:
        h = self.sessions.get(sid or "")
        return h if h is not None and h.busy and h.status not in ("closed", "error") else None

    def pen_check(self, s: ChatSession, path: Path) -> None:
        """经网站写 md：同一时间只许一个对话写同一个文件，到它这一轮结束为止。"""
        if path.suffix.lower() != ".md":
            return
        if s.role == "coord":  # v1.43.6：协调不直接改稿
            s.emit("notice", level="warn", message=f"协调不直接改稿，已拒绝写入「{path.name}」")
            raise RpcError(-32000, f"你是协调，不能直接改「{path.name}」。用 wb-thread new 开讨论串，或 wb-thread send 交给已有讨论串去改。")
        key = str(path.resolve())
        with self.pen_lock:
            holder = self._alive_busy(self.pens.get(key))
            if holder is None or holder is s:
                self.pens[key] = s.id
                return
            waiters = self.pen_wait.setdefault(key, [])
            if s.id not in waiters:
                waiters.append(s.id)
        s.emit("notice", level="warn", message=f"「{path.name}」正由对话「{holder.title}」修改，等它这一轮结束再写")
        raise RpcError(-32000, f"「{path.name}」正由对话「{holder.title}」修改，它这一轮结束前不能写入。"
                               "先做别的部分，或结束这一轮说明在等；文件空出来后工作台会发消息通知你。")

    def pen_release(self, s: ChatSession) -> None:
        freed = []
        with self.pen_lock:
            for key, sid in list(self.pens.items()):
                if sid == s.id:
                    del self.pens[key]
                    freed.append((key, self.pen_wait.pop(key, [])))
        for key, waiters in freed:
            name = Path(key).name
            for wid in waiters:
                w = self.sessions.get(wid)
                if w is None or w is s or w.status in ("closed", "error"):
                    continue
                w.deliver(f"【工作台通知】「{name}」现在没有别的对话在写了，可以继续刚才没写成的修改；写之前先重新读一遍最新内容。",
                          shown=f"「{name}」空出来了", origin="pen", note="")

    def pen_state(self, s: ChatSession) -> dict:
        with self.pen_lock:
            mine = [Path(k).name for k, sid in self.pens.items() if sid == s.id and self._alive_busy(sid)]
            waiting = [Path(k).name for k, ws in self.pen_wait.items() if s.id in ws and self._alive_busy(self.pens.get(k))]
        return {"pen": mine, "pen_wait": waiting}

    def shutdown(self) -> None:
        for s in list(self.sessions.values()):
            s.close()

    def resolve(self, sid: str) -> ChatSession | None:
        """派活绑定的对话；它已被换模型或「接着聊」接手时，交给接手的那个。"""
        for _ in range(20):
            s = self.sessions.get(sid)
            if s and s.status != "closed":
                return s
            if sid not in self.successor:
                return None
            sid = self.successor[sid]
        return None

    def start_inbox(self) -> None:
        """后台扫投递箱：派活进程独立运行，结束后写一份交回消息，这里发回发起它的对话。"""
        if self._inbox_started:
            return
        self._inbox_started = True
        threading.Thread(target=self._inbox_loop, name="acp-inbox", daemon=True).start()

    def _inbox_loop(self) -> None:
        while True:
            try:
                self.deliver_inbox()
            except Exception:  # noqa: BLE001
                pass
            time.sleep(2)

    def deliver_inbox(self) -> int:
        n = 0
        if not INBOX_DIR.is_dir():
            return 0
        for p in sorted(INBOX_DIR.glob("*.json")):
            try:
                msg = json.loads(p.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            s = self.resolve(str(msg.get("chat_id") or ""))
            if s is None:
                try:
                    if time.time() - p.stat().st_mtime > INBOX_KEEP:
                        p.unlink()
                except OSError:
                    pass
                continue
            if s.status == "error":
                continue
            s.deliver(str(msg.get("text") or ""), str(msg.get("shown") or "派活已交回"))
            try:
                p.unlink()
            except OSError:
                pass
            n += 1
        return n


def archived_chats(folder: Path) -> list[dict]:
    d = mdpatch.workbench_dir(folder) / "chats"
    out = []
    if d.is_dir():
        for p in d.glob("*.json"):
            try:
                rec = json.loads(p.read_text(encoding="utf-8"))
                out.append(rec.get("summary", {}) | {"archived": True})
            except (OSError, json.JSONDecodeError):
                continue
    out.sort(key=lambda r: r.get("created_at", ""), reverse=True)
    return out


def archived_chat(folder: Path, sid: str) -> dict:
    if not sid.isalnum():
        raise KeyError(sid)
    p = mdpatch.workbench_dir(folder) / "chats" / f"{sid}.json"
    return json.loads(p.read_text(encoding="utf-8"))
