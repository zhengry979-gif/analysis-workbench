// 专项分析工作台｜路由与页面
import { api, send, esc, markdown, toast, relTime, debounce, ICONS, FIND_KEY, isFindKey } from "./util.js";
import { AgentPanel } from "./agent-panel.js";
import { initAgentDock, openAgentDock } from "./agent-dock.js";
import { mountAgentCapsule, unmountAgentCapsule, setAgentCapsuleHidden } from "./agent-capsule.js";
import { bindSubpage, openSubpage, subpageButtonHtml } from "./subpage.js";
import { mountRail, unmountRail, railToggle } from "./rail.js";
import { mountDocShell, unmountDocShell, keepTitleMeta, placeTitleMeta } from "./doc-shell.js";
import { initRestart, RESTART_BTN } from "./site-restart.js";
import { initRadarSync } from "./radar-sync.js";
import { initDevInspector, configureInspector } from "./dev-inspector.js";
import { initLightbox } from "./lightbox.js";
import { initChartEditor } from "./chart-editor.js";
import { renderHome as renderHomeBoard } from "./home.js";
import { initPalette, openPalette, invalidatePalette } from "./palette.js";
import { renderExtensions } from "./extensions.js";
import { renderWeeklyGameList, renderWeeklyGameIssue, openWgUpload } from "./weekly-game.js";
import { renderWgReview } from "./wg-review.js";
import { renderBoxReview, mountBoxInbox } from "./box-review.js";
import { refreshBadge } from "./radar.js";
import { renderHotnews as renderRadar } from "./hotnews.js"; // v1.50 热点资讯页（旧筛选台 renderRadar 仍在 radar.js，未删）
import { renderFlash } from "./flash.js";
import { renderPicks } from "./picks.js";
import { initPolish, polishTarget, runPolish, disposePolish } from "./polish.js";
import { initFormat, formatTarget, formatState, runFormat, restoreSelection, formatButtonsHtml, colorMenuHtml } from "./format.js";
import { bindKeyPoints } from "./keypoints.js";
import { openSideWindow, closeSideWindow } from "./sidewin.js";
import { wecomButtonHtml, bindWecom, refreshWecom, disposeWecom } from "./wecom-doc.js";

const app = document.getElementById("app");
const lsGet = (k, d = null) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

const ICON_SEARCH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
// 工具条图标（v1.47 工具条以图标为主；统一 1.75 线宽线性图标，名称在悬停提示里，见 topbar.js）
const TB = {
  stamp: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-3-3c-1.66 0-3 1-3 3s1 2 1 3.5V13"/></svg>',
  unlock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.17 6.81a1 1 0 0 0-3.98-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/></svg>',
  list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6h11"/><path d="M10 12h11"/><path d="M10 18h11"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>',
  review: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 13v8"/><path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2"/><path d="m8 17 4-4 4 4"/></svg>',
};
const ICON_MORE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>';
const ICON_TOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/></svg>';

const state = {
  report: null, // 当前专项描述
  doc: null, // 当前文档（含 sha、file、editable）
  rawText: null, // 当前文档最新 Markdown 原文
  diffBaseText: null, // Agent 修改前的基准 Markdown 原文
  diffHunks: [], // 待审阅的 Agent 修改块
  diffCursor: 0,
  panel: null,
  pollTimer: null,
  editing: false,
  // 目录：没手动设过时，窄屏（< 1440px）默认收起成细条
  tocCollapsed: true, // 目录是贴在左边缘的抽屉，默认收起，打开时浮在正文上方
  agentCollapsed: lsGet("wb.capsule.hidden") === "1",
  agentWidth: Number(lsGet("wb.agent.width")) || 0, // 0 = 跟随屏幕宽度（约三成，400–600px）
  homeQuery: "",
};

// 嵌在稿件页的过程资料子页面里（/?embed=1，见 subpage.js）：不显示顶栏和报告标签，也不改标签记录
const EMBED = new URLSearchParams(location.search).get("embed") === "1";
if (EMBED) document.documentElement.classList.add("wb-embed");

// ---------------------------------------------------------------- 路由
function parseHash() {
  const h = location.hash.replace(/^#/, "") || "/";
  const [path, qs] = h.split("?");
  return { parts: path.split("/").filter(Boolean), q: new URLSearchParams(qs || "") };
}

async function route() {
  const { parts, q } = parseHash();
  teardownReport();
  document.querySelectorAll("#nav a").forEach((a) => a.classList.remove("active"));
  if (parts[0] === "r" && parts[1]) {
    document.body.classList.add("wb-wide");
    return renderReport(parts[1], q.get("file"));
  }
  document.body.classList.remove("wb-wide");
  document.body.classList.toggle("wg-wide", (parts[0] === "g" || parts[0] === "s") && !!parts[1]);
  if (parts[0] === "g") {
    // 每周一游：实习生撰写、本人验收，只看稿和收稿
    navActive("game");
    if (parts[1]) {
      document.getElementById("footer-mount").innerHTML = "";
      if (parts[2] === "review") return renderWgReview(app, parts[1], { n: q.get("n"), p: q.get("p"), cmp: q.get("cmp") });
      return renderWeeklyGameIssue(app, parts[1], { v: q.get("v"), d: q.get("d") });
    }
    await renderWeeklyGameList(app, { query: q.get("s") });
    return renderFooter();
  }
  if (parts[0] === "s" && parts[1]) {
    // 周报、月报审稿：实习生经交稿箱交来的 md 稿（box-review.js）
    document.getElementById("footer-mount").innerHTML = "";
    return renderBoxReview(app, parts[1], { n: q.get("n"), cmp: q.get("cmp") });
  }
  refreshBadge();
  if (parts[0] === "f") {
    // 快讯：改稿定稿、初审预览、转二审、发八卦群
    navActive("flash");
    await renderFlash(app, { id: parts[1] });
    return renderFooter();
  }
  if (parts[0] === "n") {
    // 热点资讯：三路采集端推来的热点排在一页，逐条定去向（hotnews.js）
    navActive("radar");
    await renderRadar(app, { date: parts[1], tab: q.get("tab") || undefined, key: q.get("k") || undefined });
    return renderFooter();
  }
  if (parts[0] === "p" && parts[1] === "weekly" && parts[2] === "pick") {
    // 周报选稿台：每赛道最多 4 条，回填信息库前先看差异
    navActive("weekly");
    await renderPicks(app, { no: q.get("no") });
    return renderFooter();
  }
  if (parts[0] === "p" && PERIODIC[parts[1]]) {
    navActive(parts[1]);
    return renderPeriodic(parts[1], q.get("s"));
  }
  if (parts[0] === "agent") {
    // 旧的独立 Agent 页已并入随页面板：旧链接回到总览并把面板拉出来
    openAgentDock();
    location.replace("#/");
    return;
  }
  if (parts[0] === "x") {
    navActive("ext");
    document.getElementById("footer-mount").innerHTML = "";
    return renderExtensions(app, { tab: parts[1] });
  }
  navActive("home"); // 进行中 / 已完成 由页内分段控件筛选
  return renderHome(q.get("f"));
}

function navActive(key) {
  document.querySelector(`#nav a[data-nav="${key}"]`)?.classList.add("active");
}

function teardownReport() {
  stashTab();
  toggleToc(true);
  clearInterval(state.pollTimer);
  state.pollTimer = null;
  closeSideQuestion();
  closeCommentBox();
  commentMarks.clear();
  hideSelectionPill();
  disposePolish();
  disposeWecom();
  unmountDocShell();
  unmountAgentCapsule();
  unmountRail();
  state.panel?.destroy();
  state.panel = null;
  state.report = null;
  state.doc = null;
  state.rawText = null;
  state.diffBaseText = null;
  state.diffHunks = [];
  state.diffCursor = 0;
  state.editing = false;
  configureInspector({});
  unmountInspector();
}

// ---------------------------------------------------------------- 总览
async function renderHome() {
  await renderHomeBoard(app, { state, onCreate: newPeriodic, onUpload: openWgUpload });
  renderFooter();
}

// 页脚只留一行：这是本机工具，不需要整屏的站点页脚
function renderFooter() {
  document.getElementById("footer-mount").innerHTML = `
    <footer class="wb-foot" data-module="site-footer" data-module-label="全站页脚" data-source="app/static/app.js#renderFooter">
      <span>写入前自动快照</span>
    </footer>`;
}

// 从总览、顶栏或 ⌘F 直接新建一期：先取建议期号和已有期次，再开同一个对话框
async function newPeriodic(kind) {
  try {
    const data = await api(`periodic/${kind}`);
    openPeriodicNew(kind, data.suggest, data.items);
  } catch (e) {
    toast(e.message, "error");
  }
}

// ---------------------------------------------------------------- 周报 / 双周汇报 / 月报
const PERIODIC = {
  weekly: { label: "周报", lede: "每期覆盖上周五至本周四，按期号排列。" },
  biweekly: { label: "双周汇报", lede: "每期一个会议日期目录，按版本迭代，定稿后导出连续式网页。" },
  monthly: { label: "月报", lede: "每月两份：AI 游戏、AI 游戏引擎。以当月周报为主、信息库为辅。" },
};

const fmtDay = (d) => (d ? `${Number(d.slice(5, 7))}.${d.slice(8, 10)}` : "");

function periodicRow(kind, r) {
  const ver = r.max_version ? `v${r.max_version}` : "";
  let name, span, meta;
  if (kind === "weekly") {
    name = `<span class="pr-no">${esc(r.issue)}</span><span class="pr-name">期</span>`;
    span = r.start_date ? `${fmtDay(r.start_date)}–${fmtDay(r.end_date)}` : "";
    meta = "";
  } else if (kind === "biweekly") {
    name = `<span class="pr-no">${esc(fmtDay(r.meeting_date))}</span><span class="pr-name">汇报</span>`;
    span = r.start_date ? `涵盖 ${fmtDay(r.start_date)}–${fmtDay(r.end_date)}` : "";
    meta = [r.covers, `最新 ${ver}`, r.has_html ? "已导出网页" : ""].filter(Boolean).join("，");
  } else {
    name = `<span class="pr-no">${esc(String(Number(r.month.slice(5))))}</span><span class="pr-name">月</span>`;
    span = `${r.month.slice(0, 4)} 年`;
    meta = "";
  }
  return `<a class="pr-row" href="#/r/${esc(r.id)}" data-module="periodic-row" data-module-label="${esc(r.topic)}">
    <span class="pr-key">${name}</span>
    <span class="pr-title">${r.status === "active" ? '<span class="pr-state">撰写中</span>' : ""}${esc(r.title)}${meta ? `<small>${esc(meta)}</small>` : ""}</span>
    <span class="pr-span">${esc(span)}</span>
    <time class="pr-time">更新于 ${esc(relTime(r.mtime))}</time>
  </a>`;
}

async function renderPeriodic(kind, query) {
  const k = PERIODIC[kind];
  document.title = `${k.label}｜一站式分析工作台`;
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await api(`periodic/${kind}`);
  } catch (e) {
    app.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    return;
  }
  const items = data.items;
  // 月报按月份分组，两份并排；周报、双周一行一期
  const writing = items.filter((r) => r.status === "active").length;
  app.innerHTML = `
    <header class="pl-head" data-module="periodic-head" data-module-label="${esc(k.label)}页眉" data-source="app/static/app.js#renderPeriodic">
      <div class="pl-head-main">
        <h1>${esc(k.label)}</h1>
        <p class="pl-lede">${esc(k.lede)}${data.info.exists ? "" : `没找到目录 <code>${esc(data.info.root)}</code>。`}</p>
      </div>
      <label class="hb-search" aria-label="筛选${esc(k.label)}">
        <input type="search" id="pr-search" placeholder="筛选标题或期号" value="${esc(query || "")}" autocomplete="off">
      </label>
      ${kind === "weekly" ? '<a class="btn" href="#/p/weekly/pick">本期选稿</a>' : ""}
      <button type="button" class="btn primary" id="btn-pr-new">新建${esc(k.label)}</button>
    </header>
    <p class="pl-count">共 <span class="num">${items.length}</span> 期${writing ? `，<span class="num">${writing}</span> 期撰写中` : ""}，最新在前</p>
    <div id="pr-list"></div>`;
  const paint = () => {
    const q = (document.getElementById("pr-search")?.value || "").trim().toLowerCase();
    const shown = items.filter((r) => !q || `${r.title} ${r.topic} ${r.key}`.toLowerCase().includes(q));
    const mount = document.getElementById("pr-list");
    if (!mount) return;
    if (!shown.length) {
      mount.innerHTML = `<p class="hb-clear">${q ? `没有标题或期号里带「${esc(q)}」的${esc(k.label)}。` : `还没有${esc(k.label)}。点「新建${esc(k.label)}」开第一期，或把文件按「${esc(data.info.naming)}」放好后刷新。`}</p>`;
      return;
    }
    mount.innerHTML = `<div class="pr-rows" data-kind="${esc(kind)}">${shown.map((r) => periodicRow(kind, r)).join("")}</div>`;
  };
  paint();
  mountBoxInbox(kind, document.getElementById("pr-list")); // 实习生经交稿箱交来的稿
  document.getElementById("pr-search")?.addEventListener("input", paint);
  document.getElementById("btn-pr-new")?.addEventListener("click", () => openPeriodicNew(kind, data.suggest, items));
  renderFooter();
}

const shortDate = (d) => (d || "").slice(5).replace("-", ".");

// 期刊状态并进工具条：标题前是「全部X」面包屑，标题后是状态小签（说明放悬停提示），定稿/重开按钮在右侧工具区
function periodicCrumb(r) {
  const k = PERIODIC[r.kind];
  return `<a class="crumb" href="#/p/${esc(r.kind)}" title="全部${esc(k.label)}">${esc(k.label)}</a><span class="sep" aria-hidden="true">/</span>`;
}

function periodicChip(r) {
  const span = r.start_date ? `周期 ${r.start_date} 至 ${r.end_date}。` : "";
  const range = r.start_date ? `<span class="pr-chip-range">${esc(shortDate(r.start_date))}–${esc(shortDate(r.end_date))}</span>` : "";
  let label, tip, cls;
  if (r.status === "active") {
    [label, tip, cls] = ["撰写中", `撰写中：可改字、编辑源码，写入前自动快照。${span}写完点右侧「定稿」。`, "is-active"];
  } else if (r.can_reopen) {
    [label, tip, cls] = ["已定稿", `已定稿，只读。${span}这是最新一期，需要修改可以点右侧「重新打开」。`, "is-final"];
  } else {
    [label, tip, cls] = ["已定稿", `已定稿，只读。${span}历史期次不能改写。`, "is-final"];
  }
  return `<span class="pr-chip ${cls}" tabindex="0" title="${esc(tip)}" aria-label="${esc(tip)}">${label}${range}</span>`;
}

function periodicAction(r) {
  if (r.status === "active") return `<button type="button" class="btn tb-labeled" id="btn-pr-final" title="标为定稿，转为只读">${TB.stamp}定稿</button><span class="divider" aria-hidden="true"></span>`;
  if (r.can_reopen) return `<button type="button" class="btn tb-labeled" id="btn-pr-reopen" title="最新一期，可以重新打开改写">${TB.unlock}重新打开</button><span class="divider" aria-hidden="true"></span>`;
  return "";
}

