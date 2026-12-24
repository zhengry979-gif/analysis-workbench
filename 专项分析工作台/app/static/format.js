// 选中文字改格式（v1.41）：稿件页选中一句或一段，加粗、斜体、下划线、改文字颜色，直接写回 md 原文。
// - 入口在 app.js 的划词浮条（阅读模式和编辑模式都有），快捷键 ⌘B / ⌘I / ⌘U。主稿、过程资料子页面、周报等稿件页共用。
// - 写法：加粗用 **…**；斜体用 <em>…</em>（中文紧挨着 *…* 时本站渲染器不认）；下划线用 <u>…</u>；
//   颜色用 <span style="color:#RRGGBB">…</span>。这些都在 mdrender.py 的行内白名单里，导出 HTML 也保留。
// - 定位：选区按「所在正文块」拆开，块内可见文字逐字对齐到 Markdown 原文（跳过 ** 、标签、链接网址、列表符号等标记），
//   只在选中文字两端插入或去掉标记，不重排整段；跨行、跨表格单元格时逐行逐格处理。
// - 同一格式「整段都已有」则去掉，否则补齐（和 Word 一样）。经 reports/<id>/block 写回（写入前自动快照，可在历史里回滚），
//   写回后保持选区，方便连着点几个格式。
import { api, send, toast } from "./util.js";

export const FORMAT_COLORS = [
  { name: "红", value: "#C0392B" },
  { name: "橙", value: "#C2581B" },
  { name: "绿", value: "#1E7B4F" },
  { name: "蓝", value: "#1B5FAA" },
  { name: "紫", value: "#6B46A8" },
  { name: "灰", value: "#7A808A" },
];

