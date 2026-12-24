// 一站式分析工作台｜快讯
// #/f            全部快讯的列表
// #/f/<事件编号>  这条快讯的撰写页：一个改稿框、三个按顺序解锁的发群按钮（初审群 → 二审群 → 八卦群）；Agent 用右侧随页面板（agent-dock.js）
// #/f/~<线索键>   线索刚定为「快讯」、还没有稿：写一句看法，让 Agent 写稿；稿子冻结出第一版后本页自动换成撰写页
// 所有动作都由后端交给 news-workflow/scripts/sender.py 执行。二审群和八卦群发出前要在页面上确认群名和版本；
// 页面不会替你发：三个按钮只有你点才发，改过字就要从初审群重新走。初审群、二审群发过后还能再点，同一版可以发多次；八卦群只能发一次。
import { api, send, esc, toast, debounce } from "./util.js";
import { diffHtml } from "./picks.js";
import { askDock } from "./agent-dock.js";

const num = (v) => `<span class="num">${esc(v)}</span>`;
const hm = (iso) => String(iso || "").slice(5, 16).replace("T", " ");
const norm = (s) => String(s || "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();
const bytes = (s) => new Blob([s]).size;
const KIND = { to_second_review: "转二审", publish: "发八卦群", reject: "不发", archive: "收录", archive_only: "仅入库不转发", endorse: "认可", revise: "修改" };
const SRC = { workbench: "工作台", chatgpt: "ChatGPT", antigravity: "Antigravity", claude: "Claude", legacy: "早期记录" };
const SEND_STATUS = { api_accepted: "接口已接收", rejected: "被接口拒绝", not_delivered: "没有发出", submitting: "提交中，结果未知", unknown: "结果未知" };
const ORDER = ["preview", "second", "publish"];
const STEP = {
  preview: { label: "发初审群", role: "first_review", done: "初审群已发" },
  second: { label: "发二审群", role: "second_review", done: "二审群已发" },
  publish: { label: "发八卦群", role: "publish", done: "八卦群已发" },
};
const CLOSED = ["published", "rejected"];

const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_BACK = svg('<path d="m15 6-6 6 6 6"/>');
const ICON_NEXT = svg('<path d="m9 6 6 6-6 6"/>');
const ICON_CHECK = svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>');

// ---------------------------------------------------------------- 换页与重新读稿
let token = 0; // 每次进页面加一，旧页面的定时器和回调据此作废
let reloadOpen = null; // 当前撰写页的「重新读稿」；离开后由 alive() 挡住
// 右侧随页面板（hotnews-ask.js 的 DockPanel）每轮结束时通知：Agent 可能改过稿，重新读一次
document.addEventListener("wb:agent-turn", () => reloadOpen?.());
window.addEventListener("hashchange", () => {
  if (!/^#\/f(\/|$|\?)/.test(location.hash)) token += 1;
});

export async function renderFlash(app, { id } = {}) {
  token += 1;
  document.title = "快讯｜一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let list;
  try {
    list = await api("flash");
  } catch (e) {
    app.innerHTML = `<p class="error">快讯没加载出来：${esc(e.message)}</p>`;
    return;
  }
  if (!list.available) {
    app.innerHTML = `<div class="fl"><header class="hb-head"><h1>快讯</h1></header><p class="hb-clear">${esc(list.reason)}。</p></div>`;
    return;
  }
  if (!id) return renderList(app, list);
  if (id.startsWith("~")) {
    let key = id.slice(1);
    try { key = decodeURIComponent(key); } catch {}
    const eid = list.linked?.[key];
    if (eid) {
      history.replaceState(null, "", `#/f/${eid}`);
      return renderWriter(app, { id: eid });
    }
    const rec = list.todo.find((t) => t.key === key);
    if (!rec) {
      app.innerHTML = `<div class="fl fw"><header class="fw-head"><a class="fw-back" href="#/f" title="全部快讯" aria-label="全部快讯">${ICON_BACK}</a><h1>没找到这条线索</h1></header><p class="hb-clear">它可能已经被撤回，或者去向里没有「快讯」。</p></div>`;
      return;
    }
    return renderWriter(app, { rec });
  }
  return renderWriter(app, { id });
}

// ---------------------------------------------------------------- 列表
function renderList(app, list) {
  const row = (i) => `<li><a href="#/f/${esc(i.id)}" class="fl-item${i.waiting ? " is-wait" : ""}">
    <span class="fl-item-title">${esc(i.title)}</span>
    <span class="fl-item-sub">${esc(i.state_text)}　${num(hm(i.updated_at).slice(0, 5))}</span></a></li>`;
  const group = (title, html) => (html ? `<h2>${title}</h2><ul class="fl-list">${html}</ul>` : "");
  const waiting = list.items.filter((i) => i.waiting);
  const done = list.items.filter((i) => !i.waiting && CLOSED.includes(i.state));
  const rest = list.items.filter((i) => !i.waiting && !CLOSED.includes(i.state));
  app.innerHTML = `
    <div class="fl fl-index" data-module="flash" data-module-label="快讯" data-source="app/static/flash.js#renderList">
      <header class="hb-head"><h1>快讯</h1></header>
      ${group("等你处理", waiting.map(row).join(""))}
      ${group("还没写稿", list.todo.map((t) => `<li><a href="#/f/~${encodeURIComponent(t.key)}" class="fl-item">
        <span class="fl-item-title">${esc(t.title)}</span><span class="fl-item-sub">${num(hm(t.decided_at).slice(0, 5))} 定为快讯</span></a></li>`).join(""))}
      ${group("走完流程的", done.map(row).join(""))}
      ${rest.length ? `<details class="fl-rest"><summary>事实稿和搁置的旧稿 ${num(rest.length)} 条</summary><ul class="fl-list">${rest.map(row).join("")}</ul></details>` : ""}
      ${!list.items.length && !list.todo.length ? '<p class="hb-clear">还没有快讯。在总览的 Inbox 里给一条线索点「快讯」开始。</p>' : ""}
    </div>`;
  app.onclick = null;
}

// ---------------------------------------------------------------- 撰写页
async function renderWriter(app, { id = null, rec = null }) {
  const my = token;
  const alive = () => my === token && app.querySelector(".fw");
  const st = { id, rec, d: null, text: "", saved: null, busy: "", confirm: null, errors: [], open: null, arch: null, note: "" };
  let chain = Promise.resolve(); // 保存、定稿、发送排成一队，不交叉
  const queue = (fn) => (chain = chain.then(fn, fn));

  const base = () => (st.d ? (st.d.desk.open ? st.d.desk.text : st.d.body) : "");
  const localDirty = () => !!st.d && norm(st.text) !== norm(st.saved ?? base());
  const changed = () => !!st.d && (localDirty() || st.d.desk.dirty); // 和冻结的这一版不一样了
  const editable = () => !!st.d && !CLOSED.includes(st.d.state) && st.d.intact;

  const adopt = (d) => {
    // 换上服务器的最新状态；页面上有没保存的字时不动改稿框
    const keep = st.d && localDirty();
    st.d = d;
    if (!keep) {
      st.saved = null;
      st.text = base();
      const ta = app.querySelector(".fw-text");
      if (ta && ta.value !== st.text) ta.value = st.text;
    }
  };

  // 这一版在某一步（初审群、二审群）发成功过几次
  const sentTimes = (k) => {
    const id = st.d?.targets?.[STEP[k].role]?.id;
    return !id ? 0 : st.d.sends.filter((s) => !s.is_test && s.version === st.d.version && s.target_id === id && s.status === "api_accepted").length;
  };

  // ------------------------------------------------------------ 画
  const stepsHtml = () => {
    const d = st.d;
    const ch = d ? changed() : false;
    const cur = !d ? null : d.stage !== "editorial" || CLOSED.includes(d.state) || d.state === "unsure" ? null : ch ? "preview" : d.next;
    return ORDER.map((k, i) => {
      const s = STEP[k];
      const done = !!d && !ch && (d.state === "published" || (d.next && ORDER.indexOf(d.next) > i));
      const on = cur === k;
      const again = k !== "publish" && done && !on && d.state !== "rejected" && d.stage === "editorial" && d.intact && sentTimes(k) > 0;
      const name = d?.targets?.[s.role]?.name || "";
      const why = again ? `这一版已发 ${sentTimes(k)} 次，再点会再发一次到「${name}」` : done ? `${s.done}（v${d.version}）` : on ? `发到「${name}」` : !d ? "先要有稿" : i ? `要先${STEP[ORDER[i - 1]].label}` : "";
      return `${i ? `<span class="fw-arrow" aria-hidden="true">${ICON_NEXT}</span>` : ""}<button type="button" class="btn fw-step${done ? " is-done" : ""}${on ? " primary" : ""}" data-step="${k}" title="${esc(why)}" ${(on || again) && !st.busy ? "" : "disabled"}>${done ? ICON_CHECK : ""}${st.busy === k ? "发送中…" : s.label}</button>`;
    }).join("");
  };

  const alertHtml = () => {
    const d = st.d;
    const out = [];
    if (d) {
      const bad = [...d.sends].reverse().find((s) => !s.is_test && s.version === d.version && s.status !== "api_accepted");
      if (!d.intact) out.push("这一版的冻结稿文件缺失，或和登记的校验码对不上，没有显示正文。");
      else if (d.state === "unsure") out.push("有一次发送结果未知。先到群里看有没有收到，再让 Agent 登记结果；这里不会自动重发。");
      else if (d.state === "failed") out.push(`上一次没发出去${bad?.note ? `：${bad.note}` : ""}。再点一次就是重试。`);
      else if (d.stage !== "editorial" && !CLOSED.includes(d.state)) out.push("这一版是事实稿，不能发群。让 Agent 按你的思路写成完整稿。");
    }
    for (const e of st.errors) out.push(e);
    return out.map((t) => `<p class="fw-alert" role="alert">${esc(t)}</p>`).join("");
  };

  const meterHtml = () => {
    const d = st.d;
    if (!d) return "";
    const pub = d.targets.publish || {};
    const frozen = d.bytes[pub.id] || bytes(d.body);
    const size = frozen + (changed() ? bytes(norm(st.text)) - bytes(norm(d.body)) : 0);
    const state = d.state === "published" ? "已发八卦群" : d.state === "rejected" ? "已定为不发" : changed() ? `改过了，还没定稿` : "";
    return `${num(`v${d.version}`)}${state ? `<span>${state}</span>` : ""}<span class="${size > d.limit ? "is-over" : ""}" title="发到群里的总字节数，上限 ${d.limit}">${num(size)} / ${num(d.limit)}</span>`;
  };

  const barHtml = () => {
    const d = st.d;
    if (st.confirm && d) {
      if (st.confirm === "reject") {
        return `<div class="fw-confirm"><p><strong>确定这条不发了？</strong>登记后，这个事件之后都不能再正式发送。</p>
          <button type="button" class="btn primary" data-go="reject" ${st.busy ? "disabled" : ""}>确定不发</button><button type="button" class="btn" data-go="cancel">再想想</button></div>`;
      }
      const t = d.targets[STEP[st.confirm].role] || {};
      const n = st.confirm === "second" ? sentTimes("second") : 0;
      return `<div class="fw-confirm"><p><strong>${n ? "再" : ""}发到「${esc(t.name)}」？</strong>${n ? `这一版已发 ${num(n)} 次。` : ""}${num(`v${d.version}`)}（${num(d.sha8)}）。${st.confirm === "publish" ? "发出后群里所有人都能看到，不能撤回。" : "发出后不能撤回。"}</p>
        <button type="button" class="btn primary" data-go="${st.confirm}" ${st.busy ? "disabled" : ""}>${st.busy ? "发送中…" : "确认发出"}</button><button type="button" class="btn" data-go="cancel" ${st.busy ? "disabled" : ""}>先不发</button></div>`;
    }
    const links = [];
    if (d) {
      if (changed() && editable()) links.push(`<button type="button" class="rd-link" data-go="revert" title="丢掉改动，回到冻结的 v${d.version}">还原到 v${d.version}</button>`);
      links.push(`<button type="button" class="rd-link" data-open="log" aria-expanded="${st.open === "log"}">记录</button>`);
      if (archiveHtml(st)) links.push(`<button type="button" class="rd-link" data-open="arch" aria-expanded="${st.open === "arch"}">${d.archive ? `信息库 第 ${d.archive.issue} 期` : "收进信息库"}</button>`);
      if (!CLOSED.includes(d.state) && d.state !== "unsure") links.push('<button type="button" class="rd-link" data-go="ask-reject">不发了</button>');
    } else {
      links.push('<button type="button" class="rd-link" data-go="undo" title="撤回这条的去向，让它回到 Inbox">撤回</button>');
    }
    return `<div class="fw-steps">${d ? "" : `<button type="button" class="btn primary" data-go="write" ${st.busy ? "disabled" : ""}>让 Agent 写稿</button><span class="fw-arrow" aria-hidden="true">${ICON_NEXT}</span>`}${stepsHtml()}</div>
      ${st.note ? `<span class="fw-note">${esc(st.note)}</span>` : ""}<span class="rd-spacer"></span><div class="fw-links">${links.join("")}</div>`;
  };

  const drawerHtml = () => {
    if (!st.d || !st.open) return "";
    if (st.open === "log") return `<section class="fw-drawer" aria-label="记录"><ol class="fl-steps">${timeline(st.d)}</ol>${st.d.direction ? `<p class="fw-dir">你当时的看法：${esc(st.d.direction)}</p>` : ""}</section>`;
    return `<section class="fw-drawer" aria-label="信息库">${archiveHtml(st)}</section>`;
  };

  const paintBar = () => {
    if (!alive()) return;
    app.querySelector(".fw-bar").innerHTML = barHtml();
    app.querySelector(".fw-alerts").innerHTML = alertHtml();
    app.querySelector(".fw-drawer-slot").innerHTML = drawerHtml();
    app.querySelector(".fw-meta").innerHTML = meterHtml();
    const ta = app.querySelector(".fw-text");
    if (ta && st.d) ta.readOnly = !editable();
  };

  const paint = () => {
    const d = st.d;
    const r = st.rec;
    const src = (r?.sources || []).slice(0, 3).map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.name || s.url)}</a>`).join("");
    app.innerHTML = `
      <div class="fl fw" data-module="flash" data-module-label="快讯撰写" data-source="app/static/flash.js#renderWriter">
        <header class="fw-head fl-main">
          <a class="fw-back" href="#/f" title="全部快讯" aria-label="全部快讯">${ICON_BACK}</a>
          <h1>${esc(d ? d.title : r.title)}</h1>
          <p class="fw-meta"></p>
        </header>
        ${d ? "" : `<p class="fw-src">${esc(r.category || "")}${r.event_date ? `<span class="num">${esc(r.event_date)}</span>` : ""}${src}</p>`}
        <div class="fw-bar"></div>
        <div class="fw-alerts"></div>
        <div class="fw-drawer-slot"></div>
        <textarea class="fw-text${d ? "" : " is-idea"}" spellcheck="false" aria-label="${d ? "快讯文稿" : "你的看法"}" placeholder="${d ? "" : "写一两句你的看法，Agent 按这个写稿。也可以空着，它会先汇报核心事实再问你。"}"></textarea>
      </div>`;
    app.querySelector(".fw-text").value = st.text;
    paintBar();
  };

  // ------------------------------------------------------------ 存、定稿、发
  const fail = (e) => {
    st.errors = e.data?.errors?.length ? e.data.errors : [];
    toast(e.message, "error");
  };
  const saveDraft = async () => {
    // 把改稿框里的字写进审稿台（不产生新版本）。还没打开改稿时先打开。
    if (!st.d || !localDirty() || !editable()) return true;
    const text = st.text;
    try {
      if (!st.d.desk.open) st.d = (await send(`flash/${st.id}/open`, {})).detail;
      st.d = (await send(`flash/${st.id}/save`, { text })).detail;
      st.saved = text;
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };
  const autosave = debounce(() => queue(async () => {
    if (!alive() || st.busy) return;
    await saveDraft();
    paintBar();
  }), 1200);

  const act = async (action, body, okMsg) => {
    try {
      const out = await send(`flash/${st.id}/${action}`, { version: st.d.version, sha8: st.d.sha8, ...body });
      st.saved = null;
      adopt(out.detail);
      if (okMsg) toast(typeof okMsg === "function" ? okMsg(out) : okMsg, "ok");
      return out;
    } catch (e) {
      fail(e);
      st.d = await api(`flash/${st.id}`).catch(() => st.d);
      return null;
    }
  };

  const once = (k) => {
    if (st.sending) return; // 双击只算一次
    st.sending = true;
    return go(k).finally(() => (st.sending = false));
  };
  const go = (k) => queue(async () => {
    if (!alive() || st.busy || !st.d) return;
    st.busy = k;
    st.errors = [];
    paintBar();
    try {
      const d = st.d;
      if (k === "preview") {
        // 改过字：先存、定成新版本，再发初审群。新版本的二审、八卦群要重新走。
        if (changed()) {
          if (!(await saveDraft())) return;
          const fr = await act("freeze", {});
          if (!fr) return;
          if (fr.changed) st.note = `已定稿为 v${fr.version}`;
        }
        const t = st.d.targets.first_review?.name;
        const n = sentTimes("preview");
        if (await act("preview", { again: n > 0 }, `已发到「${t}」${n ? `，这一版第 ${n + 1} 次` : ""}`)) st.note = "";
      } else if (k === "second") {
        const n = sentTimes("second");
        await act("second", { again: n > 0 }, `已发到「${d.targets.second_review.name}」${n ? `，这一版第 ${n + 1} 次` : ""}`);
      }
      else if (k === "publish") await act("publish", { group: d.targets.publish.name }, `已发到「${d.targets.publish.name}」`);
      else if (k === "reject") await act("reject", {}, "已定为不发");
      else if (k === "revert") {
        st.text = d.body;
        app.querySelector(".fw-text").value = st.text;
        st.saved = null;
        if (d.desk.open) {
          try {
            st.d = (await send(`flash/${st.id}/save`, { text: d.body })).detail;
          } catch (e) {
            fail(e);
          }
        }
      }
      st.confirm = null;
    } finally {
      st.busy = "";
      paintBar();
    }
  });

  // ------------------------------------------------------------ Agent 改完稿后重新读
  const reload = () => queue(async () => {
    if (!alive()) return;
    if (st.id) {
      const d = await api(`flash/${st.id}`).catch(() => null);
      if (d && alive()) {
        const was = norm(base());
        if (st.d && st.d.version !== d.version) st.confirm = null; // 换了版本，之前打开的发送确认作废，要重新看过再点
        adopt(d);
        const h1 = app.querySelector(".fw-head h1");
        if (h1 && h1.textContent !== d.title) h1.textContent = d.title;
        if (localDirty() && norm(base()) !== was) toast("Agent 改了这份稿，页面上还有你没保存的字，先没有换上它的版本");
        paintBar();
      }
    } else await findDraft();
  });
  reloadOpen = debounce(reload, 400);
  const findDraft = async () => {
    // 还没有稿：看台账里是不是已经冻结出第一版了，有就换成撰写页（对话不断）
    const fresh = await api("flash").catch(() => null);
    const eid = fresh?.linked?.[st.rec.key];
    if (!eid || !alive() || st.id) return;
    const d = await api(`flash/${eid}`).catch(() => null);
    if (!d || !alive()) return;
    st.id = eid;
    st.text = "";
    st.d = null;
    adopt(d);
    st.text = base();
    history.replaceState(null, "", `#/f/${eid}`);
    paint();
    toast("稿子写好了，看过后点「发初审群」", "ok");
  };

  const writePrompt = () => {
    const r = st.rec;
    const idea = st.text.trim();
    return `按 sector-news-publishing 处理这条热点库线索：查重并核验一手源后写成完整稿（stage=editorial），冻结第一版。不要发群，我在页面上自己发。\n\n线索：${r.title}\n热点库条目：${(r.ids || []).join("、")}（${r.date}）\n栏目：${r.category}，事件日期 ${r.event_date}\n来源：\n${(r.sources || []).slice(0, 3).map((s) => s.url).join("\n")}\n\n我的思路：${idea || "（未填，先汇报 3 行核心事实摘要和核验边界，再问我）"}`;
  };

  // ------------------------------------------------------------ 事件
  app.oninput = (e) => {
    if (!alive() || !e.target.classList.contains("fw-text")) return;
    st.text = e.target.value;
    if (!st.d) return;
    st.errors = [];
    st.confirm = null;
    paintBar();
    autosave();
  };
  app.onclick = async (e) => {
    if (!alive()) return;
    const t = e.target.closest("[data-step],[data-go],[data-open],[data-act]");
    if (!t) return;
    if (t.dataset.step) {
      if (t.dataset.step === "preview") return once("preview");
      st.confirm = t.dataset.step; // 二审群、八卦群：先确认群名和版本
      return paintBar();
    }
    if (t.dataset.open) {
      st.open = st.open === t.dataset.open ? null : t.dataset.open;
      return paintBar();
    }
    const g = t.dataset.go;
    if (g === "cancel") st.confirm = null;
    else if (g === "ask-reject") st.confirm = "reject";
    else if (["second", "publish", "reject", "revert"].includes(g)) return once(g);
    else if (g === "write") {
      return askDock(writePrompt());
    } else if (g === "undo") {
      try {
        await send("radar/undo", { key: st.rec.key });
        toast("已撤回，这条回到 Inbox", "ok");
        location.hash = "#/";
      } catch (err) {
        toast(err.message, "error");
      }
      return;
    } else if (t.dataset.act) return archAct(t.dataset.act);
    paintBar();
  };

  // 收进信息库：先让后端算出要改什么给你看，确认后才写文件
  const archAct = async (a) => {
    const d = st.d;
    if (a === "arch-cancel") {
      st.arch = null;
      return paintBar();
    }
    const box = app.querySelector(".fl-arch");
    const arch = st.arch || {};
    const body = { id: d.id, subject: box?.querySelector('[name="subject"]')?.value ?? arch.subject ?? "", event_date: box?.querySelector('[name="event_date"]')?.value ?? arch.event_date ?? "" };
    st.arch = { ...arch, ...body, busy: true };
    paintBar();
    try {
      if (a === "arch-plan") st.arch.plan = await send("infobase/archive/plan", body);
      else {
        const out = await send("infobase/archive/apply", { ...body, base_sha: arch.plan.base_sha });
        toast(out.changed ? `已写入${out.file}` : "信息库里已经是这样，没有改动", "ok");
        adopt(await api(`flash/${st.id}`));
        st.arch = null;
      }
    } catch (err) {
      toast(err.message, "error");
      if (a === "arch-apply" && st.arch) st.arch.plan = null;
    }
    if (st.arch) st.arch.busy = false;
    paintBar();
  };

  // ------------------------------------------------------------ 开始
  if (st.id) {
    try {
      st.d = await api(`flash/${st.id}`);
    } catch (e) {
      if (my !== token) return;
      app.innerHTML = `<div class="fl fw"><header class="fw-head"><a class="fw-back" href="#/f" title="全部快讯" aria-label="全部快讯">${ICON_BACK}</a><h1>快讯</h1></header><p class="error">${esc(e.message)}</p></div>`;
      return;
    }
    st.text = base();
  }
  if (my !== token) return;
  paint();
  if (!st.id) {
    // 等稿：每隔几秒看一眼台账，直到第一版冻结出来
    const tick = () => {
      if (my !== token || st.id) return;
      queue(findDraft).then(() => setTimeout(tick, 6000));
    };
    setTimeout(tick, 6000);
  }
  window.addEventListener("beforeunload", () => {
    if (my === token && localDirty()) saveDraft();
  }, { once: true });
}