function bindPeriodicBanner(r) {
  const flip = async (open) => {
    const msg = open
      ? `重新打开「${r.topic}」？打开后可以在站内改写，改完记得再点「定稿」。`
      : `把「${r.topic}」标为定稿？定稿后转为只读，Agent 也不能再改它。`;
    if (!confirm(msg)) return;
    try {
      await send(`reports/${r.id}/${open ? "reopen" : "finalize"}`);
      toast(open ? "已重新打开，可以编辑" : "已定稿", "ok");
      route();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  document.getElementById("btn-pr-final")?.addEventListener("click", () => flip(false));
  document.getElementById("btn-pr-reopen")?.addEventListener("click", () => flip(true));
}

// 新建一期：周报自动接下一期；双周选会议日期，自动带出涵盖的两期周报；月报选月份和哪几份
function openPeriodicNew(kind, sug, items) {
  const k = PERIODIC[kind];
  document.getElementById("dlg-panel-title").textContent = `新建${k.label}`;
  let fields = "";
  if (kind === "weekly") {
    fields = `<label class="field"><span>期号</span><input name="issue" type="number" min="1" required value="${esc(sug.issue)}"></label>
      <p class="muted small" id="pr-new-hint">周期 ${esc(sug.start)} 至 ${esc(sug.end)}（上周五至本周四）。将按模板创建 <code>周报/第${esc(sug.issue)}期-AI游戏引擎&amp;AI游戏周报.md</code>。</p>`;
  } else if (kind === "biweekly") {
    fields = `<label class="field"><span>会议日期</span><input name="date" type="date" required value="${esc(sug.date)}"></label>
      <div class="pr-cover">
        <label class="field"><span>资讯窗口开始</span><input name="cover_start" type="date" required value="${esc(sug.cover_start)}"></label>
        <label class="field"><span>资讯窗口结束</span><input name="cover_end" type="date" required value="${esc(sug.cover_end)}"></label>
      </div>
      <p class="muted small" id="pr-new-hint"></p>`;
  } else {
    const have = new Set(items.map((d) => d.key));
    const box = (s, label) => `<label class="check"><input type="checkbox" name="series" value="${s}" ${sug.series.includes(s) ? "checked" : ""}> ${label}</label>`;
    fields = `<label class="field"><span>月份</span><input name="month" type="month" required value="${esc(sug.month)}"></label>
      ${box("AI游戏", "AI 游戏月报")}${box("AI游戏引擎", "AI 游戏引擎月报")}
      <p class="muted small">已存在的月报不会被覆盖。${have.size ? "" : ""}</p>`;
  }
  panelBody.innerHTML = `<form id="form-pr-new" class="pr-new">${fields}
    <p class="error small" id="pr-new-err" role="alert" hidden></p>
    <div class="dlg-foot" style="padding:12px 0 0"><span class="spacer"></span><button type="button" class="btn" id="btn-pr-cancel">取消</button><button type="submit" class="btn primary" id="btn-pr-create">创建</button></div></form>`;
  dlgPanel.showModal();
  const form = document.getElementById("form-pr-new");
  const err = document.getElementById("pr-new-err");
  if (kind === "biweekly") {
    // 默认窗口：上次汇报涵盖期的次日 → 本次会议前一天；会议改期时跟着重算，手动改过的日期不再被覆盖
    const hint = document.getElementById("pr-new-hint");
    const [fDate, fStart, fEnd] = ["date", "cover_start", "cover_end"].map((n) => form.elements[n]);
    const touched = { start: false, end: false };
    const show = (c) => {
      hint.textContent = `${c.prev ? `接着上次汇报（${c.prev}）的窗口。` : ""}涵盖 ${c.label || "同期信息库"}。${c.partial ? `第 ${c.partial} 期周报还没写完的部分，从当期信息库选稿。` : ""}将创建 双周汇报/${fDate.value}/ 与 v1 底稿。`;
    };
    const refresh = async () => {
      if (!fDate.value) return;
      const qs = new URLSearchParams({ date: fDate.value });
      if (touched.start) qs.set("start", fStart.value);
      if (touched.end) qs.set("end", fEnd.value);
      try {
        const c = await api(`periodic/biweekly/cover?${qs}`);
        if (!touched.start) fStart.value = c.cover_start;
        if (!touched.end) fEnd.value = c.cover_end;
        err.hidden = true;
        show(c);
      } catch (ex) {
        err.textContent = ex.message;
        err.hidden = false;
      }
    };
    fDate.addEventListener("change", refresh);
    fStart.addEventListener("change", () => { touched.start = true; refresh(); });
    fEnd.addEventListener("change", () => { touched.end = true; refresh(); });
    show(sug);
  }
  document.getElementById("btn-pr-cancel").addEventListener("click", () => dlgPanel.close());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = kind === "weekly" ? { issue: Number(fd.get("issue")) }
      : kind === "biweekly" ? { date: fd.get("date"), cover_start: fd.get("cover_start"), cover_end: fd.get("cover_end") }
      : { month: fd.get("month"), series: fd.getAll("series") };
    const btn = document.getElementById("btn-pr-create");
    btn.disabled = true;
    err.hidden = true;
    try {
      const res = await send(`periodic/${kind}`, body);
      dlgPanel.close();
      toast(`已创建：${res.items.map((d) => d.topic).join("、")}`, "ok");
      location.hash = `#/r/${res.items[0].id}`;
    } catch (ex) {
      err.textContent = ex.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- 报告标签页
// 同时开着多份报告：顶部一行标签，⌥1–⌥8 切换。切走时记下正文位置和输入框草稿，切回来复原；
// Agent 对话本来就在服务端按报告保留，切回来会自动接上。后台报告的 Agent 状态每 5 秒查一次。
const TABS_MAX = 8;
const tabs = {
  list: (() => { try { const v = JSON.parse(lsGet("wb.tabs", "[]")); return Array.isArray(v) ? v : []; } catch { return []; } })(),
  scroll: new Map(), // `${id}|${file}` → 正文滚动位置
  draft: new Map(), // id → Agent 输入框里没发出的文字
  status: new Map(), // id → { busy, perm, unread, chats: { 对话 id: 上次看到是否在运行 }, sub: [有未读的过程资料对话的 scope] }
  subNews: new Map(), // id → 切回这个专项时，哪几份过程资料的对话有没看的回复（交给 subpage.js 在小标签上亮红点）
  timer: null,
};

function saveTabs() {
  lsSet("wb.tabs", JSON.stringify(tabs.list.map(({ id, title, hash }) => ({ id, title, hash }))));
}

function touchTab(r) {
  if (EMBED) return;
  r = r.kind ? { ...r, title: r.topic } : r; // 周报标题很长，标签上用「第 87 期周报」这样的短名
  const hash = location.hash || `#/r/${r.id}`;
  const t = tabs.list.find((x) => x.id === r.id);
  if (t) {
    t.title = r.title;
    t.hash = hash;
  } else {
    tabs.list.push({ id: r.id, title: r.title, hash });
    while (tabs.list.length > TABS_MAX) {
      const i = tabs.list.findIndex((x) => x.id !== r.id);
      tabs.list.splice(i, 1);
    }
  }
  const st = tabs.status.get(r.id);
  if (st) {
    if (st.sub?.length) tabs.subNews.set(r.id, new Set(st.sub));
    st.unread = 0;
    st.sub = [];
  }
  saveTabs();
}

function tabDot(id) {
  const st = tabs.status.get(id);
  if (!st || id === state.report?.id) return { s: "", label: "" };
  // 红点里的数字＝离开这份报告后，它的 Agent（主对话和各份过程资料的对话）回复完了几次还没看
  if (st.unread) return { s: "new", n: st.unread > 99 ? "99+" : String(st.unread), label: `Agent 有 ${st.unread} 条回复没看${st.perm ? "，并且在等你授权" : ""}` };
  if (st.perm) return { s: "perm", n: "!", label: "Agent 在等你授权" };
  if (st.busy) return { s: "busy", n: "", label: "Agent 正在工作" };
  return { s: "", label: "" };
}

function tabsInner() {
  const cur = state.report?.id;
  return `
    <a class="wb-tabs-home tb-icon" href="#/" aria-label="回到总览" data-tip="回到总览"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg></a>
    <div class="wb-tab-list" role="tablist" aria-label="打开的报告">
      ${tabs.list.map((t, i) => {
        const d = tabDot(t.id);
        const on = t.id === cur;
        return `<div class="wb-tab${on ? " active" : ""}" data-tab="${esc(t.id)}">
          <a href="${esc(t.hash)}" role="tab" aria-selected="${on}" title="${esc(t.title)}${i < 9 ? `（⌥${i + 1}）` : ""}${d.label ? ` · ${d.label}` : ""}">
            <span class="wb-tab-dot" data-s="${d.s}" ${d.label ? `aria-label="${d.label}"` : 'aria-hidden="true"'}>${d.n || ""}</span>
            <span class="wb-tab-title">${esc(t.title)}</span>
          </a>
          <button type="button" class="wb-tab-close" data-close="${esc(t.id)}" aria-label="关闭 ${esc(t.title)}" title="关闭">×</button>
        </div>`;
      }).join("")}
    </div>
    <button type="button" class="wb-tab-add" popovertarget="wb-tab-picker" aria-label="打开另一份报告" title="打开另一份报告">+</button>
    <div id="wb-tab-picker" class="wb-menu tab-picker" popover="auto" role="menu" aria-label="打开另一份报告"><p class="small muted" style="padding:6px 10px">加载中…</p></div>
    <button type="button" class="tb-icon wb-tabs-find" data-open-palette aria-label="找稿、章节或操作" data-tip="找稿、章节或操作" data-kbd="${FIND_KEY}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></button>
    ${RESTART_BTN}`;
}

function tabsHtml() {
  return `<nav class="wb-tabs" id="wb-tabs" aria-label="报告标签">${tabsInner()}</nav>`;
}

function renderTabs() {
  const nav = document.getElementById("wb-tabs");
  if (!nav) return;
  // 标签栏里有菜单开着（打开另一份报告、切换版本等）时不重绘，免得把它关掉
  if (nav.querySelector(":popover-open")) return;
  const meta = keepTitleMeta(nav); // 当前标签后面的版本和保存状态：重绘后原样接回，事件不丢
  const x = nav.querySelector(".wb-tab-list")?.scrollLeft || 0;
  nav.innerHTML = tabsInner();
  placeTitleMeta(nav, meta);
  if (x) nav.querySelector(".wb-tab-list").scrollLeft = x;
  bindTabs();
}

// Agent 窗格开合（v1.55：固定在右侧的窗格，不再是胶囊；子页面里仍是胶囊）
function setAgentOpen(open) {
  state.agentCollapsed = !open;
  lsSet("wb.capsule.hidden", open ? "0" : "1");
  if (EMBED) setAgentCapsuleHidden(!open);
  else document.getElementById("wb-shell")?.classList.toggle("agent-collapsed", !open);
  document.getElementById("btn-agent-toggle")?.setAttribute("aria-pressed", String(open));
}

function closeTab(id) {
  const i = tabs.list.findIndex((x) => x.id === id);
  if (i < 0) return;
  tabs.list.splice(i, 1);
  tabs.status.delete(id);
  saveTabs();
  if (id === state.report?.id) {
    const next = tabs.list[i] || tabs.list[i - 1];
    location.hash = next ? next.hash : "#/";
  } else {
    renderTabs();
  }
}

function bindTabs() {
  const nav = document.getElementById("wb-tabs");
  if (!nav) return;
  nav.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeTab(b.dataset.close);
  }));
  // 中键点标签也关闭，和浏览器习惯一致
  nav.querySelectorAll(".wb-tab > a").forEach((a) => a.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    closeTab(a.parentElement.dataset.tab);
  }));
  const add = nav.querySelector(".wb-tab-add");
  const picker = document.getElementById("wb-tab-picker");
  picker?.addEventListener("beforetoggle", async (e) => {
    if (e.newState !== "open") return;
    const rect = add.getBoundingClientRect();
    picker.style.top = `${rect.bottom + 4}px`;
    picker.style.left = `${Math.max(12, Math.min(window.innerWidth - 332, rect.left))}px`;
    let data;
    try { data = await api("reports"); } catch (err) { picker.innerHTML = `<p class="small error" style="padding:6px 10px">${esc(err.message)}</p>`; return; }
    const open = new Set(tabs.list.map((t) => t.id));
    const item = (r) => `<button type="button" class="wb-menu-item" role="menuitem" data-open="${esc(r.id)}">
      <span class="tp-title">${esc(r.title)}</span><span class="hint">${open.has(r.id) ? "已打开" : esc(r.main ? (r.main.version ? `v${r.main.version}` : "主稿") : "")}</span></button>`;
    const act = data.reports.filter((r) => r.status === "active");
    const done = data.reports.filter((r) => r.status !== "active");
    picker.innerHTML = `<p class="tp-group">进行中</p>${act.map(item).join("") || '<p class="small muted" style="padding:4px 10px">没有进行中的专项</p>'}
      ${done.length ? `<p class="tp-group">已完成</p>${done.map(item).join("")}` : ""}`;
    picker.querySelector("[data-open]")?.focus();
  });
  picker?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-open]");
    if (!b) return;
    try { picker.hidePopover(); } catch {}
    const t = tabs.list.find((x) => x.id === b.dataset.open);
    location.hash = t ? t.hash : `#/r/${b.dataset.open}`;
  });
}

// 切走前记下位置和草稿
function stashTab() {
  const r = state.report;
  if (!r) return;
  const sc = docScroller();
  if (state.doc) tabs.scroll.set(`${r.id}|${state.doc.file}`, sc ? sc.scrollTop : window.scrollY);
  const ta = document.querySelector("#agent-mount .ag-compose textarea");
  if (ta) tabs.draft.set(r.id, ta.value);
  // 离开时主对话还在运行：记下来，这样它在下一次轮询之前就回复完也能数进未读
  if (!EMBED && state.panel?.chat?.id && state.panel.busy) {
    const st = tabs.status.get(r.id) || { busy: true, perm: false, unread: 0, chats: {}, sub: [] };
    st.chats = { ...(st.chats || {}), [state.panel.chat.id]: true };
    tabs.status.set(r.id, st);
  }
}

