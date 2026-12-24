"""标题序号检查与一键规范。

层级：## 一、 → ### （一） → #### 1. → ##### （1）
不编号：一级标题为 核心要点 / 核心结论 / 总结 / 背景介绍 / 附录 / 参考资料 / 参考来源（且本身未编号）时，
本节及下属子标题整体豁免；一级标题含「附录 / 参考」时其子标题豁免；「附表 / 附图 / 图 / 表 + 数字」标题始终豁免。
"""
from __future__ import annotations

import re

import mdrender

CN_DIGITS = "零一二三四五六七八九"
EXEMPT_TOP = {"核心要点", "核心结论", "总结", "背景介绍", "附录", "参考资料", "参考来源", "参考文献", "前言", "摘要"}
EXEMPT_LABEL_RE = re.compile(r"^(附表|附图|图|表)\s*[\dA-Za-z]")
FENCE_RE = re.compile(r"^\s*(```|~~~)")
H_RE = re.compile(r"^(#{2,5})(\s+)(.*?)\s*$")

PREFIX_RES = {
    2: re.compile(r"^(?P<num>[一二三四五六七八九十百零]+)(?P<sep>\s*[、.．]\s*)"),
    3: re.compile(r"^(?P<num>[（(][一二三四五六七八九十百零]+[）)])(?P<sep>\s*)"),
    4: re.compile(r"^(?P<num>\d{1,3})(?P<sep>\s*[.．、](?!\d)\s*)"),
    5: re.compile(r"^(?P<num>[（(]\d{1,3}[）)])(?P<sep>\s*)"),
}
ANY_PREFIX_RE = re.compile(
    r"^(?:[一二三四五六七八九十百零]+\s*[、.．]|[（(][一二三四五六七八九十百零]+[）)]|\d{1,3}\s*[.．、](?!\d)|[（(]\d{1,3}[）)])\s*"
)


def cn_num(n: int) -> str:
    if n <= 0:
        return str(n)
    if n < 10:
        return CN_DIGITS[n]
    if n < 20:
        return "十" + (CN_DIGITS[n % 10] if n % 10 else "")
    if n < 100:
        return CN_DIGITS[n // 10] + "十" + (CN_DIGITS[n % 10] if n % 10 else "")
    return str(n)


def expected_prefix(level: int, n: int) -> str:
    return {2: f"{cn_num(n)}、", 3: f"（{cn_num(n)}）", 4: f"{n}. ", 5: f"（{n}）"}[level]


def _strip_prefix(level: int, text: str) -> tuple[str | None, str]:
    m = PREFIX_RES[level].match(text)
    if m:
        return m.group(0), text[m.end():]
    m = ANY_PREFIX_RE.match(text)
    if m:
        return m.group(0), text[m.end():]
    return None, text


def analyze(src: str) -> dict:
    lines = src.split("\n")
    counters = {2: 0, 3: 0, 4: 0, 5: 0}
    exempt_depth: int | None = None  # 进入豁免区的层级
    in_fence = False
    items = []
    for idx, line in enumerate(lines):
        if FENCE_RE.match(line):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        m = H_RE.match(line)
        if not m:
            continue
        level = len(m.group(1))
        text = m.group(3)
        prefix, body = _strip_prefix(level, text)
        if exempt_depth is not None and level <= exempt_depth:
            exempt_depth = None
        if exempt_depth is not None:
            items.append({"line": idx + 1, "level": level, "text": text, "status": "exempt"})
            continue
        if level == 2 and prefix is None and body.strip().split("（")[0].strip() in EXEMPT_TOP:
            exempt_depth = 2
            items.append({"line": idx + 1, "level": level, "text": text, "status": "exempt"})
            continue
        if EXEMPT_LABEL_RE.match(body if prefix is None else text):
            items.append({"line": idx + 1, "level": level, "text": text, "status": "exempt"})
            continue
        counters[level] += 1
        for deeper in range(level + 1, 6):
            counters[deeper] = 0
        exp = expected_prefix(level, counters[level])
        ok = prefix is not None and PREFIX_RES[level].match(text) and _norm(prefix) == _norm(exp)
        status = "ok" if ok else ("missing" if prefix is None else "wrong")
        items.append({
            "line": idx + 1, "level": level, "text": text, "status": status,
            "expected": exp + body.lstrip() if status != "ok" else text,
            "expected_prefix": exp.strip(),
        })
        if level == 2 and re.search(r"附录|参考", body):
            exempt_depth = 2
    issues = [i for i in items if i["status"] in ("missing", "wrong")]
    return {"items": items, "issues": issues, "ok": not issues}


def _norm(p: str) -> str:
    # 只忽略空白差异；半角括号、全角句点、顿号等都视为不规范
    return re.sub(r"\s+", "", p)


def fix(src: str, include_missing: bool = True) -> tuple[str, list[dict]]:
    res = analyze(src)
    lines = src.split("\n")
    changes = []
    slug_map = {}
    for it in res["issues"]:
        if it["status"] == "missing" and not include_missing:
            continue
        i = it["line"] - 1
        m = H_RE.match(lines[i])
        new_line = f"{m.group(1)}{m.group(2)}{it['expected']}"
        if new_line != lines[i]:
            old_slug = mdrender.slugify(m.group(3))
            new_slug = mdrender.slugify(it["expected"])
            if old_slug != new_slug:
                slug_map[old_slug] = new_slug
            changes.append({"line": it["line"], "before": lines[i], "after": new_line})
            lines[i] = new_line
    out = "\n".join(lines)
    if slug_map:
        def repl(mm):
            s = mm.group(1)
            return f"](#{slug_map.get(s, s)})"
        out = re.sub(r"\]\(#([^)\s]+)\)", repl, out)
    return out, changes
