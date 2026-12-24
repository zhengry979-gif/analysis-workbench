// 一站式分析工作台｜总览 Inbox：最近几条待筛线索，就地打分、定去向
// 每条只有一句话（线索标题）加来源；下面一行是星级（0.5 到 5，半星一档，初始是采集端的预评）和四个去向：
// 快讯（同时进周报）、周报、不发、不该推（再选一个原因）。敏捷／深度要开题建目录，仍去线索页办。
// 只显示本期周报窗口（周五至周四）内采集到的线索（本人 2026-12-16 定）；更早没筛的由后端记为「过期留档」，
// 不在这里出现、也不算待筛，线索页按日期翻到那天的「过期留档」里还能查到和补办。
// 只用现有接口：radar（哪几天还有没筛的）、radar/day（当天条目）、radar/decide、radar/undo，不改后端。
import { api, send, esc, toast, announce } from "./util.js";

const MAX_ITEMS = 8; // 一次最多摆几条
const MAX_DAYS = 6; // 最多往回翻几天去凑
const UNDO_MS = 6000; // 办完后「撤回」留多久

// 去向按本人的习惯排（2026-12-16）：快讯最重要，发了快讯就一定进周报，所以一并记上「周报」；
// 「不发」＝这条本身没问题，只是这次不用；「不该推」＝压根不符合要求、采集端就不该推来，要再点一个原因，
// 原因写进去向记录（reason 以「不该推：」开头），留着以后回馈给采集端的筛选规则。
const ACTS = [
  { k: "快讯", dests: ["快讯", "周报"], label: "快讯", tip: "写快讯：记进本期周报，并直接去写这条", done: "已定为快讯，并进本期周报" },
  { k: "周报", dests: ["周报"], label: "周报", tip: "收入本期周报候选", done: "已收入本期周报候选" },
  { k: "不发", dests: ["不发"], label: "不发", tip: "这次不用（星级照记）", done: "已标为不发" },
  { k: "不该推", dests: ["不发"], label: "不该推", tip: "不符合要求，采集端就不该推来；点了再选原因", done: "已标为不该推" },
];
const OTHER_REASON = "其他";

const STAR_PATH = "M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z";
const starSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${STAR_PATH}"/></svg>`;

const md = (s) => {
  const [, m, d] = String(s).split("-").map(Number);
  return `${m}.${String(d).padStart(2, "0")}`;
};
const host = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

// 五颗星叠两层：底层空心，上层实心按星级裁宽；十个透明的半星热区负责点选
function starsHtml(ev, value, mine) {
  const hits = Array.from({ length: 10 }, (_, i) => {
    const v = (i + 1) / 2;
    return `<button type="button" class="ibx-hit" data-star="${v}" tabindex="-1" aria-label="${v} 星"></button>`;
  }).join("");
  return `<span class="ibx-stars${mine ? " is-mine" : ""}" role="slider" tabindex="0" aria-label="星级" aria-valuemin="0.5" aria-valuemax="5" aria-valuenow="${value}" aria-valuetext="${value} 星${mine ? "" : "（采集端预评）"}" style="--v:${value}" title="${mine ? `你打了 ${value} 星` : `采集端预评 ${value} 星，点一下改`}">
      <span class="ibx-stars-row is-base">${starSvg.repeat(5)}</span>
      <span class="ibx-stars-row is-fill">${starSvg.repeat(5)}</span>
      <span class="ibx-hits">${hits}</span>
    </span><span class="ibx-score num">${value.toFixed(1)}</span>`;
}

