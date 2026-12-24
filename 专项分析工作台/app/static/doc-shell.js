// 一站式分析工作台｜稿件页的 Word 式外壳（v1.55，2026-12-22）
// 本人选了「风格 B」稿件页那张样稿，这里把稿件页排成它的样子：
//   标题栏    报告标签（当前这份后面跟版本和是否已保存）、居中的稿内搜索（⌘F）、明暗、重启
//   功能区    「开始 / 审阅 / 过程资料 / 发布」四页。原来工具条和「更多」菜单里的按钮都在这里，没有另写一套逻辑：
//             已有的按钮（id 不变）直接搬进来，「更多」菜单里的项由功能区按钮代点
//   左侧      导航窗格：标题（目录）/ 对话（rail.js）/ 改动（待审修订 + 最近写入）
//   右侧      Agent 窗格：不再是浮动胶囊，固定在右边，拖中间的缝改宽度。胶囊仍用在过程资料子页面里
//   底部      状态栏在 fluent.js
// app.js 画完页面后调用 mountDocShell(hooks)，离开时 unmountDocShell()。样式在 doc-shell.css，只在 body.dsh 下生效。
import { api, send, esc, toast } from "./util.js";
import { runFormat, colorMenuHtml } from "./format.js";

const LS_TAB = "wb.ribbon.tab";
const LS_NAV = "wb.nav.pivot";
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

const I = (d, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  undo: I('<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  bold: I('<path d="M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z"/>', 1.9),
  italic: I('<path d="M11 4h7M6 20h7M14.5 4l-5 16"/>'),
  underline: I('<path d="M7 4v7a5 5 0 0 0 10 0V4M5 21h14"/>'),
  chev: I('<path d="m6 9 6 6 6-6"/>'),
  chat: I('<path d="M4 4h16v12H10l-4 4v-4H4z"/>'),
  check: I('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 1.8),
  close: I('<path d="M6 6l12 12M18 6 6 18"/>', 1.5),
  search: I('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  up: I('<path d="m6 15 6-6 6 6"/>'),
  deep: I('<path d="M12 3 4 6v6c0 5 3.5 7.6 8 9 4.5-1.4 8-4 8-9V6z"/><path d="M12 8v5M12 16h.01"/>'),
  history: I('<path d="M3.5 12a8.5 8.5 0 1 0 2.7-6.2L3.5 8.3"/><path d="M3.5 4v4.3h4.3M12 7.5V12l3 2"/>'),
  code: I('<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>'),
  copy: I('<rect x="8" y="8" width="12" height="12" rx="1.5"/><path d="M16 8V4H4v12h4"/>'),
  print: I('<path d="M7 8V3h10v5M7 17H4V9h16v8h-3"/><path d="M7 14h10v7H7z"/>'),
  finder: I('<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v8.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/>'),
  open: I('<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v6H4V6h6"/>'),
  plus: I('<path d="M12 5v14M5 12h14"/>'),
};

const STYLES = [
  { level: 0, name: "正文" },
  { level: 2, name: "一级标题" },
  { level: 3, name: "二级标题" },
  { level: 4, name: "三级标题" },
  { level: 5, name: "四级标题" },
];

let cur = null;

export const docShellActive = () => Boolean(cur);

// 标签栏每次重绘都会清掉里面的东西：版本和保存状态挂在当前标签后面，重绘前取出来、画完放回去（app.js renderTabs 调用）
export function keepTitleMeta(nav) {
  const el = nav.querySelector(".dsh-meta");
  el?.remove();
  return el;
}
export function placeTitleMeta(nav, el) {
  if (el) nav.querySelector(".wb-tab.active > a")?.after(el);
}

// ---------------------------------------------------------------- 挂载
// h：{ state, report, doc, readSelection, toggleToc, setAgentOpen, jumpRevision, setRevCursor, refreshDoc }
export function mountDocShell(h) {
  unmountDocShell();
  const ac = new AbortController();
  cur = { h, ac, dispose: [], block: null, sel: null, undo: null, hist: null };
  document.body.classList.add("dsh");
  buildTitle();
  buildRibbon();
  buildNav();
  buildAgent();
  watchPaper();
  const on = (t, ev, fn, opt) => t.addEventListener(ev, fn, { signal: ac.signal, ...(opt || {}) });
  on(document, "selectionchange", onSelection);
  on(window, "keydown", onKeydown, { capture: true });
  onSelection();
}

export function unmountDocShell() {
  if (!cur) return;
  cur.ac.abort();
  cur.dispose.forEach((f) => { try { f(); } catch {} });
  clearFind();
  document.querySelectorAll(".dsh-pop").forEach((x) => x.remove());
  document.body.classList.remove("dsh");
  cur = null;
}

// 快照原因是后端写的短标记，这里换成人话
const why = (s) => {
  const x = String(s || "写入");
  const m = /^(改字|块源码) L(\d+)-(\d+)$/.exec(x);
  if (m) return `改了第 ${m[2]}${m[3] !== m[2] ? `–${m[3]}` : ""} 行`;
  if (x.startsWith("回滚到")) return "撤销或回滚";
  if (x.startsWith("Agent 写入")) return "Agent 改稿";
  if (x.startsWith("外部 / Agent")) return "Agent 或其他程序改稿";
  return x;
};
const editable = () => Boolean(cur?.h.state.doc?.editable && cur.h.state.doc.ext === "md");
const fileQ = (lead) => { const d = cur.h.state.doc; return d.is_latest ? "" : `${lead}file=${encodeURIComponent(d.file)}`; };

// ---------------------------------------------------------------- 标题栏：版本、保存状态、稿内搜索
function buildTitle() {
  const { h } = cur;
  const nav = document.getElementById("wb-tabs");
  const meta = document.createElement("span");
  meta.className = "dsh-meta";
  const ver = document.getElementById("btn-version");
  if (h.doc.proc) {
    // 过程资料没有版本，写明正在看的是哪份、点一下回主稿
    ver?.remove();
    meta.insertAdjacentHTML("beforeend", `<a class="dsh-back" href="#/r/${encodeURIComponent(h.report.id)}">过程资料：${esc(h.doc.proc)}，回到主稿</a>`);
  } else if (ver) meta.append(ver);
  const verMenu = document.getElementById("wb-version-menu");
  if (verMenu) { verMenu.classList.add("dsh-pop"); document.body.append(verMenu); }
  const chip = document.querySelector(".wb-title .pr-chip");
  if (h.doc.ext === "md") meta.insertAdjacentHTML("beforeend", `<span class="dsh-save">${h.doc.editable ? "已保存" : "只读"}</span>`);
  if (chip?.title && !h.doc.editable) meta.querySelector(".dsh-save")?.setAttribute("title", chip.title);
  placeTitleMeta(nav, meta);

  if (!document.getElementById("paper")) return;
  const box = document.createElement("div");
  box.className = "dsh-find";
  box.setAttribute("role", "search");
  box.innerHTML = `<input type="text" placeholder="在稿件中搜索（⌘F）" aria-label="在稿件中搜索" autocomplete="off" spellcheck="false">
    <span class="dsh-find-n" aria-live="polite" hidden></span>
    <button type="button" data-find="-1" aria-label="上一处" title="上一处（Shift+Enter）" hidden>${IC.up}</button>
    <button type="button" data-find="1" aria-label="下一处" title="下一处（Enter）" hidden>${IC.chev}</button>
    <button type="button" data-find="x" aria-label="清空搜索" title="清空（Esc）" hidden>${IC.close}</button>
    <span class="dsh-find-ic">${IC.search}</span>`;
  nav.after(box);
  const input = box.querySelector("input");
  cur.find = { box, input, hits: [], i: -1, t: 0 };
  input.addEventListener("input", () => { clearTimeout(cur?.find.t); cur.find.t = setTimeout(() => runFind(true), 120); });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); input.value = ""; runFind(); input.blur(); }
  });
  box.addEventListener("click", (e) => {
    const k = e.target.closest("[data-find]")?.dataset.find;
    if (!k) return;
    if (k === "x") { input.value = ""; runFind(); input.focus(); }
    else stepFind(Number(k));
  });
}