// 切回来复原
function restoreTab(r, doc) {
  const y = tabs.scroll.get(`${r.id}|${doc.file}`);
  if (y) {
    requestAnimationFrame(() => {
      const sc = docScroller();
      if (sc) sc.scrollTop = y; else window.scrollTo({ top: y });
      updateProgress();
    });
  }
  const draft = tabs.draft.get(r.id);
  if (draft) {
    setTimeout(() => {
      const ta = document.querySelector("#agent-mount .ag-compose textarea");
      if (ta && !ta.value) {
        ta.value = draft;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }, 0);
  }
}

async function pollTabs() {
  clearTimeout(tabs.timer);
  const others = tabs.list.filter((t) => t.id !== state.report?.id);
  if (others.length) {
    await Promise.all(others.map(async (t) => {
      let live;
      // scope=*：主对话和各份过程资料（子页面）的对话都算
      try { ({ live } = await api(`reports/${t.id}/chats?scope=*`)); } catch { return; }
      const prev = tabs.status.get(t.id) || { busy: false, perm: false, unread: 0, chats: {}, sub: [] };
      const busy = live.some((c) => c.busy);
      const perm = live.some((c) => c.pending_permissions > 0);
      let unread = prev.unread || 0;
      const sub = new Set(prev.sub || []);
      const chats = {};
      for (const c of live) {
        chats[c.id] = c.busy;
        if (prev.chats?.[c.id] && !c.busy) { // 这段对话上次还在运行，现在停了：一条没看的回复
          unread += 1;
          if (c.scope) sub.add(c.scope);
          const what = c.scope?.startsWith("proc:") ? `过程资料「${c.scope.slice(5).split("/").pop().replace(/^过程资料-/, "").replace(/\.md$/, "")}」的 Agent` : "Agent";
          if (!c.pending_permissions) toast(`「${t.title}」${what}回复完了`, "ok");
        }
      }
      if (!prev.perm && perm) toast(`「${t.title}」的 Agent 在等你授权`, "error");
      tabs.status.set(t.id, { busy, perm, unread, chats, sub: [...sub] });
    }));
    renderTabs();
  }
  tabs.timer = setTimeout(pollTabs, document.hidden ? 15000 : 5000);
}

// 过程资料子页面和主对话之间传上下文（subpage.js 调用）
function subpageHooks() {
  return {
    mainChatId: () => state.panel?.chat?.id || "",
    // 不在这个专项的时候，这份过程资料的对话有没有回复完没看的（问一次就清掉）
    takeSubNews: (file) => {
      const set = tabs.subNews.get(state.report?.id);
      return Boolean(set?.delete(`proc:${file}`));
    },
    bring: (label, text) => {
      if (!state.panel) return;
      if (state.agentCollapsed) document.getElementById("btn-agent-toggle")?.click();
      state.panel.addContext(label, text);
    },
  };
}

// ---------------------------------------------------------------- 报告工作区
async function renderReport(rid, file) {
  document.getElementById("footer-mount").innerHTML = "";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let doc;
  try {
    doc = await api(`reports/${rid}/doc${file ? `?file=${encodeURIComponent(file)}` : ""}`);
  } catch (e) {
    app.innerHTML = `<div style="padding:24px"><p class="error">${esc(e.message)}</p><p><a href="#/">返回总览</a></p></div>`;
    return;
  }
  const r = doc.report;
  state.report = r;
  state.doc = doc;
  document.title = `${r.topic}｜一站式分析工作台`;
  const kind = PERIODIC[r.kind];
  const versions = r.versions || [];
  const nextVer = (r.max_version || 0) + 1;
  touchTab(r);
  app.innerHTML = `
    ${tabsHtml()}
    <div class="wb-toolbar"${doc.proc ? " data-proc" : ""} data-module="report-toolbar" data-module-label="报告工具条" data-source="app/static/app.js#renderReport">
      <div class="wb-toolbar-inner">
        <div class="wb-title">
          ${kind ? periodicCrumb(r) : `<span class="wb-status-dot ${r.status === "done" ? "done" : ""}" title="${esc(r.status_label)}"></span>`}
          <h1 title="${esc(doc.proc ? `过程资料：${doc.proc}（${r.title}）` : r.title)}">${esc(doc.proc ? `过程资料：${doc.proc}` : r.title)}</h1>
          ${kind ? periodicChip(r) : r.status === "done" ? '<span class="pr-chip is-final" tabindex="0" title="已完成专项为只读：可阅读、检查序号、向 Agent 提问，不能改写定稿。">只读</span>' : ""}
        </div>
        <div class="wb-tools">
          ${kind ? periodicAction(r) : r.status === "active" && r.main ? `<button type="button" class="btn tb-labeled" id="btn-finalize" title="专项全部完结：文件夹改为【已完成】，转为只读">${TB.stamp}定稿</button><span class="divider" aria-hidden="true"></span>` : ""}
          ${versions.length ? versionPickerHtml(r, doc) : ""}
          ${doc.ext === "md" ? `
            <button type="button" class="btn toggle tb-ic" id="btn-edit" aria-pressed="false" aria-label="编辑模式" ${doc.editable ? "" : "disabled"} title="${doc.editable ? "编辑模式：正文直接改字，离开该段自动写入（⌥⇧E）" : "编辑模式不可用：已完成专项或历史版本只读"}">${TB.pencil}</button>
            ${kind ? "" : `<button type="button" class="btn tb-ic" id="btn-numbering" aria-label="检查标题序号" title="${numberingTip(doc.numbering.issues)}">${TB.list}<span class="count tb-badge ${doc.numbering.issues ? "" : "ok"}">${doc.numbering.issues || ""}</span></button>`}
            ${doc.editable && !kind ? `<button type="button" class="btn tb-ic" id="btn-review" aria-label="送审" title="送审：交给 GPT Sol 审查最新版主稿的事实、数字、来源、序号（阻断 / 建议两级，最多两轮）">${TB.review}</button><button type="button" class="review-status" id="btn-review-status" hidden></button>` : ""}` : ""}
          ${doc.ext === "md" && doc.is_latest && !doc.proc && !EMBED ? wecomButtonHtml() : ""}
          ${!kind && !EMBED ? subpageButtonHtml() : ""}
          <button type="button" class="icon-btn" id="btn-more" popovertarget="wb-more-menu" title="更多操作" aria-label="更多操作">${ICON_MORE}</button>
          <span class="divider" aria-hidden="true"></span>
          <button type="button" class="icon-btn" id="btn-agent-toggle" aria-pressed="${!state.agentCollapsed}" title="显示 / 隐藏 Agent 面板（快捷键 ]）" aria-label="显示或隐藏 Agent 面板">${ICONS.panel}</button>
        </div>
      </div>
      <div class="wb-progress" aria-hidden="true"><i id="wb-progress-bar"></i></div>
    </div>
    <div id="wb-more-menu" class="wb-menu" popover="auto" role="menu" aria-label="更多操作">
      ${doc.ext === "md" ? `
        <button type="button" class="wb-menu-item" role="menuitem" id="btn-fullsrc" ${doc.editable ? "" : "disabled"}><span>全文源码</span><span class="hint">Markdown</span></button>
        <button type="button" class="wb-menu-item" role="menuitem" id="btn-history" ${doc.editable ? "" : "disabled"}><span>历史快照</span><span class="hint">回滚</span></button>
        <button type="button" class="wb-menu-item" role="menuitem" id="btn-saveas" ${doc.editable && (!kind || r.kind === "biweekly") ? "" : "disabled"}><span>另存为 v${nextVer}</span><span class="hint">新版本</span></button>
        <button type="button" class="wb-menu-item" role="menuitem" id="btn-review-deep" ${doc.editable && !kind ? "" : "disabled"}><span>深度送审</span><span class="hint">Sol · xhigh</span></button>
        <div class="wb-menu-sep" role="separator"></div>` : ""}
      <button type="button" class="wb-menu-item" role="menuitem" id="btn-antigravity"><span>在 Antigravity 打开</span><span class="hint">项目目录</span></button>
      <button type="button" class="wb-menu-item" role="menuitem" id="btn-reveal"><span>在访达中显示</span><span class="hint">Finder</span></button>
      ${doc.ext === "md" ? `<button type="button" class="wb-menu-item" role="menuitem" id="btn-print"><span>打印 / 导出 PDF</span><span class="hint">⌘P</span></button>` : ""}
    </div>
    ${!doc.is_latest && !doc.proc && doc.ext === "md" ? `<p class="note warn small wb-banner">正在查看历史版本 ${esc(doc.file)}（只读）。最新版本为 ${esc(r.main?.file || "")}。</p>` : ""}
    <button type="button" class="wb-toc-tab" id="wb-toc-tab" aria-expanded="false" aria-controls="wb-toc" title="目录（快捷键 [）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg><span>目录</span></button>
    <div class="wb-shell${EMBED || state.agentCollapsed ? " agent-collapsed" : ""}" id="wb-shell" data-kind="${esc(r.kind || "deepdive")}" style="--agent-w:${agentWidthPx()}px">
      <aside class="wb-toc" id="wb-toc" aria-label="对话与目录">${!doc.proc && !EMBED ? '<div id="wb-rail-mount"></div>' : ""}<div class="toc-wrap">${tocHtml(doc)}</div></aside>
      <div class="wb-doc">${docHtml(doc)}</div>
      <div class="wb-resizer" id="wb-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整 Agent 面板宽度" title="拖拽调整宽度，双击恢复默认"></div>
      <div id="agent-mount"></div>
    </div>`;
  bindReportToolbar();
  bindWecom(r);
  bindKeyPoints();
  bindSubpage(r, doc, subpageHooks());
  bindToc();
  bindPeriodicBanner(r);
  // 正文里的页内锚点（周报内容概览表等）：在正文栏内滚动，不改地址栏的 #/ 路由
  document.querySelector(".wb-doc")?.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || a.getAttribute("href").startsWith("#/")) return;
    e.preventDefault();
    if (state.editing) return;
    const el = document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1)));
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  });
  bindResizer();
  updateProgress();
  bindTabs();
  if (!tabs.timer && !EMBED) pollTabs();
  const fileChanged = debounce(() => refreshDoc({ quiet: false, trackDiff: true }), 400);
  state.panel = new AgentPanel(document.getElementById("agent-mount"), {
    reportId: r.id,
    rail: !doc.proc && !EMBED, // 稿件页左栏管对话：默认是「协调」（rail.js）
    // 过程资料：自己的一段对话，不和主对话混（后端按 scope 分开）；从主稿页开出来时带上主对话最近的内容作背景
    bind: doc.proc ? { scope: `proc:${doc.file}`, context_from: parseHash().q.get("from") || undefined } : null,
    hint: doc.proc ? `这段对话只管这份过程资料，和主对话分开。${parseHash().q.get("from") ? "第一条消息会带上主对话最近的讨论作背景。" : ""}整理好了，点子页面标题栏的「带回主对话」。` : "",
    onFileChanged: (path) => {
      // 主对话里让 Agent 新写了一份过程资料：直接开成子页面
      const name = String(path || "").split("/").pop();
      if (!doc.proc && !EMBED && /^过程资料-.+\.md$/.test(name)) openSubpage(r.id, name, subpageHooks());
      else fileChanged();
    },
    onNotesResolved: (noteIds) => {
      if (!noteIds?.length) return;
      clearCommentMarks(noteIds);
      inspectorEl?.deleteNotes?.(noteIds);
      toast(`已按批注修改完成并自动清理 ${noteIds.length} 条批注`, "ok");
    },
    onChipRemoved: (chip) => {
      if (chip?.noteId) {
        clearCommentMarks([chip.noteId]);
        inspectorEl?.deleteNotes?.([chip.noteId]);
      }
    },
    onLocate: (target) => locateInPaper(target),
    onDelegations: (items) => updateReviewButton(items),
  });
  if (EMBED) mountAgentCapsule(state.panel, { hidden: state.agentCollapsed }); // 过程资料子页面窗口小，Agent 仍是浮动的玻璃胶囊（agent-capsule.js）
  if (!doc.proc && !EMBED) mountRail({ report: r, panel: state.panel, openProc: (file) => openSubpage(r.id, file, subpageHooks()) });
  // 整页稿件：标题栏、功能区、导航窗格、Agent 窗格（doc-shell.js）
  if (!EMBED) mountDocShell({ state, report: r, doc, readSelection: readActiveSelection, toggleToc, setAgentOpen, jumpRevision, setRevCursor, refreshDoc, openProc: (file) => openSubpage(r.id, file, subpageHooks()) });
  restoreTab(r, doc);
  if (doc.ext === "none") {
    state.pollTimer = setInterval(async () => {
      const d = await api(`reports/${r.id}`).catch(() => null);
      if (d?.report?.main) route();
    }, 4000);
  }
  if (doc.ext === "md") {
    if (doc.editable) {
      api(`reports/${r.id}/raw${docFileQ(doc)}`).then((raw) => {
        if (state.report?.id === r.id && state.doc?.file === doc.file && state.rawText === null) {
          state.rawText = raw.text;
          // 离开期间（切到别的标签、刷新、重启网站）Agent 改过稿件：用上次看到的版本作基准，照样按修订模式标出
          const seen = loadSeenBase(r.id, doc.file);
          if (seen !== null && seen !== raw.text) {
            state.diffBaseText = seen;
            state.diffHunks = computeHunks(seen, raw.text);
            state.diffCursor = 0;
            if (state.diffHunks.length) {
              renderDiffReview();
              toast(`你离开期间稿件被修改了 ${state.diffHunks.length} 处，已按修订模式标出（⌥↓ 跳到下一处）`);
            } else {
              state.diffBaseText = null;
            }
          }
          saveSeenBase();
        }
      }).catch(() => {});
      configureInspector(inspectorConfig());
      mountInspector();
    }
    state.pollTimer = setInterval(checkExternalChange, 3000);
  }
}

function tocHtml(doc) {
  const head = (t) => `<div class="toc-head"><p class="toc-title">${t}</p><button type="button" class="toc-fold" data-toc-fold title="收起目录（Esc）" aria-label="收起目录"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button></div>`;
  if (doc.ext === "none") return `${head("目录")}<p class="small muted toc-body" style="padding-left:10px">尚无主稿</p>`;
  if (doc.ext !== "md") return `${head("HTML 交付稿")}<p class="small muted toc-body" style="padding-left:10px">该版本为导出的 HTML，按原样只读展示。</p>`;
  const hs = (doc.headings || []).filter((h) => h.level >= 2 && h.level <= 3);
  return `${head("目录")}<nav class="side-toc">${hs.map((h) => `<button type="button" class="toc-item lv${h.level - 1}" data-target="${esc(h.id)}"><span>${esc(h.text)}</span></button>`).join("")}</nav>`;
}

function docHtml(doc) {
  if (doc.ext === "none") {
    return `<article class="paper"><h1>${esc(doc.report.title)}</h1><p class="md-note">该专项尚无「最终交付版-*-vN.md」主稿。可在右侧让 Agent 按 deep-dive-analysis 规范起草 v1（先搭框架、经你确认后再推进），写好后本页会自动显示。</p><p class="md-note">当前阶段：${esc(doc.report.stage || "未填写")}</p></article>`;
  }
  if (doc.ext !== "md") return `<iframe class="wb-frame" src="${esc(doc.frame_url)}" title="${esc(doc.file)}"></iframe>`;
  return `<article class="paper" id="paper" data-md-file="${esc(doc.file)}" data-md-sha="${esc(doc.sha)}">${doc.html}</article>
    <div class="wb-docfoot"><span>${esc(doc.file)} · ${doc.lines} 行</span><span>正文 宋体 / Times New Roman 五号</span></div>`;
}

