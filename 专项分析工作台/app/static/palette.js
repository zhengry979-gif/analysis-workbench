// 专项分析工作台｜⌘F 快速跳转（Windows 为 Ctrl+F）
// 一个输入框找到任何一份稿、本文任何一节、常用操作。↑↓ 选择，Enter 打开，Esc 关闭。
// 稿件页第一次按 ⌘F 是稿内搜索（doc-shell.js），在搜索框里再按一次才到这里；面板开着时再按一次，关掉面板并交给浏览器自带的查找。
import { api, esc, FIND_KEY } from "./util.js";

let dlg = null;
let ctx = null; // { getState, actions }
let cache = { at: 0, items: [] };
let shown = [];
let cursor = 0;

const KIND = { weekly: "周报", biweekly: "双周汇报", monthly: "月报" };

async function loadDocs() {
  if (Date.now() - cache.at < 20000 && cache.items.length) return cache.items;
  const empty = { items: [] };
  const [rep, w, b, m, g] = await Promise.all([
    api("reports").catch(() => ({ reports: [] })),
    api("periodic/weekly").catch(() => empty),
    api("periodic/biweekly").catch(() => empty),
    api("periodic/monthly").catch(() => empty),
    api("weekly-game").catch(() => empty),
  ]);
  const items = [];
  for (const r of rep.reports) {
    const ver = r.main ? (r.main.version ? `v${r.main.version}` : "主稿") : "尚无主稿";
    items.push({ group: "专项", title: r.title, hint: `${r.status_label} · ${ver}`, hay: `${r.title} ${r.topic} ${r.dir}`, href: `#/r/${r.id}`, id: r.id, rank: r.status === "active" ? 0 : 2, mtime: r.mtime });
  }
  for (const set of [w, b, m]) {
    for (const r of set.items) {
      items.push({ group: KIND[r.kind] || "期刊", title: r.kind === "weekly" ? r.title : `${r.topic}`, hint: r.status_label + (r.max_version ? ` · v${r.max_version}` : ""), hay: `${r.title} ${r.topic} ${r.key} ${KIND[r.kind]}`, href: `#/r/${r.id}`, id: r.id, rank: r.status === "active" ? 0 : 3, mtime: r.mtime });
    }
  }
  for (const r of g.items) {
    items.push({ group: "每周一游", title: `第 ${r.issue} 期　${r.name}`, hint: r.status_label, hay: `${r.title} ${r.key} 每周一游`, href: `#/g/${r.id}`, id: r.id, rank: r.status === "review" ? 0 : 3, mtime: r.mtime });
  }
  cache = { at: Date.now(), items };
  return items;
}

