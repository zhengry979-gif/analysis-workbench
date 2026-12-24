// 一站式分析工作台｜热点资讯（#/n，原「线索」筛选台，2026-12-21 本人要求改版）
// 三路采集端推来的热点全部排在一页，按日期倒序（最新的在最上面），同一天里按星级从高到低；不再一天一页地翻。
// 每条按周报条目的写法给：标题、事件简介、具体介绍（至多 3 条）、参考资料，不写一句话点评（本人 2026-12-21 定）；
// hotnews-digest.js 从采集端的长段文字里做减法，采集端原文收在「看 AI 原文」里，一字不改。去向的记法与原来相同：POST /api/radar/decide、/api/radar/undo，
// 盖「敏捷」「深度」会顺手开题建专项；不向任何群发消息。
// 数据：优先 GET /api/radar/feed（一次取全部日期，后端 v1.50 新增）；网站还没重启时退回逐天取 /api/radar/day。
import { api, send, esc, toast, announce } from "./util.js";
import { refreshBadge, flashPrompt, defaultTopic, decisionText, noRepoHtml, bindSync } from "./radar.js";
import { digest, splitTitle } from "./hotnews-digest.js";
import { askText } from "./hotnews-ask.js";

const DESTS = ["快讯", "敏捷", "深度", "周报", "不发"];
const KEYS = { 1: "快讯", 2: "敏捷", 3: "深度", 4: "周报", x: "不发" };
const KIND = { 敏捷: "敏捷分析", 深度: "深度分析" };
const TIP = {
  快讯: "写快讯：记下你的看法，复制给 Agent 的写稿指令",
  敏捷: "开题：建一个敏捷分析专项",
  深度: "开题：建一个深度分析专项",
  周报: "记为本期周报候选",
  不发: "不跟进，再选一个原因",
};
const AGENT = { grok: "Grok", antigravity: "Antigravity", workbuddy: "WorkBuddy" };
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const REVIEW = { approved: "通过", regraded: "调过星", rejected: "已剔除" };
const TABS = [
  ["pending", "待筛", (e) => e.state === "pending"],
  ["done", "已筛", (e) => e.state === "done" || e.state === "reviewed"],
  ["low", "只留底", (e) => e.state === "low"],
  // 本期周报窗口之前采集、当时没筛的：不算待筛，留在这里备查，仍可补办去向
  ["archived", "过期留档", (e) => e.state === "archived"],
];
const EMPTY = {
  pending: "本期推来的热点资讯都筛完了。更早没筛的在「过期留档」里。",
  done: "还没有定过去向的热点资讯。",
  low: "没有两星半以下只留底的热点资讯。",
  archived: "没有过期留档的热点资讯。",
};

const ICON_ASK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.2-2.9A8 8 0 1 1 21 12Z"/></svg>';
const stars = (n) => Number(n).toFixed(1);
const mmdd = (d) => (d ? `${Number(d.slice(5, 7))}-${d.slice(8, 10)}` : "");
const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const todayStr = () => {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
};

// 每条在本页还没提交的选择
const drafts = new Map();
function draft(ev) {
  if (!drafts.has(ev.key)) drafts.set(ev.key, { dests: new Set(), idea: "", reason: "", stars: ev.stars, topics: {} });
  return drafts.get(ev.key);
}
function toggle(ev, k) {
  const d = draft(ev);
  if (d.dests.has(k)) d.dests.delete(k);
  else {
    if (k === "不发") d.dests.clear();
    else d.dests.delete("不发");
    d.dests.add(k);
  }
}
const digests = new Map();
const dig = (ev) => {
  if (!digests.has(ev.key)) digests.set(ev.key, { ...digest(ev), ...splitTitle(ev.title) });
  return digests.get(ev.key);
};

async function load() {
  try {
    return await api("radar/feed");
  } catch (e) {
    if (!/404|未知接口/.test(e.message)) throw e;
  }
  // 后端还是旧版（没重启）：逐天取，再拼成一页
  const first = await api("radar/day");
  if (!first.dates.length) return { ...first, items: [] };
  const rest = first.dates.filter((d) => d !== first.date);
  const days = [first];
  for (let i = 0; i < rest.length; i += 6) {
    days.push(...(await Promise.all(rest.slice(i, i + 6).map((d) => api(`radar/day?date=${encodeURIComponent(d)}`)))));
  }
  days.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { ...first, items: days.flatMap((d) => d.items), issue: days[0].issue };
}