function bindToc() {
  document.querySelectorAll(".wb-toc [data-target]").forEach((b) => b.addEventListener("click", () => {
    toggleToc(true);
    requestAnimationFrame(() => document.getElementById(b.dataset.target)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }));
  document.querySelectorAll(".wb-toc [data-toc-fold]").forEach((b) => b.addEventListener("click", () => toggleToc(true)));
  const items = [...document.querySelectorAll(".wb-toc [data-target]")];
  if (!items.length) return;
  const map = new Map(items.map((b) => [b.dataset.target, b]));
  const io = new IntersectionObserver((ents) => {
    for (const e of ents) {
      if (e.isIntersecting) {
        items.forEach((b) => b.classList.remove("active"));
        const hit = map.get(e.target.id);
        if (hit) {
          hit.classList.add("active");
          if (!state.tocCollapsed) hit.scrollIntoView({ block: "nearest" }); // 抽屉收起时不动它，免得打断正文滚动
        }
      }
    }
  }, { rootMargin: "-116px 0px -70% 0px" });
  map.forEach((_, id) => { const el = document.getElementById(id); if (el) io.observe(el); });
}

// ---------------------------------------------------------------- 版本选择
// 按版本号分组：每行一个 vN，MD / HTML 作为同一行里的两个入口；默认只列最近 8 个版本
const VERSION_RECENT = 8;

function versionGroups(versions) {
  const groups = new Map();
  for (const v of versions) {
    const key = v.version || 0;
    if (!groups.has(key)) groups.set(key, { version: key, files: {}, mtime: 0 });
    const g = groups.get(key);
    g.files[v.ext] = v;
    g.mtime = Math.max(g.mtime, v.mtime || 0);
  }
  return [...groups.values()].sort((a, b) => b.version - a.version);
}

function fmtVersionDate(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${sameYear ? "" : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function versionPickerHtml(r, doc) {
  const groups = versionGroups(r.versions || []);
  const cur = (r.versions || []).find((v) => v.file === doc.file);
  const isLatest = r.main && doc.file === r.main.file;
  const label = cur ? `${cur.version ? `v${cur.version}` : "主稿"} · ${cur.ext.toUpperCase()}` : "选择版本";
  const row = (g, i) => {
    const primary = g.files.md || g.files.html;
    const current = Object.values(g.files).some((v) => v.file === doc.file);
    const latest = r.main && Object.values(g.files).some((v) => v.file === r.main.file);
    const chip = (ext) => g.files[ext]
      ? `<button type="button" class="ver-chip" data-file="${esc(g.files[ext].file)}" aria-pressed="${g.files[ext].file === doc.file}" title="打开 ${ext.toUpperCase()}">${ext.toUpperCase()}</button>`
      : "";
    return `<div class="ver-row" role="none" ${i >= VERSION_RECENT ? "data-older hidden" : ""}>
        <button type="button" class="ver-main" role="menuitem" data-file="${esc(primary.file)}" ${current ? 'aria-current="true"' : ""}>
          <span class="ver-no">${g.version ? `v${g.version}` : "主稿"}</span>
          <span class="ver-date">${esc(fmtVersionDate(g.mtime))}</span>
          ${latest ? '<span class="ver-tag">最新</span>' : ""}
        </button>
        <span class="ver-chips">${chip("md")}${chip("html")}</span>
      </div>`;
  };
  const older = Math.max(0, groups.length - VERSION_RECENT);
  return `<button type="button" class="btn ver-btn ${isLatest ? "" : "is-old"}" id="btn-version" popovertarget="wb-version-menu" aria-haspopup="menu" title="切换版本（共 ${groups.length} 个）">${esc(label)}${isLatest ? '<span class="ver-tag">最新</span>' : ""}<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
    <div id="wb-version-menu" class="wb-menu ver-menu" popover="auto" role="menu" aria-label="切换版本">
      <div class="ver-list">${groups.map(row).join("")}</div>
      ${older ? `<button type="button" class="wb-menu-item ver-more" data-show-older>显示更早的 ${older} 个版本</button>` : ""}
    </div>`;
}

function bindVersionPicker(r) {
  const btn = document.getElementById("btn-version");
  const menu = document.getElementById("wb-version-menu");
  if (!btn || !menu) return;
  const go = (file) => {
    try { menu.hidePopover(); } catch {}
    const isLatest = r.main && file === r.main.file;
    location.hash = `#/r/${r.id}${isLatest ? "" : `?file=${encodeURIComponent(file)}`}`;
  };
  menu.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open") return;
    const rect = btn.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.left = `${Math.max(12, Math.min(window.innerWidth - 272, rect.left))}px`;
  });
  menu.addEventListener("toggle", (e) => {
    if (e.newState !== "open") return;
    const cur = menu.querySelector('.ver-main[aria-current="true"]');
    if (cur?.closest("[data-older]")) menu.querySelectorAll("[data-older]").forEach((x) => { x.hidden = false; });
    (cur || menu.querySelector(".ver-main"))?.focus();
    cur?.scrollIntoView({ block: "nearest" });
  });
  menu.addEventListener("click", (e) => {
    const more = e.target.closest("[data-show-older]");
    if (more) {
      menu.querySelectorAll("[data-older]").forEach((x) => { x.hidden = false; });
      more.remove();
      menu.querySelector("[data-older] .ver-main")?.focus();
      return;
    }
    const b = e.target.closest("[data-file]");
    if (b) go(b.dataset.file);
  });
  menu.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const items = [...menu.querySelectorAll(".ver-main, .ver-more")].filter((x) => !x.closest("[hidden]"));
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    if (next) { e.preventDefault(); next.focus(); }
  });
}

function bindReportToolbar() {
  const r = state.report;
  const menu = document.getElementById("wb-more-menu");
  const btnMore = document.getElementById("btn-more");
  const closeMenu = () => { try { menu?.hidePopover(); } catch {} };

  menu?.addEventListener("beforetoggle", (e) => {
    if (e.newState !== "open" || !btnMore) return;
    const rect = btnMore.getBoundingClientRect();
    const mw = 216;
    const left = Math.max(12, Math.min(window.innerWidth - mw - 12, rect.right - mw));
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.left = `${left}px`;
  });

  bindVersionPicker(r);
  document.getElementById("btn-edit")?.addEventListener("click", () => setEditing(!state.editing));
  document.getElementById("btn-numbering")?.addEventListener("click", openNumbering);
  document.getElementById("btn-review")?.addEventListener("click", () => startReview(false));
  document.getElementById("btn-review-deep")?.addEventListener("click", () => {
    closeMenu();
    if (!confirm("深度送审用 GPT Sol 的 xhigh 强度，通常要 10 分钟以上，会占用较多 Codex 额度。现在送审？")) return;
    startReview(true);
  });
  document.getElementById("btn-review-status")?.addEventListener("click", (e) => {
    const id = e.currentTarget.dataset.id;
    if (id) state.panel?.openDelegation(id);
    else state.panel?._showCollab();
  });
  document.getElementById("btn-fullsrc")?.addEventListener("click", () => { closeMenu(); openFullSource(); });
  document.getElementById("btn-history")?.addEventListener("click", () => { closeMenu(); openHistory(); });
  document.getElementById("btn-saveas")?.addEventListener("click", () => { closeMenu(); saveAsNewVersion(); });
  document.getElementById("btn-finalize")?.addEventListener("click", finalizeReport);
  document.getElementById("btn-antigravity")?.addEventListener("click", () => {
    closeMenu();
    send(`reports/${r.id}/open-antigravity`).then(() => toast("已在 Antigravity 中打开专项目录")).catch((e) => toast(e.message, "error"));
  });
  document.getElementById("btn-reveal")?.addEventListener("click", () => {
    closeMenu();
    send(`reports/${r.id}/reveal`).catch((e) => toast(e.message, "error"));
  });
  document.getElementById("btn-print")?.addEventListener("click", () => {
    closeMenu();
    window.print();
  });
  document.getElementById("wb-toc-tab")?.addEventListener("click", () => toggleToc());
  document.getElementById("btn-agent-toggle")?.addEventListener("click", () => setAgentOpen(state.agentCollapsed));
}

function defaultAgentWidth() {
  return 380;
}
function maxAgentWidth() {
  return Math.round(Math.max(400, Math.min(960, window.innerWidth * 0.5)));
}
function agentWidthPx() {
  return Math.max(320, Math.min(maxAgentWidth(), state.agentWidth || defaultAgentWidth()));
}

function toggleToc(force) {
  if (railToggle(force)) return; // 宽屏时左栏停靠，收起 / 展开由 rail.js 管
  state.tocCollapsed = typeof force === "boolean" ? force : !state.tocCollapsed;
  document.body.classList.toggle("toc-open", !state.tocCollapsed);
  document.getElementById("wb-toc-tab")?.setAttribute("aria-expanded", String(!state.tocCollapsed));
}

// 目录抽屉：点抽屉外或按 Esc 收起
document.addEventListener("pointerdown", (e) => {
  if (state.tocCollapsed || !document.body.classList.contains("toc-open")) return;
  if (e.target.closest(".wb-toc, .wb-toc-tab")) return;
  toggleToc(true);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("toc-open")) toggleToc(true);
});

// 没手动拖过宽度时，窗口缩放后 Agent 面板跟着按比例调整
window.addEventListener("resize", debounce(() => {
  document.getElementById("wb-shell")?.style.setProperty("--agent-w", `${agentWidthPx()}px`);
}, 120));

function bindResizer() {
  const handle = document.getElementById("wb-resizer");
  const shell = document.getElementById("wb-shell");
  if (!handle || !shell) return;
  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.classList.add("dragging");
    document.body.classList.add("wb-resizing");
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const w = Math.round(Math.max(320, Math.min(maxAgentWidth(), window.innerWidth - e.clientX - 15))); // 15 = 窗格右边距 10 + 缝的一半
    state.agentWidth = w;
    shell.style.setProperty("--agent-w", `${w}px`);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    document.body.classList.remove("wb-resizing");
    lsSet("wb.agent.width", String(state.agentWidth));
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  handle.addEventListener("dblclick", () => {
    state.agentWidth = 0; // 双击恢复为跟随屏幕宽度
    shell.style.setProperty("--agent-w", `${agentWidthPx()}px`);
    lsSet("wb.agent.width", "0");
  });
}

// 宽屏时正文栏自己滚动（滚动条在正文右侧）；窄屏退回整页滚动
function docScroller() {
  const d = document.querySelector(".wb-shell > .wb-doc");
  return d && getComputedStyle(d).overflowY === "auto" ? d : null;
}

function updateProgress() {
  const bar = document.getElementById("wb-progress-bar");
  if (!bar) return;
  const sc = docScroller();
  const max = sc ? Math.max(1, sc.scrollHeight - sc.clientHeight) : Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const pct = Math.max(0, Math.min(100, ((sc ? sc.scrollTop : window.scrollY) / max) * 100));
  bar.style.width = `${pct.toFixed(1)}%`;
}

// ---------------------------------------------------------------- 编辑：inspector 挂接
let inspectorEl = null;

function mountInspector() {
  if (inspectorEl) return;
  inspectorEl = initDevInspector({ autoStart: false });
  inspectorEl.addEventListener("wb-inspect-toggle", (e) => syncEditingUi(e.detail.active));
}

function unmountInspector() {
  if (!inspectorEl) return;
  inspectorEl.remove();
  inspectorEl = null;
}

function syncEditingUi(on) {
  state.editing = on;
  document.getElementById("btn-edit")?.setAttribute("aria-pressed", String(on));
  document.getElementById("paper")?.classList.toggle("is-editing", on);
}

function setEditing(on, { silent = false } = {}) {
  if (on) clearLocateHighlight();
  if (on && !inspectorEl) mountInspector();
  syncEditingUi(on);
  if (inspectorEl && Boolean(inspectorEl.active) !== on) inspectorEl.setInspectActive?.(on);
  if (!silent) toast(on ? "编辑模式已开：正文可直接改，点别处或按 ⌘Enter 写入，Esc 还原；⌥ 点击改源码" : "已退出编辑模式");
}

function inspectorConfig() {
  const r = state.report;
  return {
    hideDock: true,
    textEditOnly: true,
    scopeSelector: "#paper",
    compactComposer: true,
    directEdit: true,
    notesUrl: `/api/reports/${r.id}/notes`,
    notesFile: `${r.dir}/.workbench/notes.json`,
    onTextEdit: async ({ el, nodePatches, before, after }) => {
      const host = el.closest("[data-src-start]");
      if (!host) return { handled: true, revert: true, message: "该元素不属于稿件正文" };
      const start = Number(host.dataset.srcStart);
      const end = Number(host.dataset.srcEnd);
      const patches = nodePatches?.length ? nodePatches : [{ before, after }];
      try {
        const res = await send(`reports/${r.id}/edit`, { file: state.doc.file, sha: state.doc.sha, start, end, patches });
        await refreshDoc({ quiet: true, flash: { start, end } });
        return { handled: true, message: res.changed ? "已写入稿件（写入前已快照）" : "内容未变化" };
      } catch (e) {
        if (e.data?.need_source) {
          setTimeout(() => openBlockSource(start, end, { draft: { before, after }, hint: e.message }), 50);
          return { handled: true, revert: true, message: e.message };
        }
        if (e.status === 409) {
          await refreshDoc({ quiet: true });
          return { handled: true, revert: true, message: "稿件已被其他人或 Agent 修改，已刷新，请重新改" };
        }
        return { handled: true, revert: true, message: e.message };
      }
    },
    onSourceEdit: (el) => {
      const host = el.closest("[data-src-start]");
      if (host) openBlockSource(Number(host.dataset.srcStart), Number(host.dataset.srcEnd));
    },
    onNoteCreated: (note, el) => {
      if (!state.panel) return;
      const host = el?.closest?.("[data-src-start]");
      const s = host?.dataset?.srcStart;
      const e = host?.dataset?.srcEnd;
      const loc = s ? `${state.doc.file} 第 ${s}${s !== e ? `–${e}` : ""} 行` : (state.doc?.file || "正文批注");
      const snippet = (host?.innerText || note.target?.text || "").trim().slice(0, 2000);
      const detail = `修改要求：${note.comment || note.intent || ""}${snippet ? `\n原文片段：\n${snippet}` : ""}`;
      ensureAgentVisible();
      const shortComment = (note.comment || "").trim().slice(0, 18);
      state.panel.addContext(`${loc}${shortComment ? ` · ${shortComment}` : ""}`, detail, { noteId: note.id });
    },
    onAskAgent: (el, memo) => {
      const host = el.closest("[data-src-start]");
      if (!host || !state.panel) return;
      const s = host.dataset.srcStart;
      const e = host.dataset.srcEnd;
      ensureAgentVisible();
      state.panel.addContext(`${state.doc.file} 第 ${s}${s !== e ? `–${e}` : ""} 行`, `${(host.innerText || "").trim().slice(0, 4000)}`);
      if (memo) state.panel.fillInput(memo);
    },
    onSendToAgent: (md, pending) => {
      ensureAgentVisible();
      const ids = (pending || []).map((n) => n.id).filter(Boolean);
      if (ids.length) {
        state.panel?.addContext(`待改批注（${ids.length} 条）`, md, { noteIds: ids });
      } else {
        state.panel?.fillInput(md);
      }
    },
  };
}

function ensureAgentVisible() {
  if (!state.agentCollapsed) return;
  document.getElementById("btn-agent-toggle")?.click();
}

// ---------------------------------------------------------------- 文档刷新与外部修改检测
// 「看过的版本」存在浏览器里：有待审修订时是修订前的原文，否则是当前全文。下次打开时与磁盘上的稿件比对
const SEEN_KEEP = 24, SEEN_DAYS = 14;
// 不是最新主稿（过程资料等）时，取原文、取段落都要带上文件名，否则拿到的是主稿
function docFileQ(doc, lead = "?") {
  return doc && !doc.is_latest ? `${lead}file=${encodeURIComponent(doc.file)}` : "";
}
// 过程资料用单独的键：v1.36 之前这里误存了主稿原文
function seenKey(id, file) {
  if (state.doc?.proc && state.doc.file === file) {
    try { localStorage.removeItem(`wb.seen.${id}|${file}`); } catch {}
    return `wb.seen2.${id}|${file}`;
  }
  return `wb.seen.${id}|${file}`;
}
function loadSeenBase(id, file) {
  try {
    const v = JSON.parse(localStorage.getItem(seenKey(id, file)) || "null");
    if (!v || typeof v.text !== "string" || Date.now() - v.at > SEEN_DAYS * 864e5) return null;
    return v.text;
  } catch { return null; }
}
function saveSeenBase() {
  const r = state.report, d = state.doc;
  if (!r || !d?.editable || state.rawText === null) return;
  const text = state.diffBaseText ?? state.rawText;
  try {
    localStorage.setItem(seenKey(r.id, d.file), JSON.stringify({ text, at: Date.now() }));
    const keys = Object.keys(localStorage).filter((k) => k.startsWith("wb.seen."));
    if (keys.length > SEEN_KEEP) {
      keys.map((k) => { try { return [k, JSON.parse(localStorage.getItem(k)).at || 0]; } catch { return [k, 0]; } })
        .sort((a, b) => a[1] - b[1]).slice(0, keys.length - SEEN_KEEP).forEach(([k]) => localStorage.removeItem(k));
    }
  } catch {}
}

