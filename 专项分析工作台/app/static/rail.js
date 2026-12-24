// 一站式分析工作台｜稿件页左栏：对话树（v1.43）
// 左栏上半是这份稿件的对话，下半是原来的目录（同一个 .wb-toc，快捷键 [ 收起 / 展开整条）。
//   对话      这份稿件开着的对话，新的在上；派出去的 GPT / Gemini 活挂在下面（只读分支）。
//             v1.43.8 起撤了协调和讨论串（12-21 本人：写报告用单个 Agent 就够），旧的也当普通对话列出
//   过程资料  子页面里的对话，点了打开子页面
//   送审      工具条「送审」发起的审查，不属于任何对话
//   已结束    今天结束的对话；结束了但派出去的活还在跑的，留在原来的组里变灰
// 只在要你动手时出红标：未读（不含讨论串，讨论串的回复已经转给协调）、等你允许、送审两轮仍需拍板。进行中只写灰字计时。
// 点分支：在胶囊附近弹出这条派活的只读过程（openBranch）。数据来自 GET reports/<id>/rail，每 3 秒一次。
import { api, send, esc, toast, markdown } from "./util.js";

const LS_RAIL = "wb.rail.v1"; // { collapsed, w }
const LS_SEEN = (id) => `wb.seen.${id}`; // 与 agent-panel.js 同一个键：上次看到的事件序号
const WIDE = 1200;
const BRANCH_MAX = 5;
const ROLE_ORDER = { coord: 0, thread: 1, "": 2 };
const DELEG_WORD = { done: "已交回", error: "出错", cancelled: "已停止", interrupted: "中断" };

const I = (d, w = 1.6) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_PLUS = I('<path d="M12 5v14M5 12h14"/>');
const ICON_SLIDERS = I('<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>');
const ICON_SIDEBAR = I('<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/>');
const ICON_DOC = I('<path d="M6 3.5h8l4 4v13H6z"/><path d="M14 3.5v4h4"/>');
const ICON_COORD = I('<circle cx="12" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M12 8.5v3M12 11.5 6.8 15.8M12 11.5l5.2 4.3"/>');
const ICON_X = I('<path d="M6 6l12 12M18 6 6 18"/>', 1.8);
const ICON_STOP = I('<rect x="7" y="7" width="10" height="10" rx="1.5"/>', 1.8);
const ICON_BACK = I('<path d="m15 6-6 6 6 6"/>', 1.8);
const ICON_CHEV = I('<path d="m9 6 6 6-6 6"/>', 2);

let cur = null;

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const loadSt = () => { try { return { collapsed: false, w: 264, ...(JSON.parse(lsGet(LS_RAIL)) || {}) }; } catch { return { collapsed: false, w: 264 }; } };
const short = (name) => String(name || "").replace(/^(Claude|GPT \d+(\.\d+)?|Gemini \d+(\.\d+)?)\s+/, (m, a) => (a === "Claude" ? "" : m));
const hhmm = (iso) => String(iso || "").slice(11, 16);
const clock = (sec) => {
  sec = Math.max(0, Math.round(sec));
  return sec >= 3600 ? `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}` : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
};
const since = (t) => (t ? clock(Date.now() / 1000 - t) : "");
const sinceIso = (iso) => (iso ? clock((Date.now() - Date.parse(iso)) / 1000) : "");