function clearFind() {
  globalThis.CSS?.highlights?.delete("dsh-find");
  globalThis.CSS?.highlights?.delete("dsh-find-cur");
}

function runFind(jump = false) {
  const f = cur?.find;
  const paper = document.getElementById("paper");
  if (!f || !paper) return;
  const q = f.input.value.trim().toLowerCase();
  f.hits = [];
  f.i = -1;
  clearFind();
  if (q) {
    // 同一个正文块里的文字连起来找：加粗、链接把一句话切成几段也能搜到
    const BLOCK = "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, pre, figcaption";
    const groups = new Map();
    const w = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (!n.data || el.closest("[hidden], textarea, script, style, .wb-diff-bar")) continue;
      const host = el.closest(BLOCK) || paper;
      if (!groups.has(host)) groups.set(host, []);
      groups.get(host).push(n);
    }
    for (const nodes of groups.values()) {
      const text = nodes.map((n) => n.data).join("").toLowerCase();
      for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + q.length)) {
        const r = document.createRange();
        let pos = 0;
        let ok = 0;
        for (const n of nodes) {
          const end = pos + n.data.length;
          if (at >= pos && at < end) { r.setStart(n, at - pos); ok++; }
          if (at + q.length > pos && at + q.length <= end) { r.setEnd(n, at + q.length - pos); ok++; break; }
          pos = end;
        }
        if (ok === 2) f.hits.push(r);
      }
    }
    if (f.hits.length && CSS.highlights) CSS.highlights.set("dsh-find", new Highlight(...f.hits));
  }
  f.box.classList.toggle("has-q", Boolean(q));
  f.box.querySelectorAll("[data-find]").forEach((b) => { b.hidden = !q; });
  if (jump && f.hits.length) {
    // 从当前视野往下的第一处开始
    const i = f.hits.findIndex((r) => r.getBoundingClientRect().top > 140);
    gotoHit(i < 0 ? 0 : i);
  } else paintFind();
}