async function refreshDoc({ quiet = false, flash = null, trackDiff = false } = {}) {
  const r = state.report;
  if (!r || !state.doc || state.doc.ext !== "md") return;
  const fileQ = state.doc.is_latest ? "" : `?file=${encodeURIComponent(state.doc.file)}`;
  const sc = docScroller();
  const y = sc ? sc.scrollTop : window.scrollY;
  let doc;
  try {
    doc = await api(`reports/${r.id}/doc${fileQ}`);
  } catch (e) {
    return toast(e.message, "error");
  }
  if (doc.file !== state.doc.file || doc.report.max_version !== state.report.max_version) {
    state.report = doc.report;
    return route();
  }
  let newRaw = null;
  if (doc.editable) {
    const raw = await api(`reports/${r.id}/raw${docFileQ(doc)}`).catch(() => null);
    if (raw) newRaw = raw.text;
  }
  if (trackDiff && doc.editable && newRaw !== null && state.rawText !== null && newRaw !== state.rawText) {
    if (state.diffBaseText === null) state.diffBaseText = state.rawText;
    state.rawText = newRaw;
    state.diffHunks = computeHunks(state.diffBaseText, state.rawText);
    state.diffCursor = 0;
  } else if (newRaw !== null && !trackDiff) {
    state.rawText = newRaw;
    if (state.diffBaseText !== null) {
      state.diffHunks = computeHunks(state.diffBaseText, state.rawText);
      if (!state.diffHunks.length) state.diffBaseText = null;
    }
  }
  state.doc = doc;
  refreshWecom();
  const paper = document.getElementById("paper");
  if (!paper) return;
  paper.innerHTML = doc.html;
  paper.dataset.mdSha = doc.sha;
  document.querySelector(".wb-toc .toc-wrap").innerHTML = tocHtml(doc);
  bindToc();
  const cnt = document.querySelector("#btn-numbering .count");
  if (cnt) {
    cnt.textContent = doc.numbering.issues || "";
    cnt.classList.toggle("ok", !doc.numbering.issues);
    cnt.parentElement.title = numberingTip(doc.numbering.issues);
  }
  renderDiffReview();
  saveSeenBase();
  if (sc) sc.scrollTop = y;
  else window.scrollTo({ top: y });
  if (flash) {
    paper.querySelector(`[data-src-start="${flash.start}"]`)?.classList.add("just-saved");
  }
  inspectorEl?._loadNotes?.();
  if (!quiet) {
    if (trackDiff && state.diffHunks.length) {
      toast(`Agent 修改了 ${state.diffHunks.length} 处内容，已在正文按修订模式标出（⌥↓ 跳到下一处）`);
    } else {
      toast("稿件已更新");
    }
  }
}

async function checkExternalChange() {
  const r = state.report;
  if (!r || !state.doc || document.hidden) return;
  if (inspectorEl?.inlineEdit) return;
  try {
    const fileQ = state.doc.is_latest ? "" : `?file=${encodeURIComponent(state.doc.file)}`;
    const st = await api(`reports/${r.id}/stat${fileQ}`);
    if (st.latest && r.main && st.latest !== r.main.file) return route();
    if (st.sha && st.sha !== state.doc.sha) await refreshDoc({ quiet: false, trackDiff: true });
  } catch {}
}

// ---------------------------------------------------------------- Agent 修改行内对比审阅
function splitLines(s) {
  if (!s) return [];
  return s.replace(/\r\n/g, "\n").split("\n");
}

function computeHunks(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const am = a.slice(p, a.length - s);
  const bm = b.slice(p, b.length - s);
  if (!am.length && !bm.length) return [];

  const raw = [];
  if (am.length * bm.length <= 2500000) {
    const m = am.length;
    const n = bm.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = am[i] === bm[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m || j < n) {
      if (i < m && j < n && am[i] === bm[j]) {
        i++;
        j++;
      } else {
        const a0 = i;
        const b0 = j;
        while (i < m || j < n) {
          if (i < m && j < n && am[i] === bm[j]) break;
          if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) i++;
          else j++;
        }
        raw.push({ a0: p + a0, a1: p + i, b0: p + b0, b1: p + j });
      }
    }
  } else {
    raw.push({ a0: p, a1: a.length - s, b0: p, b1: b.length - s });
  }

  // 合并间隔 ≤ 1 行的相邻修改块，保持段落完整
  const merged = [];
  for (const h of raw) {
    const prev = merged[merged.length - 1];
    if (prev && h.a0 - prev.a1 <= 1 && h.b0 - prev.b1 <= 1) {
      prev.a1 = h.a1;
      prev.b1 = h.b1;
    } else {
      merged.push({ ...h });
    }
  }

  return merged.map((h, idx) => {
    const beforeText = a.slice(h.a0, h.a1).join("\n");
    const afterText = b.slice(h.b0, h.b1).join("\n");
    return {
      id: `h-${idx}-${h.b0}-${h.b1}`,
      oldStart: h.a0 + 1,
      oldEnd: h.a1,
      newStart: h.b0 + 1,
      newEnd: h.b1,
      beforeText,
      afterText,
      origAfterText: afterText,
      type: h.a0 === h.a1 ? "insert" : (h.b0 === h.b1 ? "delete" : "replace"),
    };
  });
}

function autoSizeTa(ta) {
  ta.style.height = "auto";
  ta.style.height = `${Math.max(44, Math.min(420, ta.scrollHeight + 4))}px`;
}

// ---- Word 式修订：按词/字比对，删除的原文红色删除线，新增内容紧随其后
const REV = { delOpen: "", delClose: "", insOpen: "", insClose: "" };
const REV_STRUCT = /^(\*\*|`|\||\[|\]\([^)]*\)|\])$/;
const REV_PREFIX = /^(\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)?)/;

function revTokens(t) {
  return t.match(/\*\*|`|\]\([^)\n]*\)|\[|\]|\||[A-Za-z0-9_%.,:/+-]+|\s+|[\s\S]/gu) || [];
}

// 最长公共子序列比对，返回 [op, token]（op: = 相同 / - 删除 / + 新增）
function revDiff(a, b) {
  const n = a.length, m = b.length;
  if (!n) return b.map((t) => ["+", t]);
  if (!m) return a.map((t) => ["-", t]);
  if (n * m > 3_000_000) return [...a.map((t) => ["-", t]), ...b.map((t) => ["+", t])];
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(["=", a[i]]); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) out.push(["-", a[i++]]);
    else out.push(["+", b[j++]]);
  }
  while (i < n) out.push(["-", a[i++]]);
  while (j < m) out.push(["+", b[j++]]);
  // 删除排在新增前面（「原文」→「新文」），与 Word 修订阅读顺序一致
  const res = [];
  for (let k = 0; k < out.length;) {
    if (out[k][0] === "=") { res.push(out[k++]); continue; }
    const dels = [], ins = [];
    while (k < out.length && out[k][0] !== "=") (out[k][0] === "-" ? dels : ins).push(out[k++]);
    // 夹在改动中间的单个空白也并进改动，避免碎片化
    res.push(...dels, ...ins);
  }
  return res;
}

// 把比对结果拼回 Markdown：删除内容包上删除标记、新增内容包上新增标记；结构符号不包裹
function revJoin(ops) {
  let out = "", mode = "=";
  const close = () => { if (mode === "-") out += REV.delClose; if (mode === "+") out += REV.insClose; mode = "="; };
  for (const [op, tok] of ops) {
    if (op === "=") { close(); out += tok; continue; }
    if (REV_STRUCT.test(tok)) {
      close();
      if (op === "+") out += tok; // 新增的加粗/链接等标记保留，删掉的标记直接丢弃
      continue;
    }
    if (mode !== op) { close(); out += op === "-" ? REV.delOpen : REV.insOpen; mode = op; }
    out += tok;
  }
  close();
  return out;
}

function revLine(before, after) {
  const pa = before.match(REV_PREFIX)[1], pb = after.match(REV_PREFIX)[1];
  const prefix = pb || pa;
  return prefix + revJoin(revDiff(revTokens(before.slice(pa.length)), revTokens(after.slice(pb.length))));
}

function revWholeLine(line, op) {
  if (!line.trim()) return op === "+" ? line : null;
  if (/^\s*\|?\s*:?-{2,}/.test(line)) return op === "+" ? line : null; // 表格分隔行
  const p = line.match(REV_PREFIX)[1];
  return p + revJoin(revTokens(line.slice(p.length)).map((t) => [op, t]));
}

function buildRevisionMd(beforeText, afterText) {
  const A = splitLines(beforeText), B = splitLines(afterText);
  const pairs = revDiff(A.map((l) => `\u0001${l}`), B.map((l) => `\u0001${l}`)).map(([op, t]) => [op, t.slice(1)]);
  const out = [];
  for (let k = 0; k < pairs.length;) {
    if (pairs[k][0] === "=") { out.push(pairs[k++][1]); continue; }
    const dels = [], ins = [];
    while (k < pairs.length && pairs[k][0] !== "=") (pairs[k][0] === "-" ? dels : ins).push(pairs[k++][1]);
    const dl = dels.filter((l) => l.trim());
    const nPair = Math.min(dl.length, ins.filter((l) => l.trim()).length);
    // 按修改后的结构排版：相似的行逐行精确标出改动，多出来的整行新增；剩下的原文整行删除
    let x = 0;
    for (const l of ins) {
      if (!l.trim()) out.push(l);
      else if (x < nPair) out.push(revLine(dl[x++], l));
      else { const r = revWholeLine(l, "+"); if (r !== null) out.push(r); }
    }
    for (const l of dl.slice(nPair)) { const r = revWholeLine(l, "-"); if (r !== null) out.push("", r, ""); }
  }
  return out.join("\n");
}

function revHtml(html) {
  return html
    .replace(/\s(?:data-src-start|data-src-end|id)="[^"]*"/g, "")
    .replaceAll(REV.delOpen, '<del class="rev-del">').replaceAll(REV.delClose, "</del>")
    .replaceAll(REV.insOpen, '<ins class="rev-ins">').replaceAll(REV.insClose, "</ins>");
}

// 一处修订会把它碰到的正文块整块替换成修订视图；同一块里的多处修订合并成一处，避免重复或漏显示
function blockSpanOf(h, blocks) {
  if (h.type === "delete") return null;
  const hit = blocks.filter((b) => {
    const bs = Number(b.dataset.srcStart);
    const be = Number(b.dataset.srcEnd || bs);
    return bs <= h.newEnd && be >= h.newStart;
  });
  if (!hit.length) return null;
  return [Math.min(...hit.map((b) => Number(b.dataset.srcStart))), Math.max(...hit.map((b) => Number(b.dataset.srcEnd || b.dataset.srcStart)))];
}

function mergeHunksByBlock(hunks, blocks) {
  const base = splitLines(state.diffBaseText || "");
  const raw = splitLines(state.rawText || "");
  const out = [];
  for (const h0 of [...hunks].sort((a, b) => a.newStart - b.newStart)) {
    const h = { ...h0, span: blockSpanOf(h0, blocks) };
    const lo = Math.min(h.newStart, h.span ? h.span[0] : h.newStart);
    const prev = out[out.length - 1];
    const prevHi = prev ? Math.max(prev.newEnd, prev.span ? prev.span[1] : prev.newEnd) : -1;
    if (prev && prev.span && h.span && lo <= prevHi) {
      const m = prev;
      m.oldStart = Math.min(m.oldStart, h.oldStart);
      m.oldEnd = Math.max(m.oldEnd, h.oldEnd);
      m.newStart = Math.min(m.newStart, h.newStart);
      m.newEnd = Math.max(m.newEnd, h.newEnd);
      m.span = [Math.min(m.span[0], h.span[0]), Math.max(m.span[1], h.span[1])];
      m.beforeText = base.slice(m.oldStart - 1, m.oldEnd).join("\n");
      m.afterText = raw.slice(m.newStart - 1, m.newEnd).join("\n");
      m.origAfterText = m.afterText;
      m.type = "replace";
      m.id = `h-m-${m.newStart}-${m.newEnd}`;
      continue;
    }
    out.push(h);
  }
  return out;
}