// ---------------------------------------------------------------- 挂载
export function mountRail({ report, panel, openProc }) {
  unmountRail();
  const host = document.getElementById("wb-rail-mount");
  if (!host || !panel) return;
  cur = { report, panel, openProc, host, st: loadSt(), data: null, timer: null, tick: null, unread: new Map(), wasBusy: new Map(), endedOpen: false, branch: null, restore: [] };
  host.innerHTML = `<section class="rail" aria-label="对话">
    <div class="rail-head">
      <span class="rail-title">对话</span><span class="rail-count" data-rail-count></span>
      <span class="rail-sp"></span>
      <button type="button" class="rail-ib" data-rail="new" title="新对话" aria-label="新对话">${ICON_PLUS}</button>
      <button type="button" class="rail-ib rail-fold" data-rail="fold" title="收起左栏（[）" aria-label="收起左栏">${ICON_SIDEBAR}</button>
    </div>
    <div class="rail-pop" data-rail-pop hidden></div>
    <div class="rail-list" data-rail-list><p class="rail-empty">读取中…</p></div>
  </section>`;
  document.documentElement.classList.add("has-rail");
  const aside = host.closest(".wb-toc");
  aside?.insertAdjacentHTML("beforeend", '<span class="rail-rz" data-rail-rz title="拖动调整宽度，双击恢复" aria-hidden="true"></span>');
  const tab = document.getElementById("wb-toc-tab");
  if (tab) {
    cur.tabText = tab.querySelector("span")?.textContent;
    tab.querySelector("span").textContent = "对话";
    tab.insertAdjacentHTML("beforeend", '<i class="rail-tab-dot" hidden></i>');
    tab.title = "对话与目录（快捷键 [）";
  }
  host.addEventListener("click", onClick);
  host.addEventListener("change", onChange);
  aside?.querySelector("[data-rail-rz]")?.addEventListener("pointerdown", onResizeStart);
  aside?.querySelector("[data-rail-rz]")?.addEventListener("dblclick", () => { cur.st.w = 264; saveSt(); applyDock(); });
  window.addEventListener("resize", applyDock);
  document.addEventListener("pointerdown", onDocDown);

  // 面板换对话时左栏和胶囊跟着标出「现在在跟谁说」
  for (const name of ["_attach", "_detach", "_renderHead", "_renderEmpty"]) {
    const orig = panel[name];
    if (typeof orig !== "function") continue;
    const after = name === "_attach" || name === "_detach" ? refreshSoon : () => queueMicrotask(paintWho);
    panel[name] = function (...a) {
      const r = orig.apply(this, a);
      after();
      return r;
    };
    cur.restore.push(() => { panel[name] = orig; });
  }
  applyDock();
  poll();
  cur.tick = setInterval(paintTimers, 1000);
}

export function unmountRail() {
  if (!cur) return;
  clearTimeout(cur.timer);
  clearInterval(cur.tick);
  closeBranch();
  cur.restore.forEach((f) => f());
  window.removeEventListener("resize", applyDock);
  document.removeEventListener("pointerdown", onDocDown);
  document.body.classList.remove("rail-dock");
  document.documentElement.classList.remove("has-rail");
  const tab = document.getElementById("wb-toc-tab");
  if (tab && cur.tabText) tab.querySelector("span").textContent = cur.tabText;
  tab?.querySelector(".rail-tab-dot")?.remove();
  document.querySelector(".cap-who")?.remove();
  cur = null;
}

// app.js 的 toggleToc 先问这里：宽屏时左栏是停靠的，收起 / 展开由这里管。返回 true 表示已处理
export function railToggle(force) {
  if (!cur || window.innerWidth < WIDE) return false;
  if (force === true) {
    // 点目录项、按 Esc、点别处：停靠时不收起
    if (!cur.st.collapsed) { document.body.classList.remove("toc-open"); return true; }
    return false;
  }
  cur.st.collapsed = !cur.st.collapsed;
  saveSt();
  document.body.classList.remove("toc-open");
  applyDock();
  return true;
}

let refreshQueued = false;
function refreshSoon() {
  if (refreshQueued) return;
  refreshQueued = true;
  queueMicrotask(() => {
    refreshQueued = false;
    if (cur?.data) render();
    else paintWho();
  });
}

function saveSt() { lsSet(LS_RAIL, JSON.stringify(cur.st)); }

function applyDock() {
  if (!cur) return;
  const dock = window.innerWidth >= WIDE && !cur.st.collapsed;
  cur.st.w = Math.max(220, Math.min(360, Number(cur.st.w) || 264));
  document.documentElement.style.setProperty("--rail-w", `${cur.st.w}px`);
  document.body.classList.toggle("rail-dock", dock);
  document.getElementById("wb-toc-tab")?.setAttribute("aria-expanded", String(dock || document.body.classList.contains("toc-open")));
}

