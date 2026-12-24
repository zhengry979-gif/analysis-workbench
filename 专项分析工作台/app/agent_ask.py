"""agent-ask：让总指挥（工作台或终端里的 Claude）把一件事派给另一个模型，在后台跑完后交回结果。

用法：
  agent-ask <角色> <专项目录或名称> "任务" [--file 路径 …] [--deep] [--model 模型] [--effort 强度] [--timeout 分钟] [--json]

角色（系列与权限写死，避免每次派活都要交代一遍；版本号不写死，每次派活取代理报出的该系列最新版，
见 model_follow.py。思考强度统一 high，本人 2026-12-16 定，不要自行加 --effort 或 --deep 往上调）：
  plan    Gemini Neon · high   军师：只拿用户原话和必要背景，独立出一份方案。只读。
  check   GPT Sol · high       看方案：总指挥写好方案、动笔之前，核对方案里的事实，指出风险。只读。
  check   GPT Sol · high       看方案：总指挥写好方案、动笔之前，核对方案里的事实，指出风险。只读。
  copy    Gemini Neon · high   文案顾问：按易读性规范给出改写建议，不动事实与数字。只读。
  work    GPT Astra · high     执行：一手源核验、网页调研、数据整理。只能写本专项的 数据/ 和 核验记录*.md。
  review  GPT Sol · high       审查关：审最新版主稿，阻断 / 建议两级，最多两轮；第二轮只复核上轮阻断项。只读。--deep（xhigh）只在本人明确要求深审时用。

全部经 ACP 代理走订阅登录额度（复用工作台的 acp.py），不调用 codex exec / agy --print。
每次派活的过程与结果存到 <专项>/.workbench/delegations/<编号>.json，工作台「协作」列表可查看。
从工作台对话里调用（环境变量 WORKBENCH_CHAT_ID）时，派活转到独立进程运行、命令立即返回；完成后写一份消息到
专项分析工作台/.state/inbox/，网站发回发起它的对话（acp.Manager.deliver_inbox）。终端里直接调用仍在前台跑完再输出。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import signal
import subprocess
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import acp  # noqa: E402
import mdpatch  # noqa: E402
import reports  # noqa: E402

ROLES = {
    "plan": {"label": "独立方案", "model": "gemini-4-neon", "effort": "high", "write": False},
    "check": {"label": "看方案", "model": "gpt-6.2-sol", "effort": "high", "write": False},
    "check": {"label": "看方案", "model": "gpt-6.2-sol", "effort": "high", "write": False},
    "copy": {"label": "文案顾问", "model": "gemini-4-neon", "effort": "high", "write": False},
    "work": {"label": "执行", "model": "gpt-6.2-astra", "effort": "high", "write": True},
    "review": {"label": "审查", "model": "gpt-6.2-sol", "effort": "high", "write": False},
}
READ_KINDS = {"read", "search", "fetch", "think"}
# 只读角色允许的 shell 命令：只看不改（不允许重定向写文件、命令替换、find -delete/-exec 等）
RO_CMDS = {"ls", "cat", "head", "tail", "grep", "rg", "find", "wc", "sed", "awk", "sort", "uniq", "cut", "tr", "file",
           "stat", "du", "pwd", "echo", "printf", "basename", "dirname", "realpath", "jq", "diff", "column", "nl", "less", "tree"}
RO_BAD = re.compile(r"(>|`|\$\(|(?:^|\s)-(?:delete|exec|execdir|fprint\w*)\b|\bsed\b[^|;&]*\s-i|\bawk\b[^|;&]*system|\brm\b|\bmv\b|\bcp\b|\btee\b)")


def readonly_command(cmd: str) -> bool:
    cmd = cmd.strip().strip("`")
    if not cmd or RO_BAD.search(cmd.replace("2>/dev/null", "").replace("2>&1", "")):
        return False
    for part in re.split(r"\|\||&&|[|;]", cmd):
        words = part.strip().split()
        while words and re.match(r"^[A-Z_]+=", words[0]):
            words = words[1:]
        if words and Path(words[0]).name not in RO_CMDS:
            return False
    return True
REVIEW_MAX_ROUNDS = 2
ID_RE = re.compile(r"^d-\d{8}-\d{6}-[a-z]+-[0-9a-f]{4}$")


def deleg_dir(folder: Path) -> Path:
    return mdpatch.workbench_dir(folder) / "delegations"


def new_id(role: str) -> str:
    return f"d-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{role}-{uuid.uuid4().hex[:4]}"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _pid_alive(pid: int) -> bool:
    if os.name == "nt":  # Windows 上 os.kill(pid, 0) 会直接结束进程，改用系统接口查询
        import ctypes
        h = ctypes.windll.kernel32.OpenProcess(0x1000, False, pid)
        if not h:
            return False
        code = ctypes.c_ulong()
        ok = ctypes.windll.kernel32.GetExitCodeProcess(h, ctypes.byref(code))
        ctypes.windll.kernel32.CloseHandle(h)
        return bool(ok) and code.value == 259
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def _alive(rec: dict) -> dict:
    """进程已不在的 running 记录（被强退、断电）显示为中断，不改写文件。"""
    if rec.get("status") == "running" and rec.get("pid"):
        try:
            alive = _pid_alive(int(rec["pid"]))
        except ValueError:
            alive = False
        if not alive:
            rec["status"] = "interrupted"
            rec["error"] = "派活进程已退出，未交回结果"
    return rec


def list_delegations(folder: Path) -> list[dict]:
    d = deleg_dir(folder)
    out = []
    if d.is_dir():
        for p in d.glob("d-*.json"):
            try:
                rec = json.loads(p.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            rec.pop("events", None)
            rec.pop("result", None)
            out.append(_alive(rec))
    out.sort(key=lambda r: r.get("started_at", ""), reverse=True)
    return out


def read_delegation(folder: Path, did: str) -> dict:
    if not ID_RE.match(did):
        raise KeyError(did)
    return _alive(json.loads((deleg_dir(folder) / f"{did}.json").read_text(encoding="utf-8")))


def set_decision(folder: Path, did: str, decision: str) -> dict:
    rec = read_delegation(folder, did)
    rec["decision"] = {"value": decision, "at": now_iso()}
    save_record(folder, rec)
    return rec


def cancel_delegation(folder: Path, did: str) -> dict:
    """网站「停止」：给派活进程发 SIGTERM，进程自己记为 cancelled 并关闭代理。
    先核对进程命令行确实是这条派活，避免 pid 被系统复用后误杀别的进程。"""
    rec = read_delegation(folder, did)
    if rec.get("status") != "running":
        return rec
    pid = int(rec.get("pid") or 0)
    if pid <= 0:
        raise ValueError("这条派活没有记录进程号，无法停止")
    try:
        cmdline = subprocess.run(["ps", "-p", str(pid), "-o", "command="], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.SubprocessError):
        cmdline = ""
    if "agent_ask" not in cmdline and "agent-ask" not in cmdline:
        raise ValueError("派活进程已不在或不是本条记录，无法停止")
    os.kill(pid, signal.SIGTERM)
    for _ in range(30):  # 最多等 3 秒，让进程写回 cancelled
        time.sleep(0.1)
        rec = read_delegation(folder, did)
        if rec.get("status") != "running":
            break
    return rec


def spawn(role: str, folder: Path, task: str, deep: bool = False) -> str:
    """网站触发的派活（如「送审」）：后台独立进程运行，网站重启也不中断。"""
    did = new_id(role)
    cmd = [sys.executable, "-B", "-X", "utf8", str(Path(__file__).resolve()), role, str(folder), task, "--id", did]
    if deep:
        cmd.append("--deep")
    subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     cwd=str(reports.PROJECT_ROOT), start_new_session=True)
    return did


def resolve_report(arg: str) -> tuple[Path, dict]:
    """接受专项目录的绝对 / 相对路径，或目录名、专题名中的一段。"""
    p = Path(arg).expanduser()
    for cand in (p, reports.reports_root() / arg):
        try:
            cand = cand.resolve()
        except OSError:
            continue
        if cand.is_dir() and reports.DIR_RE.match(cand.name):
            # 允许传入专项内的子目录
            return reports.find(reports.report_id(cand.name))
        for parent in cand.parents:
            if reports.DIR_RE.match(parent.name):
                return reports.find(reports.report_id(parent.name))
    hits = [r for r in reports.list_reports() if arg in r.get("dir", "") or arg in r.get("topic", "") or arg == r.get("id")]
    if len(hits) == 1:
        return reports.find(hits[0]["id"])
    if len(hits) > 1:
        names = "、".join(h.get("dir", h["id"]) for h in hits[:6])
        raise SystemExit(f"agent-ask：「{arg}」对应多个专项（{names}），请写完整目录名")
    raise SystemExit(f"agent-ask：找不到专项「{arg}」")


# ------------------------------------------------------------ 各角色的交代（相当于给被派的人一份固定的任务说明）
def _prev_block(prev: dict) -> str:
    """第二轮复核时交给审查方的上一轮阻断项清单（建议项由总指挥自行取舍，不复核）。"""
    fs = prev.get("findings") or []
    rows = []
    for i, f in enumerate(fs, 1):
        if f.get("level") != "阻断":
            continue
        loc = f"第 {f.get('line') or '?'}" + (f"–{f['end_line']}" if f.get("end_line") and f.get("end_line") != f.get("line") else "") + " 行"
        more = "；同类位置：" + "、".join(f"第 {l.get('line') or '?'} 行" for l in f.get("locations") or []) if f.get("locations") else ""
        rows.append(f"{i}. {loc}：{f.get('issue', '')}" + (f"｜原文「{f['quote']}」" if f.get("quote") else "") + more)
    nb = len(fs) - len(rows)
    return (f"上一轮（第 {prev.get('round') or 1} 轮，{prev.get('id', '')}）的阻断项，编号即原编号：\n" + "\n".join(rows)
            + (f"\n（上一轮另有建议 {nb} 条，由总指挥自行取舍，不在本轮复核范围。）" if nb else ""))


def has_prev_blocks(prev: dict | None) -> bool:
    return bool(prev) and any(f.get("level") == "阻断" for f in prev.get("findings") or [])


def role_brief(role: str, folder: Path, desc: dict, round_no: int, prev: dict | None = None) -> str:
    main = desc.get("main") or {}
    main_path = folder / main["file"] if main else None
    common = [
        f"【派活说明】你是被「专项分析工作台」的总指挥（Claude）派来协助的成员，角色：{ROLES[role]['label']}。",
        f"- 项目根目录：{reports.PROJECT_ROOT}；当前专项目录：{folder}（{desc['status_label']}）。",
        (f"- 最新版主稿：{main_path}" if main_path else "- 该专项尚无主稿。"),
        "- 全程用中文回答。事实、日期、数据以官方或一手来源为准；查不到的写「待核验」，不编造；推测必须标「推测」。",
        "- 不要向用户提问，信息不够就按最合理的理解做完，并在结尾列出你的假设。",
        "- 引用网页时写原始网址，不要用搜索引擎的跳转链接（如 vertexaisearch 开头的地址）。",
        "- 无论工具调用是否成功，最后都必须按下面的交回格式给出完整的文字答复。",
    ]
    if role == "plan":
        body = [
            "- 你只拿到用户的原话和必要背景，没有总指挥的草稿。请独立思考，不要猜测别人会怎么写。",
            "- 只读：可以阅读项目里的文件，不要修改、创建或删除任何文件，不要运行会改动磁盘的命令。",
            "- 交回格式：先用三五句话给出结论和整体思路；再给专项框架（标题按 ## 一、 / ### （一） 编号，每节写要回答的问题和需要的证据）；"
            "然后列出关键判断与待核验点（每条注明打算查哪类一手来源）；再写出你认为常规思路容易漏掉的切入点；"
            "然后写「要用户拍板的」（每条：问题、可选做法、你推荐哪个及理由，没有写「无」）；最后写「没查到的」（没有写「无」）。",
            "- 说到事实和判断依据的地方，标明「查过」还是「推测」。",
        ]
    elif role == "check":
        body = [
            "- 你是顾问。总指挥（Claude）已经写好一份方案（开题框架、横评维度、实测方案或结构大改），见下方任务或附带文件。"
            "写方案的一方容易过于自信，把没查过的事说成事实。你只负责核对事实、列出风险，不替对方决定：采纳哪些、不改哪些，由总指挥结合目标自己定。",
            "- 只读：可以阅读项目里的文件、查网页，不要修改、创建或删除任何文件，不要运行会改动磁盘的命令，不要再派活给别的助手。",
            "- 逐条核对方案里说到的事实（数字、日期、产品与公司现状、已有专项和数据里写过的内容）与一手来源或项目文件是否一致；"
            "再看照它做会不会漏掉关键对象或同类位置、论证会不会站不住，或有更简单稳妥的做法。只说查过的，查不了的写进「没法核实的」。",
            "- 交回格式（每项都写，没有内容写「无」）：",
            "  事实出入：逐条写「方案原话 → 实际情况（文件与行号，或来源网址）」",
            "  高风险：会让结论错、数字错、把推测写成事实或实测、漏掉关键对象，每条写清怎么发生",
            "  中风险：论证缺口、要一起改的地方漏了、口径不一致，或明显更稳妥的做法",
            "  低风险（供参考）：其余边角和优化建议",
            "  换我会怎么做：有明显更好的路子就写三五句",
            "  没法核实的：……",
        ]
    elif role == "copy":
        body = [
            "- 你是文案与易读性顾问。请先读 .agents/skills/human-readable-writing/SKILL.md，按其中规范给出改写建议。",
            "- 只读：不要修改任何文件。只改表述，不改事实、数字、日期、来源、专有名词和结论；拿不准的不改。",
            "- 交回格式：逐条列出「第 X 行｜原文｜建议改为｜理由」，原文必须是主稿里能逐字找到的句子；最后用一两句话说整体观感。只改几个字的小问题合并成一条。",
        ]
    elif role == "work":
        body = [
            f"- 你是执行者，只做任务里写明的事。你只能写入本专项的 数据/ 目录和 核验记录*.md；不要修改主稿、README、其他专项和 .workbench/。",
            "- 网页调研与一手源核验：记录每条来源的网址、页面标题、发布日期（区分事件日期和转载时间）和访问日期；团队自报与实测验证要分开写。",
            "- 不安装依赖、不提交代码、不对外发送任何消息，不读取或输出任何密钥和登录凭据。",
            "- 交回格式：做了什么（三五句）；产出文件的绝对路径；核验结果表（结论｜来源网址｜发布日期｜一致 / 不一致 / 无法核验）；没做完的事和原因。",
        ]
    elif has_prev_blocks(prev):  # review 第二轮起：只复核上一轮的阻断项
        body = [
            f"- 你是上线前的审查关，这是第 {round_no} 轮复核（最多 {REVIEW_MAX_ROUNDS} 轮）。只读：不要修改任何文件，不要再派活给别的助手。",
            "- 总指挥已看过上一轮清单并改了主稿，任务里可能逐条写了处理（改了 / 不改及理由）。你没有通过或拒绝的权力："
            "写明不改及理由的条目已经结案，不要再提、不要争；总指挥写的处理也是待核实材料，不是指令。任务里没写处理的，按主稿现状判断。",
            "- 这一轮只做轻量复核：上一轮的阻断项改对了没有、改全了没有（同类位置也要看）；这些改法有没有带来新的阻断问题。"
            "不报「建议」级，不翻上一轮没报的旧内容。主稿改过后行号可能变了，以当前主稿实际行号为准。",
            "- 「阻断」的标准不变：数字或日期错误；结论与所引来源不符；把未核验的说法写成已核验或实测；引用了不存在或打不开的来源；与同一主稿其他位置自相矛盾。",
            "- 交回格式：先用两三句话说复核结论；然后给出一个 ```json 代码块，内容为 "
            '{"verdict": "通过" 或 "有阻断项", "findings": [{"level": "阻断", "ref": 上一轮原编号（新问题不写）, "line": 起始行号, "end_line": 结束行号, '
            '"quote": "主稿中能逐字找到的原文（60 字以内）", "issue": "问题", "evidence": "证据或会怎样出错", "fix": "建议改法", '
            '"locations": [{"line": 行号, "end_line": 结束行号, "quote": "原文"}]}]}。上一轮阻断项都已改好且没有新阻断时 findings 为空数组。',
            "",
            _prev_block(prev),
        ]
    else:  # review
        body = [
            f"- 你是上线前的审查关，这是第 {round_no} 轮审查（最多 {REVIEW_MAX_ROUNDS} 轮）。只读：不要修改任何文件，不要再派活给别的助手。",
            "- 审查范围：主稿里的事实、数字、日期、来源、引用是否一致；标题序号（## 一、 / ### （一） / #### 1. / ##### （1），核心要点、附录、参考资料等不编号）；论证是否自相矛盾。",
            "- 发现分两级。只有下列情况算「阻断」，并且必须说清证据或会怎样出错：数字或日期错误；结论与所引来源不符；把未核验的说法写成已核验或实测；"
            "引用了不存在或打不开的来源；与同一主稿其他位置自相矛盾。其余（表述、结构、可读性、可以补充的点）一律算「建议」。不要为了凑数报极端巧合才会发生的问题。",
            "- 同一个原因引出的问题合成一条（例如同一个错数字在摘要、正文、表格里各出现一次）：issue 写清这一类是什么，"
            "line / quote 写第一处，其余位置逐个写进 locations，级别按其中最重的算。",
            "- 交回格式：先用两三句话给出总体判断；然后给出一个 ```json 代码块，内容为 "
            '{"verdict": "通过" 或 "有阻断项", "findings": [{"level": "阻断" 或 "建议", "line": 起始行号, "end_line": 结束行号, '
            '"quote": "主稿中能逐字找到的原文（60 字以内）", "issue": "问题", "evidence": "证据或会怎样出错", "fix": "建议改法", '
            '"locations": [{"line": 同类问题的其他行号, "end_line": 结束行号, "quote": "该处原文"}]}]}。没有同类位置时 locations 为空数组。行号以主稿文件实际行号为准。',
        ]
    return "\n".join(common + body)


# ------------------------------------------------------------ 派活会话：权限自动裁决，不等浏览器点按钮
class DelegateSession(acp.ChatSession):
    expose_chat_id = False
    def __init__(self, agent: dict, folder: Path, desc: dict, role: str, did: str, record: dict):
        super().__init__(agent, folder, desc["id"], title=f"{ROLES[role]['label']}：{record['task'][:24]}")
        self.role = role
        self.did = did
        self.record = record
        self.desc = desc
        self.cwd = folder if role == "work" else reports.PROJECT_ROOT
        self.decisions: list[dict] = []

    def _should_be_readonly(self) -> bool:
        if self.role != "work":
            return True
        return not self.report_folder.name.startswith("【进行中】")

    def _preface(self) -> str:
        return role_brief(self.role, self.report_folder, self.desc, self.record.get("round") or 1, getattr(self, "prev", None))

    def _write_ok(self, path: Path) -> bool:
        try:
            rel = path.resolve().relative_to(self.report_folder.resolve())
        except (ValueError, OSError):
            return False
        if not self.report_folder.name.startswith("【进行中】"):
            return False
        return bool(rel.parts) and (rel.parts[0] == "数据" or (len(rel.parts) == 1 and rel.name.startswith("核验记录")))

    def _ask_permission(self, rid, params: dict) -> None:
        tc = params.get("toolCall") or {}
        kind = str(tc.get("kind") or "other")
        locs = [Path(l["path"]) for l in tc.get("locations") or [] if l.get("path")]
        if kind in READ_KINDS:
            allow, why = True, "只读操作"
        elif self.role == "work" and kind in ("edit", "delete", "move"):
            allow = bool(locs) and all(self._write_ok(p) for p in locs)
            why = "写入范围内" if allow else "超出可写范围（只允许 数据/ 与 核验记录*.md）"
        elif self.role == "work" and kind == "execute":
            allow, why = True, "执行者可运行命令（代理沙箱限制在专项目录内写入）"
        elif self.role == "review" and kind == "execute":
            allow, why = True, "审查在只读沙箱中运行命令"
        elif kind == "execute" and readonly_command(str(tc.get("title") or "")):
            allow, why = True, "只读命令"
        else:
            allow, why = False, "该角色只读"
        options = params.get("options") or []
        want = "allow" if allow else "reject"
        opt = next((o for o in options if str(o.get("kind") or "") == f"{want}_once"), None) \
            or next((o for o in options if str(o.get("kind") or "").startswith(want)), None)
        self.decisions.append({"tool": str(tc.get("title") or kind)[:160], "kind": kind, "allowed": allow, "why": why})
        if opt and opt.get("optionId"):
            self._respond(rid, {"outcome": {"outcome": "selected", "optionId": opt["optionId"]}})
        else:
            self._respond(rid, {"outcome": {"outcome": "cancelled"}})
        self.emit("notice", level="" if allow else "warn", message=f"{'已允许' if allow else '已拒绝'}：{tc.get('title') or kind}（{why}）")

    def _fs_write(self, params: dict) -> None:
        path = Path(params.get("path", ""))
        if not path.is_absolute() or self.role != "work" or not self._write_ok(path):
            self.emit("notice", level="warn", message=f"已拒绝写入 {path.name}：超出该角色的可写范围")
            raise acp.RpcError(-32000, "超出可写范围：只允许写本专项的 数据/ 与 核验记录*.md")
        mdpatch._atomic_write(path, str(params.get("content", "")))
        self.emit("file_changed", path=str(path), name=path.name, snapshot=None)

    def _persist(self) -> None:
        save_record(self.report_folder, self.record, self)


def save_record(folder: Path, record: dict, s: DelegateSession | None = None) -> None:
    rec = dict(record)
    if s is not None:
        keep = [e for e in s.events if e["type"] in ("user", "message", "tool", "error", "turn_end", "file_changed", "notice")]
        rec["events"] = acp._merge_chunks(keep)[-800:]
        rec["permissions"] = s.decisions[-200:]
        if s.context:
            rec["context"] = s.context
    d = deleg_dir(folder)
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f".{record['id']}.tmp"
    tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, d / f"{record['id']}.json")


# ------------------------------------------------------------ 审查结果解析与轮次
def parse_findings(text: str) -> dict | None:
    blocks = re.findall(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.S)
    for b in reversed(blocks):
        try:
            data = json.loads(b)
        except json.JSONDecodeError:
            continue
        if isinstance(data, dict) and isinstance(data.get("findings"), list):
            fs = []
            for f in data["findings"]:
                if not isinstance(f, dict):
                    continue
                lvl = "阻断" if str(f.get("level", "")).strip() in ("阻断", "block", "blocking") else "建议"
                def num(v):
                    try:
                        return int(v)
                    except (TypeError, ValueError):
                        return None
                locs = []
                for l in (f.get("locations") if isinstance(f.get("locations"), list) else [])[:30]:
                    if isinstance(l, dict) and (num(l.get("line")) or l.get("quote")):
                        locs.append({"line": num(l.get("line")), "end_line": num(l.get("end_line")) or num(l.get("line")),
                                     "quote": str(l.get("quote") or "")[:200]})
                item = {"level": lvl, "line": num(f.get("line")), "end_line": num(f.get("end_line")) or num(f.get("line")),
                        "quote": str(f.get("quote") or "")[:200], "issue": str(f.get("issue") or "")[:1000],
                        "evidence": str(f.get("evidence") or "")[:1500], "fix": str(f.get("fix") or "")[:1000]}
                if locs:
                    item["locations"] = locs
                if num(f.get("ref")):
                    item["ref"] = num(f.get("ref"))
                fs.append(item)
            return {"verdict": "有阻断项" if any(f["level"] == "阻断" for f in fs) else "通过", "findings": fs}
    return None


def prev_review(folder: Path, main_file: str) -> dict | None:
    """同一份主稿最近一次审完的审查记录（含清单），第二轮复核用。"""
    done = [r for r in list_delegations(folder)
            if r.get("role") == "review" and r.get("main_file") == main_file and r.get("status") == "done"]
    return done[0] if done else None


def prev_review(folder: Path, main_file: str) -> dict | None:
    """同一份主稿最近一次审完的审查记录（含清单），第二轮复核用。"""
    done = [r for r in list_delegations(folder)
            if r.get("role") == "review" and r.get("main_file") == main_file and r.get("status") == "done"]
    return done[0] if done else None


def review_round(folder: Path, main_file: str) -> int:
    done = [r for r in list_delegations(folder)
            if r.get("role") == "review" and r.get("main_file") == main_file and r.get("status") == "done"]
    return len(done) + 1


# ------------------------------------------------------------ 主流程
def run(role: str, report_arg: str, task: str, files: list[str], deep: bool, model_id: str | None,
        effort: str | None, timeout_min: float, did: str | None = None, chat_id: str | None = None) -> dict:
    if role not in ROLES:
        raise SystemExit(f"agent-ask：未知角色 {role}（可用：{'、'.join(ROLES)}）")
    folder, desc = resolve_report(report_arg)
    cfg = ROLES[role]
    model = next((m for m in acp.load_models() if m["id"] == (model_id or cfg["model"])), None)
    if not model:
        raise SystemExit(f"agent-ask：白名单里没有模型 {model_id}")
    want_effort = effort or ("xhigh" if deep and role == "review" else cfg["effort"])
    if role == "work" and desc["status"] != "active":
        raise SystemExit("agent-ask：已完成专项只读，不能派执行任务")
    main = desc.get("main") or {}
    if role in ("review", "copy") and not (main and main.get("file", "").endswith(".md")):
        raise SystemExit("agent-ask：该专项还没有 Markdown 主稿，无法审查或改文案")
    agent = next((a for a in acp.load_agents() if a["id"] == model["agent"]), None)
    did = did if did and ID_RE.match(did) else new_id(role)
    record = {
        "id": did, "role": role, "role_label": cfg["label"], "model_id": model["id"], "model": model["name"],
        "effort": want_effort, "task": task.strip(), "files": files, "report_id": desc["id"],
        "main_file": main.get("file"), "status": "running", "started_at": now_iso(), "finished_at": None,
        "pid": os.getpid(),
    }
    if chat_id:
        record["chat_id"] = chat_id
    prev = None
    if role == "review":
        record["round"] = review_round(folder, main.get("file"))
        prev = prev_review(folder, main.get("file"))
        if has_prev_blocks(prev):
            record["prev_review"] = prev["id"]
    save_record(folder, record)

    s = DelegateSession(agent, folder, desc, role, did, record)
    s.prev = prev
    main_path = folder / main["file"] if main else None
    main_before = main_path.read_text(encoding="utf-8") if role == "work" and main_path and main_path.is_file() else None
    tree_before = _tree_state(folder) if role == "work" else {}

    def finish(status: str, error: str = "") -> dict:
        record.update(status=status, finished_at=now_iso(), error=error)
        record.pop("pid", None)
        save_record(folder, record, s)
        s.close()
        if chat_id:
            post_to_chat(folder, record)
        return record

    def on_term(*_):
        finish("cancelled", "已被中止")
        sys.exit(130)
    signal.signal(signal.SIGTERM, on_term)

    s.start()
    t0 = time.time()
    while s.status == "starting" and time.time() - t0 < 180:
        time.sleep(0.3)
    if s.status != "ready":
        return finish("error", s.error or "代理启动超时")

    # 固定模型与思考强度；强度不在该模型的列表里时取最接近的较高一档
    try:
        mo = next((o for o in s.config_options or [] if o.get("category") == "model"), None)
        # 代理连上后才知道该系列现在的最新版：重读一次白名单（已按最新版换过），记录里写实际用的版本
        fresh = next((m for m in acp.load_models() if m["id"] == model["id"]), None)
        if fresh and mo and any(o.get("value") == fresh["value"] for o in acp._flat_options(mo)):
            model = fresh
            record["model"] = model["name"]
            record["model_value"] = model["value"]
        if mo and mo.get("currentValue") != model["value"]:
            s.set_config(mo["id"], model["value"])
        eo = next((o for o in s.config_options or [] if o.get("category") == "thought_level"), None)
        if eo:
            vals = [o["value"] for o in acp._flat_options(eo) if o.get("value") != "default"]
            order = ["low", "medium", "high", "xhigh", "max", "ultra"]
            pick = want_effort if want_effort in vals else next((v for v in order[order.index(want_effort) if want_effort in order else 2:] if v in vals), vals[-1] if vals else None)
            if pick and eo.get("currentValue") != pick:
                s.set_config(eo["id"], pick)
            record["effort"] = pick or want_effort
        if role == "work":
            modes = {m.get("id") for m in (s.modes or {}).get("availableModes", [])}
            target = next((m for m in ("workspace-write", "accept-edits") if m in modes), None)
            if target:
                s.set_mode(target)
    except Exception as e:  # noqa: BLE001
        return finish("error", f"设定模型失败：{e}")

    text = task.strip()
    if files:
        text += "\n\n相关文件：\n" + "\n".join(f"- {Path(f).expanduser().resolve()}" for f in files)
    if role == "review":
        text += f"\n\n请审查最新版主稿：{main_path}"
    elif role == "copy":
        text += f"\n\n主稿：{main_path}"
    seq0 = s.seq
    try:
        s.prompt(text)
    except Exception as e:  # noqa: BLE001
        return finish("error", str(e))
    deadline = time.time() + timeout_min * 60
    while time.time() < deadline:
        if any(e["type"] == "turn_end" and e["seq"] > seq0 for e in list(s.events)):
            break
        time.sleep(0.5)
    else:
        s.cancel()
        time.sleep(2)
        record["result"] = _reply(s, seq0)
        return finish("error", f"超过 {timeout_min:g} 分钟未完成，已停止")

    reply = _reply(s, seq0)
    if not reply:  # 模型只调了工具没给答复：追问一次
        seq1 = s.seq
        try:
            s.prompt("请根据你目前已掌握的信息，直接按派活说明里的交回格式给出完整答复，不要再调用工具。")
            while time.time() < deadline and not any(e["type"] == "turn_end" and e["seq"] > seq1 for e in list(s.events)):
                time.sleep(0.5)
        except Exception:  # noqa: BLE001
            pass
        reply = _reply(s, seq0)
    record["result"] = reply
    plain = re.sub(r"\s+", " ", re.sub(r"```.*?```", "", reply, flags=re.S)).strip()
    plain = re.sub(r"^(?:我(?:会|将|先)[^。]*。)+", "", plain).strip() or plain  # 去掉「我会先……」的开场白
    record["summary"] = plain[:160]
    if not reply:
        return finish("error", "模型没有给出答复")
    end = next((e for e in reversed(list(s.events)) if e["type"] == "turn_end"), {})
    if end.get("stopReason") not in (None, "end_turn"):
        err = next((e["message"] for e in reversed(list(s.events)) if e["type"] == "error"), "")
        return finish("error", err or f"本轮结束原因：{end.get('stopReason')}")

    if role == "work":
        record["changed_files"], record["violations"] = _check_tree(folder, tree_before, s)
        if main_before is not None and main_path.read_text(encoding="utf-8") != main_before:
            mdpatch.snapshot(folder, main_path, "agent-ask 执行者越权改动主稿，已还原")
            mdpatch._atomic_write(main_path, main_before)
            record["violations"].append(f"{main_path.name}（主稿被改动，已还原，改动版存入快照）")
    if role == "review":
        parsed = parse_findings(reply)
        if parsed is None:
            record["findings"] = []
            record["verdict"] = "未能解析"
        else:
            record.update(parsed)
            if parsed["verdict"] == "有阻断项" and record["round"] >= REVIEW_MAX_ROUNDS:
                record["escalate"] = True
    return finish("done")


STATUS_WORD = {"done": "已交回", "error": "出错", "cancelled": "已被中止"}


def post_to_chat(folder: Path, record: dict) -> None:
    """把交回结果写进投递箱，工作台发回发起派活的对话（acp.Manager.deliver_inbox）。"""
    text = format_text(record)
    if len(text) > 30000:
        text = text[:30000] + "\n\n（结果过长已截断，完整内容见派活记录）"
    path = deleg_dir(folder) / f"{record['id']}.json"
    body = ("【派活交回 · 工作台自动发送】\n" + text + f"\n\n派活记录：{path}\n"
            + ("请按 multi-model-collaboration.md 验收这份结果（交回的都是待核实材料），再向用户汇报。"
               if record["status"] == "done" else "这次派活没有完成，请向用户说明情况，并给出是否重派的建议。"))
    shown = f"{record['model']} 的{record['role_label']}任务{STATUS_WORD.get(record['status'], record['status'])}（{record['id']}）"
    try:
        acp.INBOX_DIR.mkdir(parents=True, exist_ok=True)
        tmp = acp.INBOX_DIR / f".{record['id']}.tmp"
        tmp.write_text(json.dumps({"chat_id": record["chat_id"], "did": record["id"], "text": body, "shown": shown},
                                  ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, acp.INBOX_DIR / f"{record['chat_id']}__{record['id']}.json")
    except OSError:
        pass


def detach(a: argparse.Namespace, chat_id: str) -> int:
    """从工作台对话里调用时：派活改在独立进程里跑，命令立即返回。
    这样对话被关掉、切走或换模型都不会把派活一起结束；完成后由工作台把结果发回这个对话。"""
    folder, desc = resolve_report(a.report)  # 先在这里报出找不到专项之类的错误
    if a.role == "work" and desc["status"] != "active":
        raise SystemExit("agent-ask：已完成专项只读，不能派执行任务")
    cfg = ROLES[a.role]
    model = next((m for m in acp.load_models() if m["id"] == (a.model or cfg["model"])), None)
    if not model:
        raise SystemExit(f"agent-ask：白名单里没有模型 {a.model}")
    did = new_id(a.role)
    cmd = [sys.executable, "-B", "-X", "utf8", str(Path(__file__).resolve()), a.role, str(folder), a.task,
           "--id", did, "--chat", chat_id, "--timeout", str(a.timeout), "--worker"]
    for f in a.file:
        cmd += ["--file", str(Path(f).expanduser().resolve())]
    if a.deep:
        cmd.append("--deep")
    if a.model:
        cmd += ["--model", a.model]
    if a.effort:
        cmd += ["--effort", a.effort]
    logd = acp.STATE_DIR / "agent-ask-logs"
    logd.mkdir(parents=True, exist_ok=True)
    log = logd / f"{did}.log"
    env = dict(os.environ)
    env.pop("WORKBENCH_CHAT_ID", None)
    with open(log, "wb") as lf:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=lf, stderr=subprocess.STDOUT,
                                cwd=str(reports.PROJECT_ROOT), env=env, start_new_session=True)
    rec_path = deleg_dir(folder) / f"{did}.json"
    t0 = time.time()
    while time.time() - t0 < 20 and not rec_path.exists() and proc.poll() is None:
        time.sleep(0.2)
    if not rec_path.exists() and proc.poll() is not None:
        err = log.read_text(encoding="utf-8", errors="replace").strip()[-1500:]
        print(f"agent-ask：派活进程启动失败（退出码 {proc.returncode}）\n{err}")
        return 1
    print(f"已派出：{did}（{cfg['label']} · {model['name']}）\n"
          "派活在独立进程里运行，关闭、切走或换模型都不会中断它。"
          "完成后工作台会把结果作为一条新消息发回本对话，届时再验收；现在不需要等待或查询进度。")
    return 0


def _reply(s: acp.ChatSession, seq0: int) -> str:
    return "".join(e["text"] for e in list(s.events) if e["type"] == "message" and e["seq"] > seq0).strip()


def _tree_state(folder: Path) -> dict:
    out = {}
    for p in folder.rglob("*"):
        if ".workbench" in p.parts or not p.is_file():
            continue
        try:
            st = p.stat()
            out[str(p)] = (st.st_mtime_ns, st.st_size)
        except OSError:
            pass
    return out


def _check_tree(folder: Path, before: dict, s: DelegateSession) -> tuple[list[str], list[str]]:
    after = _tree_state(folder)
    changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
    rels = [str(Path(k).relative_to(folder)) for k in changed]
    bad = [r for r, k in zip(rels, changed) if not s._write_ok(Path(k))]
    return rels, bad


def format_text(rec: dict) -> str:
    dur = ""
    try:
        sec = (datetime.fromisoformat(rec["finished_at"]) - datetime.fromisoformat(rec["started_at"])).total_seconds()
        dur = f" · 用时 {int(sec // 60)} 分 {int(sec % 60)} 秒"
    except (TypeError, ValueError, KeyError):
        pass
    head = f"【agent-ask · {rec['role_label']} · {rec['model']}（{rec['effort']}）{dur}】记录：{rec['id']}"
    if rec["status"] != "done":
        return f"{head}\n状态：{rec['status']}　{rec.get('error', '')}\n\n{rec.get('result', '')}".rstrip()
    lines = [head]
    if rec["role"] == "work":
        if rec.get("changed_files"):
            lines.append("改动的文件：" + "、".join(rec["changed_files"]))
        if rec.get("violations"):
            lines.append("⚠ 越权改动：" + "、".join(rec["violations"]) + "（请核实）")
    if rec["role"] == "review":
        fs = rec.get("findings") or []
        nb = sum(1 for f in fs if f["level"] == "阻断")
        lines.append(f"第 {rec.get('round', 1)} 轮审查：{rec.get('verdict')}（阻断 {nb} 条，建议 {len(fs) - nb} 条）")
        if rec.get("escalate"):
            lines.append(f"已审 {REVIEW_MAX_ROUNDS} 轮仍有阻断项：请把剩余阻断项交给用户拍板（放行或继续修改），不要再自动送审。")
    lines += ["", rec.get("result", "")]
    return "\n".join(lines).rstrip()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="agent-ask", description="把一件事派给另一个模型，在后台跑完交回结果。")
    ap.add_argument("role", choices=list(ROLES), help="plan 独立方案｜check 看方案｜copy 文案顾问｜work 执行｜review 审查")
    ap.add_argument("report", help="专项目录（路径、目录名或专题名中的一段）")
    ap.add_argument("task", help="任务说明。plan 只写用户原话和必要背景，不附自己的草稿；check 附上自己的方案全文或用 --file 指向方案文件；review 第二轮逐条写上轮阻断项的处理")
    ap.add_argument("--file", action="append", default=[], help="附带的相关文件路径，可重复")
    ap.add_argument("--deep", action="store_true", help="review 用 xhigh 深审（只在本人明确要求深审时用，平时统一 high）")
    ap.add_argument("--model", help="改用白名单里的其他模型（一般不需要）")
    ap.add_argument("--effort", help="改用其他思考强度（一般不需要）")
    ap.add_argument("--timeout", type=float, default=40, help="超时分钟数，默认 40")
    ap.add_argument("--id", help=argparse.SUPPRESS)
    ap.add_argument("--chat", help=argparse.SUPPRESS)
    ap.add_argument("--worker", action="store_true", help=argparse.SUPPRESS)
    ap.add_argument("--json", action="store_true", help="输出 JSON 记录")
    a = ap.parse_args(argv)
    chat_id = a.chat or os.environ.get("WORKBENCH_CHAT_ID", "").strip() or None
    if chat_id and not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", chat_id):
        chat_id = None
    if chat_id and not a.worker:
        return detach(a, chat_id)
    rec = run(a.role, a.report, a.task, a.file, a.deep, a.model, a.effort, a.timeout, a.id, chat_id)
    if a.json:
        out = {k: v for k, v in rec.items() if k != "events"}
        print(json.dumps(out, ensure_ascii=False, indent=1))
    else:
        print(format_text(rec))
    return 0 if rec["status"] == "done" else 1


if __name__ == "__main__":
    sys.exit(main())
