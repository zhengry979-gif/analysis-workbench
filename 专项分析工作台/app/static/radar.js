// 专项分析工作台｜线索：三路采集端推来的热点，在这里逐条定去向（快讯 / 敏捷 / 深度 / 周报 / 不发）。
// 去向只记在本机（POST /api/radar/decide），不向任何群发消息；盖「敏捷」「深度」会顺手开题建专项。
import { api, send, esc, toast, announce } from "./util.js";

const DESTS = ["快讯", "敏捷", "深度", "周报", "不发"];
const KEYS = { 1: "快讯", 2: "敏捷", 3: "深度", 4: "周报", x: "不发" };
const KIND = { 敏捷: "敏捷分析", 深度: "深度分析" };
const NOTE = {
  快讯: "记下你的看法，生成给 Agent 的写稿指令。成稿、预览、发群仍按现有流程走。",
  敏捷: "马上开题，建一个敏捷分析专项，线索的来源写进专项的 README。",
  深度: "马上开题，建一个深度分析专项，线索的来源写进专项的 README。",
  周报: "记为本期周报候选，首页会计入这个赛道的名额。",
  不发: "不跟进。原因记在这条线索上。",
};
const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const AGENT = { grok: "Grok", antigravity: "Antigravity", workbuddy: "WorkBuddy" };
const num = (v) => `<span class="num">${esc(v)}</span>`;
const fmtStars = (n) => Number(n).toFixed(1);
const md = (d) => `${Number(d.slice(5, 7))}-${d.slice(8, 10)}`;
const dayTitle = (d) => {
  const t = new Date(`${d}T00:00:00`);
  return `${num(t.getMonth() + 1)} 月 ${num(t.getDate())} 日 ${WEEKDAY[t.getDay()]}`;
};