function onResizeStart(e) {
  if (!document.body.classList.contains("rail-dock")) return;
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  document.body.classList.add("wb-resizing");
  const move = (ev) => { cur.st.w = Math.max(220, Math.min(360, ev.clientX)); applyDock(); };
  const up = () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    document.body.classList.remove("wb-resizing");
    saveSt();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

function onDocDown(e) {
  if (!cur) return;
  const pop = cur.host.querySelector("[data-rail-pop]");
  if (pop && !pop.hidden && !e.target.closest("[data-rail-pop], [data-rail='settings']")) toggleSettings(false);
}

// ---------------------------------------------------------------- 取数
async function poll() {
  if (!cur) return;
  clearTimeout(cur.timer);
  const me = cur;
  try {
    const d = await api(`reports/${me.report.id}/rail`);
    if (cur !== me) return;
    track(d);
    me.data = d;
    render();
  } catch (e) {
    if (cur === me && !me.data) me.host.querySelector("[data-rail-list]").innerHTML = `<p class="rail-empty">${esc(e.message)}</p>`;
  }
  if (cur === me) me.timer = setTimeout(poll, document.hidden ? 15000 : 3000);
}

// 未读：上次在跑、这次停了，且不是正在看的那段（讨论串不算：它的回复已经转给协调）
function track(d) {
  const curId = cur.panel.chat?.id;
  for (const c of d.chats) {
    const was = cur.wasBusy.get(c.id);
    if (was === undefined && c.id !== curId && c.role !== "thread") {
      const seen = Number(lsGet(LS_SEEN(c.id)) || 0);
      if (seen && c.seq > seen && !c.busy) cur.unread.set(c.id, 1);
    }
    if (was && !c.busy && c.id !== curId && c.role !== "thread") cur.unread.set(c.id, (cur.unread.get(c.id) || 0) + 1);
    cur.wasBusy.set(c.id, c.busy);
  }
}

function markRead(id) {
  if (!cur) return;
  cur.unread.delete(id);
}

// ---------------------------------------------------------------- 画
function render() {
  if (!cur?.data) return;
  const { chats, delegations, ended } = cur.data;
  const curId = cur.panel.chat?.id;
  if (curId) markRead(curId);
  const byParent = new Map();
  const orphans = [];
  const known = new Set([...chats, ...ended].map((c) => c.id));
  for (const r of delegations) {
    if (r.chat_id && known.has(r.chat_id)) {
      if (!byParent.has(r.chat_id)) byParent.set(r.chat_id, []);
      byParent.get(r.chat_id).push(r);
    } else if (!r.chat_id && (r.status === "running" || isToday(r.started_at) || needsDecision(r))) {
      orphans.push(r);
    }
  }
  const endedLive = ended.filter((c) => (byParent.get(c.id) || []).some((r) => r.status === "running"));
  const endedRest = ended.filter((c) => !endedLive.includes(c));
  const main = [...chats.filter((c) => !c.scope), ...endedLive.filter((c) => !c.scope)];
  const others = main.slice();
  const procs = [...chats, ...endedLive].filter((c) => (c.scope || "").startsWith("proc:"));
  const asc = (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""));
  others.sort(asc);

  const html = [];
  if (!curId) html.push(`<div class="rail-row is-cur" data-kind="new"><button type="button" class="rr-hit" data-go-new aria-current="true">
      <span class="rr-main"><span class="rr-t">新对话</span><span class="rr-m">发第一句话就开始</span></span></button></div>`);
  html.push(...others.map((c) => chatRow(c, byParent)));
  if (procs.length) html.push('<p class="rail-h">过程资料</p>', ...procs.map((c) => chatRow(c, byParent)));
  if (orphans.length) html.push('<p class="rail-h">送审</p>', ...orphans.slice(0, BRANCH_MAX).map((r) => branchRow(r, false, true)));
  if (endedRest.length) {
    html.push(`<button type="button" class="rail-more" data-ended-toggle aria-expanded="${cur.endedOpen}"><span class="rail-chev${cur.endedOpen ? " is-open" : ""}">${ICON_CHEV}</span>已结束 ${endedRest.length}</button>`);
    if (cur.endedOpen) html.push(...endedRest.map((c) => chatRow(c, byParent)), '<button type="button" class="rail-more rail-more-sub" data-history>更早的对话…</button>');
  }
  const list = cur.host.querySelector("[data-rail-list]");
  const keep = list.scrollTop;
  list.innerHTML = html.join("");
  list.scrollTop = keep;
  const live = chats.filter((c) => c.status !== "closed").length;
  cur.host.querySelector("[data-rail-count]").textContent = live ? String(live) : "";
  paintAttention();
  paintWho();
}

