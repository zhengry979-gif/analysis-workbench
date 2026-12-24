// 一站式分析工作台｜稿件页的过程资料子页面
// 写专项时常要另整理一份过程资料（不进最终报告正文）。它存成专项目录里的「过程资料-<名称>.md」，
// 在稿件页里开成一个浮在正文上的子页面：拖标题栏移动，拖边缘改大小，位置和大小记在浏览器里。
// 子页面里嵌的就是本站的稿件页（/?embed=1#/r/<专项>?file=<文件>），所以编辑模式、Agent 胶囊、
// 历史快照、全文源码都和写主稿时一样；子页面里的 Agent 是单独的一段对话（scope=proc:<文件>），
// 第一次开聊时带上主对话最近的内容（地址里的 from），标题栏「带回主对话」把资料和讨论要点送回主对话；嵌入时由 app.js 隐去顶栏、报告标签和只对主稿有意义的按钮。
// 工具条上的「过程资料」按钮列出这个专项已有的几份，可新建，也可把专项目录里已有的 md 添加进来（只登记，不挪文件）。换到别的专项或离开稿件页时子页面关掉，
// 回到这个专项时按上次的样子重新打开。标题栏的最小化把子页面收成贴在右边的小标签（里面的网页和对话不断）：
// 鼠标移上去展开，可放大回来或关闭；收着的时候子页面的 Agent 回复完了或在等授权，标签上亮红点。样式在 theme.css 末尾「过程资料子页面」一段。
import { api, send, esc, toast } from "./util.js";

const LS_BOX = "wb.subpage.v1"; // { x, y, w, h }
const LS_OPEN = "wb.subpage.open"; // { <专项 ID>: 文件名 }
const LS_MIN = "wb.subpage.min"; // { <专项 ID>: true }：这个专项的子页面收成了右侧的小标签
const POLL_MS = 4000; // 收起时隔多久看一眼子页面的 Agent 有没有回复完
const MIN_W = 420;
const MIN_H = 320;
const MARGIN = 8;

const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_CLOSE = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');
const ICON_DOC = svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6"/><path d="M9 17h4"/>');
const ICON_MIN = svg('<path d="M6 12h12"/>');
const ICON_OPEN = svg('<path d="M9 4H5a1 1 0 0 0-1 1v4"/><path d="M15 20h4a1 1 0 0 0 1-1v-4"/><path d="m4 4 6 6"/><path d="m20 20-6-6"/>');
const ICON_FULL = svg('<path d="M14 5h5v5"/><path d="m19 5-7 7"/><path d="M19 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4"/>');
const nameOf = (file) => file.split("/").pop().replace(/^过程资料-/, "").replace(/\.md$/, "");

let win = null; // { el, rid, file }
let menu = null;

export const subpageButtonHtml = () => `<button type="button" class="btn tb-ic" id="btn-subpage" aria-haspopup="menu" aria-label="过程资料" title="过程资料：不进报告正文的整理稿，开成可拖动的子页面">${ICON_DOC}</button>`;

function remember(rid, file) {
  const o = lsGet(LS_OPEN);
  if (file) o[rid] = file; else delete o[rid];
  lsSet(LS_OPEN, o);
}

export function closeSubpage({ forget = false } = {}) {
  if (!win) return;
  if (forget) {
    remember(win.rid, null);
    const o = lsGet(LS_MIN);
    delete o[win.rid];
    lsSet(LS_MIN, o);
  }
  win.cleanup();
  win = null;
}

function place(el) {
  const b = lsGet(LS_BOX);
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const w = clamp(b.w || Math.round(Math.min(760, vw * 0.44)), MIN_W, vw - MARGIN * 2);
  const h = clamp(b.h || Math.round(vh * 0.76), MIN_H, vh - MARGIN * 2);
  const x = clamp(b.x ?? vw - w - 24, MARGIN, vw - w - MARGIN);
  const y = clamp(b.y ?? 104, MARGIN, vh - h - MARGIN);
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  return { x, y, w, h };
}