function timeline(d) {
  const rows = [];
  for (const v of d.versions) rows.push({ at: v.created_at, head: `定稿 v${v.version}`, sub: `${v.stage === "facts" ? "事实稿" : v.stage === "editorial" ? "完整稿" : "历史旧稿"}，校验码前 8 位 ${v.sha8}` });
  for (const a of d.approvals) rows.push({ at: a.approved_at, head: `你定了：${KIND[a.kind] || a.kind}`, sub: `v${a.version}，在${SRC[a.source] || a.source}` });
  for (const s of d.sends) {
    if (s.is_test) continue;
    const ok = s.status === "api_accepted";
    rows.push({ at: s.updated_at, bad: !ok, head: `${ok ? "已发到" : "发往"}「${s.target_name}」`, sub: `v${s.version}，${SEND_STATUS[s.status] || s.status}${!ok && s.note ? `。${s.note}` : ""}` });
  }
  rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return rows.map((r) => `<li class="${r.bad ? "is-bad" : ""}"><time class="num">${esc(hm(r.at))}</time><div><strong>${esc(r.head)}</strong><span>${esc(r.sub)}</span></div></li>`).join("");
}

// 信息库：没入库的给入库表单，已入库的显示在哪一期、要不要同步发布状态。还不到能入库的时候返回空。
function archiveHtml(st) {
  const d = st.d;
  const ar = d.archive;
  const a = st.arch;
  const approved = d.stage === "editorial" && d.approvals.some((x) => x.version === d.version && ["to_second_review", "publish", "archive"].includes(x.kind));
  if (!ar && !approved) return "";
  const plan = a?.plan
    ? `${diffHtml(a.plan.changed ? a.plan.diff : [])}
       ${a.plan.changed ? `<p class="ib-hint">${a.plan.new_file ? `会新建 ${esc(a.plan.file)}。` : `写进 ${esc(a.plan.file)}，写入前把现在的文件另存一份。`}</p>
       <div class="ib-plan-act"><button type="button" class="btn primary" data-act="arch-apply" ${a.busy ? "disabled" : ""}>确认写入信息库</button><button type="button" class="btn" data-act="arch-cancel">先不写</button></div>` : '<div class="ib-plan-act"><button type="button" class="btn" data-act="arch-cancel">好</button></div>'}` : "";
  if (ar) {
    const stale = ar.version === d.version && d.state === "published" && !ar.published;
    const other = ar.version !== d.version;
    return `<div class="fl-arch">
      <p>已在第 ${num(ar.issue)} 期信息库，登记的是 v${ar.version}。周报入选：${esc(ar.weekly || "未选择")}。<a href="#/p/weekly/pick?no=${ar.issue}">去选稿</a></p>
      ${other ? `<p>现在的版本是 v${d.version}，和信息库里的不是同一版。换版本入库要改归档正文，这一步请交给 Agent。</p>` : ""}
      ${stale && !plan ? `<p>信息库里还没写「已发布」。</p><button type="button" class="btn" data-act="arch-plan" ${a?.busy ? "disabled" : ""}>同步发布状态</button>` : ""}
      ${plan}</div>`;
  }
  const guess = (d.id.match(/_(\d{4})(\d{2})(\d{2})$/) || []).slice(1).join("-");
  return `<div class="fl-arch">
    <p>${d.state === "published" ? "这条已经发了，还没进信息库。" : "按规范，发二审群的同时要收进当期信息库。"}按事件日期归到对应的一期。</p>
    <label>主体／地区<input type="text" name="subject" value="${esc(a?.subject ?? "")}" placeholder="例如：Google Labs／美国" autocomplete="off"></label>
    <label>事件日期<input type="date" name="event_date" value="${esc(a?.event_date ?? guess)}"></label>
    ${plan || `<button type="button" class="btn" data-act="arch-plan" ${a?.busy ? "disabled" : ""}>看看会写进什么</button>`}</div>`;
}

// 总览里的「等你处理的快讯」：只列最近两周内还没走完的
export function waitingFlashHtml(list) {
  const items = (list?.items || []).filter((i) => i.waiting);
  const todo = list?.todo || [];
  if (!items.length && !todo.length) return "";
  return `<ul class="rd-flashes">${items.map((i) => `<li class="is-wait"><a href="#/f/${esc(i.id)}">${esc(i.title)}</a><span>${esc(i.state_text)}</span></li>`).join("")}
    ${todo.map((t) => `<li><a href="#/f/~${encodeURIComponent(t.key)}">${esc(t.title.split(/[：:]/)[0])}</a><span>还没写稿${t.idea ? `　你的看法：${esc(t.idea)}` : ""}</span></li>`).join("")}</ul>`;
}