function isToday(iso) {
  const d = new Date();
  const t = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return String(iso || "").slice(0, 10) === t;
}
const needsDecision = (r) => r.role === "review" && r.status === "done" && r.escalate && !r.decision;

function chatRow(c, byParent) {
  const isCur = cur.panel.chat?.id === c.id;
  const ended = c.status === "closed";
  const proc = (c.scope || "").startsWith("proc:");
  const title = proc ? c.scope.slice(5).replace(/^过程资料-/, "").replace(/\.md$/, "") : c.title || "对话";
  const unread = cur.unread.get(c.id) || 0;
  // 第二行：模型 · 强度 · 上下文占用率（还没有用量时写开始时间）
  let meta = `${esc(short(c.model_label || c.agent_name))}${c.effort ? ` · ${esc(c.effort)}` : ""} · ${c.ctx != null ? `上下文 ${Number(c.ctx)}%` : esc(hhmm(c.created_at))}`;
  let metaCls = "";
  let side = "";
  if (ended) {
    const running = (byParent.get(c.id) || []).some((r) => r.status === "running");
    meta = running ? "已结束 · 分支还在跑" : `已结束 · ${esc(hhmm(c.created_at))}`;
  } else if (c.status === "error") {
    side = '<span class="rr-s is-alert">出错</span>';
  } else if (c.pending_permissions) {
    meta = "等你允许：点开处理";
    metaCls = " is-alert";
    side = '<span class="rr-dot" aria-label="等你允许">!</span>';
  } else if (c.pen_wait?.length) {
    meta = `等「${esc(c.pen_wait[0])}」空出来`;
    side = '<span class="rr-s">排队</span>';
  } else if (c.busy) {
    if (c.pen?.length) meta = `正在改 ${esc(c.pen[0])}`;
    side = `<span class="rr-s" data-since="${esc(c.busy_since || "")}">进行中 ${since(c.busy_since)}</span>`;
  } else if (c.status === "starting") {
    side = '<span class="rr-s">连接中</span>';
  } else if (unread && !isCur) {
    side = `<span class="rr-dot" aria-label="${unread} 条新回复">${unread}</span>`;
  }
  const icon = proc ? `<span class="rr-ic">${ICON_DOC}</span>` : "";
  const act = ended
    ? `<button type="button" class="rr-act rr-text" data-resume="${esc(c.id)}" data-agent="${esc(c.agent)}" title="开一个新对话，把这段记录作为前文带上">接着聊</button>`
    : proc ? "" : `<button type="button" class="rr-act" data-end="${esc(c.id)}" title="结束这段对话" aria-label="结束这段对话">${ICON_X}</button>`;
  const row = `<div class="rail-row${isCur ? " is-cur" : ""}${ended ? " is-ended" : ""}" data-kind="chat">
    <button type="button" class="rr-hit" ${proc ? `data-proc="${esc(c.scope.slice(5))}"` : ended ? `data-history` : `data-chat="${esc(c.id)}"`} ${isCur ? 'aria-current="true"' : ""}>
      ${icon}<span class="rr-main"><span class="rr-t">${esc(title)}</span><span class="rr-m${metaCls}">${meta}</span></span>${side}
    </button>${act}</div>`;
  const kids = (byParent.get(c.id) || []).slice().sort((a, b) => String(a.started_at || "").localeCompare(String(b.started_at || "")));
  const shown = ended ? kids.filter((r) => r.status === "running") : kids.slice(-BRANCH_MAX);
  const more = ended ? 0 : kids.length - shown.length;
  return row + shown.map((r, i) => branchRow(r, i < shown.length - 1 || more > 0)).join("")
    + (more ? `<button type="button" class="rail-more rail-more-branch" data-collab>另 ${more} 条派活…</button>` : "");
}

