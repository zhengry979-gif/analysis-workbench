"""Markdown → HTML（纯标准库），每个块写入 data-src-start / data-src-end（1 起，闭区间）。

只覆盖专项分析报告实际用到的语法：标题、段落、有序/无序列表（可嵌套）、引用、表格、
代码块、分隔线、图片、行内强调/代码/链接/删除线、白名单行内 HTML、裸链接自动识别。
"""
from __future__ import annotations

import html
import re
from urllib.parse import quote

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE_RE = re.compile(r"^(\s*)(```|~~~)\s*([\w+-]*)\s*$")
HR_RE = re.compile(r"^\s{0,3}([-*_])(\s*\1){2,}\s*$")
LIST_RE = re.compile(r"^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$")
STARS_RE = re.compile(r"^\s*[★☆]{2,}\s*$")
TABLE_SEP_RE = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")
IMG_ONLY_RE = re.compile(r"^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"([^\"]*)\")?\)\s*$")
HTML_BLOCK_RE = re.compile(r"^\s*<(?:!--|/?(?:div|p|table|thead|tbody|tr|td|th|details|summary|figure|figcaption|center|section|img|video|iframe|svg|br|hr|style)\b)", re.I)
ALLOWED_INLINE_TAGS = "br|sup|sub|u|mark|span|img|small|b|i|em|strong|a|font|kbd|code|del|s|ins"
INLINE_TAG_RE = re.compile(rf"</?(?:{ALLOWED_INLINE_TAGS})\b[^<>]*?/?>", re.I)
EVENT_ATTR_RE = re.compile(r"\s+on\w+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", re.I)
SCRIPT_RE = re.compile(r"<script\b.*?</script\s*>|<script\b[^>]*>", re.I | re.S)
BARE_URL_RE = re.compile(r"(?<![\"'=(>\w])(https?://[^\s<>\"'）)】」，。；、]+)")

UNNUMBERED_TOP = ("核心要点", "核心结论", "总结")


def slugify(text: str) -> str:
    s = re.sub(r"<[^>]+>", "", text)
    s = re.sub(r"[*`_~\[\]()]", "", s).strip().lower()
    s = re.sub(r"[\s]+", "-", s)
    s = re.sub(r"[^\w\-㐀-鿿（）（）、]", "", s)
    return s or "section"


def _sanitize_html(raw: str) -> str:
    raw = SCRIPT_RE.sub("", raw)
    raw = EVENT_ATTR_RE.sub("", raw)
    raw = re.sub(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", r"\1=\2#\2", raw, flags=re.I)
    return raw


class Renderer:
    def __init__(self, asset_base: str = ""):
        # asset_base：相对路径 ./assets/x 解析后的 URL 前缀（以 / 结尾）
        self.asset_base = asset_base
        self.headings: list[dict] = []
        self._slugs: dict[str, int] = {}

    # ------------------------------------------------------------ 行内
    def url(self, u: str) -> str:
        u = u.strip()
        if re.match(r"^(https?:|mailto:|data:image/|#)", u, re.I):
            return u
        if re.match(r"^javascript:", u, re.I):
            return "#"
        if u.startswith("/"):
            return u
        rel = u[2:] if u.startswith("./") else u
        return self.asset_base + quote(rel, safe="/#?=&%")

    def inline(self, text: str) -> str:
        stash: list[str] = []

        def keep(s: str) -> str:
            stash.append(s)
            return f"\x00{len(stash) - 1}\x00"

        # 行内代码
        text = re.sub(r"(`+)(.+?)\1", lambda m: keep(f"<code>{html.escape(m.group(2).strip())}</code>"), text)
        # Obsidian 页内链接 [[#标题|显示文字]]（周报内容概览表）→ 页内锚点
        def wiki(m):
            target, label = m.group(1).strip(), (m.group(2) or m.group(1)).strip()
            return keep(f'<a href="#{html.escape(slugify(target))}" class="md-wikilink">') + label + keep("</a>")

        text = re.sub(r"\[\[#([^\]|\\]+)(?:\\?\|([^\]]+))?\]\]", wiki, text)
        # 转义字符
        text = re.sub(r"\\([\\`*_{}\[\]()#+\-.!|<>~])", lambda m: keep(html.escape(m.group(1))), text)
        # 图片
        text = re.sub(
            r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"([^\"]*)\")?\)",
            lambda m: keep(f'<img src="{html.escape(self.url(m.group(2)))}" alt="{html.escape(m.group(1))}" loading="lazy">'),
            text,
        )
        # 链接（文字部分继续解析强调）
        def link(m):
            href = self.url(m.group(2))
            ext = ' target="_blank" rel="noopener noreferrer"' if href.startswith("http") else ""
            return keep(f'<a href="{html.escape(href)}"{ext}>') + m.group(1) + keep("</a>")

        text = re.sub(r"\[([^\]]+)\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)", link, text)
        # 白名单行内 HTML
        text = INLINE_TAG_RE.sub(lambda m: keep(_sanitize_html(m.group(0))), text)
        # 裸链接
        text = BARE_URL_RE.sub(
            lambda m: keep(f'<a href="{html.escape(m.group(1))}" target="_blank" rel="noopener noreferrer">{html.escape(m.group(1))}</a>'),
            text,
        )
        text = html.escape(text, quote=False)
        text = re.sub(r"\*\*(?=\S)(.+?)(?<=\S)\*\*", r"<strong>\1</strong>", text)
        text = re.sub(r"(?<![*\w])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![*\w])", r"<em>\1</em>", text)
        text = re.sub(r"~~(?=\S)(.+?)(?<=\S)~~", r"<del>\1</del>", text)
        while "\x00" in text:
            text = re.sub(r"\x00(\d+)\x00", lambda m: stash[int(m.group(1))], text)
        return text

    # ------------------------------------------------------------ 块
    def render(self, src: str) -> str:
        lines = src.replace("\r\n", "\n").replace("\r", "\n").split("\n")
        self.headings = []
        self._slugs = {}
        return self._blocks(lines, 0, len(lines))

    @staticmethod
    def _attrs(start: int, end: int) -> str:
        return f' data-src-start="{start + 1}" data-src-end="{end + 1}"'

    def _blocks(self, lines: list[str], lo: int, hi: int, strip_prefix: str | None = None) -> str:
        out: list[str] = []
        i = lo

        def L(k: int) -> str:
            s = lines[k]
            if strip_prefix is not None:
                s = re.sub(strip_prefix, "", s, count=1)
            return s

        while i < hi:
            line = L(i)
            if not line.strip():
                i += 1
                continue
            # 代码块
            fm = FENCE_RE.match(line)
            if fm:
                fence = fm.group(2)
                j = i + 1
                while j < hi and not L(j).strip().startswith(fence):
                    j += 1
                body = "\n".join(L(k) for k in range(i + 1, min(j, hi)))
                lang = fm.group(3)
                out.append(f'<pre class="md-code"{self._attrs(i, min(j, hi - 1))}><code{f" data-lang={html.escape(lang)!r}" if lang else ""}>{html.escape(body)}</code></pre>')
                i = j + 1
                continue
            # 标题
            hm = HEADING_RE.match(line)
            if hm:
                level = len(hm.group(1))
                raw = hm.group(2)
                slug = slugify(raw)
                n = self._slugs.get(slug, 0)
                self._slugs[slug] = n + 1
                if n:
                    slug = f"{slug}-{n}"
                plain = re.sub(r"<[^>]+>", "", self.inline(raw))
                self.headings.append({"level": level, "text": html.unescape(plain), "id": slug, "line": i + 1})
                out.append(f'<h{level} id="{html.escape(slug)}" class="md-h md-h{level}"{self._attrs(i, i)}>{self.inline(raw)}</h{level}>')
                i += 1
                continue
            # 分隔线
            if HR_RE.match(line):
                out.append(f'<hr{self._attrs(i, i)}>')
                i += 1
                continue
            # HTML 块（原样输出，过滤脚本与事件属性）
            if HTML_BLOCK_RE.match(line):
                j = i
                while j < hi and L(j).strip():
                    j += 1
                raw = "\n".join(L(k) for k in range(i, j))
                if raw.strip().startswith("<!--"):
                    while j < hi and "-->" not in "\n".join(L(k) for k in range(i, j)):
                        j += 1
                    i = j
                    continue
                out.append(f'<div class="md-html"{self._attrs(i, j - 1)}>{_sanitize_html(raw)}</div>')
                i = j
                continue
            # 引用
            if line.lstrip().startswith(">"):
                j = i
                while j < hi and L(j).strip() and (L(j).lstrip().startswith(">") or not self._is_block_start(L(j))):
                    j += 1
                inner_prefix = r"^\s*>\s?" if strip_prefix is None else strip_prefix + r"\s*>\s?"
                first = re.sub(inner_prefix, "", L(i), count=1) if strip_prefix is None else L(i)
                co = re.match(r"^\s*>?\s*\[!(\w+)\][+-]?\s*(.*)$", first)
                if co and strip_prefix is None:
                    # Obsidian 提示框：> [!info] 标题，下面几行是内容
                    kind, title = co.group(1).lower(), co.group(2).strip()
                    body = self._blocks(lines, i + 1, j, inner_prefix) if j > i + 1 else ""
                    out.append(f'<aside class="md-callout" data-callout="{html.escape(kind)}"{self._attrs(i, j - 1)}>'
                               f'<p class="md-callout-title">{self.inline(title) if title else html.escape(kind)}</p>{body}</aside>')
                    i = j
                    continue
                inner = self._blocks(lines, i, j, inner_prefix)
                out.append(f'<blockquote{self._attrs(i, j - 1)}>{inner}</blockquote>')
                i = j
                continue
            # 表格
            if "|" in line and i + 1 < hi and TABLE_SEP_RE.match(L(i + 1)) and "-" in L(i + 1):
                j = i + 2
                while j < hi and "|" in L(j) and L(j).strip():
                    j += 1
                out.append(self._table([L(k) for k in range(i, j)], i))
                i = j
                continue
            # 列表
            if LIST_RE.match(line):
                j = i + 1
                while j < hi:
                    s = L(j)
                    if not s.strip():
                        # 空行后仍是列表项或缩进续行 → 同一列表
                        k = j + 1
                        while k < hi and not L(k).strip():
                            k += 1
                        if k < hi and (LIST_RE.match(L(k)) and _indent(L(k)) >= _indent(line) or _indent(L(k)) >= 2 and not HEADING_RE.match(L(k))):
                            if LIST_RE.match(L(k)) and _list_kind(L(k)) != _list_kind(line) and _indent(L(k)) <= _indent(line):
                                break
                            j = k
                            continue
                        break
                    if LIST_RE.match(s) or _indent(s) >= 2 or not self._is_block_start(s):
                        if LIST_RE.match(s) and _indent(s) <= _indent(line) and _list_kind(s) != _list_kind(line):
                            break
                        j += 1
                        continue
                    break
                out.append(self._list(lines, i, j, L))
                i = j
                continue
            # 独立图片 → figure
            im = IMG_ONLY_RE.match(line)
            if im:
                alt = im.group(1)
                cap = f'<figcaption>{self.inline(alt)}</figcaption>' if alt else ""
                out.append(
                    f'<figure class="md-fig"{self._attrs(i, i)}><img src="{html.escape(self.url(im.group(2)))}" alt="{html.escape(alt)}" loading="lazy">{cap}</figure>'
                )
                i += 1
                continue
            # 段落
            j = i + 1
            while j < hi and L(j).strip() and not self._is_block_start(L(j)):
                j += 1
            text = "\n".join(L(k).strip() for k in range(i, j))
            text = re.sub(r"  \n", "<br>\n", text)
            cls = ' class="md-note"' if re.match(r"^\*[^*].*\*$", text.strip()) else ""
            out.append(f'<p{cls}{self._attrs(i, j - 1)}>{self.inline(text)}</p>')
            i = j
        return "\n".join(out)

    @staticmethod
    def _is_block_start(s: str) -> bool:
        return bool(
            HEADING_RE.match(s) or FENCE_RE.match(s) or HR_RE.match(s) or LIST_RE.match(s)
            or s.lstrip().startswith(">") or IMG_ONLY_RE.match(s) or HTML_BLOCK_RE.match(s)
            or (s.strip().startswith("|") and s.strip().endswith("|"))
        )

    def _list(self, lines, lo, hi, L) -> str:
        first = LIST_RE.match(L(lo))
        base_indent = len(first.group(1))
        ordered = first.group(2)[0].isdigit()
        items: list[tuple[int, int]] = []
        k = lo
        while k < hi:
            m = LIST_RE.match(L(k))
            if m and len(m.group(1)) <= base_indent + 1 and L(k).strip():
                items.append((k, k))
            elif items:
                items[-1] = (items[-1][0], k)
            k += 1
        parts = []
        for (s, e) in items:
            # 去掉尾部空行
            while e > s and not L(e).strip():
                e -= 1
            m = LIST_RE.match(L(s))
            content_indent = len(m.group(1)) + len(m.group(2)) + 1
            head = [m.group(3)]
            j = s + 1
            while j <= e and L(j).strip() and not LIST_RE.match(L(j)) and not self._is_block_start(L(j).strip()):
                head.append(L(j).strip())
                j += 1
            head_end = j - 1
            body = f'<span class="li-text"{self._attrs(s, head_end)}>{self.inline(chr(10).join(head))}</span>'
            if j <= e:
                pad = " " * content_indent
                sub_prefix = rf"^(?:{re.escape(pad)}|\s{{0,{content_indent}}})"
                body += self._blocks_sub(lines, j, e + 1, L, sub_prefix)
            parts.append(f'<li{self._attrs(s, e)}>{body}</li>')
        start_attr = ""
        if ordered:
            n = int(re.match(r"\d+", first.group(2)).group(0))
            if n != 1:
                start_attr = f' start="{n}"'
        tag = "ol" if ordered else "ul"
        return f'<{tag}{start_attr}{self._attrs(lo, hi - 1)}>' + "".join(parts) + f"</{tag}>"

    def _blocks_sub(self, lines, lo, hi, L, prefix) -> str:
        sub = [L(k) for k in range(len(lines))]
        return self._blocks([re.sub(prefix, "", s, count=1) if lo <= idx < hi else s for idx, s in enumerate(sub)], lo, hi)

    def _table(self, rows: list[str], start: int) -> str:
        def cells(row: str) -> list[str]:
            row = row.strip()
            if row.startswith("|"):
                row = row[1:]
            if row.endswith("|") and not row.endswith("\\|"):
                row = row[:-1]
            out, buf, in_code = [], [], False
            i = 0
            while i < len(row):
                c = row[i]
                if c == "\\" and i + 1 < len(row) and row[i + 1] == "|":
                    buf.append("|")
                    i += 2
                    continue
                if c == "`":
                    in_code = not in_code
                if c == "|" and not in_code:
                    out.append("".join(buf).strip())
                    buf = []
                else:
                    buf.append(c)
                i += 1
            out.append("".join(buf).strip())
            return out

        aligns = []
        for spec in cells(rows[1]):
            spec = spec.strip()
            aligns.append("center" if spec.startswith(":") and spec.endswith(":") else "right" if spec.endswith(":") else "")
        head = cells(rows[0])

        def td(tag, c, idx):
            al = aligns[idx] if idx < len(aligns) and aligns[idx] else ""
            css = [f"text-align:{al}"] if al else []
            if STARS_RE.match(c):  # 纯星级评分单元格（★★★★★）不折行，列宽随之撑开
                css.append("white-space:nowrap")
            style = f' style="{";".join(css)}"' if css else ""
            return f"<{tag}{style}>{self.inline(c)}</{tag}>"

        h = "".join(td("th", c, n) for n, c in enumerate(head))
        body = []
        for off, r in enumerate(rows[2:]):
            ln = start + 2 + off
            body.append(f'<tr{self._attrs(ln, ln)}>' + "".join(td("td", c, n) for n, c in enumerate(cells(r))) + "</tr>")
        return (
            f'<div class="table-wrap"{self._attrs(start, start + len(rows) - 1)}><table>'
            f'<thead><tr{self._attrs(start, start)}>{h}</tr></thead><tbody>{"".join(body)}</tbody></table></div>'
        )


def _indent(s: str) -> int:
    return len(s) - len(s.lstrip(" "))


def _list_kind(s: str) -> str:
    m = LIST_RE.match(s)
    return "ol" if m and m.group(2)[0].isdigit() else "ul"


def render(src: str, asset_base: str = "") -> tuple[str, list[dict]]:
    r = Renderer(asset_base)
    body = r.render(src)
    return body, r.headings
