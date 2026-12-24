// 专项分析工作台｜通用工具（api / send 沿用测评网站 util.js 的约定，写请求头改为 X-Workbench）

export async function api(path, opts = {}) {
  const r = await fetch(`/api/${path}`, { cache: "no-store", ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || `请求失败 (${r.status})`);
    err.status = r.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function send(path, body = {}, method = "POST") {
  return api(path, {
    method,
    headers: { "Content-Type": "application/json", "X-Workbench": "1" },
    body: method === "DELETE" ? undefined : JSON.stringify(body),
  });
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// 搜索键：Mac 是 ⌘F，Windows / Linux 是 Ctrl+F。Mac 上不认 Ctrl+F，那是输入框里光标右移一格的系统键
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || "");
export const FIND_KEY = IS_MAC ? "⌘F" : "Ctrl+F";
export const isFindKey = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f";

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function announce(msg) {
  const el = document.getElementById("sr-status");
  if (!el) return;
  el.textContent = "";
  requestAnimationFrame(() => { el.textContent = msg; });
}

let toastTimer;
export function toast(msg, kind = "") {
  let el = document.getElementById("wb-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "wb-toast";
    el.className = "wb-toast";
    el.setAttribute("role", "status");
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.dataset.kind = kind;
  el.hidden = false;
  // 用 popover 进入顶层，打开的模态弹窗也盖不住提示；每次重新弹出，保证排在最新弹窗之上
  if (typeof el.showPopover === "function") {
    el.setAttribute("popover", "manual");
    try { el.hidePopover(); } catch {}
    try { el.showPopover(); } catch {}
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
    try { el.hidePopover?.(); } catch {}
  }, kind === "error" ? 5200 : 2800);
  announce(msg);
}

export function relTime(ts) {
  const d = typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
  return d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}

// Agent 回复用的轻量 Markdown（标题、列表、代码块、表格、强调、链接、源码行号定位胶囊与原文引用）
const LOC_PIN_SVG = '<svg class="loc-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>';
function locPillHtml(label, start, end) {
  const s = Math.max(1, Number(start) || 1);
  const e = Math.max(s, Number(end) || s);
  const range = e > s ? `第 ${s}–${e} 行` : `第 ${s} 行`;
  const cleanLabel = String(label || range).trim() || range;
  return `<button type="button" class="ag-loc-pill" data-loc-start="${s}" data-loc-end="${e}" title="点击跳转到原文${range}">${LOC_PIN_SVG}<span>${esc(cleanLabel)}</span></button>`;
}

export function markdown(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const inline = (t) => {
    const stash = [];
    const keep = (h) => { stash.push(h); return `\u0000${stash.length - 1}\u0000`; };
    t = t.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`));
    // 本地 file:// 链接：含 #L7 / #L7-L12 转为可点击原文定位胶囊，去掉冗长路径（兼容未转义空格）
    // 兼容 Markdown 尖括号写法 [..](<file:///含空格的路径#L7>)
    t = t.replace(/\[([^\]]+)\]\(<(file:\/\/[^>\n]+)>\)|\[([^\]]+)\]\((file:\/\/[^)\n]+)\)/g, (_, l1, h1, l2, h2) => {
      const label = l1 ?? l2, href = h1 ?? h2;
      const m = href.match(/#L(\d+)(?:-L?(\d+))?/i);
      if (m) {
        const s = Number(m[1]);
        const e = m[2] ? Number(m[2]) : s;
        let show = label.trim();
        if (show.length > 36 && /\.md(?:#L\d+)?/i.test(show)) show = e > s ? `第 ${s}–${e} 行` : `第 ${s} 行`;
        return keep(locPillHtml(show, s, e));
      }
      let decoded = href;
      try { decoded = decodeURIComponent(href.replace(/^file:\/\//i, "")); } catch {}
      return keep(`<span class="ag-file-ref" title="${esc(decoded)}">${esc(label)}</span>`);
    });
    t = t.replace(/\[([^\]]+)\]\(<?(https?:[^)\s>]+)>?\)/g, (_, a, h) => keep(`<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(a)}</a>`));
    // 独立行号引用：第 7 行 / 第 12-18 行 / #L7-L12
    t = t.replace(/第\s*(\d{1,5})(?:\s*[-–—~～至]\s*(\d{1,5}))?\s*行/g, (m, s, e) => keep(locPillHtml(m.replace(/\s+/g, " ").trim(), s, e || s)));
    t = t.replace(/(?<![\w/#])#L(\d{1,5})(?:-L?(\d{1,5}))?\b/g, (_, s, e) => keep(locPillHtml(e ? `L${s}–${e}` : `L${s}`, s, e || s)));
    t = esc(t);
    t = t.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(?<![*\w])\*(?!\s)(.+?)(?<!\s)\*(?![*\w])/g, "<em>$1</em>");
    // 原文短语引用「…」：可点击在正文内定位并标黄（保留文字可选中）
    t = t.replace(/「([^「」\n\u0000]{2,120})」/g, (_, inner) => {
      const plain = inner.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
      if (plain.length < 2) return `「${inner}」`;
      return `<span class="ag-quote-ref" data-quote="${esc(plain)}" title="点击在原文中定位此句">「${inner}」</span>`;
    });
    return t.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[+n]);
  };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i += 1;
      out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { out.push(`<h${Math.min(6, h[1].length + 2)}>${inline(h[2])}</h${Math.min(6, h[1].length + 2)}>`); i += 1; continue; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const row = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = row(line);
      i += 2;
      const body = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(row(lines[i++]));
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const buf = [line];
    i += 1;
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*+]|\d+[.)])\s|>|\s*\|)/.test(lines[i])) buf.push(lines[i++]);
    out.push(`<p>${buf.map(inline).join("<br>")}</p>`);
  }
  return out.join("");
}

export const ICONS = {
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 14-7-5 14-2-6z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  panel: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
};