function branchRow(r, mid, top = false) {
  const isOpen = cur.branch?.id === r.id;
  let meta = esc((r.summary || r.task || "").replace(/\s+/g, " ").slice(0, 60));
  let metaCls = "";
  let side;
  if (needsDecision(r)) {
    meta = "两轮仍有阻断项，需要你拍板";
    metaCls = " is-alert";
    side = '<span class="rr-dot" aria-label="需要你拍板">!</span>';
  } else if (r.status === "running") {
    side = `<span class="rr-s" data-since-iso="${esc(r.started_at || "")}">${sinceIso(r.started_at)}</span>`;
  } else {
    if (r.role === "review" && r.status === "done") meta = `第 ${r.round || 1} 轮 · ${esc(r.verdict || "已审完")}`;
    const bad = r.status === "error" || r.status === "interrupted";
    side = `<span class="rr-s${bad ? " is-alert" : ""}">${esc(DELEG_WORD[r.status] || r.status)}</span>`;
  }
  return `<div class="rail-row${top ? "" : " is-branch"}${mid ? " is-mid" : ""}${isOpen ? " is-cur" : ""}" data-kind="branch">
    <button type="button" class="rr-hit" data-branch="${esc(r.id)}">
      <span class="rr-main"><span class="rr-t">${esc(r.role_label)} · ${esc(short(r.model))}</span><span class="rr-m${metaCls}">${meta}</span></span>${side}
    </button>${r.status === "running" ? `<button type="button" class="rr-act" data-stop="${esc(r.id)}" title="停止这条派活" aria-label="停止这条派活">${ICON_STOP}</button>` : ""}</div>`;
}

function paintTimers() {
  if (!cur) return;
  cur.host.querySelectorAll("[data-since]").forEach((el) => { el.textContent = `进行中 ${since(Number(el.dataset.since))}`; });
  cur.host.querySelectorAll("[data-since-iso]").forEach((el) => { el.textContent = sinceIso(el.dataset.sinceIso); });
  const m = cur.branch?.el.querySelector("[data-rb-since]");
  if (m) m.textContent = m.textContent.replace(/进行中 [\d:]+/, `进行中 ${sinceIso(m.dataset.rbSince)}`);
}

// 收起时左边缘标签上的红数字：未读 + 等你允许 + 需拍板
function paintAttention() {
  const d = cur.data;
  let n = 0;
  for (const c of d.chats) {
    if (c.pending_permissions) n += 1;
    else if (c.id !== cur.panel.chat?.id) n += cur.unread.get(c.id) || 0;
  }
  n += d.delegations.filter(needsDecision).length;
  const dot = document.querySelector("#wb-toc-tab .rail-tab-dot");
  if (dot) { dot.hidden = !n; dot.textContent = n ? String(n) : ""; }
}

// 对话浮窗标题：现在这句话会发给谁
function paintWho() {
  if (!cur) return;
  const c = cur.panel.chat;
  const known = c && cur.data?.chats.find((x) => x.id === c.id);
  const name = c ? (known?.title || c.title || "对话") : "新对话";
  // 输入框左上角不再显示对话名（12-21 本人：平时只和协调说话，不需要这个标签）；当前是哪段对话看左栏高亮和面板标题
  document.querySelector(".cap-pill .cap-who")?.remove();
  const t = cur.panel.mount.querySelector(".ag-head .ag-title .t");
  if (t && t.textContent !== name) t.textContent = name;
}

