"""wb-thread：工作台「协调」对话开、管讨论串的命令（v1.43）。

只在工作台稿件页的「协调」对话里能用：代理进程带着 WORKBENCH_CHAT_ID（本对话编号）和 WORKBENCH_URL（网站地址），
命令经网站接口 /api/coord/<协调>/threads 开讨论串、追加指令、看状态（见 app/coord.py）。
讨论串每跑完一轮，网站会把它的最后回复作为一条新消息发回协调，不用轮询。

  wb-thread new "<标题>" "<任务说明>"     开一个讨论串（任务说明也可用 --file 文件 或 - 从标准输入读）
  wb-thread send <编号> "<内容>"          给讨论串追加指令（它忙时排队，这一轮结束后再发）
  wb-thread send <编号> --now "<内容>"    插进它正在进行的这一轮（改方向、加限制、纠错）；它空闲时等同普通 send
  wb-thread list                          列出开着的讨论串
  wb-thread read <编号> [--all]           看讨论串最近一轮的回复（--all 连同全部往来）
  wb-thread close <编号>                  结束讨论串（正在跑的这一轮会被停止）
  wb-thread compact "<重点>" [--thread <编号>]  这一轮结束后压缩自己（或某个讨论串）的上下文
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request


def _call(method: str, path: str, body: dict | None = None) -> dict:
    base = os.environ.get("WORKBENCH_URL", "").rstrip("/")
    if not base or not os.environ.get("WORKBENCH_CHAT_ID"):
        raise SystemExit("wb-thread：只能在工作台稿件页的「协调」对话里使用（缺少 WORKBENCH_URL / WORKBENCH_CHAT_ID）")
    data = json.dumps(body or {}, ensure_ascii=False).encode("utf-8") if method == "POST" else None
    req = urllib.request.Request(f"{base}/api/{path}", data=data, method=method,
                                 headers={"X-Workbench": "1", "Content-Type": "application/json"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 本机地址，不走代理
    try:
        with opener.open(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error") or str(e)
        except (ValueError, OSError):
            msg = str(e)
        raise SystemExit(f"wb-thread：{msg}")
    except urllib.error.URLError as e:
        raise SystemExit(f"wb-thread：连不上工作台（{e.reason}）")


def _line(t: dict) -> str:
    extra = f" · 排队 {t['queued']} 条" if t.get("queued") else ""
    if t.get("ctx") is not None:
        extra += f" · 上下文 {t['ctx']}%"
    last = (t.get("last_reply") or "").replace("\n", " ")
    return (f"{t['id']}  「{t['title']}」  {t['state']}{extra}  {t.get('model', '')} {t.get('effort', '')}".rstrip()
            + (f"\n    最近回复：{last[:160]}{'…' if len(last) > 160 else ''}" if last else ""))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="wb-thread", description="工作台「协调」开、管讨论串")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("new", help="开一个讨论串")
    p.add_argument("title")
    p.add_argument("task", nargs="?", default="", help="任务说明；写 - 则从标准输入读")
    p.add_argument("--file", help="从文件读任务说明")
    p = sub.add_parser("send", help="给讨论串追加指令")
    p.add_argument("id")
    p.add_argument("text", nargs="?", default="", help="内容；写 - 则从标准输入读")
    p.add_argument("--file")
    p.add_argument("--now", action="store_true", help="插进它正在进行的这一轮，不排队")
    sub.add_parser("list", help="列出开着的讨论串")
    p = sub.add_parser("read", help="看讨论串最近一轮的回复")
    p.add_argument("id")
    p.add_argument("--all", action="store_true", help="连同全部往来")
    p = sub.add_parser("close", help="结束讨论串")
    p.add_argument("id")
    p = sub.add_parser("compact", help="压缩上下文（默认压缩自己，这一轮结束后执行）")
    p.add_argument("focus", nargs="?", default="", help="压缩后要保留的重点")
    p.add_argument("--thread", help="改为压缩这个讨论串")
    a = ap.parse_args(argv)
    cid = os.environ.get("WORKBENCH_CHAT_ID", "")

    def text_of(val: str, file: str | None) -> str:
        if file:
            with open(file, encoding="utf-8") as f:
                return f.read()
        return sys.stdin.read() if val == "-" else val

    if a.cmd == "new":
        t = _call("POST", f"coord/{cid}/threads", {"title": a.title, "task": text_of(a.task, a.file)})["thread"]
        print(f"已开讨论串 {t['id']}「{t['title']}」（{t.get('model') or '模型连接中'}）。它每跑完一轮，回复会自动发回本对话。")
    elif a.cmd == "send":
        d = _call("POST", f"coord/{cid}/threads/{a.id}/send", {"text": text_of(a.text, a.file), "mode": "now" if a.now else ""})
        t, how = d["thread"], d.get("delivered")
        if how == "injected":
            print(f"已插进「{t['title']}」正在进行的这一轮，它会边做边调整。")
        elif how == "queued":
            print(f"「{t['title']}」正忙，" + ("它的模型不支持中途插话，" if a.now else "") + "已排队，这一轮结束后再收到。")
        else:
            print(f"已发给「{t['title']}」。")
    elif a.cmd == "list":
        d = _call("GET", f"coord/{cid}/threads")
        rows = d.get("threads") or []
        print(f"开着的讨论串 {len(rows)}/{d.get('cap')}：" if rows else "没有开着的讨论串。")
        for t in rows:
            print(_line(t))
    elif a.cmd == "read":
        d = _call("GET", f"coord/{cid}/threads/{a.id}" + ("?all=1" if a.all else ""))
        print(f"「{d['title']}」 {d['state']}")
        if a.all:
            for m in d.get("talk") or []:
                print(f"\n【{m['who']}】\n{m['text']}")
        else:
            print(d.get("last_reply") or "（还没有回复）")
    elif a.cmd == "close":
        _call("POST", f"coord/{cid}/threads/{a.id}/close")
        print(f"已结束讨论串 {a.id}。")
    elif a.cmd == "compact":
        d = _call("POST", f"coord/{cid}/compact", {"focus": a.focus, **({"thread": a.thread} if a.thread else {})})
        who = f"讨论串「{d.get('title')}」" if a.thread else "你"
        print(f"{who}的上下文" + ("现在开始压缩。" if d.get("now") else "会在这一轮结束后压缩。"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