// hooks：{ mainChatId(): 主对话的 id，bring(label, text): 把一段上下文放进主对话的输入框 }
export function openSubpage(rid, file, hooks = {}) {
  if (win && win.rid === rid && win.file === file) return;
  closeSubpage();
  const el = document.createElement("section");
  el.className = "sub-win";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", `过程资料：${nameOf(file)}`);
  el.dataset.module = "subpage";
  el.dataset.moduleLabel = "过程资料子页面";
  el.dataset.source = "app/static/subpage.js";
  // from：主对话的 id。子页面里第一次开聊时，后端把主对话最近的内容作为切片带给它
  const from = hooks.mainChatId?.() || "";
  const src = `/?embed=1#/r/${rid}?file=${encodeURIComponent(file)}${from ? `&from=${encodeURIComponent(from)}` : ""}`;
  el.innerHTML = `
    <header class="sub-head" title="拖动移动；双击回到默认位置">
      <span class="sub-title">${esc(nameOf(file))}</span>
      ${hooks.bring ? '<button type="button" class="rd-link sub-bring" data-sub="bring" title="把这份资料和子页面里的讨论要点放进主对话的输入框">带回主对话</button>' : ""}
      <a class="icon-btn" href="#/r/${rid}?file=${encodeURIComponent(file)}" title="整页打开" aria-label="整页打开">${ICON_FULL}</a>
      <button type="button" class="icon-btn" data-sub="min" title="最小化：收成右侧的小标签" aria-label="最小化">${ICON_MIN}</button>
      <button type="button" class="icon-btn" data-sub="close" title="关闭子页面" aria-label="关闭子页面">${ICON_CLOSE}</button>
    </header>
    <iframe class="sub-frame" src="${esc(src)}" title="过程资料：${esc(nameOf(file))}"></iframe>
    ${["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((d) => `<span class="sub-rz" data-rz="${d}" aria-hidden="true"></span>`).join("")}`;
  document.body.appendChild(el);
  let box = place(el);

  let drag = null; // { mode: "move" | 方向, sx, sy, box }
  const onDown = (e) => {
    const rz = e.target.closest("[data-rz]");
    const head = e.target.closest(".sub-head");
    if (e.button !== 0 || (!rz && !head) || e.target.closest(".icon-btn, .sub-bring")) return;
    drag = { mode: rz ? rz.dataset.rz : "move", sx: e.clientX, sy: e.clientY, box: { ...box }, id: e.pointerId, t: rz || head };
    drag.t.setPointerCapture(e.pointerId);
    el.classList.add("is-dragging"); // 拖动时子页面里的网页不接鼠标，否则指针一进去就断
    e.preventDefault();
  };
  const onMove = (e) => {
    if (!drag) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    let { x, y, w, h } = drag.box;
    if (drag.mode === "move") {
      x = clamp(x + dx, MARGIN, vw - w - MARGIN);
      y = clamp(y + dy, MARGIN, vh - h - MARGIN);
    } else {
      if (drag.mode.includes("e")) w = clamp(w + dx, MIN_W, vw - x - MARGIN);
      if (drag.mode.includes("s")) h = clamp(h + dy, MIN_H, vh - y - MARGIN);
      if (drag.mode.includes("w")) {
        const nx = clamp(x + dx, MARGIN, x + w - MIN_W);
        w += x - nx;
        x = nx;
      }
      if (drag.mode.includes("n")) {
        const ny = clamp(y + dy, MARGIN, y + h - MIN_H);
        h += y - ny;
        y = ny;
      }
    }
    box = { x, y, w, h };
    Object.assign(el.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  };
  const onUp = () => {
    if (!drag) return;
    try { drag.t.releasePointerCapture(drag.id); } catch {}
    drag = null;
    el.classList.remove("is-dragging");
    lsSet(LS_BOX, box);
  };
  const onResize = () => { box = place(el); };
  const onHash = () => {
    // 换到别的专项或离开稿件页：关掉（记着，回来再开）
    if (!location.hash.startsWith(`#/r/${rid}`)) closeSubpage();
  };
  el.addEventListener("pointerdown", onDown);
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", onUp);
  el.addEventListener("pointercancel", onUp);
  el.querySelector(".sub-head").addEventListener("dblclick", (e) => {
    if (e.target.closest(".icon-btn, .sub-bring")) return;
    lsSet(LS_BOX, {});
    box = place(el);
  });
  el.querySelector('[data-sub="close"]').addEventListener("click", () => closeSubpage({ forget: true }));
  el.querySelector('[data-sub="bring"]')?.addEventListener("click", async (e) => {
    // 带回主对话：资料全文 + 子页面里最近的讨论，作为一块上下文放进主对话输入框，由本人补一句再发
    const b = e.currentTarget;
    b.disabled = true;
    try {
      const [{ text }, { live }] = await Promise.all([
        api(`reports/${rid}/raw?file=${encodeURIComponent(file)}`),
        api(`reports/${rid}/chats?scope=${encodeURIComponent(`proc:${file}`)}`),
      ]);
      let talk = "";
      if (live[0]) talk = (await api(`chats/${live[0].id}/slice`).catch(() => ({}))).text || "";
      const body = text.length > 40000 ? `${text.slice(0, 40000)}\n…（后面还有，已截断；全文见文件）` : text;
      hooks.bring(`过程资料：${nameOf(file)}`, `这是本专项的过程资料「${nameOf(file)}」（专项目录下的 ${file}，不进最终报告正文），已经整理到下面这个程度，请把它作为接下来讨论和写主稿的依据。\n\n【过程资料全文】\n${body}\n【过程资料全文结束】${talk ? `\n\n${talk}` : ""}`);
      toast(talk ? "资料和子页面里的讨论已放进主对话输入框，补一句话再发" : "资料已放进主对话输入框，补一句话再发", "ok");
    } catch (err) {
      toast(err.message, "error");
    }
    b.disabled = false;
  });
  window.addEventListener("resize", onResize);
  window.addEventListener("hashchange", onHash);
  remember(rid, file);

  // ---------------------------------------------------------- 最小化成右侧的小标签
  const tab = document.createElement("div");
  tab.className = "sub-tab";
  tab.hidden = true;
  tab.innerHTML = `
    <button type="button" class="sub-tab-main" data-tab="open" title="放大：重新显示「${esc(nameOf(file))}」">
      ${ICON_DOC}<span class="sub-tab-name">${esc(nameOf(file))}</span><i class="sub-tab-dot" hidden></i>
    </button>
    <span class="sub-tab-acts">
      <button type="button" class="icon-btn" data-tab="open" title="放大" aria-label="放大">${ICON_OPEN}</button>
      <button type="button" class="icon-btn" data-tab="close" title="关闭子页面" aria-label="关闭子页面">${ICON_CLOSE}</button>
    </span>`;
  document.body.appendChild(tab);
  const dot = tab.querySelector(".sub-tab-dot");
  let timer = 0;
  let wasBusy = false;
  const poll = async () => {
    // 收着的时候：Agent 从运行中变成停下（回复完了），或在等授权 → 亮红点
    try {
      const { live } = await api(`reports/${rid}/chats?scope=${encodeURIComponent(`proc:${file}`)}`);
      const busy = live.some((c) => c.busy);
      const perm = live.some((c) => c.pending_permissions > 0);
      if ((wasBusy && !busy) || perm) {
        dot.hidden = false;
        tab.classList.add("has-news");
        tab.querySelector(".sub-tab-main").title = perm ? "Agent 在等你授权，点开看" : "Agent 回复完了，点开看";
      }
      wasBusy = busy;
    } catch {}
    timer = setTimeout(poll, POLL_MS);
  };
  const setMin = (on) => {
    const o = lsGet(LS_MIN);
    if (on) o[rid] = true; else delete o[rid];
    lsSet(LS_MIN, o);
    el.classList.toggle("is-min", on); // 只是藏起来，里面的网页和对话照常
    tab.hidden = !on;
    clearTimeout(timer);
    if (on) {
      wasBusy = false;
      poll();
    } else {
      dot.hidden = true;
      tab.classList.remove("has-news");
      tab.querySelector(".sub-tab-main").title = `放大：重新显示「${nameOf(file)}」`;
      box = place(el);
    }
  };
  el.querySelector('[data-sub="min"]').addEventListener("click", () => setMin(true));
  tab.addEventListener("click", (e) => {
    const a = e.target.closest("[data-tab]")?.dataset.tab;
    if (a === "open") setMin(false);
    else if (a === "close") closeSubpage({ forget: true });
  });
  if (lsGet(LS_MIN)[rid]) setMin(true);
  // 人在别的专项时这份资料的 Agent 回复完了：回来时如果子页面收着，小标签上直接亮红点
  if (hooks.takeSubNews?.(file) && !tab.hidden) {
    dot.hidden = false;
    tab.classList.add("has-news");
    tab.querySelector(".sub-tab-main").title = "Agent 回复完了，点开看";
  }

  win = {
    el, rid, file,
    cleanup() {
      clearTimeout(timer);
      tab.remove();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("hashchange", onHash);
      el.remove();
    },
  };
}

// 稿件页画好后调用：接上「过程资料」按钮；这个专项上次开着子页面的话重新打开
export function bindSubpage(r, doc, hooks = {}) {
  menu?.remove();
  menu = null;
  if (win && win.rid !== r.id) closeSubpage();
  const btn = document.getElementById("btn-subpage");
  if (!btn) return;
  let list = r.proc || [];
  const last = lsGet(LS_OPEN)[r.id];
  if (last && doc?.file !== last && list.some((p) => p.file === last)) openSubpage(r.id, last, hooks);
  else if (last && !list.some((p) => p.file === last)) remember(r.id, null);

  menu = document.createElement("div");
  menu.id = "wb-sub-menu";
  menu.className = "wb-menu sub-menu";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "过程资料");
  document.body.appendChild(menu);
  btn.setAttribute("popovertarget", "wb-sub-menu");
  const canNew = r.status === "active";
  let cands = null; // 点了「添加已有文件」才去取：专项目录里还没算作过程资料的 md
  const paint = () => {
    menu.innerHTML = `
      ${list.map((p) => `<button type="button" class="wb-menu-item" role="menuitem" data-file="${esc(p.file)}" title="${esc(p.file)}" ${win?.file === p.file ? 'aria-current="true"' : ""}><span>${esc(p.name)}</span></button>`).join("")}
      ${list.length ? '<div class="wb-menu-sep" role="separator"></div>' : ""}
      ${canNew ? `<form class="sub-new"><input type="text" name="name" maxlength="40" placeholder="新建一份，写个名称" autocomplete="off" aria-label="新过程资料的名称"><button type="submit" class="btn">新建</button></form>` : ""}
      ${cands === null ? '<button type="button" class="wb-menu-item" data-cands><span>添加已有文件</span><span class="hint">专项目录里的 md</span></button>'
        : cands.length ? `<div class="sub-cands">${cands.map((c) => `<button type="button" class="wb-menu-item" data-add="${esc(c.file)}" title="${esc(c.file)}"><span>${esc(c.file)}</span></button>`).join("")}</div>`
        : '<p class="sub-empty">专项目录里没有别的 md 了。</p>'}`;
  };
  paint();
  menu.addEventListener("beforetoggle", async (e) => {
    if (e.newState !== "open") return;
    const rect = btn.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.left = `${Math.max(12, Math.min(window.innerWidth - 292, rect.left))}px`;
    cands = null;
    try {
      list = (await api(`reports/${r.id}`)).report.proc || [];
    } catch {}
    paint();
  });
  menu.addEventListener("click", async (e) => {
    if (e.target.closest("[data-cands]")) {
      try {
        cands = (await api(`reports/${r.id}/proc-candidates`)).items;
      } catch (err) {
        return toast(err.message, "error");
      }
      return paint();
    }
    const add = e.target.closest("[data-add]");
    if (add) {
      // 只登记一笔，不移动也不改这个文件
      try {
        const { proc } = await send(`reports/${r.id}/proc`, { add: add.dataset.add });
        list = [proc, ...list.filter((p) => p.file !== proc.file)];
        try { menu.hidePopover(); } catch {}
        openSubpage(r.id, proc.file, hooks);
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    }
    const b = e.target.closest("[data-file]");
    if (!b) return;
    try { menu.hidePopover(); } catch {}
    openSubpage(r.id, b.dataset.file, hooks);
  });
  menu.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = menu.querySelector('[name="name"]');
    try {
      const { proc } = await send(`reports/${r.id}/proc`, { name: input.value });
      list = [proc, ...list];
      try { menu.hidePopover(); } catch {}
      paint();
      openSubpage(r.id, proc.file, hooks);
    } catch (err) {
      toast(err.message, "error");
      input.focus();
    }
  });
}
