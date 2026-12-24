"""一键润色：给选中的那段稿件准备一次改写请求（写作规范 + 所在段落 + 前后文）。

- 入口：POST /api/reports/<id>/polish {file, start, end, selected}，只读，不调用模型、不写任何文件。
  返回 {sha, source, rules_key, rules, task}。前端（static/polish.js）拿它开一段不绑定稿件的只读对话，
  把 rules 作为背景、task 作为提问发给当前选用的 Agent，再把回复里的改写稿经 reports/<id>/block 写回，
  改动照常按修订模式标出，由本人接受或拒绝。
- 写作规范每次请求现读项目根下的规范文件（改了规范不用重启）：
  通用：.agents/skills/human-readable-writing/SKILL.md 与 references/examples.md；
  专项主稿和过程资料另加 deep-dive-analysis/references/editorial-layout.md；
  周报／双周汇报／月报另加 periodic-reports/SKILL.md 与对应体裁的 references 文件（periodic.KINDS）。
- 只能润色可编辑的稿件（进行中专项的最新 md 主稿、过程资料、撰写中的周期报告），由 mdpatch.editable_target 把关。
"""
from __future__ import annotations

import hashlib
from pathlib import Path

import mdpatch
import periodic
import reports

SKILLS = ".agents/skills"
BASE_RULES = [
    ("通用写作规范（认知对齐写作与双裁判自检）", f"{SKILLS}/human-readable-writing/SKILL.md"),
    ("正反对照示例", f"{SKILLS}/human-readable-writing/references/examples.md"),
]
DEEP_RULES = [("专项分析版式与表达规范（只取与文字表达有关的条目）", f"{SKILLS}/deep-dive-analysis/references/editorial-layout.md")]
MAX_SOURCE = 6000   # 一次润色的段落源码上限（字）
MAX_SELECTED = 4000
CTX_CHARS = 500     # 前后文各带多少字，只供衔接参考
OPEN, CLOSE = "<<<POLISHED", "POLISHED>>>"


def _read(rel: str) -> str:
    p = reports.PROJECT_ROOT / rel
    try:
        text = p.read_text(encoding="utf-8").strip()
    except OSError:
        return ""
    if text.startswith("---"):  # 去掉技能文件开头的 front matter
        end = text.find("\n---", 3)
        if end > 0:
            text = text[end + 4:].strip()
    return text


def load_rules(desc: dict, is_proc: bool) -> tuple[str, str]:
    """返回 (这份稿件适用的规范全文, 稿件类型说明)。"""
    items = list(BASE_RULES)
    kind = desc.get("kind")
    if kind:
        k = periodic.KINDS[kind]
        items += [(f"{k['label']}共用执行规范", k["skill"]), (f"{k['label']}体裁规范", k["ref"])]
        scope = (f"这是一份{k['label']}。按通用写作规范的「适用分级」，重点执行微观句法解压六法，"
                 f"并遵守{k['label']}自身的句数与两要素分工（事件简介、一句话点评）；不要套长篇的宏观结构要求。")
    else:
        items += DEEP_RULES
        scope = "这是一份专项分析报告的主稿。微观句法解压六法、宏观连贯三法和专项分析的表达规范都适用。"
        if is_proc:
            scope = ("这是专项分析的过程资料（整理给自己看的工作底稿，不进最终报告正文）。按通用写作规范改得顺、读得懂即可，"
                     "可以保留源码文件名、接口名和英文原文，不必套交付版的去过程化要求。")
    parts = []
    for label, rel in items:
        text = _read(rel)
        if text:
            parts.append(f"=== {label}（{rel}）===\n{text}")
    if not parts or not _read(BASE_RULES[0][1]):
        raise mdpatch.PatchError(500, f"找不到写作规范文件 {BASE_RULES[0][1]}，无法润色")
    return "\n\n".join(parts), scope


def _context(lines: list[str], idx: int, step: int) -> str:
    """从 idx 起朝 step 方向取最多 CTX_CHARS 字的非空行，作前文或后文。"""
    got: list[str] = []
    size = 0
    while 0 <= idx < len(lines) and size < CTX_CHARS:
        ln = lines[idx]
        if ln.strip():
            got.append(ln)
            size += len(ln)
        idx += step
    if step < 0:
        got.reverse()
    text = "\n".join(got)
    return text[-CTX_CHARS * 2:] if step < 0 else text[: CTX_CHARS * 2]


def brief(folder: Path, desc: dict, fname: str, start: int, end: int, selected: str) -> dict:
    p = mdpatch.editable_target(folder, desc, fname)
    text = mdpatch.read(p)
    lines = text.split("\n")
    if start < 1 or end < start or end > len(lines):
        raise mdpatch.PatchError(400, "行号超出范围，请刷新后重试")
    source = "\n".join(lines[start - 1:end])
    selected = (selected or "").strip()
    if not source.strip() or not selected:
        raise mdpatch.PatchError(400, "没有选中可润色的文字")
    if len(source) > MAX_SOURCE or len(selected) > MAX_SELECTED:
        raise mdpatch.PatchError(400, "选中的内容太长，请分成几段润色")
    is_proc = reports.is_proc(folder, fname or "")
    rules, scope = load_rules(desc, is_proc)
    quote = "直角引号「」" if "“" not in source else "原文已用的引号"
    rng = f"第 {start} 行" if start == end else f"第 {start}–{end} 行"
    task = "\n".join([
        "【一键润色】请按上面给出的写作规范，润色下面这段稿件里「选中的文字」。",
        "这是工作台里的一次性改写请求：不要调用任何工具，不要读写任何文件，直接输出结果。",
        "",
        f"稿件：{desc.get('title') or fname}（文件 {fname}，{rng}）",
        scope,
        "",
        "要求：",
        "1. 只润色「选中的文字」；「所在段落」里没被选中的部分逐字保留。",
        "2. 按规范里的「针线活」纪律做词句级修补：已经通顺的原句不动，能改一个词就不改整句；"
        "改完连读前文句尾和后文句首，保证主语承接、指代和转折顺畅。",
        "3. 事实保真：数字、百分比、金额、日期、版本号、产品与公司名、「官方称／团队称」这类归属、反例和未核实的缺口，"
        "一个都不能少；也不能添原文没有的事实、因果或判断，不改变定性的轻重。",
        f"4. 保留 Markdown 结构：标题级别、列表符号与缩进、表格的行列、加粗、链接与图片地址、脚注标记都不变；引号用{quote}。"
        "只有规范明确要求时才调整分段（例如加粗总结句后正文接在同一段）。",
        "5. 如果选中的文字已经符合规范，原样输出，不要为改而改。",
        "",
        "输出格式：只输出改写后的完整「所在段落」Markdown 源码，放在下面两行标记之间；标记之外不要写任何说明。",
        OPEN,
        "（改写后的所在段落）",
        CLOSE,
        "",
        "【前文（只供衔接参考，不要改，也不要输出）】",
        _context(lines, start - 2, -1) or "（无）",
        "",
        f"【所在段落（Markdown 源码，{rng}）】",
        source,
        "",
        "【选中的文字（只润色这一部分）】",
        selected,
        "",
        "【后文（只供衔接参考，不要改，也不要输出）】",
        _context(lines, end, 1) or "（无）",
    ])
    return {
        "sha": mdpatch.sha(text), "source": source, "task": task, "rules": "【写作规范】\n\n" + rules,
        "rules_key": hashlib.sha256(rules.encode("utf-8")).hexdigest()[:12],
    }