function paintFind() {
  const f = cur.find;
  const n = f.box.querySelector(".dsh-find-n");
  n.hidden = !f.input.value.trim();
  n.textContent = f.hits.length ? `${f.i + 1}/${f.hits.length}` : "没有找到";
}

function gotoHit(i) {
  const f = cur.find;
  f.i = i;
  const r = f.hits[i];
  if (CSS.highlights) CSS.highlights.set("dsh-find-cur", new Highlight(r));
  else { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  const sc = document.querySelector(".wb-shell > .wb-doc");
  const b = r.getBoundingClientRect();
  const v = sc.getBoundingClientRect();
  if (b.top < v.top + 40 || b.bottom > v.bottom - 40) sc.scrollTop += b.top - v.top - v.height * 0.35;
  paintFind();
}

function stepFind(d) {
  const f = cur?.find;
  if (!f) return;
  clearTimeout(f.t);
  if (!f.hits.length) runFind();
  if (!f.hits.length) return;
  gotoHit((((f.i < 0 ? (d > 0 ? -1 : 0) : f.i) + d) % f.hits.length + f.hits.length) % f.hits.length);
}

// ---------------------------------------------------------------- 功能区
function buildRibbon() {
  const { h } = cur;
  const { doc, report } = h;
  const bar = document.querySelector(".wb-toolbar");
  const tools = bar.querySelector(".wb-tools");
  const md = doc.ext === "md";
  const main = !doc.proc;
  const TABS = [["home", "开始"], ["review", "审阅"], ...(document.getElementById("btn-subpage") && main ? [["proc", "过程资料"]] : []), ["publish", "发布"]];
  const el = document.createElement("div");
  el.className = "dsh-ribbon";
  el.innerHTML = `
    <div class="dsh-tabs" role="tablist" aria-label="功能区">${TABS.map(([k, n]) => `<button type="button" role="tab" data-rtab="${k}" aria-selected="false">${n}<i class="dsh-tab-n" hidden></i></button>`).join("")}</div>
    <div class="dsh-cmds" role="toolbar" aria-label="稿件工具"><div class="dsh-left"></div><div class="dsh-right"></div></div>`;
  const old = bar.querySelector(".wb-toolbar-inner"); // 按钮都搬走以后再删
  old.before(el);
  const left = el.querySelector(".dsh-left");
  const right = el.querySelector(".dsh-right");

  const put = (node, tabs, label) => {
    if (!node) return null;
    node.dataset.in = tabs;
    if (label) { node.classList.add("dsh-btn"); node.dataset.label = label; }
    left.append(node);
    return node;
  };
  const sep = (tabs) => { const s = document.createElement("span"); s.className = "dsh-sep"; s.dataset.in = tabs; s.setAttribute("aria-hidden", "true"); left.append(s); };
  const make = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const btn = (attrs, icon, label, title) => make(`<button type="button" class="dsh-btn${label ? "" : " is-ic"}" ${attrs} ${label ? `data-label="${label}"` : `aria-label="${esc(title)}"`} title="${esc(title)}">${icon}</button>`);
  // 「更多」菜单里已有的项：功能区按钮只代点它，能不能用跟着原来的项走
  const proxy = (id, tabs, icon, label, title) => {
    const src = document.getElementById(id);
    if (!src) return;
    const b = put(btn(`data-proxy="${id}"`, icon, label, title), tabs);
    b.disabled = src.disabled;
    b.addEventListener("click", () => src.click());
  };

  if (md) {
    const ro = doc.editable ? "" : "disabled";
    put(btn(`data-cmd="undo" ${ro}`, IC.undo, "", "撤销上一次写入（回到写入前的快照）"), "home");
    sep("home");
    put(make(`<button type="button" class="dsh-style" data-cmd="style" ${ro} aria-haspopup="menu" title="段落样式：先点一下要改的那一段"><span>正文</span>${IC.chev}</button>`), "home");
    sep("home");
    put(btn('data-cmd="bold" disabled', IC.bold, "", "加粗（⌘B）"), "home");
    put(btn('data-cmd="italic" disabled', IC.italic, "", "斜体（⌘I）"), "home");
    put(btn('data-cmd="underline" disabled', IC.underline, "", "下划线（⌘U）"), "home");
    put(btn('data-cmd="color" aria-haspopup="menu" disabled', '<span class="dsh-a" aria-hidden="true">A<i></i></span>', "", "文字颜色"), "home");
    sep("home");
    put(document.getElementById("btn-edit"), "home", "编辑");
  }
  put(document.getElementById("btn-numbering"), "home review", "序号");
  if (main) {
    put(document.getElementById("btn-review"), "home review", "送审");
    put(document.getElementById("btn-review-status"), "home review");
    if (document.getElementById("btn-review")) proxy("btn-review-deep", "review", IC.deep, "深度送审", "深度送审：GPT Sol 用最高一档思考强度审，通常 10 分钟以上");
  }
  put(document.getElementById("btn-wecom"), "home publish", "在线文档");
  put(document.getElementById("wecom-open"), "home publish");
  if (main) put(document.getElementById("btn-subpage"), "home", "过程资料");
  if (md && doc.editable) {
    sep("review");
    put(btn('data-cmd="rev-prev" disabled', IC.up, "", "上一处修订（⌥↑）"), "review");
    put(btn('data-cmd="rev-next" disabled', IC.chev, "", "下一处修订（⌥↓）"), "review");
    put(btn('data-cmd="rev-accept" disabled', IC.check, "全部接受", "保留 Agent 的全部修改"), "review");
    put(btn('data-cmd="rev-reject" disabled', IC.close, "全部拒绝", "全部恢复成修改前"), "review");
  }
  if (md) {
    sep("review");
    proxy("btn-history", "review", IC.history, "历史快照", "每次写入前的快照，可查看、回滚");
    proxy("btn-fullsrc", "review", IC.code, "全文源码", "直接改整篇 Markdown");
  }
  if (main) {
    put(make('<div class="dsh-procs"></div>'), "proc");
    sep("publish");
    if (md) proxy("btn-saveas", "publish", IC.copy, document.getElementById("btn-saveas")?.querySelector("span")?.textContent || "另存新版本", "复制成下一个版本，之后的编辑都写进新版本");
  }
  if (md) proxy("btn-print", "publish", IC.print, "打印 / 导出 PDF", "打印或存成 PDF（⌘P）");
  sep("publish");
  proxy("btn-reveal", "publish", IC.finder, "在访达中显示", "打开这份稿子所在的文件夹");
  proxy("btn-antigravity", "publish", IC.open, "在 Antigravity 打开", "用 Antigravity 打开项目目录");

  // 右侧：Agent 开关 + 这份稿子的收尾操作（定稿 / 重新打开）
  const ag = document.getElementById("btn-agent-toggle");
  ag.classList.add("dsh-btn");
  ag.dataset.label = "Agent";
  ag.innerHTML = IC.chat;
  right.append(ag);
  const fin = main ? tools.querySelector("#btn-finalize, #btn-pr-final, #btn-pr-reopen") : null;
  if (fin) {
    right.insertAdjacentHTML("beforeend", '<span class="dsh-sep" aria-hidden="true"></span>');
    if (fin.id !== "btn-pr-reopen") fin.innerHTML = `${IC.check}<span>定稿</span>`;
    fin.classList.add("dsh-final");
    right.append(fin);
  }
  old.remove();
  cur.rib = { el, left, right };

  el.querySelector(".dsh-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-rtab]"); if (b) setTab(b.dataset.rtab); });
  el.querySelector(".dsh-tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const all = [...el.querySelectorAll("[data-rtab]")];
    const n = all[(all.indexOf(document.activeElement) + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length];
    n.focus();
    setTab(n.dataset.rtab);
  });
  // 点功能区按钮不丢正文里的选区
  el.addEventListener("mousedown", (e) => { if (e.target.closest("[data-cmd]")) e.preventDefault(); });
  el.addEventListener("click", onCmd);
  setTab(TABS.some(([k]) => k === lsGet(LS_TAB)) ? lsGet(LS_TAB) : "home");
}