function renderDiffReview() {
  const paper = document.getElementById("paper");
  document.getElementById("wb-rev-nav")?.remove();
  if (!paper) return;
  if (!(state.diffHunks || []).length) return;

  const blocks = [...paper.children].filter((el) => el.dataset?.srcStart);
  const hunks = mergeHunksByBlock(state.diffHunks, blocks);
  state.diffHunks = hunks;
  const rawLines = splitLines(state.rawText || "");
  const revTexts = [];
  for (let idx = 0; idx < hunks.length; idx++) {
    const h = hunks[idx];
    const card = document.createElement("section");
    card.className = "wb-diff-card";
    card.dataset.hunkId = h.id;
    card.dataset.idx = String(idx);
    const rangeLbl = h.type === "delete"
      ? `第 ${h.newStart} 行附近 · 删除`
      : `第 ${h.newStart}${h.newEnd > h.newStart ? `–${h.newEnd}` : ""} 行${h.type === "insert" ? " · 新增" : ""}`;
    card.innerHTML = `
      <div class="wb-diff-bar">
        <span class="wb-diff-label">修订 ${idx + 1}/${hunks.length} · ${esc(rangeLbl)}</span>
        <div class="wb-diff-acts">
          <button type="button" class="wb-diff-btn" data-edit title="直接改写修改前 / 修改后的 Markdown">编辑</button>
          <button type="button" class="wb-diff-btn keep-before" data-keep="before" title="恢复原文">拒绝</button>
          <button type="button" class="wb-diff-btn keep-after" data-keep="after" title="保留 Agent 的修改">接受</button>
        </div>
      </div>
      <div class="wb-rev-body"><p class="wb-rev-loading">正在比对…</p></div>
      <div class="wb-diff-panes" hidden>
        <div class="wb-diff-pane before">
          <div class="wb-diff-pane-head"><span>修改前（原文）</span><span class="sub">可直接编辑，点「拒绝」写入</span></div>
          <textarea class="wb-diff-ta before" spellcheck="false" placeholder="（此处原为空，可直接输入自定义内容）"></textarea>
        </div>
        <div class="wb-diff-pane after">
          <div class="wb-diff-pane-head"><span>修改后（Agent）</span><span class="sub">可直接编辑，点「接受」写入</span></div>
          <textarea class="wb-diff-ta after" spellcheck="false" placeholder="（此处被删除，可直接输入自定义内容）"></textarea>
        </div>
      </div>`;
    const taBefore = card.querySelector(".wb-diff-ta.before");
    const taAfter = card.querySelector(".wb-diff-ta.after");
    taBefore.value = h.beforeText;
    taAfter.value = h.afterText;
    taBefore.addEventListener("input", () => { h.beforeText = taBefore.value; autoSizeTa(taBefore); });
    taAfter.addEventListener("input", () => { h.afterText = taAfter.value; autoSizeTa(taAfter); });
    card.querySelector("[data-edit]").addEventListener("click", (e) => {
      const panes = card.querySelector(".wb-diff-panes");
      panes.hidden = !panes.hidden;
      e.currentTarget.classList.toggle("on", !panes.hidden);
      if (!panes.hidden) requestAnimationFrame(() => { autoSizeTa(taBefore); autoSizeTa(taAfter); });
    });
    card.querySelectorAll("[data-keep]").forEach((btn) => {
      btn.addEventListener("click", () => resolveHunk(h.id, btn.dataset.keep, card));
    });
    card.addEventListener("pointerdown", () => setRevCursor(idx, false));
    // 修订视图带上所在整块（如整段列表 / 引用块）的上下文，未改的部分照常显示
    const cs = h.span ? Math.min(h.span[0], h.newStart) : h.newStart;
    const ce = h.span ? Math.max(h.span[1], h.newEnd) : h.newEnd;
    const head = rawLines.slice(cs - 1, h.newStart - 1);
    const tail = rawLines.slice(Math.max(h.newEnd, h.newStart - 1), ce);
    const beforeFull = [...head, ...splitLines(h.beforeText), ...tail].join("\n");
    const afterFull = [...head, ...splitLines(h.afterText), ...tail].join("\n");
    revTexts.push(buildRevisionMd(beforeFull, afterFull));

    if (h.type === "delete") {
      const anchor = blocks.find((b) => Number(b.dataset.srcStart) >= h.newStart);
      if (anchor) paper.insertBefore(card, anchor);
      else paper.appendChild(card);
    } else {
      const overlapped = blocks.filter((b) => {
        const bs = Number(b.dataset.srcStart);
        const be = Number(b.dataset.srcEnd || bs);
        return bs <= h.newEnd && be >= h.newStart;
      });
      if (overlapped.length) {
        paper.insertBefore(card, overlapped[0]);
        overlapped.forEach((b) => { b.hidden = true; });
      } else {
        const anchor = blocks.find((b) => Number(b.dataset.srcStart) >= h.newStart);
        if (anchor) paper.insertBefore(card, anchor);
        else paper.appendChild(card);
      }
    }
  }

  // 修订内容按正文同一套版式渲染
  send(`reports/${state.report.id}/render`, { texts: revTexts }).then((res) => {
    const cards = [...paper.querySelectorAll(".wb-diff-card")];
    cards.forEach((c, i) => {
      const body = c.querySelector(".wb-rev-body");
      const html = res.html?.[i];
      if (body && html !== undefined) body.innerHTML = revHtml(html) || '<p class="wb-rev-loading">（空白行变化）</p>';
    });
  }).catch(() => {
    paper.querySelectorAll(".wb-rev-body").forEach((b) => { b.innerHTML = '<p class="wb-rev-loading">比对渲染失败，可点「编辑」查看修改前后原文</p>'; });
  });

  // 悬浮修订导航：上一处 / 下一处 / 全部接受 / 全部拒绝
  const nav = document.createElement("div");
  nav.id = "wb-rev-nav";
  nav.className = "wb-rev-nav";
  nav.setAttribute("role", "toolbar");
  nav.setAttribute("aria-label", "Agent 修订导航");
  nav.innerHTML = `
    <span class="wb-rev-count"><span class="wb-diff-dot" aria-hidden="true"></span>修订 <strong id="wb-rev-pos">${Math.min(state.diffCursor, hunks.length - 1) + 1}</strong>/${hunks.length}</span>
    <button type="button" class="wb-rev-btn" id="btn-diff-prev" title="上一处修订（⌥↑）" aria-label="上一处修订"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg></button>
    <button type="button" class="wb-rev-btn" id="btn-diff-next" title="下一处修订（⌥↓）" aria-label="下一处修订"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <span class="wb-rev-sep" aria-hidden="true"></span>
    <button type="button" class="wb-rev-btn text" id="btn-diff-all-before">全部拒绝</button>
    <button type="button" class="wb-rev-btn text primary" id="btn-diff-all-after">全部接受</button>`;
  paper.parentElement.prepend(nav); // 放在正文栏顶部：底部是 Agent 胶囊的位置，会被盖住
  document.getElementById("btn-diff-prev").addEventListener("click", () => jumpRevision(-1));
  document.getElementById("btn-diff-next").addEventListener("click", () => jumpRevision(1));
  document.getElementById("btn-diff-all-before").addEventListener("click", () => resolveAllHunks("before"));
  document.getElementById("btn-diff-all-after").addEventListener("click", () => resolveAllHunks("after"));
  setRevCursor(Math.min(state.diffCursor, hunks.length - 1), false);
}

function setRevCursor(i, scroll = true) {
  const cards = [...document.querySelectorAll("#paper .wb-diff-card")];
  if (!cards.length) return;
  state.diffCursor = ((i % cards.length) + cards.length) % cards.length;
  cards.forEach((c, k) => c.classList.toggle("current", k === state.diffCursor));
  const pos = document.getElementById("wb-rev-pos");
  if (pos) pos.textContent = String(state.diffCursor + 1);
  if (scroll) cards[state.diffCursor].scrollIntoView({ behavior: "smooth", block: "center" });
}

function jumpRevision(delta) {
  const cards = [...document.querySelectorAll("#paper .wb-diff-card")];
  if (!cards.length) return;
  // 当前这处不在视野里时，从离视野最近的一处开始跳
  const cur = cards[state.diffCursor];
  const r = cur?.getBoundingClientRect();
  if (!r || r.bottom < 0 || r.top > innerHeight) {
    if (delta > 0) {
      const idx = cards.findIndex((c) => c.getBoundingClientRect().top > 80);
      return setRevCursor(idx >= 0 ? idx : 0);
    }
    const before = cards.map((c, k) => [c, k]).filter(([c]) => c.getBoundingClientRect().bottom < 80);
    return setRevCursor(before.length ? before[before.length - 1][1] : cards.length - 1);
  }
  setRevCursor(state.diffCursor + delta);
}

document.addEventListener("keydown", (e) => {
  if (!e.altKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
  if (!document.querySelector("#paper .wb-diff-card")) return;
  if (e.target.closest?.("textarea, input, [contenteditable]")) return;
  e.preventDefault();
  jumpRevision(e.key === "ArrowDown" ? 1 : -1);
});

async function resolveHunk(hunkId, choice, card) {
  const r = state.report;
  const h = state.diffHunks.find((x) => x.id === hunkId);
  if (!r || !h || state.rawText === null || state.diffBaseText === null) return;
  const hIdx = state.diffHunks.indexOf(h);
  const chosenText = card
    ? card.querySelector(choice === "before" ? ".wb-diff-ta.before" : ".wb-diff-ta.after").value
    : (choice === "before" ? h.beforeText : h.afterText);

  // 更新基准文本中对应片段，表示这一处已确认
  const baseLines = splitLines(state.diffBaseText);
  const repLines = chosenText === "" ? [] : splitLines(chosenText);
  const baseStart = h.oldStart - 1;
  const baseDel = Math.max(0, h.oldEnd - h.oldStart + 1);
  const nextBase = [...baseLines.slice(0, baseStart), ...repLines, ...baseLines.slice(baseStart + baseDel)].join("\n");

  const needWrite = !(choice === "after" && chosenText === h.origAfterText);
  try {
    if (needWrite) {
      const curLines = splitLines(state.rawText);
      const curStart = h.newStart - 1;
      const curDel = Math.max(0, h.newEnd - h.newStart + 1);
      const nextText = [...curLines.slice(0, curStart), ...repLines, ...curLines.slice(curStart + curDel)].join("\n");
      await send(`reports/${r.id}/source`, { file: state.doc.file, sha: state.doc.sha, text: nextText });
      state.diffBaseText = nextBase;
      await refreshDoc({ quiet: true, flash: { start: h.newStart } });
      toast(choice === "before" ? "已保留修改前内容（写入前已快照）" : "已写入你编辑后的内容（写入前已快照）", "ok");
    } else {
      state.diffBaseText = nextBase;
      state.diffHunks = computeHunks(state.diffBaseText, state.rawText);
      if (!state.diffHunks.length) state.diffBaseText = null;
      await refreshDoc({ quiet: true, flash: { start: h.newStart } });
      toast("已保留修改后内容", "ok");
    }
    if (!state.diffHunks.length) {
      state.diffBaseText = null;
      toast("全部 Agent 修改已审阅完成", "ok");
    } else {
      setRevCursor(Math.min(hIdx, state.diffHunks.length - 1)); // 处理完自动跳到下一处
    }
  } catch (e) {
    toast(e.message, "error");
  }
}

async function resolveAllHunks(choice) {
  const r = state.report;
  const paper = document.getElementById("paper");
  if (!r || !state.diffHunks.length || state.rawText === null) return;
  const cards = new Map([...(paper?.querySelectorAll(".wb-diff-card") || [])].map((c) => [c.dataset.hunkId, c]));
  const curLines = splitLines(state.rawText);
  // 从后往前替换，避免行号偏移
  let changed = false;
  for (let i = state.diffHunks.length - 1; i >= 0; i--) {
    const h = state.diffHunks[i];
    const card = cards.get(h.id);
    const chosenText = card
      ? card.querySelector(choice === "before" ? ".wb-diff-ta.before" : ".wb-diff-ta.after").value
      : (choice === "before" ? h.beforeText : h.afterText);
    if (choice === "after" && chosenText === h.origAfterText) continue;
    changed = true;
    const repLines = chosenText === "" ? [] : splitLines(chosenText);
    const curStart = h.newStart - 1;
    const curDel = Math.max(0, h.newEnd - h.newStart + 1);
    curLines.splice(curStart, curDel, ...repLines);
  }
  try {
    if (changed) {
      await send(`reports/${r.id}/source`, { file: state.doc.file, sha: state.doc.sha, text: curLines.join("\n") });
    }
    state.diffBaseText = null;
    state.diffHunks = [];
    await refreshDoc({ quiet: true });
    toast(choice === "before" ? "已全部保留修改前内容（写入前已快照）" : "已全部保留修改后内容", "ok");
  } catch (e) {
    toast(e.message, "error");
  }
}

// ---------------------------------------------------------------- 块源码 / 全文源码
const dlgSource = document.getElementById("dlg-source");
const srcTa = document.getElementById("source-ta");
let srcCtx = null;

async function openBlockSource(start, end, { draft = null, hint = "" } = {}) {
  const r = state.report;
  try {
    const blk = await api(`reports/${r.id}/block?start=${start}&end=${end}${docFileQ(state.doc, "&")}`);
    srcCtx = { mode: "block", start, end, sha: blk.sha };
    srcTa.value = blk.source;
    document.getElementById("dlg-source-title").textContent = "块源码编辑";
    document.getElementById("dlg-source-meta").textContent = `${state.doc.file} · 第 ${start}${end !== start ? `–${end}` : ""} 行`;
    const h = document.getElementById("dlg-source-hint");
    h.hidden = !(hint || draft);
    h.textContent = draft ? `${hint ? `${hint}。` : ""}你刚才想把「${draft.before.slice(0, 60)}」改为「${draft.after.slice(0, 60)}」，请在下方 Markdown 中修改。` : hint;
    dlgSource.showModal();
    srcTa.focus();
  } catch (e) {
    toast(e.message, "error");
  }
}

async function openFullSource() {
  const r = state.report;
  try {
    const raw = await api(`reports/${r.id}/raw${docFileQ(state.doc)}`);
    srcCtx = { mode: "full", sha: state.doc.sha };
    srcTa.value = raw.text;
    document.getElementById("dlg-source-title").textContent = "全文源码";
    document.getElementById("dlg-source-meta").textContent = `${raw.file}`;
    document.getElementById("dlg-source-hint").hidden = true;
    dlgSource.showModal();
  } catch (e) {
    toast(e.message, "error");
  }
}

async function saveSource() {
  const r = state.report;
  if (!srcCtx) return;
  try {
    let res;
    if (srcCtx.mode === "block") {
      res = await send(`reports/${r.id}/block`, { file: state.doc.file, sha: srcCtx.sha, start: srcCtx.start, end: srcCtx.end, source: srcTa.value });
    } else {
      res = await send(`reports/${r.id}/source`, { file: state.doc.file, sha: srcCtx.sha, text: srcTa.value });
    }
    dlgSource.close();
    const flash = srcCtx.mode === "block" ? { start: srcCtx.start } : null;
    srcCtx = null;
    await refreshDoc({ quiet: true, flash });
    toast(res.changed ? "已写入稿件（写入前已快照）" : "内容未变化", "ok");
  } catch (e) {
    if (e.status === 409) toast("稿件已被修改，请关闭后刷新再编辑（你的改动仍在编辑框中，可先复制）", "error");
    else toast(e.message, "error");
  }
}

document.getElementById("btn-source-save").addEventListener("click", saveSource);
document.getElementById("btn-source-cancel").addEventListener("click", () => { srcCtx = null; dlgSource.close(); });
document.getElementById("btn-source-close")?.addEventListener("click", () => { srcCtx = null; dlgSource.close(); });
srcTa.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    saveSource();
  }
});
app.addEventListener("dblclick", (e) => {
  if (!state.editing || !state.doc?.editable) return;
  if (inspectorEl?.inlineEdit) return;
  const host = e.target.closest?.("#paper [data-src-start]");
  if (!host) return;
  e.preventDefault();
  openBlockSource(Number(host.dataset.srcStart), Number(host.dataset.srcEnd));
});

// ---------------------------------------------------------------- 送审（GPT 6.2 Sol 审查关）
async function startReview(deep) {
  const r = state.report;
  if (!r || !state.panel) return;
  try {
    const res = await send(`reports/${r.id}/review`, { deep });
    state.panel.trackDelegation(res.id);
    updateReviewButton([{ role: "review", status: "running" }]);
    toast(res.already ? "上一次送审还在进行中，完成后会自动打开结果" : `已交给 GPT Sol${deep ? "（xhigh 深审）" : ""}审查，通常需要几分钟，完成后自动打开结果`, "ok");
  } catch (e) {
    toast(e.message, "error");
  }
}

function numberingLabel(n) {
  return n ? `${n} 处待改` : "";
}

function numberingTip(n) {
  return `检查标题序号：一、（一）1.（1）${n ? `，${n} 处待改` : ""}`;
}

// 送审按钮旁的结果小标：审查中 / N 项阻断 / 已通过；点开是该次审查（进行中的可在里面停止）
function updateReviewButton(items) {
  const btn = document.getElementById("btn-review");
  if (!btn) return;
  const reviews = (items || []).filter((x) => x.role === "review");
  const running = reviews.find((x) => x.status === "running");
  btn.disabled = Boolean(running);
  btn.classList.toggle("is-busy", Boolean(running));
  const chip = document.getElementById("btn-review-status");
  if (!chip) return;
  const show = (s, text, id, title) => {
    chip.hidden = false;
    chip.dataset.s = s;
    chip.textContent = text;
    chip.title = title;
    if (id) chip.dataset.id = id; else delete chip.dataset.id;
  };
  if (running) return show("running", "审查中", running.id, "正在审查，点开查看或停止");
  // 取最近一次结论可用的审查；模型没按格式交回（「未能解析」）的那次不覆盖之前的结论
  const parsed = (x) => x.status === "done" && (x.verdict === "通过" || x.verdict === "有阻断项");
  const last = reviews.find(parsed);
  if (!last) {
    const any = reviews.find((x) => x.status === "done");
    if (any) return show("stale", "看审查结果", any.id, "上次审查没有给出可解析的结论，点开看原文");
    chip.hidden = true;
    return;
  }
  const blocks = (last.findings || []).filter((f) => f.level === "阻断").length;
  const ver = String(last.main_file || "").match(/-v(\d+)\.md$/)?.[1];
  const curFile = state.report?.main?.file;
  const stale = last.main_file && curFile && last.main_file !== curFile;
  const when = (last.finished_at || "").replace("T", " ").slice(5, 16);
  const text = blocks ? `${blocks} 项阻断` : "已通过";
  show(stale ? "stale" : blocks ? "block" : "pass", stale && ver ? `v${ver} ${text}` : text, last.id,
    `${when} 第 ${last.round || 1} 轮审查${stale ? "（审的是旧版本）" : ""}，点开看结果`);
}