// ---------------------------------------------------------------- 问 AI：对话在右侧随页面板里（hotnews-ask.js），这里只管按钮和要带上的内容
let current = null; // 选中的这条
let asks = {}; // 问过的：{ 资讯键: { turns, busy } }
let asksTimer = 0;
export function askContext() {
  if (!current) return null;
  const title = dig(current).title || current.title;
  return {
    key: `热点资讯|${current.key}`,
    thread: current.key,
    label: `资讯：${title.length > 28 ? `${title.slice(0, 28)}…` : title}`,
    text: askText(current, dig(current)),
  };
}
const askLabel = (key) => (asks[key]?.busy ? "AI 回答中" : asks[key]?.turns ? "接着问 AI" : "问 AI");
async function refreshAsks() {
  clearTimeout(asksTimer);
  if (!document.querySelector(".hn-feed")) return;
  try {
    asks = (await api("hotask")).items || {};
  } catch {
    return; // 后端还没重启
  }
  document.querySelectorAll(".hn-ask").forEach((b) => {
    const t = askLabel(b.closest(".hn-item").dataset.key);
    if (b.lastElementChild.textContent !== t) b.lastElementChild.textContent = t;
  });
  if (Object.values(asks).some((a) => a.busy)) asksTimer = setTimeout(refreshAsks, 3000);
}
document.addEventListener("wb:asks-changed", refreshAsks);

let activeKey = null;