function setTab(k) {
  const { el, left } = cur.rib;
  lsSet(LS_TAB, k);
  el.querySelectorAll("[data-rtab]").forEach((b) => {
    const on = b.dataset.rtab === k;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
  });
  for (const n of left.children) n.classList.toggle("is-off", !n.dataset.in.split(" ").includes(k));
  // 分隔线前后没有东西时不画
  let seen = false;
  const shown = [...left.children].filter((n) => !n.classList.contains("is-off"));
  shown.forEach((n, i) => {
    if (!n.classList.contains("dsh-sep")) { seen = true; return; }
    const next = shown.slice(i + 1).some((x) => !x.classList.contains("dsh-sep"));
    if (!seen || !next) n.classList.add("is-off");
    seen = false;
  });
  if (k === "proc") paintProcs();
}

// 「过程资料」页：已有的几份直接排开，点了开子页面；新建、添加已有文件仍用原来的菜单
async function paintProcs() {
  const me = cur;
  const box = me.rib.left.querySelector(".dsh-procs");
  if (!box) return;
  const draw = (list) => {
    box.innerHTML = `${list.map((p) => `<button type="button" class="dsh-btn is-file" data-proc-file="${esc(p.file)}" title="${esc(p.file)}">${IC.finder}<span>${esc(p.name)}</span></button>`).join("")}
      ${list.length ? '<span class="dsh-sep" aria-hidden="true"></span>' : ""}
      <button type="button" class="dsh-btn" data-proc-menu data-label="新建或添加" title="新建一份过程资料，或把专项目录里已有的 md 加进来">${IC.plus}</button>`;
  };
  draw(me.h.report.proc || []);
  try {
    const { report } = await api(`reports/${me.h.report.id}`);
    if (cur === me) draw(report.proc || []);
  } catch {}
}