// ---------------------------------------------------------------- 序号检查
const dlgPanel = document.getElementById("dlg-panel");
const panelBody = document.getElementById("dlg-panel-body");
document.getElementById("btn-panel-close").addEventListener("click", () => dlgPanel.close());

async function openNumbering() {
  const r = state.report;
  const fileQ = state.doc.is_latest ? "" : `?file=${encodeURIComponent(state.doc.file)}`;
  document.getElementById("dlg-panel-title").textContent = "标题序号检查";
  panelBody.innerHTML = '<p class="loading">检查中…</p>';
  dlgPanel.showModal();
  try {
    const res = await api(`reports/${r.id}/numbering${fileQ}`);
    const rows = res.items.filter((i) => i.status !== "exempt" || i.level === 2);
    const lvName = { 2: "一级", 3: "二级", 4: "三级", 5: "四级" };
    panelBody.innerHTML = `
      <p class="small">规则：一级 <b>一、</b> · 二级 <b>（一）</b> · 三级 <b>1.</b> · 四级 <b>（1）</b>；核心要点、附录、参考资料等及其子标题不编号。</p>
      ${res.issues.length ? `<p class="note warn small">发现 ${res.issues.length} 处序号不规范。</p>` : '<p class="note info small">全部标题序号规范。</p>'}
      <table class="num-table"><thead><tr><th>行</th><th>层级</th><th>标题</th><th>状态</th></tr></thead><tbody>
      ${rows.map((i) => `<tr><td class="lv">${i.line}</td><td>${lvName[i.level] || ""}</td><td>${i.status === "ok" || i.status === "exempt" ? esc(i.text) : `<del>${esc(i.text)}</del><br><ins>${esc(i.expected)}</ins>`}</td><td>${{ ok: '<span class="muted">规范</span>', exempt: '<span class="muted">不编号</span>', missing: '<span class="badge warn">缺序号</span>', wrong: '<span class="badge danger">序号错</span>' }[i.status]}</td></tr>`).join("")}
      </tbody></table>
      ${res.issues.length && state.doc.editable ? `<div class="row" style="justify-content:flex-end"><button type="button" class="btn primary" id="btn-num-fix">一键规范 ${res.issues.length} 处</button></div>` : ""}`;
    document.getElementById("btn-num-fix")?.addEventListener("click", async () => {
      try {
        const out = await send(`reports/${r.id}/numbering-fix`, { file: state.doc.file, sha: state.doc.sha });
        dlgPanel.close();
        await refreshDoc({ quiet: true });
        toast(`已规范 ${out.changes.length} 处标题序号（写入前已快照）`, "ok");
      } catch (e) {
        toast(e.message, "error");
      }
    });
  } catch (e) {
    panelBody.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// ---------------------------------------------------------------- 快照
async function openHistory() {
  const r = state.report;
  document.getElementById("dlg-panel-title").textContent = `快照 · ${state.doc.file}`;
  panelBody.innerHTML = '<p class="loading">加载中…</p>';
  dlgPanel.showModal();
  try {
    const { history } = await api(`reports/${r.id}/history?file=${encodeURIComponent(state.doc.file)}`);
    if (!history.length) {
      panelBody.innerHTML = '<p class="muted">还没有快照。每次站内改字、源码编辑、序号规范或 Agent 经网站写入前都会自动生成。</p>';
      return;
    }
    panelBody.innerHTML = `<p class="small muted">快照保存在 <code>${esc(r.dir)}/.workbench/history/</code>。回滚本身也会先快照当前内容。</p>
      <div class="hist-list">${history.slice(0, 120).map((h) => `<div class="hist-item"><time>${esc(h.at.replace("T", " ").slice(0, 19))}</time><span>${esc(h.reason)}</span>
        <span class="row"><button type="button" class="btn small" data-view="${esc(h.snapshot)}">查看</button><button type="button" class="btn small" data-rollback="${esc(h.snapshot)}">回滚到此</button></span></div>`).join("")}</div>
      <div id="hist-preview"></div>`;
    panelBody.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", async () => {
      const snap = await api(`reports/${r.id}/history/${encodeURIComponent(b.dataset.view)}`);
      document.getElementById("hist-preview").innerHTML = `<p class="small muted" style="margin:12px 0 6px">${esc(snap.snapshot)}</p><div class="hist-preview">${esc(snap.text)}</div>`;
    }));
    panelBody.querySelectorAll("[data-rollback]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("回滚会用该快照覆盖当前最新版主稿（当前内容会先另存快照）。确定？")) return;
      try {
        await send(`reports/${r.id}/rollback`, { file: state.doc.file, snapshot: b.dataset.rollback });
        dlgPanel.close();
        await refreshDoc({ quiet: true });
        toast("已回滚", "ok");
      } catch (e) {
        toast(e.message, "error");
      }
    }));
  } catch (e) {
    panelBody.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

// 专项定稿：服务端把文件夹前缀【进行中】改成【已完成】。目录名变了专项 ID 也会变，标签页跟着换到新 ID
async function finalizeReport() {
  const r = state.report;
  const top = Math.max(...r.versions.map((v) => v.version));
  const mdTop = Math.max(-1, ...r.versions.filter((v) => v.ext === "md").map((v) => v.version));
  const olds = r.versions.filter((v) => v.version < top && !(v.ext === "md" && v.version === mdTop));
  const keep = r.versions.filter((v) => !olds.includes(v)).map((v) => v.file).join("、");
  const clean = olds.length
    ? `会清走 ${olds.length} 个历史旧版（移到项目根的「_待删除」文件夹，不是永久删除），只留下：${keep}。`
    : "没有历史旧版需要清理。";
  if (!confirm(`把「${r.title}」定稿？\n\n文件夹前缀会从【进行中】改成【已完成】，之后在工作台里只读，Agent 也不能再改它。\n\n${clean}`)) return;
  try {
    const res = await send(`reports/${r.id}/finalize`);
    const hash = `#/r/${res.report.id}`;
    const t = tabs.list.find((x) => x.id === r.id);
    if (t) Object.assign(t, { id: res.report.id, hash });
    tabs.status.delete(r.id);
    saveTabs();
    const n = res.refs?.length || 0;
    const bits = [res.cleaned?.length ? `已定稿，清走 ${res.cleaned.length} 个旧版` : "已定稿，转为只读"];
    if (res.clean_failed?.length) bits.push(`${res.clean_failed.length} 个旧版没移走，见 ${res.record}`);
    if (n + (res.readme_stale?.length || 0)) bits.push("还有链接指向旧文件夹名或旧版，可以让 Agent 更新");
    toast(bits.join("。"), res.clean_failed?.length ? "error" : "ok");
    location.hash = hash;
  } catch (e) {
    toast(e.message, "error");
  }
}

async function saveAsNewVersion() {
  const r = state.report;
  const next = (r.max_version || 0) + 1;
  if (!confirm(`将把 ${r.main.file} 复制为 v${next}，之后的编辑都写入 v${next}，v${r.main.version} 不再改动。继续？`)) return;
  try {
    const res = await send(`reports/${r.id}/save-version`);
    toast(`已另存为 ${res.file}`, "ok");
    location.hash = `#/r/${r.id}`;
    route();
  } catch (e) {
    toast(e.message, "error");
  }
}

// ---------------------------------------------------------------- 新建专项
const dlgNew = document.getElementById("dlg-new");
const newErr = document.getElementById("new-topic-error");
function setNewError(msg) {
  newErr.textContent = msg || "";
  newErr.hidden = !msg;
  document.querySelector('#form-new input[name="topic"]').setAttribute("aria-invalid", msg ? "true" : "false");
}
function openNewDialog() {
  document.getElementById("form-new").reset();
  setNewError("");
  dlgNew.showModal();
}
// 与服务端同一套规则：这些字符不能进文件夹名
const BAD_TOPIC_CHARS = '/\\:*?"<>|';
document.querySelector('#form-new input[name="topic"]').addEventListener("input", (e) => {
  const bad = [...new Set([...e.target.value].filter((c) => BAD_TOPIC_CHARS.includes(c)))];
  setNewError(bad.length ? `专题名称不能包含 ${bad.join(" ")}（会用作文件夹名）` : "");
});
document.getElementById("btn-new-report").addEventListener("click", () => {
  try { document.getElementById("top-new-menu")?.hidePopover(); } catch {}
  openNewDialog();
});
document.getElementById("btn-wg-upload-top")?.addEventListener("click", () => {
  try { document.getElementById("top-new-menu")?.hidePopover(); } catch {}
  openWgUpload();
});
document.querySelectorAll("[data-new-periodic]").forEach((b) => b.addEventListener("click", () => {
  try { document.getElementById("top-new-menu")?.hidePopover(); } catch {}
  newPeriodic(b.dataset.newPeriodic);
}));
document.getElementById("top-new-menu")?.addEventListener("beforetoggle", (e) => {
  if (e.newState !== "open") return;
  const rect = document.getElementById("btn-top-new").getBoundingClientRect();
  e.target.style.top = `${rect.bottom + 6}px`;
  e.target.style.left = `${Math.max(12, rect.right - 220)}px`;
});
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-open-palette]")) openPalette();
});
window.addEventListener("hashchange", invalidatePalette);
initPalette({
  getState: () => ({ report: state.report, doc: state.doc }),
  getOpenTabs: () => tabs.list.map((t) => t.id),
  actions: {
    newReport: openNewDialog,
    newPeriodic,
    wgUpload: () => openWgUpload(),
    jumpHeading: (id) => {
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.getElementById(id)?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    },
  },
});
document.getElementById("btn-new-cancel").addEventListener("click", () => dlgNew.close());
document.getElementById("form-new").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const btn = document.getElementById("btn-new-submit");
  if (!String(fd.get("topic") || "").trim()) { setNewError("请填写专题名称"); return; }
  if (!newErr.hidden) return;
  btn.disabled = true;
  btn.textContent = "创建中…";
  try {
    const { report } = await send("reports", { topic: fd.get("topic"), with_main: fd.get("with_main") === "on" });
    dlgNew.close();
    toast(`已创建专项：${report.dir}`, "ok");
    location.hash = `#/r/${report.id}`;
  } catch (err) {
    // 弹窗在顶层，底部提示条会被遮住，错误直接写在输入框下面
    setNewError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = "创建";
  }
});

// ---------------------------------------------------------------- 全局快捷键与滚动
window.addEventListener("keydown", (e) => {
  // ⌥1–⌥8：切换报告标签（用 code 判断，Mac 上 ⌥ 数字会打出特殊字符）
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && /^Digit[1-9]$/.test(e.code) && document.getElementById("wb-tabs")) {
    const t = tabs.list[Number(e.code.slice(5)) - 1];
    if (t) {
      e.preventDefault();
      if (t.id !== state.report?.id) location.hash = t.hash;
    }
    return;
  }
  const tag = document.activeElement?.tagName;
  const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
  // ⌘F / Ctrl+F：打开找稿面板。稿件页的稿内搜索先接到时已经 preventDefault，这里不再管；子页面里留给浏览器
  if (isFindKey(e)) {
    if (!e.defaultPrevented && !EMBED && openPalette()) e.preventDefault();
    return;
  }
  // ⌘B / ⌘I / ⌘U：正文里选中文字时加粗、斜体、下划线（阅读和编辑模式都管，写回 md 原文）
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && /^[biu]$/i.test(e.key)) {
    const sel = readActiveSelection();
    if (sel?.fmt) {
      e.preventDefault();
      hideSelectionPill();
      runFormat(sel.fmt, { b: "bold", i: "italic", u: "underline" }[e.key.toLowerCase()]);
      return;
    }
  }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if ((k === "l" || k === "e" || k === "m") && !typing) {
      const sel = readActiveSelection();
      if (sel && !sel.editOnly) {
        if (k === "m" && !sel.canComment) return;
        e.preventDefault();
        if (k === "m") openCommentBox(sel);
        else if (k === "l") doQuoteSelection(sel);
        else openSideQuestion(sel);
        return;
      }
    }
  }
  if (e.key === "Escape") {
    hideSelectionPill();
    closeCommentBox();
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "/") {
    const search = document.getElementById("home-search");
    if (search) {
      e.preventDefault();
      search.focus();
    }
  } else if (e.key === "[") {
    if (state.report) toggleToc();
  } else if (e.key === "]") {
    document.getElementById("btn-agent-toggle")?.click();
  }
});

// ---------------------------------------------------------------- 划词浮条（Comment ⌘M / Quote ⌘L / Side Question ⌘E）
let selPillEl = null;
let lastSelInfo = null;
let commentBoxEl = null;
initPolish({ state, refreshDoc: (o) => refreshDoc(o) });
initFormat({
  state,
  refreshDoc: (o) => refreshDoc(o),
  // 改完格式后重新选中同一段文字，浮条留在原处，方便接着点
  reselect: (t) => {
    if (!restoreSelection(t)) return;
    const info = readActiveSelection();
    if (info) showSelectionPill(info);
  },
});
const commentMarks = new Map(); // noteId -> data-src-start

function clearCommentMarks(ids = []) {
  const paper = document.getElementById("paper");
  for (const id of ids) {
    const start = commentMarks.get(id);
    commentMarks.delete(id);
    if (start && paper && ![...commentMarks.values()].includes(start)) {
      paper.querySelector(`[data-src-start="${start}"]`)?.classList.remove("has-comment");
    }
  }
}

function readActiveSelection() {
  if (!state.panel) return null;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el) return null;
  if (el.closest("textarea, input, .wb-diff-card, .wb-sel-pill, .wb-sideq")) return null;
  const inPaper = el.closest("#paper");
  const inMsg = el.closest(".ag-msg");
  if (!inPaper && !inMsg) return null;
  // 编辑模式下浮条只留「一键润色」
  const editOnly = Boolean(inPaper && state.editing);
  const polish = inPaper && state.doc?.editable && state.doc.ext === "md" ? polishTarget(range) : null;
  const fmt = inPaper && state.doc?.editable && state.doc.ext === "md" ? formatTarget(range) : null;
  if (editOnly && !polish && !fmt) return null;
  let label = inMsg ? "引用对话" : (state.doc?.file || "引用正文");
  let srcStart = null;
  if (inPaper) {
    const host = el.closest("[data-src-start]");
    if (host) {
      const s = host.dataset.srcStart;
      const e = host.dataset.srcEnd;
      srcStart = s;
      label = `${state.doc?.file || "主稿"} 第 ${s}${s !== e ? `–${e}` : ""} 行`;
    }
  }
  const canComment = Boolean(inPaper && state.doc?.editable);
  const rect = range.getBoundingClientRect();
  return { text: text.slice(0, 4000), label, rect, canComment, srcStart, polish, editOnly, fmt, fmtState: fmt ? formatState(range) : null };
}