export async function renderHotnews(app, { date, tab, key } = {}) {
  document.title = "热点资讯｜一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await load();
  } catch (e) {
    app.innerHTML = `<p class="error">热点资讯没加载出来：${esc(e.message)}</p>`;
    return;
  }
  if (!data.dates?.length) {
    app.innerHTML = `<div class="hn"><header class="hn-head"><h1>热点资讯</h1></header>${noRepoHtml(data.repo)}</div>`;
    bindSync(app, () => renderHotnews(app, { tab }));
    return;
  }
  const items = data.items;
  const byKey = new Map(items.map((e) => [e.key, e]));
  const tabOf = (ev) => TABS.find((t) => t[2](ev))?.[0] || "pending";
  const st = { tab: TABS.some((t) => t[0] === tab) ? tab : "pending", cur: null, raw: new Set() };
  if (key && byKey.has(key)) {
    st.cur = key;
    if (!tab) st.tab = tabOf(byKey.get(key));
  }
  const list = () => items.filter(TABS.find((t) => t[0] === st.tab)[2]);

  const paint = () => {
    const rows = list();
    if (!rows.some((e) => e.key === st.cur)) st.cur = rows[0]?.key || null;
    current = byKey.get(st.cur) || null;
    const days = [];
    for (const ev of rows) {
      if (days.at(-1)?.date !== ev.date) days.push({ date: ev.date, items: [] });
      days.at(-1).items.push(ev);
    }
    const compact = st.tab !== "pending";
    const issue = data.issue || {};
    app.innerHTML = `
      <div class="hn" data-module="radar" data-module-label="热点资讯筛选" data-source="app/static/hotnews.js#renderHotnews">
        <header class="hn-head">
          <div class="hn-head-l">
            <h1>热点资讯</h1>
            <p class="hn-sub">${issue.start ? `本期周报 ${issue.no ? `第 <span class="num">${issue.no}</span> 期，` : ""}<span class="num">${mmdd(issue.start)}</span> 至 <span class="num">${mmdd(issue.end)}</span>。待筛只算这几天推来的。` : ""}</p>
          </div>
          <nav class="hn-tabs" aria-label="筛选状态">
            ${TABS.map(([id, label, fn]) => `<button type="button" data-tab="${id}" class="${id === st.tab ? "is-on" : ""}" aria-pressed="${id === st.tab}">${label}<span class="num">${items.filter(fn).length}</span></button>`).join("")}
          </nav>
          <div class="hn-tools">
            <span class="hn-keys" aria-hidden="true"><kbd>J</kbd><kbd>K</kbd> 上下条　<kbd>1</kbd>–<kbd>4</kbd> <kbd>X</kbd> 定去向　<kbd>回车</kbd> 办理　<kbd>A</kbd> 问 AI</span>
            <button type="button" class="btn" data-sync title="从 GitHub 拉取热点库的最新内容">同步热点库</button>
          </div>
        </header>
        ${rows.length ? `<div class="hn-feed${compact ? " is-compact" : ""}">${days.map((d) => dayHtml(d, st, data, compact)).join("")}</div>`
          : `<p class="hn-empty">${EMPTY[st.tab]}</p>`}
      </div>`;
  };

  const focusCur = (block = "nearest") => {
    const el = app.querySelector(".hn-item.is-on");
    if (!el) return;
    el.scrollIntoView({ block, behavior: "instant" });
  };
  const act = async (fn) => {
    try {
      await fn();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  const ask = (ev) => {
    if (!ev) return;
    if (st.cur !== ev.key) {
      st.cur = ev.key;
      paint();
    }
    document.dispatchEvent(new CustomEvent("wb:ask-ai"));
    // 面板拉出后正文变窄、位置会变，等排好再把这条放回视野
    requestAnimationFrame(() => focusCur());
  };
  const confirm = (ev) => act(async () => {
    if (!ev || ev.decision) return;
    const d = draft(ev);
    const rows = list();
    const i = rows.indexOf(ev);
    const next = rows[i + 1] || rows[i - 1];
    const dests = DESTS.filter((k) => d.dests.has(k));
    const topics = {};
    for (const k of Object.keys(KIND)) if (d.dests.has(k)) topics[k] = (d.topics[k] ?? defaultTopic(k, ev.title)).trim();
    const out = await send("radar/decide", { key: ev.key, date: ev.date, dests, idea: d.idea, reason: d.reason, stars: d.stars, topics });
    drafts.delete(ev.key);
    ev.decision = out.decision;
    ev.state = "done";
    refreshBadge();
    const made = Object.values(out.decision.reports || {});
    toast(made.length ? `${decisionText(out.decision)}，已开题：${made.map((r) => r.title).join("、")}` : decisionText(out.decision), "ok");
    st.cur = st.tab === "pending" ? next?.key || null : ev.key;
    paint();
    focusCur();
  });

  app.onclick = (e) => {
    if (!app.querySelector(".hn-head")) return;
    const t = e.target.closest("[data-tab],[data-stamp],[data-star],[data-reason],[data-confirm],[data-undo],[data-copy],[data-sync],[data-raw],[data-ask],.hn-item");
    if (!t || !app.contains(t)) return;
    if (t.dataset.tab) {
      st.tab = t.dataset.tab;
      st.cur = null;
      paint();
      return window.scrollTo({ top: 0 });
    }
    if (t.hasAttribute("data-sync")) {
      return act(async () => {
        t.disabled = true;
        t.textContent = "同步中…";
        const out = await send("radar/sync");
        toast(out.action === "clone" ? "热点库已克隆到这台电脑" : "热点库已同步", "ok");
        digests.clear();
        await renderHotnews(app, { tab: st.tab, key: st.cur });
      }).finally(() => {
        if (t.isConnected) {
          t.disabled = false;
          t.textContent = "同步热点库";
        }
      });
    }
    const item = e.target.closest(".hn-item");
    const ev = item && byKey.get(item.dataset.key);
    if (!ev) return;
    // 链接照常打开；输入框里点击不重画
    if (e.target.closest("a, input, textarea")) {
      if (st.cur !== ev.key && !e.target.closest("a")) {
        st.cur = ev.key;
        current = ev;
        app.querySelectorAll(".hn-item.is-on").forEach((x) => x.classList.remove("is-on"));
        item.classList.add("is-on");
      }
      return;
    }
    if (t.hasAttribute("data-ask")) return ask(ev);
    const was = st.cur;
    st.cur = ev.key;
    if (t.dataset.stamp) {
      if (ev.decision) return;
      toggle(ev, t.dataset.stamp);
    } else if (t.dataset.star) {
      const d = draft(ev);
      d.stars = Math.min(5, Math.max(0.5, d.stars + Number(t.dataset.star)));
    } else if (t.dataset.reason) {
      const d = draft(ev);
      d.reason = d.reason === t.dataset.reason ? "" : t.dataset.reason;
    } else if (t.hasAttribute("data-raw")) {
      if (st.raw.has(ev.key)) st.raw.delete(ev.key);
      else st.raw.add(ev.key);
    } else if (t.hasAttribute("data-confirm")) return confirm(ev);
    else if (t.hasAttribute("data-undo")) {
      return act(async () => {
        const out = await send("radar/undo", { key: ev.key });
        ev.decision = null;
        ev.state = ev.review.status !== "pending" ? "reviewed" : ev.stars < 3 ? "low" : data.window_start && ev.date < data.window_start ? "archived" : "pending";
        refreshBadge();
        toast(out.kept_reports.length ? `已撤回。已建的专项「${out.kept_reports.map((r) => r.title).join("、")}」没有删` : "已撤回", "ok");
        paint();
        focusCur();
      });
    } else if (t.hasAttribute("data-copy")) {
      return act(async () => {
        await navigator.clipboard.writeText(flashPrompt(ev, ev.decision));
        toast("写稿指令已复制，贴给 Agent 即可", "ok");
      });
    } else if (was === ev.key) return; // 点已选中的这条空白处：不动
    paint();
    if (was !== ev.key) focusCur();
  };
  app.oninput = (e) => {
    const item = e.target.closest(".hn-item");
    const ev = item && byKey.get(item.dataset.key);
    if (!ev) return;
    const d = draft(ev);
    if (e.target.dataset.field === "idea") d.idea = e.target.value;
    else if (e.target.dataset.topic) d.topics[e.target.dataset.topic] = e.target.value;
  };

  const move = (step) => {
    const rows = list();
    const i = rows.findIndex((e) => e.key === st.cur);
    const n = rows[Math.min(rows.length - 1, Math.max(0, i + step))];
    if (n && n.key !== st.cur) {
      st.cur = n.key;
      paint();
      focusCur();
    }
  };
  // 键盘：J K 上下条，1–4 / X 定去向，回车办理。正在输入框里打字时不抢键。
  const onKey = (e) => {
    if (!app.querySelector(".hn-head")) return document.removeEventListener("keydown", onKey);
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open], .palette[open]")) return;
    const ev = byKey.get(st.cur);
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (typing) {
      if (e.key === "Enter" && !e.isComposing && e.target.closest(".hn-item")) {
        e.preventDefault();
        confirm(byKey.get(e.target.closest(".hn-item").dataset.key));
      }
      return;
    }
    const k = e.key.toLowerCase();
    if (k === "j" || k === "k") {
      e.preventDefault();
      move(k === "j" ? 1 : -1);
    } else if (k === "a" && ev) {
      e.preventDefault();
      ask(ev);
    } else if (KEYS[k] && ev && !ev.decision) {
      e.preventDefault();
      toggle(ev, KEYS[k]);
      paint();
      announce(`${KEYS[k]}${draft(ev).dests.has(KEYS[k]) ? "已选上" : "已取消"}`);
    } else if (e.key === "Enter" && ev && !ev.decision && !e.target.closest("button, a")) {
      e.preventDefault();
      confirm(ev);
    }
  };
  if (activeKey) document.removeEventListener("keydown", activeKey);
  activeKey = onKey;
  document.addEventListener("keydown", onKey);

  paint();
  refreshAsks();
  if (key && st.cur === key) focusCur("center");
  else if (date) app.querySelector(`.hn-day[data-date="${CSS.escape(date)}"]`)?.scrollIntoView({ block: "start" });
}

