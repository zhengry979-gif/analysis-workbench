"""热点库自动同步：工作台启动时拉一次，之后白天每小时拉一次（每小时的 30 分，8:30 到 19:30）。

- 热点库以 GitHub 上的热点库仓库 为唯一来源，本机克隆只读；这里只调 radar.sync()（git pull --ff-only，
  本机没有克隆时 clone），不提交、不推送、不改热点库里的任何文件。
- 采集端整点前后写入（Grok 整点、WorkBuddy 45 分），所以放在 30 分拉；上一轮失败则 10 分钟后重试。
- 电脑睡眠醒来后，线程每分钟看一次有没有错过的整轮，错过就补拉。
- 顶栏和「同步热点库」按钮都走 run()，同一时间只有一个 git 在跑。
- 环境变量 WORKBENCH_RADAR_AUTOSYNC=0 关闭自动同步（手动按钮不受影响）。
"""
from __future__ import annotations

import os
import threading
import time
from datetime import datetime, timedelta

import radar

FIRST_SLOT = (8, 30)
LAST_SLOT = (19, 30)
RETRY_SECONDS = 600
_RUN = threading.Lock()
_STATE = {"last_try_at": None, "last_ok_at": None, "error": None, "source": None, "running": False, "before": None}
_started = False


def _now() -> datetime:
    return datetime.now().astimezone()


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat(timespec="seconds") if dt else None


def _fetch_head_time() -> datetime | None:
    """本进程还没成功拉过时，用 .git/FETCH_HEAD 的修改时间当「上次同步」。"""
    try:
        return datetime.fromtimestamp((radar.repo() / ".git" / "FETCH_HEAD").stat().st_mtime).astimezone()
    except OSError:
        return None


def enabled() -> bool:
    return os.environ.get("WORKBENCH_RADAR_AUTOSYNC", "1") != "0"


def state() -> dict:
    st = radar.status()
    return {
        "auto": enabled(), "running": _STATE["running"], "source": _STATE["source"],
        "last_try_at": _iso(_STATE["last_try_at"]),
        "last_ok_at": _iso(_STATE["last_ok_at"] or (_STATE["before"] if _STATE["last_try_at"] else _fetch_head_time())),
        "error": _STATE["error"], "last_commit": st["last_commit"], "exists": st["exists"],
        "next_at": _iso(next_slot(_now())) if enabled() else None,
    }


def run(source: str = "manual") -> dict:
    """拉一次。出错时记下原因再原样抛出（radar.RadarError）。"""
    with _RUN:
        if _STATE["last_try_at"] is None:
            _STATE["before"] = _fetch_head_time()  # 失败的 fetch 也会改 FETCH_HEAD，所以先记下
        _STATE.update(running=True, source=source, last_try_at=_now())
        try:
            out = radar.sync()
        except radar.RadarError as e:
            _STATE["error"] = str(e)
            raise
        except Exception as e:  # noqa: BLE001
            _STATE["error"] = f"{type(e).__name__}: {e}"
            raise radar.RadarError(_STATE["error"])
        finally:
            _STATE["running"] = False
        _STATE.update(error=None, last_ok_at=_now())
        return out


def latest_slot(now: datetime) -> datetime | None:
    """now 之前（含）最近的一轮；今天第一轮还没到时返回 None。"""
    slot = now.replace(minute=30, second=0, microsecond=0)
    if now.minute < 30:
        slot -= timedelta(hours=1)
    first = now.replace(hour=FIRST_SLOT[0], minute=FIRST_SLOT[1], second=0, microsecond=0)
    last = now.replace(hour=LAST_SLOT[0], minute=LAST_SLOT[1], second=0, microsecond=0)
    if slot < first or slot.date() != now.date():
        return None
    return min(slot, last)


def next_slot(now: datetime) -> datetime:
    first = now.replace(hour=FIRST_SLOT[0], minute=FIRST_SLOT[1], second=0, microsecond=0)
    last = now.replace(hour=LAST_SLOT[0], minute=LAST_SLOT[1], second=0, microsecond=0)
    if now < first:
        return first
    if now >= last:
        return first + timedelta(days=1)
    slot = now.replace(minute=30, second=0, microsecond=0)
    return slot if slot > now else slot + timedelta(hours=1)


def due(now: datetime, last_try: datetime | None, failed: bool) -> bool:
    if last_try is None:
        return True
    slot = latest_slot(now)
    if slot is None:
        return False
    if last_try < slot:
        return True
    last = now.replace(hour=LAST_SLOT[0], minute=LAST_SLOT[1], second=0, microsecond=0)
    return failed and now <= last + timedelta(hours=1) and (now - last_try).total_seconds() >= RETRY_SECONDS


def _loop() -> None:
    while True:
        try:
            if due(_now(), _STATE["last_try_at"], bool(_STATE["error"])):
                source = "startup" if _STATE["last_try_at"] is None else "hourly"
                try:
                    out = run(source)
                    print(f"热点库已同步（{source}），更新到 {out.get('last_commit')}", flush=True)
                except radar.RadarError as e:
                    print(f"热点库自动同步失败：{e}", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"热点库自动同步线程出错：{type(e).__name__}: {e}", flush=True)
        time.sleep(60)


def start() -> None:
    global _started
    if _started or not enabled():
        return
    _started = True
    threading.Thread(target=_loop, name="radar-autosync", daemon=True).start()