// ---------------------------------------------------------------- 交互
async function onClick(e) {
  if (!cur) return;
  const t = e.target;
  const btn = t.closest("[data-rail]");
  if (btn) {
    const k = btn.dataset.rail;
    if (k === "fold") return railToggle() || document.getElementById("wb-toc-tab")?.click();
    if (k === "new") { closeBranch(); cur.panel.startNew(null); render(); focusInput(); return; }
  }
  const go = t.closest("[data-chat]");
  if (go) {
    closeBranch();
    markRead(go.dataset.chat);
    try { await cur.panel.switchTo(go.dataset.chat); } catch (err) { toast(err.message, "error"); }
    render();
    openWin();
    return;
  }
  if (t.closest("[data-go-new]")) { closeBranch(); return focusInput(); }
  const proc = t.closest("[data-proc]");
  if (proc) return cur.openProc?.(proc.dataset.proc);
  const br = t.closest("[data-branch]");
  if (br) return openBranch(br.dataset.branch);
  const stop = t.closest("[data-stop]");
  if (stop) return stopDeleg(stop.dataset.stop, stop);
  const end = t.closest("[data-end]");
  if (end) return endChat(end.dataset.end);
  const resume = t.closest("[data-resume]");
  if (resume) {
    if (cur.panel.busy) return toast("当前对话还在进行中，先停止再接续", "error");
    closeBranch();
    cur.panel.agentId = resume.dataset.agent;
    try { await cur.panel._create(resume.dataset.resume); } catch (err) { toast(err.message, "error"); }
    poll();
    return;
  }
  if (t.closest("[data-ended-toggle]")) { cur.endedOpen = !cur.endedOpen; return render(); }
  if (t.closest("[data-history]")) return cur.panel._showHistory();
  if (t.closest("[data-collab]")) return cur.panel._showCollab();
}

function focusInput() {
  cur?.panel.mount.querySelector(".ag-compose textarea")?.focus();
}

function openWin() {
  // 切过去以后把对话浮窗打开，看得到它说了什么
  const toggle = document.querySelector('.cap-mount [data-cap="toggle"]');
  if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
}

async function endChat(id) {
  const c = cur.data?.chats.find((x) => x.id === id);
  if (!c) return;
  const kids = (cur.data.delegations || []).filter((r) => r.chat_id === id && r.status === "running").length;
  const what = `结束「${c.title}」？`;
  if ((c.busy || kids) && !confirm(`${what}${c.busy ? "\n它这一轮还在进行，会被停止。" : ""}${kids ? `\n它派出去的 ${kids} 条活不受影响，交回时可以点「接着聊」收下。` : ""}`)) return;
  try {
    await send(`chats/${id}`, {}, "DELETE");
  } catch (err) { return toast(err.message, "error"); }
  if (cur.panel.chat?.id === id) {
    cur.panel.chats.delete(c.agent);
    cur.panel.startNew(null);
  }
  poll();
}

async function stopDeleg(id, btn) {
  btn.disabled = true;
  try {
    await send(`reports/${cur.report.id}/delegations/${id}/cancel`, {});
    toast("已停止", "ok");
  } catch (err) { toast(err.message, "error"); }
  btn.disabled = false;
  poll();
  if (cur.branch?.id === id) loadBranch();
}

// ---------------------------------------------------------------- 模型设置浮层
function toggleSettings(force) {
  const pop = cur.host.querySelector("[data-rail-pop]");
  const btn = cur.host.querySelector("[data-rail='settings']");
  const open = typeof force === "boolean" ? force : pop.hidden;
  pop.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.classList.toggle("is-on", open);
  if (open) paintSettings();
}