function dayHtml(d, st, data, compact) {
  const t = new Date(`${d.date}T00:00:00`);
  const today = d.date === todayStr();
  return `<section class="hn-day" data-date="${esc(d.date)}" aria-label="${t.getMonth() + 1} 月 ${t.getDate()} 日">
    <h2 class="hn-date"><span class="hn-date-d num">${t.getDate()}</span><span class="hn-date-m"><span class="num">${t.getMonth() + 1}</span> 月　${WEEKDAY[t.getDay()]}</span>${today ? '<span class="hn-today">今天</span>' : ""}<span class="hn-date-n"><span class="num">${d.items.length}</span> 条</span></h2>
    <ol class="hn-items">${d.items.map((ev) => `<li>${itemHtml(ev, ev.key === st.cur, st.raw.has(ev.key), data, compact)}</li>`).join("")}</ol>
  </section>`;
}

function itemHtml(ev, on, rawOpen, data, compact) {
  const g = dig(ev);
  const d = draft(ev);
  const rec = ev.decision;
  const more = ev.sources.length - 1;
  const agents = ev.agents.map((a) => AGENT[a] || a).join("、");
  const shown = rec ? rec.stars : d.stars;
  const changed = rec ? rec.stars !== rec.ai_stars : d.stars !== ev.stars;
  const meta = [
    `<span>${esc(ev.category)}</span>`,
    g.type ? `<span>建议写${esc(g.type)}</span>` : "",
    ev.event_date ? `<span>资讯日期 <span class="num">${mmdd(ev.event_date)}</span></span>` : "",
    g.region ? `<span>${esc(g.region)}</span>` : "",
    `<span title="哪几路采集端报了这条">${esc(agents)}</span>`,
  ].filter(Boolean).join("");
  const title = g.title ? { head: g.title, deck: "" } : g;
  const refs = g.refs.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.name || host(s.url))}</a>`).join("");
  // 采集端按规则排除、但官方发布或传播量高的，以 2 星留底，理由以「排除留底：」开头（shared_rules 第一节第 3 条）
  const excluded = (String(ev.why || "").match(/^\s*排除留底[：:]\s*(.+)/s) || [])[1] || "";
  const body = `
    <h3 class="hn-t"><span class="hn-t-head">${esc(title.head)}</span>${title.deck ? `<span class="hn-t-deck">${esc(title.deck)}</span>` : ""}</h3>
    <p class="hn-meta">${meta}</p>
    <div class="hn-digest">
      ${excluded ? `<p class="hn-brief"><b>排除理由</b>：${esc(excluded)}</p>` : ""}
      ${g.brief ? `<p class="hn-brief"><b>事件简介</b>：${esc(g.brief)}</p>` : ""}
      ${g.points.length ? `<p class="hn-sec">具体介绍</p><ul class="hn-points">${g.points.map((p) => `<li${p.title === "待核实" ? ' class="is-caveat"' : ""}>${p.title ? `<b>${esc(p.title)}</b>：` : ""}${esc(p.text)}</li>`).join("")}</ul>` : ""}
      ${refs ? `<p class="hn-refs"><span class="hn-refs-h">参考资料</span>${refs}${more > 1 ? `<span class="hn-refs-more">另 <span class="num">${more - 1}</span> 个在 AI 原文里</span>` : ""}</p>` : ""}
      <p class="hn-more"><button type="button" class="btn hn-ask" data-ask title="在右侧就这一条资讯提问（快捷键 A）">${ICON_ASK}<span>${askLabel(ev.key)}</span></button><button type="button" class="hn-raw-t" data-raw aria-expanded="${rawOpen}">${rawOpen ? "收起 AI 原文" : "看 AI 原文"}</button></p>
      ${rawOpen ? rawHtml(ev) : ""}
    </div>
    ${!rec && on ? extraHtml(ev, d, data) : ""}`;
  const score = `<div class="hn-score" title="${changed ? `AI 预评 ${stars(rec ? rec.ai_stars : ev.stars)}，你定为 ${stars(shown)}` : "AI 预评"}">
      <strong class="num">${stars(shown)}</strong>
      ${changed ? `<small>AI <span class="num">${stars(rec ? rec.ai_stars : ev.stars)}</span></small>` : "<small>星</small>"}
      ${!rec && on ? '<span class="hn-adj"><button type="button" data-star="-0.5" aria-label="降半星">−</button><button type="button" data-star="0.5" aria-label="升半星">+</button></span>' : ""}
    </div>`;
  let side;
  if (rec) {
    const made = Object.values(rec.reports || {});
    side = `<div class="hn-act is-done">
      <p class="hn-decided">${rec.dests.length ? rec.dests.map((k) => `<span class="rd-stamp ${k === "不发" ? "is-no" : "is-on"}">${k}</span>`).join("") : '<span class="hn-keep">只留底</span>'}</p>
      ${rec.idea ? `<p class="hn-note">看法：${esc(rec.idea)}</p>` : ""}
      ${rec.reason ? `<p class="hn-note">原因：${esc(rec.reason)}</p>` : ""}
      ${made.map((r) => `<p class="hn-note">已开题 <a href="#/r/${esc(r.id)}">${esc(r.title)}</a></p>`).join("")}
      <p class="hn-btns">${rec.dests.includes("快讯") ? '<button type="button" class="btn primary" data-copy>复制写稿指令</button>' : ""}<button type="button" class="btn" data-undo>撤回</button></p>
      <p class="hn-when"><span class="num">${esc(rec.decided_at.slice(5, 16).replace("T", " "))}</span> 定的</p>
    </div>`;
  } else {
    const review = ev.review.status !== "pending" ? `<p class="hn-note">日审台：${esc(REVIEW[ev.review.status] || ev.review.status)}${ev.review.final_stars ? `，定为 ${stars(ev.review.final_stars)} 星` : ""}</p>` : "";
    side = `<div class="hn-act">
      <div class="hn-stamps" role="group" aria-label="去向">${DESTS.map((k) => {
        const sel = d.dests.has(k);
        const cls = sel ? (k === "不发" ? " is-no" : " is-on") : ev.suggest.includes(k) ? " is-sug" : "";
        return `<button type="button" class="rd-stamp${cls}" data-stamp="${k}" aria-pressed="${sel}" title="${TIP[k]}${!sel && ev.suggest.includes(k) ? "（按星级的建议）" : ""}">${k}</button>`;
      }).join("")}</div>
      ${review}
      ${on || d.dests.size ? `<button type="button" class="btn${d.dests.size ? " primary" : ""} hn-go" data-confirm>${d.dests.size ? "照此办理" : "只留底"}</button>` : ""}
    </div>`;
  }
  return `<article class="hn-item${on ? " is-on" : ""}${rec ? " is-done" : ""}${compact && !on ? " is-folded" : ""}" data-key="${esc(ev.key)}" aria-current="${on}">
    ${score}<div class="hn-body">${body}</div>${side}
  </article>`;
}

function rawHtml(ev) {
  return `<div class="hn-raw">
    ${ev.why ? `<h4>为什么值得看</h4><p>${esc(ev.why)}</p>` : ""}
    ${ev.summary ? `<h4>核心事实</h4><p>${esc(ev.summary)}</p>` : ""}
    ${ev.sources.length ? `<h4>来源</h4><ul>${ev.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.name || host(s.url))}</a><span>${esc(s.url)}</span></li>`).join("")}</ul>` : ""}
  </div>`;
}