function itemHtml(ev, st) {
  const src = ev.sources?.[0];
  const srcName = src ? (src.name || host(src.url)) : "";
  const more = (ev.sources?.length || 0) - 1;
  return `<li class="ibx-item" data-key="${esc(ev.key)}">
    <a class="ibx-title" href="#/n/${esc(ev.date)}?k=${encodeURIComponent(ev.key)}" title="${esc(ev.title)}">${esc(ev.title)}</a>
    <p class="ibx-meta"><span class="num">${md(ev.date)}</span><span>${esc(ev.category)}</span>${src ? `<a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer" title="${esc(src.url)}">${esc(srcName)}</a>${more > 0 ? `<span>另 ${more} 个来源</span>` : ""}` : "<span>没有来源链接</span>"}</p>
    <div class="ibx-act">
      <span class="ibx-rate">${starsHtml(ev, st.stars, st.mine)}</span>
      <span class="ibx-btns">${ACTS.map((a) => `<button type="button" class="ibx-btn${a.dests[0] === "不发" ? " is-no" : ""}${ev.suggest?.includes(a.k) ? " is-sug" : ""}" data-dest="${a.k}" title="${a.tip}${ev.suggest?.includes(a.k) ? "（按星级的建议）" : ""}">${a.label}</button>`).join("")}</span>
    </div>
  </li>`;
}

async function loadPending(radar) {
  const days = (radar.days || []).filter((d) => d.pending > 0).slice(0, MAX_DAYS);
  const out = [];
  for (const d of days) {
    if (out.length >= MAX_ITEMS) break;
    const day = await api(`radar/day?date=${encodeURIComponent(d.date)}`);
    out.push(...day.items.filter((e) => e.state === "pending"));
  }
  return out.slice(0, MAX_ITEMS);
}

export function inboxFeedHtml(radar) {
  const total = radar.pending + (radar.pending_older || 0);
  return `<section class="hb-block hb-inbox hb-inbox-feed" aria-labelledby="hb-rd-h">
    <div class="hb-block-head">
      <h2 id="hb-rd-h" title="待筛线索：只算本期周报窗口 ${esc(radar.issue?.start || "")} 至 ${esc(radar.issue?.end || "")} 内采集到的，更早没筛的已留档">Inbox <span class="hb-h-sub" data-ibx-count>${total ? `${total} 条待筛` : ""}</span></h2>
      <span class="ibx-head-act"><button type="button" class="ibx-fb" data-ibx-fb hidden title="把标了「不该推」的条目写成判例，推送给三路采集端；先看清单再确认"></button><a href="#/n">去热点资讯页</a></span>
    </div>
    <div class="hb-fill ibx-fill" data-ibx><p class="hb-clear">加载中…</p></div>
  </section>`;
}

// onChange：定了去向或撤回之后调用（总览用它刷新 Weekly Picks 和顶栏条数）
export async function bindInboxFeed(root, radar, { onChange } = {}) {
  const box = root.querySelector("[data-ibx]");
  if (!box) return;
  const countEl = root.querySelector("[data-ibx-count]");
  let total = radar.pending + (radar.pending_older || 0);
  const state = new Map(); // key -> {ev, stars, mine}
  // 标了「不该推」、还没回写给采集端的条数（旧后端没有这个字段时不显示入口）
  let fbCount = Number.isFinite(radar.feedback_pending) ? radar.feedback_pending : null;
  const fbBtn = root.querySelector("[data-ibx-fb]");
  const paintCount = () => {
    if (countEl) countEl.textContent = total > 0 ? `${total} 条待筛` : "";
    if (fbBtn) {
      fbBtn.hidden = !fbCount;
      fbBtn.textContent = fbCount ? `回写 ${fbCount} 条不该推` : "";
    }
  };
  paintCount();
  const empty = () => {
    if (box.querySelector(".ibx-item, .ibx-done")) return;
    box.innerHTML = total > 0
      ? `<p class="hb-clear">这一批筛完了，本期还有 ${total} 条。<a href="#" data-ibx-more>再来一批</a></p>`
      : '<p class="hb-clear">本期周报窗口内的线索都筛完了。</p>';
  };

  let first = true; // 第一批用总览已经取到的 radar，之后每次重新取
  const fill = async () => {
    let items;
    try {
      const fresh = first ? radar : await api("radar");
      first = false;
      items = await loadPending(fresh);
    } catch (e) {
      box.innerHTML = `<p class="hb-clear">线索没读出来：${esc(e.message)}</p>`;
      return;
    }
    if (!box.isConnected) return;
    state.clear();
    for (const ev of items) state.set(ev.key, { ev, stars: ev.stars || 3, mine: false });
    box.innerHTML = items.length ? `<ol class="ibx-list">${items.map((ev) => itemHtml(ev, state.get(ev.key))).join("")}</ol>` : "";
    empty();
  };

  const setStars = (li, v) => {
    const st = state.get(li.dataset.key);
    if (!st) return;
    st.stars = Math.max(0.5, Math.min(5, Math.round(v * 2) / 2));
    st.mine = true;
    li.querySelector(".ibx-rate").innerHTML = starsHtml(st.ev, st.stars, true);
  };

  // 「不该推」：把这一行的按钮换成原因，点一个原因才提交
  const askReason = (li) => {
    const list = [...(radar.reasons || []), OTHER_REASON];
    li.querySelector(".ibx-act").innerHTML = `<span class="ibx-why"><span class="ibx-why-q">为什么不该推</span>${list.map((r) => `<button type="button" class="ibx-btn is-no" data-reason="${esc(r)}">${esc(r)}</button>`).join("")}<button type="button" class="ibx-undo" data-reason-cancel>取消</button></span>`;
  };
  const restore = (li) => {
    const st = state.get(li.dataset.key);
    const tmp = document.createElement("ol");
    tmp.innerHTML = itemHtml(st.ev, st);
    li.replaceWith(tmp.firstElementChild);
  };

  const decide = async (li, dest, reason = "") => {
    const st = state.get(li.dataset.key);
    if (!st || li.classList.contains("is-busy")) return;
    const act = ACTS.find((a) => a.k === dest);
    if (dest === "不该推" && !reason) return askReason(li);
    li.classList.add("is-busy");
    try {
      await send("radar/decide", { key: st.ev.key, date: st.ev.date, dests: act.dests, stars: st.stars, idea: "", reason: dest === "不该推" ? `不该推：${reason}` : "", topics: {} });
    } catch (e) {
      li.classList.remove("is-busy");
      toast(e.message, "error");
      return;
    }
    if (dest === "快讯") {
      // 定为快讯就直接去写：进这条的撰写页（那里可以撤回）。它已经记进本期周报，不只是候选。
      onChange?.();
      location.hash = `#/f/~${encodeURIComponent(st.ev.key)}`;
      return;
    }
    total -= 1;
    if (dest === "不该推" && fbCount !== null) fbCount += 1;
    paintCount();
    const done = document.createElement("li");
    done.dataset.dest = dest;
    done.className = "ibx-done";
    done.dataset.key = st.ev.key;
    done.innerHTML = `<span class="ibx-done-text"><b>${act.done}</b>${reason ? `（${esc(reason)}）` : `，<span class="num">${st.stars.toFixed(1)}</span> 星`}：${esc(st.ev.title)}</span><button type="button" class="ibx-undo" data-undo>撤回</button>`;
    li.replaceWith(done);
    announce(`${act.done}，${st.stars} 星`);
    done._timer = setTimeout(() => {
      done.remove();
      empty();
    }, UNDO_MS);
    onChange?.();
  };

  const undo = async (done) => {
    const st = state.get(done.dataset.key);
    clearTimeout(done._timer);
    try {
      await send("radar/undo", { key: done.dataset.key });
    } catch (e) {
      toast(e.message, "error");
      return;
    }
    total += 1;
    if (done.dataset.dest === "不该推" && fbCount) fbCount -= 1;
    paintCount();
    if (st) {
      const tmp = document.createElement("ol");
      tmp.innerHTML = itemHtml(st.ev, st);
      done.replaceWith(tmp.firstElementChild);
    } else {
      done.remove();
    }
    onChange?.();
  };

  box.addEventListener("click", (e) => {
    const hit = e.target.closest("[data-star]");
    if (hit) return setStars(hit.closest(".ibx-item"), Number(hit.dataset.star));
    const btn = e.target.closest("[data-dest]");
    if (btn) return decide(btn.closest(".ibx-item"), btn.dataset.dest);
    const why = e.target.closest("[data-reason]");
    if (why) return decide(why.closest(".ibx-item"), "不该推", why.dataset.reason);
    if (e.target.closest("[data-reason-cancel]")) return restore(e.target.closest(".ibx-item"));
    const un = e.target.closest("[data-undo]");
    if (un) return undo(un.closest(".ibx-done"));
    if (e.target.closest("[data-ibx-more]")) {
      e.preventDefault();
      box.innerHTML = '<p class="hb-clear">加载中…</p>';
      fill();
    }
  });
  // 鼠标划过时预览星级，移开恢复
  box.addEventListener("pointerover", (e) => {
    const hit = e.target.closest("[data-star]");
    if (hit) hit.closest(".ibx-stars").style.setProperty("--hover", hit.dataset.star);
  });
  box.addEventListener("pointerout", (e) => {
    const stars = e.target.closest(".ibx-stars");
    if (stars && !stars.contains(e.relatedTarget)) stars.style.removeProperty("--hover");
  });
  // 键盘：左右键每次半星
  box.addEventListener("keydown", (e) => {
    const stars = e.target.closest(".ibx-stars");
    if (!stars || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const li = stars.closest(".ibx-item");
    const st = state.get(li.dataset.key);
    setStars(li, st.stars + (e.key === "ArrowRight" || e.key === "ArrowUp" ? 0.5 : -0.5));
    li.querySelector(".ibx-stars").focus();
  });

  // 别处（Weekly Picks 点叉）撤回了去向：重新取一批
  root.addEventListener("ibx:refresh", async () => {
    if (!box.isConnected) return; // 总览重画过，这是旧的一份
    try {
      const fresh = await api("radar");
      total = fresh.pending + (fresh.pending_older || 0);
      if (fbCount !== null) fbCount = fresh.feedback_pending || 0;
      paintCount();
    } catch {}
    fill();
  });

  fbBtn?.addEventListener("click", () => openFeedback((left) => {
    fbCount = left;
    paintCount();
  }));

  await fill();
}

