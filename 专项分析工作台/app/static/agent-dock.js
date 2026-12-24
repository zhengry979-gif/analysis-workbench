// 一站式分析工作台｜随页 Agent 面板
// 每个页面右侧都能拉出来的 Agent 对话（顶栏「Agent」按钮、快捷键 ]）。不绑定稿件、默认只读（快讯写稿也用它），
// 跟着换页，发消息时自动带上当前页面选中的那一条（快讯、线索、每周一游的一期、周报选稿）。
// 稿件页（#/r/…）已有绑定这份稿子的面板，这里让位：按钮和快捷键改为开合稿件自己的面板。
import { DockPanel, ASK_STARTERS } from "./hotnews-ask.js";
import { askContext } from "./hotnews.js";
import { toast } from "./util.js";

const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const LS_OPEN = "wb.dock.open";
const LS_WIDTH = "wb.dock.width";
const MIN_W = 340;

let dock = null; // <aside>
let panel = null; // AgentPanel，首次拉出时才创建，之后换页不销毁
let open = lsGet(LS_OPEN) === "1";
let width = Number(lsGet(LS_WIDTH)) || 0; // 0 = 跟随屏幕宽度

const onReportPage = () => document.body.classList.contains("wb-wide");
// 总览页、扩展页不放 Agent 开关（本人 12-18）：图标藏起来，快捷键不响应，开着的面板在这两页先收起，离开照旧
const onHomePage = () => {
  const path = (location.hash.replace(/^#/, "") || "/").split("?")[0];
  return path === "/" || path === "" || path === "/x" || path.startsWith("/x/");
};
const maxW = () => Math.max(MIN_W, Math.min(720, window.innerWidth - 420));
const defaultW = () => Math.round(Math.max(360, Math.min(460, window.innerWidth * 0.28)));
const widthPx = () => Math.max(MIN_W, Math.min(maxW(), width || defaultW()));

// ---------------------------------------------------------------- 当前页面选中的条目
function clip(el, n) {
  if (!el) return "";
  let t = (el.innerText || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  // 正在编辑的文字不在 innerText 里（快讯改稿、线索的看法）
  const drafts = [...el.querySelectorAll("textarea")].map((x) => x.value.trim()).filter(Boolean);
  if (drafts.length) t += `\n\n（页面上正在填写、还没保存的文字）\n${drafts.join("\n\n")}`;
  return t.length > n ? `${t.slice(0, n)}\n…（后面还有，已截断）` : t;
}

export function pageContext() {
  if (onReportPage()) return null;
  const app = document.getElementById("app");
  if (!app) return null;
  const hash = location.hash || "#/";
  const parts = hash.replace(/^#/, "").split("?")[0].split("/").filter(Boolean);
  const one = (sel) => (app.querySelector(sel)?.textContent || "").replace(/\s+/g, " ").trim();
  let kind = "";
  let title = "";
  let ref = "";
  let body = "";
  if (parts[0] === "f") {
    const cur = app.querySelector(".fl-item.is-on");
    const main = app.querySelector(".fl-main");
    if (!cur && !main) return null;
    kind = "快讯";
    title = one(".fl-main h1") || (cur?.querySelector(".fl-item-title")?.textContent || "").trim();
    ref = parts[1] || cur?.dataset.fl || "";
    body = clip(main, 7000);
    // 撰写页：正文在改稿框里，标题栏那块不含，单独带上；发群只由本人点页面按钮
    const ta = app.querySelector(".fw-text");
    if (ta) {
      const words = ta.value.trim();
      const isIdea = ta.classList.contains("is-idea");
      const src = [...app.querySelectorAll(".fw-src a")].map((a) => a.href);
      if (src.length) body += `\n\n来源：${src.join(" ")}`;
      if (words) body += `\n\n${isIdea ? "本人写的看法（还没有稿）" : "当前文稿（页面上此刻的文字，可能含还没保存的修改，以它为准）"}：\n\n${words}`;
      body += "\n\n发群和登记审批只由本人在这个页面上点按钮：不要运行 sender.py 的 send、approve、resolve。";
    }
  } else if (parts[0] === "n" && app.querySelector(".hn")) {
    return askContext(); // 热点资讯：每条一段自己的对话，内容由页面数据给，不抄屏幕
  } else if (parts[0] === "n") {
    const cur = app.querySelector(".hn-item.is-on, .rd-row.is-on");
    if (!cur) return null;
    kind = "热点资讯";
    title = (cur.querySelector(".hn-t, .rd-row-title")?.textContent || cur.textContent || "").replace(/\s+/g, " ").trim();
    ref = cur.dataset.key || cur.dataset.row || "";
    body = clip(cur.classList.contains("hn-item") ? cur : app.querySelector(".rd-detail"), 7000);
  } else if (parts[0] === "g" && parts[1]) {
    kind = "每周一游";
    title = one(".wg-head-main h1");
    ref = parts[1];
    body = clip(app.querySelector(".wg-side") || app.querySelector(".wg-body"), 7000);
  } else if (parts[0] === "p" && parts[1] === "weekly" && parts[2] === "pick") {
    kind = "周报选稿";
    title = one("h1");
    body = clip(app, 7000);
  } else {
    return null; // 总览、各列表、扩展页没有「当前这一条」
  }
  if (!title && !body) return null;
  const short = title.length > 28 ? `${title.slice(0, 28)}…` : title;
  const text = [
    `本人正在工作台的「${kind}」页，当前选中的是：${title || "（无标题）"}`,
    ref ? `条目标识：${ref}` : "",
    `页面地址：${hash}`,
    "下面是页面上这一条当前显示的内容，供你了解本人在看什么；需要原始文件或全文时，请按项目根目录的 AGENTS.md 自行查找。",
    "",
    body,
  ].filter((x, i) => x || i === 4).join("\n");
  return { key: `${kind}|${ref}|${title}`, label: `${kind}：${short || "当前这一条"}`, text };
}

function starters() {
  const c = pageContext();
  if (c?.thread) return ASK_STARTERS;
  if (document.querySelector("#app .fw-text:not(.is-idea)")) {
    return [
      "压到字节上限以内，先删次要事实，保留因果和转折",
      "对照来源核一遍事实、数字和日期，列出对不上的地方",
      "「一句话点评」给三个更直接的写法，我来挑",
    ];
  }
  if (c) {
    return [
      "用三句话概括这一条的核心事实，标出还没核实的地方",
      "这件事在过去的周报、月报、专项里写过什么？列出处",
      "这一条值得往哪个方向跟进，各需要补哪些一手来源",
    ];
  }
  return [
    "最近两期周报里，哪些事件后来有了新进展",
    "按赛道列一下进行中的专项各卡在哪一步",
  ];
}

// ---------------------------------------------------------------- 开合
function ensureDock() {
  if (dock) return;
  dock = document.createElement("aside");
  dock.id = "agent-dock";
  dock.className = "ag-dock";
  dock.setAttribute("aria-label", "Agent 面板");
  dock.dataset.module = "agent-dock";
  dock.dataset.moduleLabel = "随页 Agent 面板";
  dock.dataset.source = "app/static/agent-dock.js";
  dock.innerHTML = '<div class="ag-dock-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整 Agent 面板宽度" title="拖拽调整宽度，双击恢复默认"></div><div id="agent-dock-mount"></div>';
  document.body.appendChild(dock);
  bindResizer(dock.querySelector(".ag-dock-resizer"));
}

function apply() {
  const show = open && !onReportPage() && !onHomePage();
  if (show) {
    ensureDock();
    if (!panel) {
      panel = new DockPanel(document.getElementById("agent-dock-mount"), {
        dock: true,
        pageContext,
        starters,
        onClose: () => setOpen(false),
      });
    }
    const top = document.getElementById("site-header")?.getBoundingClientRect().bottom || 0;
    document.documentElement.style.setProperty("--dock-w", `${widthPx()}px`);
    document.documentElement.style.setProperty("--dock-top", `${Math.max(0, Math.round(top))}px`);
  }
  if (dock && dock.hidden !== !show) dock.hidden = !show;
  // 没变就不碰 class：body 的 class 变化本身会触发下面的观察器
  if (document.body.classList.contains("ag-dock-open") !== show) document.body.classList.toggle("ag-dock-open", show);
  syncButton();
  if (show) panel.refreshPageContext();
}

function syncButton() {
  const btn = document.getElementById("btn-agent-dock");
  if (!btn) return;
  btn.hidden = onHomePage();
  const pressed = onReportPage()
    ? !!document.getElementById("wb-shell") && !document.getElementById("wb-shell").classList.contains("agent-collapsed")
    : open;
  btn.setAttribute("aria-pressed", String(pressed));
}

function setOpen(v, { focus = false } = {}) {
  open = v;
  lsSet(LS_OPEN, v ? "1" : "0");
  apply();
  if (v && focus) setTimeout(() => dock?.querySelector(".ag-compose textarea")?.focus(), 0);
  if (!v) document.getElementById("btn-agent-dock")?.focus({ preventScroll: true });
}

function toggle() {
  if (onHomePage()) return;
  if (onReportPage()) {
    // 稿件页：开合绑定这份稿子的面板
    document.getElementById("btn-agent-toggle")?.click();
    return setTimeout(syncButton, 0);
  }
  setOpen(!open, { focus: true });
}

export function openAgentDock() {
  if (onReportPage()) return;
  if (!open) setOpen(true, { focus: true });
}

// 页面上的按钮（快讯「让 Agent 写稿」）替本人把一段话发给右侧面板：先拉开，等面板就绪再发
export async function askDock(text) {
  setOpen(true, { focus: true });
  for (let i = 0; i < 100 && !panel?._ready; i += 1) await new Promise((r) => setTimeout(r, 100));
  if (!panel?._ready) return toast("Agent 面板没有准备好，稍后再点一次", "error");
  panel.fillInput(text);
  return panel._send();
}

function bindResizer(handle) {
  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add("dragging");
    document.body.classList.add("ag-dock-resizing");
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    width = Math.round(Math.max(MIN_W, Math.min(maxW(), window.innerWidth - e.clientX)));
    document.documentElement.style.setProperty("--dock-w", `${width}px`);
  });
  const stop = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    document.body.classList.remove("ag-dock-resizing");
    lsSet(LS_WIDTH, String(width));
  };
  handle.addEventListener("pointerup", stop);
  handle.addEventListener("pointercancel", stop);
  handle.addEventListener("dblclick", () => {
    width = 0;
    lsSet(LS_WIDTH, "0");
    document.documentElement.style.setProperty("--dock-w", `${widthPx()}px`);
  });
}

export function initAgentDock() {
  document.getElementById("btn-agent-dock")?.addEventListener("click", toggle);
  // 热点资讯页每条的「问 AI」：拉出面板并把光标放进输入框
  document.addEventListener("wb:ask-ai", () => setOpen(true, { focus: true }));
  // 快捷键 ]：稿件页由 app.js 处理（开合稿件面板），其余页面开合随页面板
  document.addEventListener("keydown", (e) => {
    if (e.key !== "]" || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    const t = e.target;
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (document.querySelector("dialog[open]")) return;
    if (onReportPage()) return setTimeout(syncButton, 0);
    if (onHomePage()) return;
    e.preventDefault();
    setOpen(!open, { focus: true });
  });
  // 换页、页面内容重画（换选中的条目）后：重新对齐并刷新「当前这一条」
  let timer = 0;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(apply, 120);
  };
  window.addEventListener("hashchange", later);
  window.addEventListener("resize", later);
  const app = document.getElementById("app");
  if (app) new MutationObserver(later).observe(app, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-current"] });
  new MutationObserver(later).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  apply();
}