// 选中的这条、盖了需要补一句的去向时，在正文下方补填
function extraHtml(ev, d, data) {
  const out = [];
  if (d.dests.has("快讯")) out.push(`<label class="hn-field">一句看法，Agent 照这个写点评<input type="text" data-field="idea" value="${esc(d.idea)}" maxlength="500" autocomplete="off" placeholder="可以先不填，写稿前 Agent 会来问"></label>`);
  for (const k of Object.keys(KIND)) {
    if (d.dests.has(k)) out.push(`<label class="hn-field">${KIND[k]}专项名称<input type="text" data-topic="${k}" value="${esc(d.topics[k] ?? defaultTopic(k, ev.title))}" maxlength="80" autocomplete="off"></label>`);
  }
  if (d.dests.has("周报")) out.push(`<p class="hn-hint">记为${data.issue?.no ? `第 ${data.issue.no} 期` : "本期"}周报候选。</p>`);
  if (d.dests.has("不发")) out.push(`<div class="hn-reasons" role="group" aria-label="不发的原因">${data.reasons.map((r) => `<button type="button" class="hn-chip${d.reason === r ? " is-on" : ""}" data-reason="${esc(r)}" aria-pressed="${d.reason === r}">${esc(r)}</button>`).join("")}</div>`);
  return out.length ? `<div class="hn-extra">${out.join("")}</div>` : "";
}