const FMT = {
  bold: { toggle: true, re: /(?<!\\)\*\*/g, open: "**", close: "**", label: "加粗" },
  italic: { re: /<(\/?)(?:em|i)(?:\s[^<>]*)?>/gi, open: "<em>", close: "</em>", label: "斜体" },
  underline: { re: /<(\/?)u(?:\s[^<>]*)?>/gi, open: "<u>", close: "</u>", label: "下划线" },
};
const SPAN_RE = /<span\b([^<>]*)>|<\/span\s*>/gi;
const colorOf = (attrs) => (/color\s*:\s*([^;"'>]+)/i.exec(attrs || "")?.[1] || "").trim() || null;
const spanOpen = (c) => `<span style="color:${c}">`;

let hooks = null;
let busy = false;

export function initFormat(h) {
  hooks = h;
}

// ---------------------------------------------------------------- 原文里哪些字符是「看得见的」
// 返回 Uint8Array：1 = 渲染后会成为正文文字，0 = 标记（行首列表符号、标签、** 、链接网址、转义反斜杠、表格竖线等）
export function visibleMask(src) {
  const m = new Uint8Array(src.length).fill(1);
  const hide = (s, e) => { for (let i = Math.max(0, s); i < Math.min(src.length, e); i++) m[i] = 0; };
  const each = (re, fn) => { re.lastIndex = 0; let x; while ((x = re.exec(src))) { fn(x); if (!x[0].length) re.lastIndex++; } };
  // 转义：反斜杠隐藏，被转义的字符保持可见且不再被当成标记
  const keep = new Uint8Array(src.length);
  each(/\\([\\`*_{}\[\]()#+\-.!|<>~])/g, (x) => { hide(x.index, x.index + 1); keep[x.index + 1] = 1; });
  // 行内代码：反引号隐藏，里面的字原样显示
  const code = new Uint8Array(src.length);
  each(/(`+)(.+?)\1/g, (x) => {
    hide(x.index, x.index + x[1].length);
    hide(x.index + x[0].length - x[1].length, x.index + x[0].length);
    for (let i = x.index; i < x.index + x[0].length; i++) code[i] = 1;
  });
  const free = (i) => !keep[i] && !code[i];
  // 行首：标题井号、引用、列表符号（可叠加）；表格行的竖线；表格分隔行
  each(/^[ \t]*(?:(?:#{1,6}|>|[-*+]|\d{1,4}[.)])[ \t]+|>)*/gm, (x) => hide(x.index, x.index + x[0].length));
  each(/^[ \t]*\|.*$/gm, (x) => {
    if (/^\s*\|?\s*:?-{2,}/.test(x[0]) && /^[\s|:\-]+$/.test(x[0])) return hide(x.index, x.index + x[0].length);
    for (let i = x.index; i < x.index + x[0].length; i++) if (src[i] === "|" && free(i)) m[i] = 0;
  });
  // 图片整段不出字；链接只留方括号里的文字；页内链接 [[#目标|文字]]
  each(/!\[[^\]]*\]\([^)]*\)/g, (x) => free(x.index) && hide(x.index, x.index + x[0].length));
  each(/\[\[#[^\]|\\]+(?:\\?\|)?(?=[^\]]*\]\])/g, (x) => {
    const lab = /\\?\|$/.test(x[0]);
    if (lab) hide(x.index, x.index + x[0].length);
    else { hide(x.index, x.index + 3); }
  });
  each(/\]\]/g, (x) => hide(x.index, x.index + 2));
  each(/\[(?=[^\]]*\]\([^)\s]+(?:\s+"[^"]*")?\))/g, (x) => free(x.index) && hide(x.index, x.index + 1));
  each(/\]\([^)\s]+(?:\s+"[^"]*")?\)/g, (x) => free(x.index) && hide(x.index, x.index + x[0].length));
  // 标签、强调与删除线符号
  each(/<\/?[a-zA-Z][^<>]*>/g, (x) => free(x.index) && hide(x.index, x.index + x[0].length));
  each(/\*+|~~/g, (x) => { for (let i = x.index; i < x.index + x[0].length; i++) if (free(i)) m[i] = 0; });
  return m;
}

// ---------------------------------------------------------------- 选区 → 正文块与块内文字位置
function hostOf(node, paper) {
  const el = node.nodeType === 1 ? node : node.parentElement;
  const h = el?.closest("[data-src-start]");
  return h && paper.contains(h) ? h : null;
}

function hostTextNodes(host, paper) {
  const out = [];
  const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (hostOf(n, paper) === host) out.push(n);
  return out;
}

// 返回 { segs: [{ idx, start, end, a, b }], start, end }；a/b 是块内渲染文字的偏移（已去掉两端空白），不能改时返回 null
export function formatTarget(range) {
  const paper = document.getElementById("paper");
  if (!paper || !range || range.collapsed) return null;
  const anc = range.commonAncestorContainer;
  if (!paper.contains(anc.nodeType === 1 ? anc : anc.parentElement)) return null;
  const all = [...paper.querySelectorAll("[data-src-start]")];
  const segs = [];
  for (let idx = 0; idx < all.length; idx++) {
    const host = all[idx];
    if (!range.intersectsNode(host)) continue;
    if (host.closest(".wb-diff-card, .wb-polish-bar, pre, .md-html, figure")) continue;
    let pos = 0, a = Infinity, b = -1, text = "";
    for (const t of hostTextNodes(host, paper)) {
      if (range.intersectsNode(t)) {
        const s = t === range.startContainer ? range.startOffset : 0;
        const e = t === range.endContainer ? range.endOffset : t.length;
        if (e > s) { a = Math.min(a, pos + s); b = Math.max(b, pos + e); }
      }
      pos += t.length;
      text += t.data;
    }
    if (b < 0) continue;
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    if (b <= a) continue;
    const start = Number(host.dataset.srcStart), end = Number(host.dataset.srcEnd || host.dataset.srcStart);
    if (!start) return null;
    segs.push({ idx, start, end, a, b, text });
  }
  if (!segs.length) return null;
  return { segs, start: Math.min(...segs.map((s) => s.start)), end: Math.max(...segs.map((s) => s.end)) };
}

// 选区的格式现状（只看页面，给按钮标「已加粗」等）
export function formatState(range) {
  const st = { bold: true, italic: true, underline: true, color: null, any: false };
  const paper = document.getElementById("paper");
  if (!paper || !range) return st;
  const w = document.createTreeWalker(range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement, NodeFilter.SHOW_TEXT);
  let colors = new Set();
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!range.intersectsNode(n) || !n.data.trim()) continue;
    const el = n.parentElement;
    st.any = true;
    if (!el.closest("strong, b")) st.bold = false;
    if (!el.closest("em, i")) st.italic = false;
    if (!el.closest("u")) st.underline = false;
    const c = el.closest("span[style*='color'], font[color]");
    colors.add(c && paper.contains(c) ? (colorOf(c.getAttribute("style")) || c.getAttribute("color") || "").toUpperCase() : "");
  }
  if (!st.any) return { bold: false, italic: false, underline: false, color: null, any: false };
  st.color = colors.size === 1 ? [...colors][0] || null : null;
  return st;
}

// ---------------------------------------------------------------- 渲染文字 ↔ 原文对齐
// 把块内渲染文字 [a,b) 对到原文 src 里的 [sa, sb)；对不上返回 null
export function alignRange(src, rendered, a, b) {
  const mask = visibleMask(src);
  const vis = [];
  for (let i = 0; i < src.length; i++) if (mask[i] && !/\s/.test(src[i])) vis.push(i);
  let p = 0, sa = -1, sb = -1;
  for (let r = 0; r < b; r++) {
    const c = rendered[r];
    if (/\s/.test(c)) continue;
    let skip = 0;
    while (p < vis.length && src[vis[p]] !== c && skip < 8) { p++; skip++; }
    if (p >= vis.length || src[vis[p]] !== c) return null;
    if (r >= a && sa < 0) sa = vis[p];
    if (r >= a) sb = vis[p] + 1;
    p++;
  }
  return sa < 0 ? null : { sa, sb, mask };
}

// 按「硬边界」切开：换行、表格竖线
function splitSegments(src, sa, sb, mask) {
  const out = [];
  let s = null;
  for (let i = sa; i <= sb; i++) {
    const hard = i === sb || src[i] === "\n" || (src[i] === "|" && !mask[i]);
    if (hard) {
      if (s !== null) out.push([s, i]);
      s = null;
    } else if (s === null) s = i;
  }
  // 每段收到第一个、最后一个可见字；落在行内代码里的边界挪到反引号外，转义字符连反斜杠一起
  const codes = [];
  const re = /(`+)(.+?)\1/g;
  let m;
  while ((m = re.exec(src))) codes.push([m.index, m.index + m[0].length]);
  return out.map(([x, y]) => {
    while (x < y && (!mask[x] || /\s/.test(src[x]))) x++;
    while (y > x && (!mask[y - 1] || /\s/.test(src[y - 1]))) y--;
    if (y <= x) return [x, y];
    for (const [cs, ce] of codes) {
      if (x > cs && x < ce) x = cs;
      if (y > cs && y < ce) y = ce;
    }
    if (x > 0 && src[x - 1] === "\\" && !mask[x - 1]) x--;
    return [x, y];
  }).filter(([x, y]) => y > x);
}

// ---------------------------------------------------------------- 在一行里加或去掉一种格式
function tokens(line, f) {
  const out = [];
  if (f === "color") {
    const stack = [];
    SPAN_RE.lastIndex = 0;
    let x;
    while ((x = SPAN_RE.exec(line))) {
      if (x[0][1] === "/") {
        const top = stack.pop();
        out.push({ s: x.index, e: x.index + x[0].length, open: false, color: top?.color ?? null, pair: top });
      } else {
        const t = { s: x.index, e: x.index + x[0].length, open: true, color: colorOf(x[1]) };
        stack.push(t);
        out.push(t);
      }
    }
    return out;
  }
  const d = FMT[f];
  d.re.lastIndex = 0;
  let x, on = false;
  const mask = visibleMask(line);
  while ((x = d.re.exec(line))) {
    if (mask[x.index]) continue; // 被转义或在行内代码里
    if (d.toggle) { on = !on; out.push({ s: x.index, e: x.index + x[0].length, open: on }); }
    else out.push({ s: x.index, e: x.index + x[0].length, open: x[1] !== "/" });
  }
  return out;
}

// 位置 pos 处（之前的标记都算上）的状态：普通格式返回层数，颜色返回颜色栈
function stateAt(toks, pos, f) {
  if (f === "color") {
    const st = [];
    for (const t of toks) {
      if (t.e > pos) break;
      if (t.open) st.push(t);
      else st.pop();
    }
    return st;
  }
  let d = 0;
  for (const t of toks) {
    if (t.e > pos) break;
    d += t.open ? 1 : -1;
  }
  return Math.max(0, d);
}

// 对一行的 [x,y) 加格式（on=true）、去格式（on=false）或改颜色（f="color"，color=null 表示去掉颜色）
export function applyToLine(line, x, y, f, on, color = null) {
  const toks = tokens(line, f);
  const inner = toks.filter((t) => t.s >= x && t.e <= y);
  if (f === "color") {
    const around = [...stateAt(toks, x, f), ...stateAt(toks, y, f)];
    if (around.some((t) => !t.color) || inner.some((t) => (t.open ? !t.color : !t.pair?.color))) {
      throw new Error("这里的文字套着其他 <span> 标签，请用块源码编辑改颜色");
    }
  }
  let mid = "";
  for (let i = x; i < y; i++) {
    const t = inner.find((k) => k.s === i);
    if (t) { i = t.e - 1; continue; }
    mid += line[i];
  }
  let left = "", right = "";
  if (f === "color") {
    const sx = stateAt(toks, x, f), sy = stateAt(toks, y, f);
    left = "</span>".repeat(sx.length) + (color ? spanOpen(color) : "");
    right = (color ? "</span>" : "") + sy.map((t) => spanOpen(t.color)).join("");
  } else {
    const d = FMT[f];
    const inX = stateAt(toks, x, f) > 0, inY = stateAt(toks, y, f) > 0;
    if (on) {
      left = inX ? "" : d.open;
      right = inY ? "" : d.close;
    } else {
      left = inX ? d.close : "";
      right = inY ? d.open : "";
    }
  }
  return tidy(line.slice(0, x) + left + mid + right + line.slice(y), f);
}

// 去掉中间没有正文文字的「开-关」「关-开」成对标记（颜色只合并同色）
function tidy(line, f) {
  for (let guard = 0; guard < 20; guard++) {
    const toks = tokens(line, f);
    const mask = visibleMask(line);
    // 表格竖线是单元格边界，两边的标记不能合并
    const empty = (s, e) => { for (let i = s; i < e; i++) if ((mask[i] && !/\s/.test(line[i])) || line[i] === "|") return false; return true; };
    let hit = null;
    for (let k = 0; k + 1 < toks.length && !hit; k++) {
      const p = toks[k], q = toks[k + 1];
      if (p.open === q.open || !empty(p.e, q.s)) continue;
      if (f === "color") {
        if (p.open && q.pair === p) hit = [p, q];
        else if (!p.open && q.open && p.color && p.color === q.color && p.pair) hit = [p, q];
      } else hit = [p, q];
    }
    if (!hit) return line;
    const [p, q] = hit;
    line = line.slice(0, p.s) + line.slice(p.e, q.s) + line.slice(q.e);
  }
  return line;
}

// 选中的可见字是不是全都已有这种格式
function allIn(src, segs, f) {
  for (const [x, y, ls] of segs) {
    const line = src.slice(ls, src.indexOf("\n", ls) < 0 ? src.length : src.indexOf("\n", ls));
    const toks = tokens(line, f);
    const mask = visibleMask(line);
    for (let i = x - ls; i < y - ls; i++) {
      if (!mask[i] || /\s/.test(line[i])) continue;
      if (!(stateAt(toks, i, f) > 0)) return false;
    }
  }
  return true;
}

// 对整块原文做一次格式修改；segs 是块内 [sa,sb) 的列表（相对 src）
export function applyFormatToSource(src, ranges, f, color = null) {
  // 切成「行 + 行内区间」
  const parts = [];
  for (const { sa, sb, mask } of ranges) {
    for (const [x, y] of splitSegments(src, sa, sb, mask)) {
      const ls = src.lastIndexOf("\n", x - 1) + 1;
      parts.push([x, y, ls]);
    }
  }
  if (!parts.length) return { src, on: false };
  const on = f === "color" ? true : !allIn(src, parts, f);
  // 从后往前改，前面的位置不受影响
  parts.sort((p, q) => q[0] - p[0]);
  let out = src;
  for (const [x, y, ls] of parts) {
    const le = out.indexOf("\n", ls) < 0 ? out.length : out.indexOf("\n", ls);
    const line = out.slice(ls, le);
    out = out.slice(0, ls) + applyToLine(line, x - ls, y - ls, f, on, color) + out.slice(le);
  }
  return { src: out, on };
}

// ---------------------------------------------------------------- 入口
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runFormat(target, f, color = null) {
  const { state, refreshDoc, reselect } = hooks || {};
  const r = state?.report, doc = state?.doc;
  if (!target || !r || !doc?.editable || doc.ext !== "md") return;
  if (busy) return toast("上一个格式还在写入，请稍等");
  busy = true;
  try {
    if (state.editing && document.activeElement?.closest?.("#paper")) {
      document.activeElement.blur();
      await sleep(450);
    }
    const fileQ = doc.is_latest ? "" : `&file=${encodeURIComponent(doc.file)}`;
    const blk = await api(`reports/${r.id}/block?start=${target.start}&end=${target.end}${fileQ}`);
    const src = blk.source;
    const lineOff = [0];
    for (let i = 0; i < src.length; i++) if (src[i] === "\n") lineOff.push(i + 1);
    const ranges = [];
    for (const s of target.segs) {
      const a0 = lineOff[s.start - target.start];
      const b0 = s.end - target.start + 1 < lineOff.length ? lineOff[s.end - target.start + 1] - 1 : src.length;
      if (a0 === undefined) throw new Error("稿件行号变了，请刷新后再试");
      const piece = src.slice(a0, b0);
      const al = alignRange(piece, s.text, s.a, s.b);
      if (!al) throw new Error("这处文字没能对上原文（可能含特殊写法），请用块源码编辑改格式");
      ranges.push({ sa: a0 + al.sa, sb: a0 + al.sb, mask: visibleMask(src) });
    }
    const { src: next, on } = applyFormatToSource(src, ranges, f, color);
    if (next === src) return;
    const res = await send(`reports/${r.id}/block`, { file: doc.file, sha: blk.sha, start: target.start, end: target.end, source: next });
    if (!res.changed) return;
    await refreshDoc({ quiet: true });
    reselect?.(target);
    if (f === "color") toast(color ? "已改文字颜色" : "已去掉文字颜色", "ok");
    else toast(`${on ? "已" : "已取消"}${FMT[f].label}`, "ok");
  } catch (e) {
    if (e?.status === 409) toast("稿件刚被改过，这次没有写入。请重新选中再试", "error");
    else toast(e?.message ? `格式没有改成：${e.message}` : "格式没有改成", "error");
  } finally {
    busy = false;
  }
}

// 写回后按原来的块和文字位置重新选中
export function restoreSelection(target) {
  const paper = document.getElementById("paper");
  if (!paper || !target?.segs?.length) return null;
  const all = [...paper.querySelectorAll("[data-src-start]")];
  const pick = (seg, off, isEnd) => {
    const host = all[seg.idx];
    if (!host) return null;
    let pos = 0, last = null;
    for (const t of hostTextNodes(host, paper)) {
      if (off < pos + t.length || (isEnd && off === pos + t.length)) return [t, off - pos];
      pos += t.length;
      last = t;
    }
    return last ? [last, last.length] : null;
  };
  const s = pick(target.segs[0], target.segs[0].a, false);
  const last = target.segs[target.segs.length - 1];
  const e = pick(last, last.b, true);
  if (!s || !e) return null;
  const range = document.createRange();
  try {
    range.setStart(s[0], s[1]);
    range.setEnd(e[0], e[1]);
  } catch { return null; }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

// ---------------------------------------------------------------- 浮条里的按钮
const ICON = {
  bold: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.5h4.2a2.8 2.8 0 0 1 0 5.6H4.5zM4.5 8.1h4.9a2.7 2.7 0 0 1 0 5.4H4.5z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  italic: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 2.5h6M3.5 13.5h6M9.7 2.5 6.3 13.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  underline: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.5v4.8a3.5 3.5 0 0 0 7 0V2.5M3.5 14h9" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  color: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 11 8 2.5 11.8 11M5.6 8h4.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const KEY = { bold: "⌘B", italic: "⌘I", underline: "⌘U" };

export function formatButtonsHtml(st) {
  const b = (f) => `<button type="button" class="wb-fmt-btn" data-sel-act="fmt-${f}" aria-pressed="${st[f] ? "true" : "false"}" title="${FMT[f].label} ${KEY[f]}">${ICON[f]}</button>`;
  const cur = st.color || "";
  return `<span class="wb-fmt" role="group" aria-label="文字格式">${b("bold")}${b("italic")}${b("underline")}`
    + `<button type="button" class="wb-fmt-btn" data-sel-act="fmt-color" aria-haspopup="true" title="文字颜色">${ICON.color}<i class="wb-fmt-bar" style="background:${cur || "currentColor"}"></i></button></span>`;
}

export function colorMenuHtml(st) {
  const cur = (st.color || "").toUpperCase();
  return FORMAT_COLORS.map((c) => `<button type="button" class="wb-fmt-sw" data-sel-act="fmt-color-set" data-color="${c.value}" title="${c.name}" aria-pressed="${cur === c.value ? "true" : "false"}" style="--sw:${c.value}"></button>`).join("")
    + `<span class="sep" aria-hidden="true"></span><button type="button" class="wb-fmt-clear" data-sel-act="fmt-color-set" data-color="">去掉颜色</button>`;
}
