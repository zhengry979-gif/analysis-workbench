"""模型自动跟随：agents.json 的 models 只当作「系列」的登记，实际用哪个版本以代理实时给出的列表为准。

做法：把模型取值拆成「厂商前缀-版本号-系列名」（如 gpt-6.2-astra、gemini-4-neon）。代理每次连接都会报出
当前账号可用的模型列表（ACP configOptions 里 category=model 的那一项），这里记下每个系列里版本号最高的
那个（.state/model-latest.json），load_models 读白名单时据此换掉 value 和 name。

取值拆不出版本号的（如 Claude 的 opus、fable，本身就是跟随最新版的别名）取值不动，只按代理报出的名字更新显示的版本号。
代理列表里找不到同系列模型时也原样不动，等于退回白名单里写的版本。
只有厂商换了系列名（不再叫 Astra / Sol / Neon）时才需要手动改 agents.json。
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

STATE_FILE = Path(__file__).resolve().parent.parent / ".state" / "model-latest.json"
_VALUE_RE = re.compile(r"^([a-z]+)-(\d+(?:[.\-]\d+)*)-([a-z]+)$")
_NAME_VER_RE = re.compile(r"\d+(?:\.\d+)*")


def parse(value: str) -> tuple[str, tuple[int, ...], str] | None:
    """gpt-6.3-astra → ("gpt-astra", (6, 3), "6.3")；拆不出来返回 None。"""
    m = _VALUE_RE.match(str(value or ""))
    if not m:
        return None
    nums = tuple(int(x) for x in re.split(r"[.\-]", m.group(2)))
    return f"{m.group(1)}-{m.group(3)}", nums, ".".join(str(n) for n in nums)


def latest_by_family(options: list[dict]) -> dict[str, dict]:
    """代理给出的模型列表 → {系列: {value, version}}，每个系列取版本号最高的。"""
    best: dict[str, tuple[tuple[int, ...], dict]] = {}
    for o in options or []:
        p = parse(o.get("value")) if isinstance(o, dict) else None
        if not p:
            continue
        fam, nums, ver = p
        if fam not in best or nums > best[fam][0]:
            best[fam] = (nums, {"value": o["value"], "version": ver})
    return {fam: info for fam, (_, info) in best.items()}


def alias_names(options: list[dict]) -> dict[str, dict]:
    """别名取值（opus）配上代理报出的名字（Opus 5.6）→ {"alias:opus": {value, version}}。"""
    out = {}
    for o in options or []:
        if not isinstance(o, dict) or not re.fullmatch(r"[a-z]+", str(o.get("value") or "")):
            continue
        m = re.fullmatch(r"[A-Za-z]+ (\d+(?:\.\d+)*)", str(o.get("name") or "").strip())
        if m:
            out[f"alias:{o['value']}"] = {"value": o["value"], "version": m.group(1)}
    return out


def _read() -> dict:
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def note(agent_id: str, options: list[dict]) -> None:
    """代理连接后调用：记下它这次报出的各系列最新版。出错不影响对话。"""
    try:
        found = {**latest_by_family(options), **alias_names(options)}
        if not found:
            return
        data = _read()
        old = data.get(agent_id) or {}
        new = {fam: {**info, "seen_at": (old.get(fam) or {}).get("seen_at")
                     if {k: (old.get(fam) or {}).get(k) for k in info} == info else time.strftime("%Y-%m-%dT%H:%M:%S")}
               for fam, info in found.items()}
        if new == old:
            return
        data[agent_id] = new
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(STATE_FILE)
    except Exception:  # noqa: BLE001
        pass


def apply(models: list[dict]) -> list[dict]:
    """白名单 → 换成各系列最新版后的白名单。id 不变（它只是稳定的键）。"""
    data = _read()
    out = []
    for m in models:
        p = parse(m.get("value"))
        info = (data.get(m.get("agent")) or {}).get(p[0]) if p else None
        if info and info.get("value") and info["value"] != m["value"] and parse(info["value"]):
            ver = parse(info["value"])[2]
            name = _NAME_VER_RE.sub(ver, str(m.get("name") or ""), count=1) or info["value"]
            m = {**m, "value": info["value"], "name": name, "listed_value": m["value"], "followed": True}
        elif not p:
            ver = ((data.get(m.get("agent")) or {}).get(f"alias:{m.get('value')}") or {}).get("version")
            if ver:
                m = {**m, "name": _NAME_VER_RE.sub(ver, str(m.get("name") or ""), count=1)}
        out.append(m)
    return out