// 每条线索在本页的未提交选择：{dests:Set, idea, reason, stars, topics}
const drafts = new Map();
let activeKey = null;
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
export function defaultTopic(kind, title) {
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  const head = title.split(/[：:]/)[0].replace(/[/\\:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
  const prefix = `【${KIND[kind]}】`;
  const suffix = ` - ${stamp}`;
  return prefix + head.slice(0, 80 - prefix.length - suffix.length).trimEnd() + suffix;
}

export function stampsHtml(ev) {
  const d = draft(ev);
  return DESTS.map((k) => {
    const on = d.dests.has(k);
    const cls = on ? (k === "不发" ? " is-no" : " is-on") : ev.suggest.includes(k) ? " is-sug" : "";
    return `<button type="button" class="rd-stamp${cls}" data-stamp="${k}" aria-pressed="${on}"${!on && ev.suggest.includes(k) ? ' title="按星级给的建议"' : ""}>${k}</button>`;
  }).join("");
}

export function decisionText(rec) {
  if (!rec.dests.length) return "只留底";
  if (rec.dests[0] === "不发") return `不发${rec.reason ? `，${rec.reason}` : ""}`;
  return `已分去 ${rec.dests.join("、")}`;
}

export async function submit(ev) {
  const d = draft(ev);
  const dests = DESTS.filter((k) => d.dests.has(k));
  const topics = {};
  for (const k of Object.keys(KIND)) if (d.dests.has(k)) topics[k] = (d.topics[k] ?? defaultTopic(k, ev.title)).trim();
  const out = await send("radar/decide", { key: ev.key, date: ev.date, dests, idea: d.idea, reason: d.reason, stars: d.stars, topics });
  drafts.delete(ev.key);
  refreshBadge();
  const made = Object.values(out.decision.reports || {});
  toast(made.length ? `${decisionText(out.decision)}，已开题：${made.map((r) => r.title).join("、")}` : decisionText(out.decision), "ok");
  return out.decision;
}

export function flashPrompt(ev, rec) {
  const src = (rec.sources || ev?.sources || []).slice(0, 3).map((s) => s.url).join("\n");
  return `按 sector-news-publishing 处理这条热点库线索，查重并核验一手源后直接写完整稿（stage=editorial），发初审群预览。\n\n线索：${rec.title}\n热点库条目：${(rec.ids || []).join("、")}（${rec.date}）\n栏目：${rec.category}，事件日期 ${rec.event_date}\n来源：\n${src}\n\n我的思路：${rec.idea || "（未填，先汇报 3 行核心事实摘要和核验边界，再问我）"}`;
}

// ---------------------------------------------------------------- 筛选台
const TABS = [
  ["pending", "没筛", (e) => e.state === "pending"],
  ["done", "已筛", (e) => e.state === "done" || e.state === "reviewed"],
  ["low", "只留底的", (e) => e.state === "low"],
  // 本期周报窗口之前采集、当时没筛的：不再算待筛，留在这里备查，仍可以补办去向
  ["archived", "过期留档", (e) => e.state === "archived"],
];
const REVIEW = { approved: "通过", regraded: "调过星", rejected: "已剔除" };

export async function renderRadar(app, { date, tab = "pending", key } = {}) {
  document.title = "线索｜一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await api(`radar/day${date ? `?date=${encodeURIComponent(date)}` : ""}`);
  } catch (e) {
    app.innerHTML = `<p class="error">线索没加载出来：${esc(e.message)}</p>`;
    return;
  }
  if (!data.dates.length) {
    app.innerHTML = `<div class="rd"><header class="hb-head"><h1>线索</h1></header>${noRepoHtml(data.repo)}</div>`;
    bindSync(app, () => renderRadar(app, { date, tab }));
    return;
  }
  const st = { tab: TABS.some((t) => t[0] === tab) ? tab : "pending", cur: key || null };
  const list = () => data.items.filter(TABS.find((t) => t[0] === st.tab)[2]);
  const current = () => list().find((e) => e.key === st.cur) || list()[0] || null;

  const paint = () => {
    const items = list();
    const cur = current();
    st.cur = cur?.key || null;
    app.innerHTML = `
      <div class="rd" data-module="radar" data-module-label="线索筛选台" data-source="app/static/radar.js#renderRadar">
        <header class="rd-head">
          <h1>${dayTitle(data.date)}的线索</h1>
          <div class="rd-days">
            <a class="btn${data.prev ? "" : " is-off"}" ${data.prev ? `href="#/n/${data.prev}"` : 'aria-disabled="true"'}>前一天</a>
            <a class="btn${data.next ? "" : " is-off"}" ${data.next ? `href="#/n/${data.next}"` : 'aria-disabled="true"'}>后一天</a>
            <button type="button" class="btn" data-sync title="从 GitHub 拉取热点库的最新内容">同步热点库</button>
          </div>
          <nav class="rd-tabs" aria-label="筛选状态">
            ${TABS.map(([id, label, fn]) => `<button type="button" data-tab="${id}" class="${id === st.tab ? "is-on" : ""}" aria-pressed="${id === st.tab}">${label} ${num(data.items.filter(fn).length)}</button>`).join("")}
          </nav>
        </header>
        ${items.length ? `<div class="rd-cols">
          <ul class="rd-list" aria-label="线索">${items.map((e) => rowHtml(e, e.key === st.cur)).join("")}</ul>
          ${detailHtml(cur, data)}
        </div>` : `<p class="hb-clear">${st.tab === "pending" ? "这一天的线索都筛完了。" : st.tab === "done" ? "这一天还没有定过去向的线索。" : st.tab === "archived" ? "这一天没有过期留档的线索。" : "这一天没有两星半以下只留底的线索。"}</p>`}
      </div>`;
  };

  const act = async (fn) => {
    try {
      await fn();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  const confirm = () => act(async () => {
    const ev = current();
    if (!ev || ev.decision) return;
    const next = list()[list().indexOf(ev) + 1] || list()[list().indexOf(ev) - 1];
    ev.decision = await submit(ev);
    ev.state = "done";
    st.cur = st.tab === "pending" ? next?.key || null : ev.key;
    paint();
    app.querySelector(".rd-row.is-on")?.focus();
  });
  const move = (step) => {
    const items = list();
    const i = items.findIndex((e) => e.key === st.cur);
    const n = items[Math.min(items.length - 1, Math.max(0, i + step))];
    if (n && n.key !== st.cur) {
      st.cur = n.key;
      paint();
      app.querySelector(".rd-row.is-on")?.scrollIntoView({ block: "nearest" });
    }
  };

  app.onclick = (e) => {
    if (!app.querySelector(".rd-head")) return;
    const t = e.target.closest("[data-row],[data-tab],[data-stamp],[data-star],[data-reason],[data-confirm],[data-undo],[data-copy],[data-sync]");
    if (!t || !app.contains(t)) return;
    const ev = current();
    if (t.dataset.row) st.cur = t.dataset.row;
    else if (t.dataset.tab) {
      st.tab = t.dataset.tab;
      st.cur = null;
    } else if (t.dataset.stamp && ev) toggle(ev, t.dataset.stamp);
    else if (t.dataset.star && ev) {
      const d = draft(ev);
      d.stars = Math.min(5, Math.max(0.5, d.stars + Number(t.dataset.star)));
    } else if (t.dataset.reason && ev) {
      const d = draft(ev);
      d.reason = d.reason === t.dataset.reason ? "" : t.dataset.reason;
    } else if (t.hasAttribute("data-confirm")) return confirm();
    else if (t.hasAttribute("data-undo") && ev) {
      return act(async () => {
        const out = await send("radar/undo", { key: ev.key });
        ev.decision = null;
        refreshBadge();
        ev.state = ev.review.status !== "pending" ? "reviewed" : ev.stars < 3 ? "low" : data.window_start && ev.date < data.window_start ? "archived" : "pending";
        toast(out.kept_reports.length ? `已撤回。已建的专项「${out.kept_reports.map((r) => r.title).join("、")}」没有删` : "已撤回", "ok");
        paint();
      });
    } else if (t.hasAttribute("data-copy") && ev?.decision) {
      return act(async () => {
        await navigator.clipboard.writeText(flashPrompt(ev, ev.decision));
        toast("写稿指令已复制，贴给 Agent 即可", "ok");
      });
    } else if (t.hasAttribute("data-sync")) return doSync(t, () => renderRadar(app, { date: data.date, tab: st.tab }));
    paint();
  };
  app.oninput = (e) => {
    if (!app.querySelector(".rd-head")) return;
    const ev = current();
    if (!ev) return;
    const d = draft(ev);
    if (e.target.dataset.field === "idea") d.idea = e.target.value;
    else if (e.target.dataset.field === "reason") d.reason = e.target.value;
    else if (e.target.dataset.topic) d.topics[e.target.dataset.topic] = e.target.value;
  };

  // 键盘：J K 上下条，1–4 / X 盖章，回车办理。正在输入框里打字时不抢键。
  const onKey = (e) => {
    if (!app.querySelector(".rd-head")) return document.removeEventListener("keydown", onKey);
    if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open], .palette[open]")) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    if (typing) {
      if (e.key === "Enter" && e.target.closest(".rd-detail")) {
        e.preventDefault();
        confirm();
      }
      return;
    }
    const k = e.key.toLowerCase();
    const ev = current();
    if (k === "j" || k === "k") {
      e.preventDefault();
      move(k === "j" ? 1 : -1);
    } else if (KEYS[k] && ev && !ev.decision) {
      e.preventDefault();
      toggle(ev, KEYS[k]);
      paint();
      announce(`${KEYS[k]}${draft(ev).dests.has(KEYS[k]) ? "已盖上" : "已取消"}`);
    } else if (e.key === "Enter" && ev && !ev.decision && !e.target.closest("button, a")) {
      e.preventDefault();
      confirm();
    }
  };
  if (activeKey) document.removeEventListener("keydown", activeKey);
  activeKey = onKey;
  document.addEventListener("keydown", onKey);
  paint();
}

function rowHtml(e, on) {
  const sub = e.decision ? decisionText(e.decision) : e.state === "reviewed" ? `日审台：${REVIEW[e.review.status] || e.review.status}` : `${esc(e.category)}　${e.agents.map((a) => AGENT[a] || a).join("、")}`;
  return `<li><button type="button" class="rd-row${on ? " is-on" : ""}${e.decision ? " is-done" : ""}" data-row="${esc(e.key)}" aria-current="${on}">
    <span class="rd-row-stars num">${fmtStars(e.stars)}</span>
    <span class="rd-row-body"><span class="rd-row-title">${esc(e.title)}</span><span class="rd-row-sub">${sub}</span></span>
  </button></li>`;
}

function detailHtml(ev, data) {
  if (!ev) return "";
  const d = draft(ev);
  const rec = ev.decision;
  const changed = !rec && d.stars !== ev.stars;
  const agents = ev.agents.length > 1 ? `${ev.agents.length} 路都报了（${ev.agents.map((a) => AGENT[a] || a).join("、")}）` : AGENT[ev.agents[0]] || ev.agents[0];
  const review = ev.review.status !== "pending" ? `<dt>日审台</dt><dd>${esc(REVIEW[ev.review.status] || ev.review.status)}${ev.review.final_stars ? `，定为 ${num(fmtStars(ev.review.final_stars))} 星` : ""}${ev.review.reason ? `。${esc(ev.review.reason)}` : ""}</dd>` : "";
  const sources = ev.sources.map((s, i) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.name || new URL(s.url).hostname)}</a>${i === 0 ? "　原文" : ""}</li>`).join("");
  const head = `
    <div class="rd-d-main">
      <div class="rd-d-top">
        <h2>${esc(ev.title)}</h2>
        <div class="rd-stars">
          <span class="rd-stars-note">${rec ? (rec.stars !== rec.ai_stars ? `AI 预评 ${fmtStars(rec.ai_stars)}，你定为` : "AI 预评") : changed ? `AI 预评 ${fmtStars(ev.stars)}，你改成` : "AI 预评"}</span>
          ${rec ? "" : '<button type="button" class="btn" data-star="-0.5" aria-label="降半星">−</button>'}
          <strong class="num">${fmtStars(rec ? rec.stars : d.stars)}</strong>
          ${rec ? "" : '<button type="button" class="btn" data-star="0.5" aria-label="升半星">+</button>'}
        </div>
      </div>
      <p class="rd-meta">${esc(ev.category)}　事件日期 ${num(ev.event_date)}　${esc(agents)}</p>
      <dl class="rd-facts">
        <dt>为什么值得看</dt><dd>${esc(ev.why)}</dd>
        <dt>核心事实</dt><dd class="rd-summary">${esc(ev.summary)}</dd>
        <dt>来源</dt><dd><ul class="rd-sources">${sources}</ul></dd>
        ${review}
      </dl>
    </div>`;
  if (rec) {
    const made = Object.entries(rec.reports || {});
    return `<article class="rd-detail">${head}
      <div class="rd-d-dest">
        <h3>这条的去向</h3>
        <p class="rd-decided">${rec.dests.length ? rec.dests.map((k) => `<span class="rd-stamp ${k === "不发" ? "is-no" : "is-on"}">${k}</span>`).join("") : "只留底"}</p>
        ${rec.idea ? `<p class="rd-note">你的看法：${esc(rec.idea)}</p>` : ""}
        ${rec.reason ? `<p class="rd-note">原因：${esc(rec.reason)}</p>` : ""}
        ${made.map(([, r]) => `<p class="rd-note">已开题 <a href="#/r/${esc(r.id)}">${esc(r.title)}</a></p>`).join("")}
      </div>
      <div class="rd-d-foot">
        ${rec.dests.includes("快讯") ? '<button type="button" class="btn primary" data-copy>复制给 Agent 的写稿指令</button>' : ""}
        <button type="button" class="btn" data-undo>撤回</button>
        <span class="rd-foot-note">${esc(rec.decided_at.slice(0, 16).replace("T", " "))} 定的</span>
      </div></article>`;
  }
  const issue = data.issue?.no ? `第 ${data.issue.no} 期` : "本期";
  const rows = DESTS.map((k) => {
    const on = d.dests.has(k);
    const cls = on ? (k === "不发" ? " is-no" : " is-on") : ev.suggest.includes(k) ? " is-sug" : "";
    let extra = "";
    if (on && k === "快讯") extra = `<label class="rd-field">你对这条的一句看法，Agent 照这个写点评<input type="text" data-field="idea" value="${esc(d.idea)}" maxlength="500" autocomplete="off" placeholder="可以先不填，写稿前 Agent 会来问"></label>`;
    if (on && KIND[k]) extra = `<label class="rd-field">专项名称<input type="text" data-topic="${k}" value="${esc(d.topics[k] ?? defaultTopic(k, ev.title))}" maxlength="80" autocomplete="off"></label>`;
    if (on && k === "不发") extra = `<div class="rd-reasons">${data.reasons.map((r) => `<button type="button" class="rd-chip${d.reason === r ? " is-on" : ""}" data-reason="${esc(r)}" aria-pressed="${d.reason === r}">${esc(r)}</button>`).join("")}</div>`;
    return `<div class="rd-dest${on ? " is-on" : ""}"><button type="button" class="rd-stamp${cls}" data-stamp="${k}" aria-pressed="${on}">${k}</button><span class="rd-dest-note">${k === "周报" ? NOTE[k].replace("本期", issue) : NOTE[k]}</span>${extra}</div>`;
  }).join("");
  return `<article class="rd-detail">${head}
    <div class="rd-d-dest"><h3>这条去哪</h3>${rows}</div>
    <div class="rd-d-foot">
      <button type="button" class="btn primary" data-confirm>${d.dests.size ? "照此办理，看下一条" : "只留底，看下一条"}</button>
      <span class="rd-keys">键盘　<kbd>1</kbd> 快讯　<kbd>2</kbd> 敏捷　<kbd>3</kbd> 深度　<kbd>4</kbd> 周报　<kbd>X</kbd> 不发　<kbd>回车</kbd> 办理　<kbd>J</kbd> <kbd>K</kbd> 上下条</span>
    </div></article>`;
}

// ---------------------------------------------------------------- 热点库同步
export function noRepoHtml(repo) {
  return `<div class="hb-clear rd-norepo">
    <p>这台电脑上还没有热点库。它应该在 <code>${esc(repo?.path || "")}</code>，内容来自 GitHub 上的热点库仓库。</p>
    <p><button type="button" class="btn primary" data-sync>把热点库克隆到这台电脑</button></p>
  </div>`;
}
async function doSync(btn, done) {
  btn.disabled = true;
  btn.textContent = "同步中…";
  try {
    const out = await send("radar/sync");
    toast(out.action === "clone" ? "热点库已克隆到这台电脑" : "热点库已同步", "ok");
    await done();
  } catch (e) {
    toast(e.message, "error");
    btn.disabled = false;
    btn.textContent = "再试一次";
  }
}
export function bindSync(root, done) {
  root.querySelectorAll("[data-sync]").forEach((b) => b.addEventListener("click", () => doSync(b, done)));
}

// ---------------------------------------------------------------- 总览里的模块
const DAY0 = 8 * 60;
const DAY1 = 19 * 60;
const pos = (m) => `${(((Math.min(DAY1, Math.max(DAY0, m)) - DAY0) / (DAY1 - DAY0)) * 100).toFixed(2)}%`;
const hm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function dayRailHtml(o, now) {
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const lanes = o.runs.map((lane) => {
    const marks = lane.runs.map((r) => `<span class="rd-run${r.added ? "" : " is-zero"}" style="left:${pos(r.minute)}" title="${hm(r.minute)} 这一轮新增 ${r.added} 条，推到群里 ${r.pushed} 条">${r.added || ""}</span>`).join("");
    const todo = lane.planned.filter((m) => m > nowMin && !lane.runs.some((r) => Math.abs(r.minute - m) < 60))
      .map((m) => `<span class="rd-run is-plan" style="left:${pos(m)}" title="计划 ${hm(m)}"></span>`).join("");
    const last = o.last_file[lane.agent];
    const stale = !lane.has_file && nowMin > (lane.planned[0] ?? 0) + 90
      ? `<span class="rd-stale">${last ? `${md(last)} 之后没有再写入热点库` : "还没有写入过热点库"}</span>` : "";
    return `<div class="rd-lane"><span class="rd-lane-name">${esc(lane.label)}<small>${esc(lane.scope)}</small></span><div class="rd-lane-track">${marks}${todo}${stale}</div></div>`;
  }).join("");
  const hours = [8, 10, 12, 14, 16, 18].map((h) => `<span style="left:${pos(h * 60)}">${String(h).padStart(2, "0")}:00</span>`).join("");
  const nowLine = nowMin >= DAY0 && nowMin <= DAY1 ? `<div class="rd-now" style="left:${pos(nowMin)}"><span class="num">${hm(nowMin)}</span></div>` : "";
  return `<div class="rd-rail"><div class="rd-rail-inner">
    <div class="rd-lane is-axis"><span class="rd-lane-name">今天的推送</span><div class="rd-lane-track num">${hours}</div></div>
    ${lanes}
    <div class="rd-now-layer" aria-hidden="true">${nowLine}</div>
  </div>
  <p class="rd-rail-note">圆点是这一轮新增的条数，空心圈是还没到的轮次。${o.repo.last_commit ? `热点库更新到 ${esc(o.repo.last_commit.slice(5, 16).replace("T", " "))}。` : ""}<button type="button" class="rd-link" data-sync>同步热点库</button></p></div>`;
}

export function pendingHtml(o) {
  if (!o.pending_top.length) return `<p class="hb-clear">最近 ${o.recent_days} 天的线索都筛完了。</p>`;
  return `<ul class="rd-home-list">${o.pending_top.map((e) => `<li class="rd-home-item" data-key="${esc(e.key)}">
    <div class="rd-home-stars"><span class="num">${fmtStars(e.stars)}</span> 星</div>
    <div class="rd-home-body">
      <a class="rd-home-title" href="#/n/${e.date}?k=${encodeURIComponent(e.key)}">${esc(e.title)}</a>
      <span class="rd-home-why">${esc(e.why)}</span>
      <span class="rd-home-meta">${esc(e.category)}　${e.agents.map((a) => AGENT[a] || a).join("、")}　${num(md(e.date))} 推来</span>
    </div>
    <div class="rd-home-act">${stampsHtml(e)}<span class="rd-spacer"></span>${draft(e).dests.size ? '<button type="button" class="btn primary" data-confirm>照此分发</button>' : ""}</div>
  </li>`).join("")}</ul>`;
}

export function slotsHtml(o) {
  const row = (cat) => {
    const got = o.picked[cat] || [];
    const boxes = [0, 1, 2, 3].map((i) => `<i class="${i < got.length ? "is-on" : ""}"></i>`).join("");
    const text = got.length > 4 ? `已选 ${got.length} 条，超了 ${got.length - 4} 条` : got.length === 4 ? "已选满 4 条" : `已选 ${got.length} 条，还能进 ${4 - got.length} 条`;
    return `<div class="rd-slot${got.length > 4 ? " is-over" : ""}"><div class="rd-slot-top"><strong>${cat}</strong><span class="rd-boxes" aria-hidden="true">${boxes}</span><span>${text}</span></div>
      ${got.length ? `<p>${got.map((g) => esc(g.title.split(/[：:]/)[0])).join("；")}</p>` : ""}</div>`;
  };
  return `<div class="rd-slots">${row("AI 游戏引擎")}${row("AI 游戏")}</div>`;
}

export function flashesHtml(o) {
  if (!o.flashes.length) return "";
  return `<ul class="rd-flashes">${o.flashes.map((f) => `<li><a href="#/n/${f.date}?tab=done&k=${encodeURIComponent(f.key)}">${esc(f.title.split(/[：:]/)[0])}</a><span>${f.idea ? esc(f.idea) : "还没写看法"}</span></li>`).join("")}</ul>`;
}

// 总览里「待筛线索」的交互：盖章、照此分发。done() 在分发后重画总览。
export function bindHome(root, o, done) {
  const mount = root.querySelector("#rd-home-pending");
  if (!mount) return;
  mount.onclick = async (e) => {
    const li = e.target.closest(".rd-home-item");
    const ev = li && o.pending_top.find((x) => x.key === li.dataset.key);
    if (!ev) return;
    const stamp = e.target.closest("[data-stamp]");
    if (stamp) {
      toggle(ev, stamp.dataset.stamp);
      mount.innerHTML = pendingHtml(o);
    } else if (e.target.closest("[data-confirm]")) {
      try {
        await submit(ev);
        await done();
      } catch (err) {
        toast(err.message, "error");
      }
    }
  };
}

// 顶栏「线索」旁的黄色数字：最近几天还没筛的条数
export async function refreshBadge() {
  const a = document.querySelector('#nav a[data-nav="radar"]');
  if (!a) return;
  let n = 0;
  try {
    n = (await api("radar")).pending;
  } catch {
    return;
  }
  let b = a.querySelector(".nav-badge");
  if (!n) return b?.remove();
  if (!b) {
    b = document.createElement("span");
    b.className = "nav-badge num";
    a.appendChild(b);
  }
  b.textContent = n;
  b.setAttribute("aria-label", `${n} 条没筛`);
}