function paintSettings() {
  const pop = cur.host.querySelector("[data-rail-pop]");
  const d = cur.data;
  if (!d) { pop.innerHTML = '<p class="rail-empty">读取中…</p>'; return; }
  const row = (k, label) => {
    const st = d.settings[k];
    const m = d.models.find((x) => x.id === st.model) || d.models[0];
    return `<span class="rp-l">${label}</span>
      <label class="rp-sel"><span class="vh">${label}的模型</span><select data-set="${k}" data-f="model">${d.models.map((x) => `<option value="${esc(x.id)}"${x.id === st.model ? " selected" : ""}>${esc(short(x.name))}</option>`).join("")}</select></label>
      <label class="rp-sel"><span class="vh">${label}的思考强度</span><select data-set="${k}" data-f="effort">${(m?.efforts || []).map((e) => `<option value="${esc(e.value)}"${e.value === st.effort ? " selected" : ""}>${esc(e.name)}</option>`).join("")}</select></label>`;
  };
  pop.innerHTML = `<p class="rp-h">新开时用的模型</p><div class="rp-grid">${row("coord", "协调")}${row("thread", "讨论串")}</div>
    <p class="rp-note">只管之后新开的。已经开着的，在胶囊的模型菜单里单独换。</p>`;
}

async function onChange(e) {
  const sel = e.target.closest("[data-set]");
  if (!sel || !cur?.data) return;
  const k = sel.dataset.set;
  const next = { ...cur.data.settings[k], [sel.dataset.f]: sel.value };
  if (sel.dataset.f === "model") {
    const m = cur.data.models.find((x) => x.id === sel.value);
    if (!(m?.efforts || []).some((x) => x.value === next.effort)) next.effort = (m?.efforts || []).find((x) => x.value === "high")?.value || m?.efforts?.[0]?.value;
  }
  try {
    const r = await send("coord/settings", { [k]: next });
    cur.data.settings = r.settings;
    paintSettings();
    toast(`已保存：之后新开的${k === "coord" ? "协调" : "讨论串"}用 ${short(cur.data.models.find((x) => x.id === r.settings[k].model)?.name)} · ${r.settings[k].effort}`, "ok");
  } catch (err) {
    toast(err.message, "error");
    paintSettings();
  }
}

// ---------------------------------------------------------------- 分支：派活的只读过程
function openBranch(id) {
  if (cur.branch?.id === id) return closeBranch();
  closeBranch();
  const el = document.createElement("section");
  el.className = "rail-branch";
  el.setAttribute("aria-label", "派活过程");
  el.innerHTML = '<p class="rail-empty">读取中…</p>';
  document.body.appendChild(el);
  cur.branch = { id, el, timer: null };
  el.addEventListener("click", onBranchClick);
  document.addEventListener("keydown", onBranchKey);
  render();
  loadBranch();
}

function closeBranch() {
  if (!cur?.branch) return;
  clearTimeout(cur.branch.timer);
  cur.branch.el.remove();
  cur.branch = null;
  document.removeEventListener("keydown", onBranchKey);
  if (cur.data) render();
}

function onBranchKey(e) {
  if (e.key === "Escape" && cur?.branch) {
    const a = document.activeElement;
    // 焦点在分支窗或左栏里（刚点完分支行）才关，正文或输入框里的 Esc 不抢
    if (a && (cur.branch.el.contains(a) || cur.host.contains(a) || a === document.body)) closeBranch();
  }
}

async function loadBranch() {
  const b = cur?.branch;
  if (!b) return;
  clearTimeout(b.timer);
  let r;
  try { r = await api(`reports/${cur.report.id}/delegations/${b.id}`); } catch (e) {
    b.el.innerHTML = `<p class="rail-empty">${esc(e.message)}</p>`;
    return;
  }
  if (cur?.branch !== b) return;
  paintBranch(r);
  if (r.status === "running") b.timer = setTimeout(loadBranch, 3000);
}

function steps(events) {
  const tools = new Map();
  for (const e of events || []) {
    if (e.type !== "tool") continue;
    const u = e.update || {};
    const k = u.toolCallId || `${tools.size}`;
    const prev = tools.get(k) || {};
    tools.set(k, { title: u.title || prev.title || "工具调用", kind: u.kind || prev.kind || "", status: u.status || prev.status || "" });
  }
  return [...tools.values()];
}