// ---------------------------------------------------------------- 「不该推」回写确认清单
// 用页面上通用的 #dlg-panel。每条可以不勾、可以改原因；点确认才调 radar/feedback（写热点库判例并推送 GitHub）。
async function openFeedback(onDone) {
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  if (!dlg || !body) return;
  document.getElementById("dlg-panel-title").textContent = "回写「不该推」给采集端";
  body.innerHTML = '<p class="loading">加载中…</p>';
  if (!dlg.open) dlg.showModal();
  let data;
  try {
    data = await api("radar/feedback");
  } catch (e) {
    body.innerHTML = `<p class="error">清单没读出来：${esc(e.message)}</p>`;
    return;
  }
  if (!data.items.length) {
    body.innerHTML = '<p class="muted">没有等着回写的条目。</p>';
    onDone(0);
    return;
  }
  body.innerHTML = `
    <p class="muted small ibx-fb-note">确认后，下面勾选的每一条会在热点库里标为「剔除」，原因作为一条人工判例追加到共用的校准规则，并推送到 GitHub。Grok、Antigravity、WorkBuddy 下一轮采集前会读到，同类内容会少推。推送后要撤销得去热点库改规则，所以原因请写成以后也适用的一句话。</p>
    <ol class="ibx-fb-list">${data.items.map((it) => `<li data-key="${esc(it.key)}">
      <label class="ibx-fb-row"><input type="checkbox" checked><span class="ibx-fb-title">${esc(it.title)}</span></label>
      <p class="ibx-fb-meta"><span class="num">${md(it.date)}</span><span>${esc(it.category)}</span><span>采集端预评 <span class="num">${Number(it.ai_stars || 0).toFixed(1)}</span> 星</span><span>${it.ids.length} 条入库记录</span></p>
      <input type="text" class="ibx-fb-reason" maxlength="200" value="${esc(it.reason)}" aria-label="原因">
    </li>`).join("")}</ol>
    <p class="field-error" data-fb-err role="alert" hidden></p>
    <div class="ibx-fb-foot"><button type="button" class="btn" data-fb-cancel>先不回写</button><button type="button" class="btn primary" data-fb-go></button></div>`;
  const go = body.querySelector("[data-fb-go]");
  const err = body.querySelector("[data-fb-err]");
  const picked = () => [...body.querySelectorAll(".ibx-fb-list li")].filter((li) => li.querySelector("input[type=checkbox]").checked);
  const paint = () => {
    const n = picked().length;
    go.textContent = n ? `回写并推送 ${n} 条` : "没有勾选";
    go.disabled = !n;
  };
  paint();
  body.querySelector(".ibx-fb-list").addEventListener("change", paint);
  body.querySelector("[data-fb-cancel]").addEventListener("click", () => dlg.close());
  go.addEventListener("click", async () => {
    const items = picked().map((li) => ({ key: li.dataset.key, reason: li.querySelector(".ibx-fb-reason").value.trim() }));
    if (items.some((i) => !i.reason)) {
      err.textContent = "勾选的每一条都要有一句原因。";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    go.disabled = true;
    go.textContent = "正在回写并推送…";
    let out;
    try {
      out = await send("radar/feedback", { items });
    } catch (e) {
      err.textContent = `没有回写成功：${e.message}`;
      err.hidden = false;
      paint();
      return;
    }
    onDone(out.left.length);
    body.innerHTML = `<p>${out.done.length ? `已回写并推送 ${out.done.length} 条。` : "这次没有回写任何一条。"}${out.failed ? "" : "采集端下一轮开始按这些判例筛。"}</p>
      ${out.failed ? `<p class="error">停在「${esc(out.failed.title)}」：${esc(out.failed.error)}。这一条和后面的还没回写，处理后可以再点一次。</p>` : ""}
      ${out.left.length && !out.failed ? `<p class="muted small">还有 ${out.left.length} 条没勾选的留在清单里。</p>` : ""}
      <div class="ibx-fb-foot"><button type="button" class="btn primary" data-fb-cancel>好</button></div>`;
    body.querySelector("[data-fb-cancel]").addEventListener("click", () => dlg.close());
  });
}