function staticItems() {
  const st = ctx.getState();
  const out = [];
  const click = (id) => () => document.getElementById(id)?.click();
  const has = (id) => { const el = document.getElementById(id); return el && !el.disabled; };
  if (st.report) {
    if (document.getElementById("wb-toc-tab")) out.push({ group: "这份稿", title: "打开目录", hint: "[", hay: "目录 toc 大纲", run: click("wb-toc-tab") });
    if (has("btn-agent-toggle")) out.push({ group: "这份稿", title: "显示或隐藏 Agent 面板", hint: "]", hay: "agent 面板 侧栏 对话", run: click("btn-agent-toggle") });
    if (has("btn-edit")) out.push({ group: "这份稿", title: "切换编辑模式", hint: "⌥⇧E", hay: "编辑 改字 edit", run: click("btn-edit") });
    if (has("btn-fullsrc")) out.push({ group: "这份稿", title: "编辑全文源码", hint: "Markdown", hay: "全文源码 markdown source", run: click("btn-fullsrc") });
    if (has("btn-history")) out.push({ group: "这份稿", title: "查看历史快照", hint: "回滚", hay: "历史 快照 回滚 history", run: click("btn-history") });
    if (has("btn-numbering")) out.push({ group: "这份稿", title: "检查标题序号", hint: "", hay: "序号 编号 numbering", run: click("btn-numbering") });
    if (has("btn-print")) out.push({ group: "这份稿", title: "打印或导出 PDF", hint: "⌘P", hay: "打印 导出 pdf print", run: click("btn-print") });
    // 小节常常重名（每个用例下都有「成本与性能」），右侧带上它所属的上级标题
    const trail = [];
    for (const h of (st.doc?.headings || []).filter((x) => x.level >= 2 && x.level <= 4)) {
      trail.length = h.level - 2;
      const parent = trail.filter(Boolean).join(" / ");
      trail[h.level - 2] = h.text;
      out.push({ group: "本文章节", title: h.text, hint: parent, hay: `${h.text} ${parent}`, indent: h.level - 2, rank: 5, run: () => ctx.actions.jumpHeading(h.id) });
    }
  }
  out.push(
    { group: "新建", title: "新建专项", hint: "", hay: "新建 专项 开题 new", run: () => ctx.actions.newReport() },
    { group: "新建", title: "新建周报", hint: "接下一期", hay: "新建 周报 weekly new", run: () => ctx.actions.newPeriodic("weekly") },
    { group: "新建", title: "新建双周汇报", hint: "选会议日期", hay: "新建 双周 汇报 biweekly new", run: () => ctx.actions.newPeriodic("biweekly") },
    { group: "新建", title: "新建月报", hint: "选月份", hay: "新建 月报 monthly new", run: () => ctx.actions.newPeriodic("monthly") },
    { group: "新建", title: "上传每周一游稿件", hint: "收稿", hay: "上传 每周一游 收稿 压缩包 实习生 upload", run: () => ctx.actions.wgUpload() },
    { group: "页面", title: "总览", hint: "排期板", hay: "总览 首页 排期 home", href: "#/" },
    { group: "页面", title: "周报", hint: "全部期次", hay: "周报 列表 weekly", href: "#/p/weekly" },
    { group: "页面", title: "双周汇报", hint: "全部期次", hay: "双周汇报 列表 biweekly", href: "#/p/biweekly" },
    { group: "页面", title: "月报", hint: "全部期次", hay: "月报 列表 monthly", href: "#/p/monthly" },
    { group: "页面", title: "每周一游", hint: "全部期次", hay: "每周一游 列表 游戏 weekly game", href: "#/g" },
    { group: "页面", title: "Agent 面板", hint: "]", hay: "agent 问答 对话 面板 侧边", run: () => document.getElementById("btn-agent-dock")?.click() },
    { group: "页面", title: "扩展", hint: "技能、插件、连接器", hay: "扩展 技能 插件 连接器 市场 skill plugin connector mcp", href: "#/x" },
    { group: "页面", title: "插件市场", hint: "安装到本机", hay: "插件 市场 安装 plugin marketplace", href: "#/x/plugins" },
  );
  return out;
}

function filter(q, docs) {
  const st = ctx.getState();
  const openIds = ctx.getOpenTabs();
  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (it) => tokens.every((t) => it.hay.toLowerCase().includes(t));
  const statics = staticItems();
  let docItems = docs.filter((d) => d.id !== st.report?.id);
  if (!tokens.length) {
    // 没输入时：先给已经开着的稿和正在写的稿，再给操作；章节太长，输入后再出
    const open = docItems.filter((d) => openIds.includes(d.id)).map((d) => ({ ...d, group: "已打开" }));
    const writing = docItems.filter((d) => d.rank === 0 && !openIds.includes(d.id)).map((d) => ({ ...d, group: "正在写" }));
    return [...open, ...writing, ...statics.filter((s) => s.group !== "本文章节")];
  }
  docItems = docItems.filter(hit).sort((a, b) => a.rank - b.rank || b.mtime - a.mtime).slice(0, 30);
  const s = statics.filter(hit);
  const order = ["这份稿", "本文章节"];
  return [...s.filter((x) => order.includes(x.group)), ...docItems, ...s.filter((x) => !order.includes(x.group))];
}