function paintBranch(r) {
  const b = cur.branch;
  const parent = [...(cur.data?.chats || []), ...(cur.data?.ended || [])].find((c) => c.id === r.chat_id);
  const KIND = { read: "读取", edit: "写入", delete: "删除", move: "移动", search: "搜索", execute: "执行", fetch: "访问", think: "思考" };
  const st = steps(r.events);
  const shown = st.slice(-12);
  const running = r.status === "running";
  const lastMsg = [...(r.events || [])].reverse().find((e) => e.type === "message")?.text || "";
  const statusWord = running ? `进行中 ${sinceIso(r.started_at)}` : DELEG_WORD[r.status] || r.status;
  b.el.innerHTML = `<header class="rb-head">
      ${parent ? `<button type="button" class="rb-back" data-rb="back" title="回到派它的对话">${ICON_BACK}<span>${esc(parent.title || "对话")}</span></button><span class="rb-sep" aria-hidden="true">/</span>` : ""}
      <strong class="rb-title">${esc(r.role_label)} · ${esc(short(r.model))}</strong>
      <span class="rb-meta" ${running ? `data-rb-since="${esc(r.started_at || "")}"` : ""}>${esc(r.effort || "")} · ${esc(statusWord)}</span>
      <span class="rail-sp"></span>
      ${running ? '<button type="button" class="btn small" data-rb="stop">停止</button>' : ""}
      <button type="button" class="rail-ib" data-rb="close" title="关闭（Esc）" aria-label="关闭">${ICON_X}</button>
    </header>
    <div class="rb-body">
      <p class="rb-label">派活内容${r.started_at ? `（${esc(hhmm(r.started_at))} 发出）` : ""}</p>
      <div class="rb-task">${esc(r.task || "")}</div>
      ${st.length ? `<p class="rb-label">${running ? "进行到" : "做过的操作"} · ${st.length} 步</p>
        <ol class="rb-steps">${st.length > shown.length ? `<li class="rb-more">前面还有 ${st.length - shown.length} 步</li>` : ""}${shown.map((s, i) => `<li${running && i === shown.length - 1 ? ' class="is-now"' : ""}><span>${esc(KIND[s.kind] || "操作")}</span><span>${esc(s.title)}</span>${s.status === "failed" ? '<em>失败</em>' : ""}</li>`).join("")}</ol>` : ""}
      ${running ? (lastMsg ? `<p class="rb-label">它最近说</p><div class="rb-msg ag-msg agent">${markdown(lastMsg.slice(-3000))}</div>` : "")
        : `<p class="rb-label">${r.status === "done" ? "交回的结果" : "结果"}</p><div class="rb-msg ag-msg agent">${r.result ? markdown(r.result) : `<p class="muted">${esc(r.error || "没有结果")}</p>`}</div>`}
    </div>
    <footer class="rb-foot">
      <span>${running ? "分支只读，交回后结果会自动发回原对话由它验收。要改这条派活，回原对话说。" : needsDecision(r) ? "两轮审查仍有阻断项，在完整记录里选「放行」或「继续修改」。" : "这条派活已经结束。"}</span>
      <button type="button" class="btn small" data-rb="full">完整记录</button>
      ${parent && parent.status !== "closed" ? '<button type="button" class="btn small" data-rb="back">回原对话</button>' : ""}
    </footer>`;
}

async function onBranchClick(e) {
  const k = e.target.closest("[data-rb]")?.dataset.rb;
  if (!k || !cur?.branch) return;
  const id = cur.branch.id;
  if (k === "close") return closeBranch();
  if (k === "stop") return stopDeleg(id, e.target.closest("button"));
  if (k === "full") { closeBranch(); return cur.panel.openDelegation(id); }
  if (k === "back") {
    const r = (cur.data?.delegations || []).find((x) => x.id === id);
    closeBranch();
    if (r?.chat_id && cur.data.chats.some((c) => c.id === r.chat_id)) {
      try { await cur.panel.switchTo(r.chat_id); } catch (err) { toast(err.message, "error"); }
      render();
      openWin();
    }
  }
}