// ---------------------------------------------------------------- 命令
async function onCmd(e) {
  const pf = e.target.closest("[data-proc-file]");
  if (pf) return cur.h.openProc(pf.dataset.procFile);
  if (e.target.closest("[data-proc-menu]")) {
    // 菜单按 #btn-subpage 的位置弹出；这一页里它没显示，改按现在点的按钮定位
    const r = e.target.closest("[data-proc-menu]").getBoundingClientRect();
    const menu = document.getElementById("wb-sub-menu");
    if (!menu) return;
    menu.showPopover();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.left = `${Math.max(12, Math.min(innerWidth - 292, r.left))}px`;
    return;
  }
  const b = e.target.closest("[data-cmd]");
  if (!b || b.disabled) return;
  const k = b.dataset.cmd;
  if (k === "undo") return undo(b);
  if (k === "style") return openStyle(b);
  if (k === "color") return openColor(b);
  if (k === "rev-prev") return cur.h.jumpRevision(-1);
  if (k === "rev-next") return cur.h.jumpRevision(1);
  if (k === "rev-accept") return document.getElementById("btn-diff-all-after")?.click();
  if (k === "rev-reject") return document.getElementById("btn-diff-all-before")?.click();
  if (cur.sel?.fmt) runFormat(cur.sel.fmt, k);
}

// 撤销：回到最近一次写入前的快照；连着点就一步步往前退。回滚本身后端也会先存快照，所以撤错了能在历史里找回来
async function undo(b) {
  const me = cur;
  const { state, report, refreshDoc } = me.h;
  if (!editable() || b.disabled) return;
  b.disabled = true;
  try {
    await settleEdit();
    const { history } = await api(`reports/${report.id}/history?file=${encodeURIComponent(state.doc.file)}`);
    let i = 0;
    if (me.undo && me.undo.sha === state.doc.sha) i = history.findIndex((x) => x.snapshot === me.undo.snapshot) + 1;
    const hit = history[i];
    if (!hit) return toast("没有更早的写入可以撤销了");
    await send(`reports/${report.id}/rollback`, { file: state.doc.file, snapshot: hit.snapshot });
    await refreshDoc({ quiet: true });
    if (cur !== me) return;
    me.undo = { snapshot: hit.snapshot, sha: state.doc.sha };
    toast(`已撤销：${why(hit.reason)}`, "ok");
  } catch (e) {
    toast(e.message, "error");
  } finally {
    b.disabled = false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 编辑模式里正在改的那一段先写回去（离开该段就会写），再做别的写入
async function settleEdit() {
  if (cur.h.state.editing && document.activeElement?.closest?.("#paper")) {
    document.activeElement.blur();
    await sleep(500);
  }
}

// ---- 弹出菜单（样式、颜色共用）
function popMenu(anchor, html, onPick, width = 0) {
  document.querySelector(".dsh-pop.is-tmp")?.remove();
  const m = document.createElement("div");
  m.className = "wb-menu dsh-pop is-tmp";
  m.setAttribute("popover", "auto");
  m.setAttribute("role", "menu");
  m.innerHTML = html;
  document.body.append(m);
  m.addEventListener("mousedown", (e) => e.preventDefault());
  m.addEventListener("toggle", (e) => { if (e.newState === "closed") m.remove(); });
  m.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    m.hidePopover();
    onPick(b);
  });
  m.showPopover();
  if (width) m.style.width = `${width}px`;
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.left = `${Math.max(12, Math.min(innerWidth - m.offsetWidth - 12, r.left))}px`;
  return m;
}

function openColor(b) {
  const sel = cur.sel;
  if (!sel?.fmt) return;
  popMenu(b, `<div class="dsh-colors">${colorMenuHtml(sel.fmtState || {})}</div>`, (x) => runFormat(sel.fmt, "color", x.dataset.color || null)).classList.add("is-colors");
}

// ---- 段落样式：当前段是正文还是第几级标题；改的是这一段 md 前面的 #
function blockInfo(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const host = el?.closest?.("#paper [data-src-start]");
  if (!host || host.closest(".wb-diff-card")) return null;
  const tag = host.tagName;
  const m = /^H([1-6])$/.exec(tag);
  const b = { start: Number(host.dataset.srcStart), end: Number(host.dataset.srcEnd || host.dataset.srcStart), level: 0, name: "正文", ok: true };
  if (m) {
    b.level = Number(m[1]);
    b.name = b.level === 1 ? "大标题" : STYLES.find((s) => s.level === b.level)?.name || "标题";
    b.ok = b.level > 1 && b.level < 6;
  } else if (tag !== "P" || host.closest("li, td, th, blockquote")) {
    b.ok = false;
    b.name = host.closest("td, th, table") || host.querySelector("table") ? "表格" : host.closest("li, ul, ol") ? "列表" : host.closest("blockquote") ? "引用" : /FIGURE|IMG/.test(tag) ? "图片" : tag === "PRE" ? "代码" : "其他";
  }
  return b;
}