function paint() {
  const list = dlg.querySelector(".cmdk-list");
  if (!shown.length) {
    list.innerHTML = `<p class="cmdk-none">没有匹配的稿件、章节或操作。换个词试试，比如期号「87」或专项名里的一个词。</p>`;
    return;
  }
  let html = "";
  let group = null;
  shown.forEach((it, i) => {
    if (it.group !== group) {
      group = it.group;
      html += `<div class="cmdk-group" role="presentation">${esc(group)}</div>`;
    }
    html += `<div class="cmdk-item${i === cursor ? " is-on" : ""}" role="option" id="cmdk-o-${i}" aria-selected="${i === cursor}" data-i="${i}" style="${it.indent ? `padding-left:${12 + it.indent * 16}px` : ""}">
      <span class="cmdk-title">${esc(it.title)}</span>${it.hint ? `<span class="cmdk-hint">${esc(it.hint)}</span>` : ""}</div>`;
  });
  list.innerHTML = html;
  dlg.querySelector("input").setAttribute("aria-activedescendant", `cmdk-o-${cursor}`);
  list.querySelector(".is-on")?.scrollIntoView({ block: "nearest" });
}

function move(d) {
  if (!shown.length) return;
  cursor = (cursor + d + shown.length) % shown.length;
  paint();
}

function run(i) {
  const it = shown[i];
  if (!it) return;
  dlg.close();
  if (it.href) location.hash = it.href;
  else setTimeout(() => it.run?.(), 0); // 等弹窗退出顶层再执行，免得新弹窗被它压住
}

function ensure() {
  if (dlg) return;
  dlg = document.createElement("dialog");
  dlg.className = "cmdk";
  dlg.setAttribute("aria-label", "快速跳转");
  dlg.innerHTML = `
    <div class="cmdk-box">
      <input type="text" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-autocomplete="list" placeholder="找一份稿、本文的一节，或一个操作" autocomplete="off" spellcheck="false">
      <div class="cmdk-list" id="cmdk-list" role="listbox" aria-label="结果"></div>
      <p class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></p>
    </div>`;
  document.body.appendChild(dlg);
  const input = dlg.querySelector("input");
  let docs = [];
  const refresh = () => {
    shown = filter(input.value.trim(), docs);
    cursor = 0;
    paint();
  };
  dlg._open = async () => {
    input.value = "";
    docs = cache.items;
    refresh();
    docs = await loadDocs();
    if (dlg.open) refresh();
  };
  input.addEventListener("input", refresh);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // 中文输入法选字时的回车、方向键不算
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); run(cursor); }
  });
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) { dlg.close(); return; }
    const row = e.target.closest("[data-i]");
    if (row) run(Number(row.dataset.i));
  });
  dlg.addEventListener("mousemove", (e) => {
    const row = e.target.closest("[data-i]");
    if (!row || Number(row.dataset.i) === cursor) return;
    cursor = Number(row.dataset.i);
    dlg.querySelectorAll(".cmdk-item").forEach((el, i) => {
      el.classList.toggle("is-on", i === cursor);
      el.setAttribute("aria-selected", i === cursor);
    });
  });
}

export function initPalette(context) {
  ctx = context;
  document.querySelectorAll("[data-open-palette]").forEach((b) => { b.dataset.kbd = FIND_KEY; }); // index.html 里写的是 Mac 的键
}

// 返回是否打开了面板；没打开时按键不拦，浏览器自带的查找照常出来
export function openPalette() {
  if (!ctx) return false;
  ensure();
  if (dlg.open) { dlg.close(); return false; }
  if (document.querySelector("dialog[open]")) return false; // 别的弹窗开着时不抢
  dlg.showModal();
  dlg._open();
  dlg.querySelector("input").focus();
  return true;
}

export function invalidatePalette() {
  cache.at = 0;
}
