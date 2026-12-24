"""中国法定工作日：周一至周五，扣掉法定节假日，加上调休上班的周末。
数据在同目录 cn_calendar.json（按国务院办公厅每年 11 月左右发布的放假安排）；
表里没有的年份只按周一至周五算。每年新安排出来后补进 JSON 即可，不用改代码。"""
from __future__ import annotations

import json
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path

MONTHLY_DUE_NTH = 5  # 月报截稿：报告月的次月第 5 个工作日（本人 2026-12-21 定）


@lru_cache(maxsize=1)
def _table() -> tuple[set[str], set[str], set[int]]:
    try:
        d = json.loads((Path(__file__).with_name("cn_calendar.json")).read_text(encoding="utf-8"))
        return set(d.get("holidays") or []), set(d.get("workdays") or []), set(d.get("years") or [])
    except (OSError, json.JSONDecodeError):
        return set(), set(), set()


def is_workday(d: date) -> bool:
    hol, work, _ = _table()
    s = d.isoformat()
    if s in work:
        return True
    if s in hol:
        return False
    return d.weekday() < 5


def nth_workday(y: int, m: int, n: int) -> date:
    d, k = date(y, m, 1), 0
    while True:
        if is_workday(d):
            k += 1
            if k == n:
                return d
        d += timedelta(days=1)


def covered(y: int) -> bool:
    return y in _table()[2]


def monthly_due(month: str) -> date:
    """month 为报告所属月份 YYYY-MM，返回次月第 5 个工作日。"""
    y, m = map(int, month.split("-")[:2])
    y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return nth_workday(y, m, MONTHLY_DUE_NTH)