function showSelectionPill(info) {
  lastSelInfo = info;
  if (!selPillEl) {
    selPillEl = document.createElement("div");
    selPillEl.className = "wb-sel-pill";
    selPillEl.addEventListener("mousedown", (e) => e.preventDefault());
    selPillEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sel-act]");
      const act = btn?.dataset.selAct;
      if (!act || !lastSelInfo) return;
      const cur = lastSelInfo;
      if (act === "fmt-color") {
        const menu = selPillEl.querySelector(".wb-fmt-menu");
        if (menu) menu.hidden = !menu.hidden;
        return;
      }
      if (act.startsWith("fmt-")) {
        if (!cur.fmt) return;
        hideSelectionPill();
        if (act === "fmt-color-set") runFormat(cur.fmt, "color", btn.dataset.color || null);
        else runFormat(cur.fmt, act.slice(4));
        return;
      }
      hideSelectionPill();
      if (act === "comment") openCommentBox(cur);
      else if (act === "quote") doQuoteSelection(cur);
      else if (act === "polish") runPolish(cur.polish, cur.text);
      else openSideQuestion(cur);
    });
    document.body.appendChild(selPillEl);
  }
  const polishBtn = info.polish ? '<button type="button" data-sel-act="polish" title="按写作规范润色选中的文字，改动按修订模式标出">一键润色</button>' : "";
  // 格式按钮（加粗 / 斜体 / 下划线 / 颜色）排最前；颜色色板挂在浮条下方，点「A」展开
  const fmtCore = info.fmt ? formatButtonsHtml(info.fmtState) : "";
  const fmtMenu = info.fmt ? `<div class="wb-fmt-menu" hidden>${colorMenuHtml(info.fmtState)}</div>` : "";
  const pillSep = '<span class="sep" aria-hidden="true"></span>';
  selPillEl.innerHTML = info.editOnly ? [fmtCore, polishBtn].filter(Boolean).join(pillSep) + fmtMenu : `
    ${fmtCore ? fmtCore + pillSep : ""}${fmtMenu}
    ${polishBtn ? `${polishBtn}<span class="sep" aria-hidden="true"></span>` : ""}
    ${info.canComment ? '<button type="button" data-sel-act="comment">Comment <kbd>⌘M</kbd></button><span class="sep" aria-hidden="true"></span>' : ""}
    <button type="button" data-sel-act="quote">Quote <kbd>⌘L</kbd></button>
    <span class="sep" aria-hidden="true"></span>
    <button type="button" data-sel-act="sideq">Side Question <kbd>⌘E</kbd></button>`;
  selPillEl.hidden = false;
  const pw = selPillEl.offsetWidth || 280;
  const ph = selPillEl.offsetHeight || 34;
  const left = Math.max(12, Math.min(window.innerWidth - pw - 12, info.rect.left + info.rect.width / 2 - pw / 2));
  let top = info.rect.bottom + 8;
  if (top + ph > window.innerHeight - 12) top = Math.max(58, info.rect.top - ph - 8);
  selPillEl.style.left = `${Math.round(left)}px`;
  selPillEl.style.top = `${Math.round(top)}px`;
}

function closeCommentBox() {
  commentBoxEl?.remove();
  commentBoxEl = null;
}

function openCommentBox(info) {
  closeCommentBox();
  window.getSelection()?.removeAllRanges();
  const r = state.report;
  if (!r || !state.panel) return;

  const box = document.createElement("section");
  box.className = "wb-sideq";
  box.setAttribute("aria-label", "添加修改批注");
  box.innerHTML = `
    <div class="wb-sideq-head">
      <div class="wb-sideq-title">Comment <span class="sub">· ${esc(info.label)}</span></div>
      <button type="button" class="icon-btn" data-cm-close aria-label="关闭" style="width:24px;height:24px;border:0">×</button>
    </div>
    <div class="wb-sideq-quote" title="${esc(info.text)}">${esc(info.text)}</div>
    <div class="wb-comment-box">
      <textarea class="wb-comment-ta" data-cm-ta placeholder="写下对这段文字的修改要求…"></textarea>
      <div class="wb-comment-acts">
        <span class="hint">⌘/Ctrl+Enter 推送至对话框</span>
        <div class="btns">
          <button type="button" class="btn small" data-cm-close>取消</button>
          <button type="button" class="btn primary small" data-cm-submit>推送至对话框</button>
        </div>
      </div>
    </div>`;

  document.body.appendChild(box);
  commentBoxEl = box;
  const bw = box.offsetWidth || 400;
  const left = Math.max(12, Math.min(window.innerWidth - bw - 12, info.rect.left));
  const top = Math.max(64, Math.min(window.innerHeight - 250, info.rect.bottom + 10));
  box.style.left = `${Math.round(left)}px`;
  box.style.top = `${Math.round(top)}px`;

  const ta = box.querySelector("[data-cm-ta]");
  const submitBtn = box.querySelector("[data-cm-submit]");
  ta.focus();
  box.querySelectorAll("[data-cm-close]").forEach((b) => b.addEventListener("click", closeCommentBox));

  const submit = async () => {
    const comment = ta.value.trim();
    if (!comment) {
      toast("请先填写修改要求", "error");
      ta.focus();
      return;
    }
    submitBtn.disabled = true;
    let noteId = `local-${Date.now()}`;
    try {
      const res = await send(`reports/${r.id}/notes`, {
        url: location.href,
        hash: location.hash,
        page_title: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        intent: "批注修改",
        comment,
        target: { text: info.text.slice(0, 600), line: info.srcStart },
      });
      if (res?.note?.id) noteId = res.note.id;
    } catch {}
    if (info.srcStart) {
      commentMarks.set(noteId, info.srcStart);
      document.querySelector(`#paper [data-src-start="${info.srcStart}"]`)?.classList.add("has-comment");
    }
    closeCommentBox();
    ensureAgentVisible();
    const short = comment.slice(0, 18);
    const detail = `修改要求：${comment}\n选中原文：\n${info.text}`;
    state.panel.addContext(`${info.label} · ${short}${comment.length > 18 ? "…" : ""}`, detail, { noteId });
    toast("已推送批注至右侧对话框，可直接点发送", "ok");
  };

  submitBtn.addEventListener("click", submit);
  ta.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
}

function hideSelectionPill() {
  if (selPillEl) selPillEl.hidden = true;
  lastSelInfo = null;
}

function doQuoteSelection(info) {
  if (!state.panel) return;
  ensureAgentVisible();
  const short = info.text.replace(/\s+/g, " ").slice(0, 22);
  state.panel.addContext(`${info.label} · ${short}${info.text.length > 22 ? "…" : ""}`, info.text);
  window.getSelection()?.removeAllRanges();
}

function closeSideQuestion() {
  closeSideWindow();
}

// Side Question：独立对话窗口，可拖动、可缩放（sidewin.js）
function openSideQuestion(info) {
  window.getSelection()?.removeAllRanges();
  const agentId = state.panel?.agentId || "gemini";
  const agentName = state.panel?.agents?.find((a) => a.id === agentId)?.name || agentId;
  openSideWindow(info, {
    api,
    send,
    markdown,
    agentId,
    agentName,
    onPromote: (cur, draft) => {
      doQuoteSelection(cur);
      if (draft) state.panel?.fillInput(draft);
    },
  });
}

// ---------------------------------------------------------------- 对话行号 / 原文引用 → 纸面精准定位与高亮
let locateTimer = null;

function clearLocateHighlight() {
  if (locateTimer) { clearTimeout(locateTimer); locateTimer = null; }
  const paper = document.getElementById("paper");
  if (!paper) return;
  paper.querySelectorAll(".wb-loc-hit").forEach((el) => el.classList.remove("wb-loc-hit"));
  paper.querySelectorAll("mark.wb-loc-mark").forEach((mk) => {
    const parent = mk.parentNode;
    if (!parent) return;
    while (mk.firstChild) parent.insertBefore(mk.firstChild, mk);
    mk.remove();
    parent.normalize();
  });
}

function collectTextNodes(root) {
  const nodes = [];
  let full = "";
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue) return NodeFilter.FILTER_REJECT;
      const p = n.parentElement;
      if (!p || p.closest("script, style, .wb-diff-card")) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let cur;
  while ((cur = w.nextNode())) {
    const start = full.length;
    full += cur.nodeValue;
    nodes.push({ node: cur, start, end: full.length });
  }
  return { nodes, full };
}

function findPhraseMatch(full, phrase) {
  const idx = full.indexOf(phrase);
  if (idx >= 0) return [idx, idx + phrase.length];
  // 宽松匹配：忽略空白差异与中英文引号差异
  const normChars = [];
  const origIdx = [];
  for (let i = 0; i < full.length; i += 1) {
    const ch = full[i];
    if (/\s/.test(ch)) continue;
    normChars.push(ch.replace(/[“”「」『』"']/g, '"'));
    origIdx.push(i);
  }
  const normFull = normChars.join("");
  const normQ = phrase.replace(/\s+/g, "").replace(/[“”「」『』"']/g, '"');
  if (!normQ) return null;
  const nIdx = normFull.indexOf(normQ);
  if (nIdx < 0) return null;
  return [origIdx[nIdx], origIdx[nIdx + normQ.length - 1] + 1];
}

function highlightPhrasesInElement(el, phrases) {
  if (!el || !phrases?.length) return [];
  const { nodes, full } = collectTextNodes(el);
  if (!full) return [];
  const ranges = [];
  for (const raw of phrases) {
    const p = String(raw || "").trim();
    if (p.length < 2) continue;
    const hit = findPhraseMatch(full, p);
    if (!hit) continue;
    const [s, e] = hit;
    if (ranges.some(([rs, re]) => s < re && e > rs)) continue;
    ranges.push([s, e]);
  }
  if (!ranges.length) return [];
  const created = [];
  // 从后往前切分文本节点，避免偏移错位
  for (let ni = nodes.length - 1; ni >= 0; ni -= 1) {
    const { node, start, end } = nodes[ni];
    const slices = ranges
      .map(([rs, re]) => [Math.max(rs, start) - start, Math.min(re, end) - start])
      .filter(([a, b]) => b > a)
      .sort((a, b) => b[0] - a[0]);
    for (const [a, b] of slices) {
      let target = node;
      if (b < target.nodeValue.length) target.splitText(b);
      if (a > 0) target = target.splitText(a);
      const mk = document.createElement("mark");
      mk.className = "wb-loc-mark";
      target.parentNode.insertBefore(mk, target);
      mk.appendChild(target);
      created.push(mk);
    }
  }
  return created.reverse();
}

function findBlocksByLines(paper, startLine, endLine) {
  const s = Math.max(1, Number(startLine) || 1);
  const e = Math.max(s, Number(endLine) || s);
  const all = [...paper.querySelectorAll("[data-src-start][data-src-end]")].filter((el) => {
    const es = Number(el.dataset.srcStart);
    const ee = Number(el.dataset.srcEnd);
    return es <= e && ee >= s;
  });
  if (!all.length) return [];
  // 去掉包含更细粒度命中块的外层容器（如 ul/ol/table-wrap），但保留 li（避免只高亮 span.li-text）
  const leaf = all.filter((el) => !all.some((other) => other !== el && el.contains(other) && !(el.tagName === "LI" && other.classList.contains("li-text"))));
  // 若 li 与其内部的 span.li-text 同时存在，只保留 li
  return leaf.filter((el) => !(el.classList.contains("li-text") && leaf.includes(el.parentElement)));
}

function findBlockByQuote(paper, quote, hintLine = null) {
  if (!quote) return null;
  const candidates = [...paper.querySelectorAll("li, p, tr, h1, h2, h3, h4, h5, h6, blockquote, pre")].filter(
    (el) => !el.closest(".wb-diff-card") && !(el.tagName === "P" && el.closest("li"))
  );
  // 若有行号提示，优先在附近 ±12 行内找
  if (hintLine) {
    const near = candidates
      .filter((el) => {
        const s = Number(el.dataset.srcStart || el.closest("[data-src-start]")?.dataset.srcStart || 0);
        const e = Number(el.dataset.srcEnd || el.closest("[data-src-end]")?.dataset.srcEnd || s);
        return s && Math.abs(s - hintLine) <= 12 || (s <= hintLine && e >= hintLine);
      })
      .sort((a, b) => Math.abs(Number(a.dataset.srcStart || 0) - hintLine) - Math.abs(Number(b.dataset.srcStart || 0) - hintLine));
    for (const el of near) {
      if (findPhraseMatch(collectTextNodes(el).full, quote)) return el;
    }
  }
  for (const el of candidates) {
    if (findPhraseMatch(collectTextNodes(el).full, quote)) return el;
  }
  return null;
}

function locateInPaper({ startLine = null, endLine = null, quotes = [], quote = "", hintLine = null } = {}) {
  const paper = document.getElementById("paper");
  if (!paper) {
    toast("当前视图不支持原文定位");
    return;
  }
  clearLocateHighlight();

  let blocks = [];
  let marks = [];

  if (startLine) {
    blocks = findBlocksByLines(paper, startLine, endLine || startLine);
    if (blocks.length && quotes?.length) {
      for (const b of blocks) marks.push(...highlightPhrasesInElement(b, quotes));
    }
    // 行号偏移兜底：若该行找不到对应块，或引用的原句不在该行块内，尝试用最长引用在全文搜
    if ((!blocks.length || (quotes?.length && !marks.length)) && quotes?.length) {
      for (const q of quotes) {
        if (q.length < 4) continue;
        const hit = findBlockByQuote(paper, q, startLine);
        if (hit) {
          blocks = [hit];
          marks = highlightPhrasesInElement(hit, quotes);
          break;
        }
      }
    }
  } else if (quote) {
    const hit = findBlockByQuote(paper, quote, hintLine);
    if (hit) {
      blocks = [hit];
      marks = highlightPhrasesInElement(hit, [quote]);
    }
  }

  if (!blocks.length) {
    toast(quote ? `原文中未找到「${quote.slice(0, 20)}${quote.length > 20 ? "…" : ""}」` : `未在当前稿件中找到第 ${startLine} 行`);
    return;
  }

  blocks.forEach((b) => b.classList.add("wb-loc-hit"));
  const scrollTarget = marks[0] || blocks[0];
  scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });

  // 8 秒后柔和淡出并恢复纯净纸面；用户点击纸面时也立即清理
  locateTimer = setTimeout(clearLocateHighlight, 8000);
}

document.addEventListener("mouseup", (e) => {
  if (selPillEl && selPillEl.contains(e.target)) return; // 点浮条自己的按钮（如展开色板）时不重画浮条
  setTimeout(() => {
    const info = readActiveSelection();
    if (info) showSelectionPill(info);
    else hideSelectionPill();
  }, 10);
});
document.addEventListener("mousedown", (e) => {
  if (selPillEl && !selPillEl.contains(e.target)) hideSelectionPill();
  if (e.target.closest("#paper") && !e.target.closest(".ag-loc-pill, .ag-quote-ref")) {
    clearLocateHighlight();
  }
});

window.addEventListener("hashchange", route);
initRestart(); // 顶栏最右的「重启网站」图标
initRadarSync(); // 顶栏的热点库同步时间（后台自动拉取，失败才提示）
initAgentDock(); // 随页 Agent 面板（顶栏按钮、快捷键 ]）；稿件页仍用稿件自己的面板
initLightbox({ isEditing: () => state.editing });
initChartEditor({
  getContext: () => (state.report && state.doc?.ext === "md" ? { reportId: state.report.id, editable: Boolean(state.doc.editable) } : null),
  onSaved: () => refreshDoc({ quiet: true }),
});
// capture：正文栏自己的滚动也会触发
document.addEventListener("scroll", (e) => {
  if (e.target !== document && !e.target.classList?.contains("wb-doc")) return;
  document.getElementById("site-header").classList.toggle("scrolled", window.scrollY > 4);
  updateProgress();
  hideSelectionPill();
}, { passive: true, capture: true });
route();
