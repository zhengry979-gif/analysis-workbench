"""协调与讨论串的网站接口（v1.43），以及稿件页左栏（rail.js）要的数据。

稿件页默认对话是「协调」：用户的指令先到它那里，它用 bin/wb-thread 经下面的接口开「讨论串」（另一段完整对话），
讨论串每轮结束把最后回复发回协调（acp.Manager.turn_done）。用户也能在左栏点任一讨论串直接跟它说话。

GET  /api/coord/settings                       协调、讨论串新开时用的模型和思考强度，及可选的模型列表
POST /api/coord/settings {coord:{model,effort}, thread:{model,effort}}
GET  /api/coord/<协调>/threads                 讨论串列表（wb-thread list）
GET  /api/coord/<协调>/threads/<讨论串>         最近一轮回复与全部对话文字（wb-thread read）
POST /api/coord/<协调>/threads {title, task}    开讨论串（wb-thread new）
POST /api/coord/<协调>/threads/<讨论串>/send {text}
POST /api/coord/<协调>/threads/<讨论串>/close
GET  /api/reports/<id>/rail                    左栏：开着的对话（含过程资料）、派活、今天结束的对话、模型设置
"""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

import acp
import agent_ask

CHAT_KEYS = ("id", "agent", "agent_name", "title", "created_at", "busy", "status", "error", "seq", "inbox",
             "pending_permissions", "role", "parent_id", "scope", "model_label", "effort", "pen", "pen_wait", "busy_since")
DELEG_KEYS = ("id", "role", "role_label", "model", "effort", "status", "task", "summary", "verdict", "escalate",
              "decision", "chat_id", "started_at", "finished_at", "round", "error")


def _slim(c: dict) -> dict:
    return {k: c.get(k) for k in CHAT_KEYS}


def _thread_info(s: acp.ChatSession) -> dict:
    last, _ = _last_reply(s)
    state = ("等你允许" if s.permissions else "在等文件" if (s.manager and s.manager.pen_state(s)["pen_wait"])
             else "进行中" if s.busy else "启动中" if s.status == "starting" else "出错" if s.status == "error" else "空闲")
    model = acp._model_label(s.config_options, s.agent)
    if s.status != "ready" and s.preset:  # 还在连接：先报左栏设置里的模型名
        model = next((m["name"] for m in acp.load_models() if m["id"] == s.preset.get("model_id")), model)
    c = s.context or {}
    ctx = int(c["used"] * 100 / c["size"]) if c.get("used") and c.get("size") else None
    return {"id": s.id, "title": s.title, "state": state, "model": model, "ctx": ctx,
            "effort": s._cur_effort(), "created_at": s.created_at, "queued": len(s.inbox),
            "last_reply": last[:300]}


def _last_reply(s: acp.ChatSession) -> tuple[str, list[dict]]:
    merged = acp._merge_chunks([e for e in list(s.events) if e["type"] in ("user", "message", "thought", "tool")])
    talk = [{"who": "用户" if e["type"] == "user" else "讨论串", "text": e.get("text") or ""}
            for e in merged if e["type"] in ("user", "message")]
    last = next((e.get("text") or "" for e in reversed(merged) if e["type"] == "message"), "")
    return last.strip(), talk


def settings_payload() -> dict:
    models = [{"id": m["id"], "name": m["name"], "agent": m["agent"],
               "efforts": [{"value": e.get("value"), "name": e.get("name")} for e in m.get("efforts") or []]}
              for m in acp.load_models()]
    return {"settings": acp.coord_settings(), "models": models}


def get_api(manager: acp.Manager, parts: list[str], q: dict) -> dict:
    if parts == ["coord", "settings"]:
        return settings_payload()
    if len(parts) >= 3 and parts[2] == "threads":
        coord = manager.get_coord(parts[1])
        if len(parts) == 3:
            return {"coord": coord.id, "cap": acp.THREAD_CAP,
                    "threads": [_thread_info(s) for s in manager.threads_of(coord)]}
        if len(parts) == 4:
            s = manager.get_thread(coord, parts[3])
            last, talk = _last_reply(s)
            out = {**_thread_info(s), "last_reply": last}
            if q.get("all") == "1":
                out["talk"] = talk[-60:]
            return out
    raise KeyError("/".join(parts))


def write_api(manager: acp.Manager, method: str, parts: list[str], body: dict) -> dict:
    if method != "POST":
        raise KeyError("/".join(parts))
    if parts == ["coord", "settings"]:
        acp.save_coord_settings(body)
        return settings_payload()
    if len(parts) == 3 and parts[2] == "compact":  # 协调安排压缩：自己，或 body.thread 指定的讨论串
        coord = manager.get_coord(parts[1])
        target = manager.get_thread(coord, str(body["thread"])) if body.get("thread") else coord
        now = manager.request_compact(target, str(body.get("focus") or ""))
        return {"ok": True, "now": now, "title": target.title}
    if len(parts) >= 3 and parts[2] == "threads":
        coord = manager.get_coord(parts[1])
        if len(parts) == 3:
            s = manager.create_thread(coord, str(body.get("title") or ""), str(body.get("task") or ""))
            return {"thread": _thread_info(s)}
        s = manager.get_thread(coord, parts[3])
        if len(parts) == 5 and parts[4] == "send":
            text = str(body.get("text") or "").strip()
            if not text:
                raise ValueError("要发给讨论串的内容是空的")
            if body.get("mode") == "now":  # v1.43.7 插进正在进行的这一轮
                how = s.steer(f"【协调中途补充】\n{text[:20000]}", shown=text[:2000], origin="steer")
            else:
                how = "queued" if s.busy or s.inbox else "started"
                s.deliver(f"【协调追加】\n{text[:20000]}", shown=text[:2000], origin="coord", note="")
            return {"thread": _thread_info(s), "delivered": how}
        if len(parts) == 5 and parts[4] == "close":
            if s.busy:
                s.cancel()
            manager.close(s.id)
            return {"ok": True}
    raise KeyError("/".join(parts))


def rail(manager: acp.Manager, folder: Path, desc: dict) -> dict:
    live = [_slim(c) for c in manager.for_report(desc["id"], "*")]
    for c in live:  # 上下文占用率（左栏显示）：代理报来的已用 / 上限，还没报过就是 None
        s = manager.resolve(c["id"])
        cx = (s.context or {}) if s is not None else {}
        c["ctx"] = int(cx["used"] * 100 / cx["size"]) if cx.get("used") and cx.get("size") else None
    live_ids = {c["id"] for c in live}
    items = agent_ask.list_delegations(folder)
    if desc.get("kind"):  # 周报、月报多期共用一个目录：派活只认本期对话发起的，和工具条送审（不属于对话）
        mine = live_ids | {c.get("id") for c in acp.archived_chats(folder) if c.get("report_id") == desc["id"]}
        items = [r for r in items if not r.get("chat_id") or r.get("chat_id") in mine]
    delegs = [{k: r.get(k) for k in DELEG_KEYS} for r in items[:60]]
    running_parents = {r.get("chat_id") for r in delegs if r.get("status") == "running"}
    today = datetime.now().astimezone().strftime("%Y-%m-%d")
    ended = []
    for c in acp.archived_chats(folder):
        if c.get("id") in live_ids or (desc.get("kind") and c.get("report_id") != desc["id"]):
            continue
        if str(c.get("created_at") or "")[:10] == today or c.get("id") in running_parents:
            ended.append({**_slim(c), "busy": False, "status": "closed"})
    return {"chats": live, "delegations": delegs, "ended": ended[:30], "cap": acp.THREAD_CAP,
            **settings_payload()}