function openStyle(b) {
  const blk = cur.block;
  if (!blk) return toast("先在正文里点一下要改的那一段");
  popMenu(b, `${STYLES.map((s) => `<button type="button" class="wb-menu-item dsh-st" role="menuitemradio" aria-checked="${blk.ok && s.level === blk.level}" data-level="${s.level}" ${blk.ok ? "" : "disabled"}><span class="lv${s.level}">${s.name}</span></button>`).join("")}
    ${blk.ok ? "" : `<p class="dsh-note">${esc(blk.name)}不能直接换成标题，要改请用块源码编辑。</p>`}`, (x) => applyStyle(blk, Number(x.dataset.level)));
}

async function applyStyle(blk, level) {
  if (level === blk.level || !editable()) return;
  const me = cur;
  const { state, report, refreshDoc } = me.h;
  try {
    await settleEdit();
    const b = await api(`reports/${report.id}/block?start=${blk.start}&end=${blk.end}${fileQ("&")}`);
    const text = b.source.replace(/^\s{0,3}#{1,6}\s+/, "");
    if (level && text.trim().includes("\n")) return toast("这一段有好几行，不能整段变成标题，请先拆开", "error");
    const res = await send(`reports/${report.id}/block`, { file: state.doc.file, sha: b.sha, start: blk.start, end: blk.end, source: level ? `${"#".repeat(level)} ${text}` : text });
    if (!res.changed) return;
    await refreshDoc({ quiet: true, flash: { start: blk.start } });
    if (cur !== me) return;
    me.block = blockInfo(document.querySelector(`#paper [data-src-start="${blk.start}"]`));
    paintSel();
    toast(`已改成${STYLES.find((s) => s.level === level).name}`, "ok");
  } catch (e) {
    toast(e.status === 409 ? "稿件刚被改过，这次没有写入，请再点一次" : e.message, "error");
  }
}

function onSelection() {
  if (!cur) return;
  const s = getSelection();
  const paper = document.getElementById("paper");
  if (s?.anchorNode && paper?.contains(s.anchorNode)) cur.block = blockInfo(s.anchorNode) || cur.block;
  cur.sel = editable() && s && !s.isCollapsed ? cur.h.readSelection() : null;
  paintSel();
}

function paintSel() {
  if (!cur?.rib) return;
  const q = (k) => cur.rib.left.querySelector(`[data-cmd="${k}"]`);
  const st = cur.sel?.fmt ? cur.sel.fmtState : null;
  for (const k of ["bold", "italic", "underline", "color"]) {
    const b = q(k);
    if (!b) return;
    b.disabled = !st;
    if (k !== "color") b.setAttribute("aria-pressed", String(Boolean(st?.[k])));
  }
  q("color").style.setProperty("--cur", st?.color || "");
  const sb = q("style").querySelector("span");
  const name = cur.block?.name || "正文";
  if (sb.textContent !== name) sb.textContent = name;
}

// ---------------------------------------------------------------- 左侧导航窗格
function buildNav() {
  const toc = document.getElementById("wb-toc");
  const rail = document.getElementById("wb-rail-mount");
  const wrap = toc.querySelector(".toc-wrap");
  const head = document.createElement("div");
  head.className = "dsh-nav-head";
  const pivots = [["toc", "标题"], ...(rail ? [["chats", "对话"]] : []), ...(cur.h.doc.ext === "md" && cur.h.doc.editable ? [["changes", "改动"]] : [])];
  head.innerHTML = `<div class="dsh-pane-t"><h2>导航</h2><button type="button" class="dsh-x" data-nav-close aria-label="收起导航" title="收起导航（[）">${IC.close}</button></div>
    <div class="dsh-pivot" role="tablist" aria-label="导航">${pivots.map(([k, n]) => `<button type="button" role="tab" data-pivot="${k}">${n}<i class="dsh-tab-n" hidden></i></button>`).join("")}</div>`;
  toc.prepend(head);
  const ch = document.createElement("div");
  ch.className = "dsh-changes";
  wrap.after(ch);
  cur.nav = { toc, rail, wrap, ch, head };
  head.addEventListener("click", (e) => {
    if (e.target.closest("[data-nav-close]")) return cur.h.toggleToc();
    const p = e.target.closest("[data-pivot]");
    if (p) setPivot(p.dataset.pivot);
  });
  ch.addEventListener("click", (e) => {
    const j = e.target.closest("[data-rev]");
    if (j) return cur.h.setRevCursor(Number(j.dataset.rev));
    if (e.target.closest("[data-hist]")) document.getElementById("btn-history")?.click();
  });
  const tab = document.getElementById("wb-toc-tab");
  if (tab) { tab.querySelector("span").textContent = "导航"; tab.title = "导航（快捷键 [）"; }
  // 对话有没看的回复或等授权：把 rail.js 画在左边缘标签上的数字同时标到「对话」上
  const dot = tab?.querySelector(".rail-tab-dot");
  if (dot) {
    const sync = () => setCount(cur?.nav.head.querySelector('[data-pivot="chats"] .dsh-tab-n'), dot.hidden ? 0 : Number(dot.textContent) || 0);
    const mo = new MutationObserver(sync);
    mo.observe(dot, { attributes: true, childList: true, characterData: true, subtree: true });
    cur.dispose.push(() => mo.disconnect());
    sync();
  }
  // 从对话列表点进某段对话：Agent 窗格收着就打开
  rail?.addEventListener("click", (e) => { if (e.target.closest("[data-chat], [data-go-new], [data-rail='new'], [data-resume]")) cur?.h.setAgentOpen(true); }, { signal: cur.ac.signal });
  setPivot(pivots.some(([k]) => k === lsGet(LS_NAV)) ? lsGet(LS_NAV) : "toc");
}

function setPivot(k) {
  const n = cur.nav;
  lsSet(LS_NAV, k);
  n.toc.dataset.view = k;
  n.head.querySelectorAll("[data-pivot]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.pivot === k)));
  if (k === "changes") { cur.hist = null; paintChanges(); }
}

function setCount(el, n) {
  if (!el) return;
  el.hidden = !n;
  el.textContent = n > 99 ? "99+" : String(n || "");
}

async function paintChanges() {
  const me = cur;
  if (!me?.nav) return;
  const hunks = me.h.state.diffHunks || [];
  setCount(me.nav.head.querySelector('[data-pivot="changes"] .dsh-tab-n'), hunks.length);
  setCount(me.rib.el.querySelector('[data-rtab="review"] .dsh-tab-n'), hunks.length);
  for (const k of ["rev-prev", "rev-next", "rev-accept", "rev-reject"]) {
    const b = me.rib.left.querySelector(`[data-cmd="${k}"]`);
    if (b) b.disabled = !hunks.length;
  }
  if (me.nav.toc.dataset.view !== "changes") return;
  const plain = (s) => String(s || "").replace(/<[^>]+>|[*#>`|]/g, "").replace(/\s+/g, " ").trim();
  const KIND = { insert: "新增", delete: "删除" };
  const sha = me.h.state.doc?.sha;
  const draw = () => {
    me.nav.ch.innerHTML = `
      <p class="dsh-h">待审修订</p>
      ${hunks.length ? hunks.map((x, i) => `<button type="button" class="dsh-row" data-rev="${i}"><span class="t">${esc(plain(x.type === "delete" ? x.beforeText : x.afterText).slice(0, 48) || "空白行变化")}</span><span class="m">第 ${x.newStart} 行，${KIND[x.type] || "修改"}</span></button>`).join("") : '<p class="dsh-none">没有待审的修订。Agent 改了稿子，会逐处列在这里。</p>'}
      <p class="dsh-h">最近写入</p>
      ${me.hist ? (me.hist.items.length ? me.hist.items.map((x) => `<button type="button" class="dsh-row" data-hist title="打开历史快照，可查看或回滚"><span class="t">${esc(why(x.reason))}</span><span class="m">${esc(String(x.at || "").replace("T", " ").slice(5, 16))}</span></button>`).join("") : '<p class="dsh-none">还没有写入记录。</p>') : '<p class="dsh-none">读取中…</p>'}`;
  };
  if (me.hist?.sha !== sha) {
    if (!me.hist) draw();
    try {
      const { history } = await api(`reports/${me.h.report.id}/history?file=${encodeURIComponent(me.h.state.doc.file)}`);
      if (cur !== me) return;
      me.hist = { sha, items: history.slice(0, 15) };
    } catch { return; }
  }
  draw();
}

// ---------------------------------------------------------------- 右侧 Agent 窗格
function buildAgent() {
  const mount = document.getElementById("agent-mount");
  const head = mount.querySelector(".ag-head");
  if (!head) return;
  const { panel, report, doc } = { panel: cur.h.state.panel, report: cur.h.report, doc: cur.h.doc };
  head.insertAdjacentHTML("afterbegin", '<h2 class="dsh-ag-t">Agent</h2>');
  head.insertAdjacentHTML("beforeend", `<button type="button" class="dsh-x" data-ag-close aria-label="收起 Agent" title="收起 Agent（]）">${IC.close}</button>`);
  head.querySelector("[data-ag-close]").addEventListener("click", () => cur?.h.setAgentOpen(false));
  const ta = mount.querySelector(".ag-compose textarea");
  if (ta) { ta.placeholder = "问 Agent，或让它改这份稿"; ta.title = "Enter 发送，Shift+Enter 换行，/ 命令"; }
  if (doc.proc) return; // 过程资料没有左栏对话列表，沿用面板自己的标题和按钮
  mount.classList.add("has-thr");
  const thr = document.createElement("button");
  thr.type = "button";
  thr.className = "dsh-thr";
  thr.setAttribute("aria-haspopup", "menu");
  thr.title = "切换对话";
  thr.innerHTML = `${IC.chat}<span class="n">新对话</span>${IC.chev}`;
  head.after(thr);
  // rail.js 把当前对话的名字写在面板标题里，这里跟着它走
  const title = head.querySelector(".ag-title");
  const sync = () => {
    const t = title.querySelector(".t")?.textContent;
    const name = !t || t === "Agent 对话" ? (panel.chat ? panel.chat.title || "对话" : "新对话") : t;
    if (thr.querySelector(".n").textContent !== name) thr.querySelector(".n").textContent = name;
  };
  const mo = new MutationObserver(sync);
  mo.observe(title, { childList: true, subtree: true, characterData: true });
  cur.dispose.push(() => mo.disconnect());
  sync();
  thr.addEventListener("click", async () => {
    let chats = [];
    try { chats = (await api(`reports/${report.id}/rail`)).chats.filter((c) => !c.scope); } catch (e) { return toast(e.message, "error"); }
    chats.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    const now = panel.chat?.id;
    popMenu(thr, `${chats.map((c) => `<button type="button" class="wb-menu-item dsh-chat" role="menuitemradio" aria-checked="${c.id === now}" data-id="${esc(c.id)}"><span>${esc(c.title || "对话")}</span><span class="hint">${c.pending_permissions ? "等你允许" : c.busy ? "进行中" : esc(String(c.created_at || "").slice(11, 16))}</span></button>`).join("")}
      ${chats.length ? '<div class="wb-menu-sep" role="separator"></div>' : ""}
      <button type="button" class="wb-menu-item" role="menuitem" data-go="new"><span>新对话</span></button>
      <button type="button" class="wb-menu-item" role="menuitem" data-go="history"><span>历史对话</span></button>
      <button type="button" class="wb-menu-item" role="menuitem" data-go="collab"><span>派给其他模型的任务</span></button>`, async (b) => {
      if (b.dataset.go === "new") { panel.startNew(null); ta?.focus(); }
      else if (b.dataset.go === "history") panel._showHistory();
      else if (b.dataset.go === "collab") panel._showCollab();
      else if (b.dataset.id) { try { await panel.switchTo(b.dataset.id); } catch (e) { toast(e.message, "error"); } }
    }, thr.offsetWidth);
  });
}

// ---------------------------------------------------------------- 纸面变化：保存状态、修订数、搜索结果跟着更新
function watchPaper() {
  const docEl = document.querySelector(".wb-shell > .wb-doc");
  const paper = document.getElementById("paper");
  if (!docEl || !paper) return;
  const save = () => document.querySelector(".dsh-meta .dsh-save");
  const setSave = (s) => { const el = save(); if (el && editable()) { el.textContent = s; el.classList.toggle("is-dirty", s !== "已保存"); } };
  let t = 0;
  const mo = new MutationObserver(() => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (!cur) return;
      paintChanges();
      if (cur.find?.input.value.trim() && !cur.h.state.editing) { const i = cur.find.i; runFind(); if (i >= 0 && cur.find.hits[i]) { cur.find.i = i; paintFind(); } }
    }, 150);
  });
  mo.observe(docEl, { childList: true });
  mo.observe(paper, { childList: true });
  const sha = new MutationObserver(() => setSave("已保存"));
  sha.observe(paper, { attributes: true, attributeFilter: ["data-md-sha"] });
  cur.dispose.push(() => { mo.disconnect(); sha.disconnect(); clearTimeout(t); });
  // 编辑模式里改了字、还没离开那一段：稿件文件还是旧的
  paper.addEventListener("input", (e) => { if (e.target.isContentEditable) setSave("未写入"); }, { signal: cur.ac.signal });
  paper.addEventListener("focusout", () => setTimeout(() => { if (cur && !document.activeElement?.closest?.("#paper")) setSave("已保存"); }, 1200), { signal: cur.ac.signal });
  paintChanges();
}

// ---------------------------------------------------------------- 快捷键：⌘F 进稿内搜索，已经在搜索框里再按一次用浏览器自己的
function onKeydown(e) {
  if (!cur?.find || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
  if (document.querySelector("dialog[open]") || document.activeElement === cur.find.input) return;
  e.preventDefault();
  const s = String(getSelection() || "").trim();
  if (s && s.length <= 40 && !s.includes("\n") && document.getElementById("paper")?.contains(getSelection().anchorNode)) cur.find.input.value = s;
  cur.find.input.focus();
  cur.find.input.select();
  if (cur.find.input.value) runFind(true);
}
