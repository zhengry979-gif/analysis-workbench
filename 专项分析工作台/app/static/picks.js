// 专项分析工作台｜周报选稿台：从本期信息库条目、盖了「周报」章的线索和手动加的候选里，
// 给每个赛道选最多 4 条（深度／快讯）。保存只记在本机；「回填信息库」先看差异，确认后才写文件。
import { api, send, esc, toast } from "./util.js";

const num = (v) => `<span class="num">${esc(v)}</span>`;
const md = (iso) => `${+iso.slice(5, 7)}.${iso.slice(8, 10)}`;
const short = (t) => String(t || "").split(/[：:]/)[0];

// 差异预览：信息库入库和回填共用
export function diffHtml(lines) {
  if (!lines?.length) return '<p class="ib-same">和信息库里现在写的一样，没有要改的。</p>';
  return `<pre class="ib-diff" tabindex="0" aria-label="写入前后的差异">${lines.slice(2).map((l) => {
    const c = l.startsWith("@@") ? "at" : l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : "ctx";
    return `<span class="is-${c}">${esc(c === "at" ? "……" : l.length > 420 ? `${l.slice(0, 420)}…` : l) || " "}</span>`;
  }).join("")}</pre>`;
}

// 总览右栏的「本期周报选稿」：选过就显示选定结果，没选过显示盖了「周报」章的候选
export function slotsHomeHtml(p, radar) {
  // 总览只用方框说话：每栏 4 个名额，一条占一格（悬停看标题），超出 4 条的在右边另加红格。不把标题写出来。
  // 还没在选稿台保存时，格子来自线索里盖了「周报」的条目：浅色＝候选，实心＝定了快讯（快讯必进周报）；
  // 这时鼠标移到格子上出现叉，点一下撤回这条线索的去向（它会回到 Inbox）。选稿台保存过之后以保存的为准，改动去选稿台。
  const saved = p && p.saved_at;
  const flash = new Set((radar?.flashes || []).map((f) => f.key));
  const X = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6"/></svg>';
  const box = (g, over) => {
    const t = esc(short(g.title));
    if (saved) return `<i class="${over ? "is-over" : "is-on"}" title="${over ? "超出名额" : "已选"}：${t}"></i>`;
    const firm = flash.has(g.key);
    const word = over ? "超出名额" : firm ? "快讯，进周报" : "候选";
    return `<button type="button" class="rd-box ${over ? "is-over" : firm ? "is-on" : "is-cand"}" data-pick-rm="${esc(g.key)}" title="${word}：${t}（点一下移除）" aria-label="移除${word}：${t}">${X}</button>`;
  };
  const row = (cat) => {
    const got = saved ? p.items.filter((i) => i.type && i.column === cat) : (radar?.picked?.[cat] || []);
    const boxes = [0, 1, 2, 3].map((i) => (got[i] ? box(got[i], false) : "<i></i>")).join("");
    const over = got.slice(4, 12).map((g) => box(g, true)).join("");
    const text = !got.length ? "还没有候选"
      : `${saved ? `已选 ${got.length} 条` : `${got.length} 条候选`}${got.length > 4 ? `，超 ${got.length - 4} 条` : ""}`;
    return `<div class="rd-slot${got.length > 4 ? " is-over" : ""}"><div class="rd-slot-top"><strong>${cat}</strong><span class="rd-boxes" role="group" aria-label="${cat}：${text}">${boxes}${over ? `<span class="rd-boxes-gap"></span>${over}` : ""}</span><span>${text}</span></div></div>`;
  };
  return `<div class="rd-slots">${row("AI 游戏引擎")}${row("AI 游戏")}</div>`;
}

export async function renderPicks(app, { no } = {}) {
  document.title = "周报选稿｜一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await api(`infobase/picks${no ? `?no=${encodeURIComponent(no)}` : ""}`);
  } catch (e) {
    app.innerHTML = `<p class="error">选稿台没加载出来：${esc(e.message)}</p>`;
    return;
  }
  const st = { dirty: false, plan: null, busy: false };
  const count = (col) => data.items.filter((i) => i.column === col && i.type).length;

  const itemHtml = (i) => {
    const full = !i.type && count(i.column) >= data.max;
    const seg = ["深度", "快讯", ""].map((t) => `<button type="button" class="pk-opt${i.type === t ? " is-on" : ""}" data-pick="${esc(i.id)}" data-type="${t}" aria-pressed="${i.type === t}" ${full && t ? "disabled" : ""}>${t || "不选"}</button>`).join("");
    return `<li class="pk-item${i.type ? " is-picked" : ""}">
      <div class="pk-item-main"><span class="pk-title">${esc(i.title)}</span>
        <span class="pk-note">${esc(i.origin)}　${esc(i.note)}${i.event_id ? `　<a href="#/f/${esc(i.event_id)}">看这条快讯</a>` : ""}</span></div>
      <div class="pk-seg" role="group" aria-label="${esc(short(i.title))}进周报的形式">${seg}</div>
      ${i.id.startsWith("manual:") ? `<button type="button" class="rd-link" data-drop="${esc(i.id)}">拿掉</button>` : ""}</li>`;
  };
  const colHtml = (col) => {
    const items = data.items.filter((i) => i.column === col);
    const n = count(col);
    const boxes = Array.from({ length: data.max }, (_, k) => `<i class="${k < n ? "is-on" : ""}"></i>`).join("");
    return `<section class="pk-col" aria-label="${col}">
      <header class="pk-col-head"><h2>${col}</h2><span class="rd-boxes" aria-hidden="true">${boxes}</span>
        <span>${n >= data.max ? `已选满 ${data.max} 条` : `已选 ${num(n)} 条，还能进 ${num(data.max - n)} 条`}</span></header>
      ${items.length ? `<ul class="pk-list">${items.map(itemHtml).join("")}</ul>` : '<p class="hb-clear">这个赛道本期还没有候选。快讯入库，或在线索页盖「周报」章，就会出现在这里。</p>'}
      <form class="pk-add" data-add="${col}"><input type="text" name="title" placeholder="加一条不在上面的，例如某篇敏捷分析的标题" aria-label="给${col}手动加一条候选" autocomplete="off"><button type="submit" class="btn">加进候选</button></form>
    </section>`;
  };
  const paint = () => {
    const picked = data.items.filter((i) => i.type).length;
    app.innerHTML = `
      <div class="pk" data-module="picks" data-module-label="周报选稿" data-source="app/static/picks.js#renderPicks">
        <header class="pl-head">
          <div class="pl-head-main">
            <h1>第 ${num(data.issue)} 期周报选稿</h1>
            <p class="pl-lede">${num(md(data.start))} 至 ${num(md(data.end))} 这一周。每个赛道深度和快讯合计最多 ${data.max} 条。${data.file_exists ? "" : "这一期的信息库文件还没有，第一条快讯入库时会建。"}</p>
          </div>
          <nav class="pk-nav" aria-label="换一期">${data.prev ? `<a class="btn" href="#/p/weekly/pick?no=${data.prev}">上一期</a>` : ""}${data.next ? `<a class="btn" href="#/p/weekly/pick?no=${data.next}">下一期</a>` : ""}<a class="btn" href="#/p/weekly">周报列表</a></nav>
        </header>
        <div class="pk-cols">${data.columns.map(colHtml).join("")}</div>
        <footer class="pk-foot">
          <span>${st.dirty ? "有改动还没保存。" : data.saved_at ? `上次保存 ${num(data.saved_at.slice(5, 16).replace("T", " "))}，共 ${num(picked)} 条。` : "还没保存过选稿。"}</span>
          <span class="rd-spacer"></span>
          <button type="button" class="btn primary" data-save ${st.busy || !st.dirty ? "disabled" : ""}>保存选稿</button>
          <button type="button" class="btn" data-plan ${st.busy || st.dirty || !data.saved_at || !data.file_exists ? "disabled" : ""}>回填信息库</button>
        </footer>
        ${st.plan ? `<section class="ib-plan" aria-label="回填预览">
          <h2>回填会这样改 ${esc(st.plan.file)}</h2>
          ${diffHtml(st.plan.changed ? st.plan.diff : [])}
          ${st.plan.changed ? `<div class="ib-plan-act"><span>写入前会把现在的文件另存一份。</span><span class="rd-spacer"></span><button type="button" class="btn primary" data-apply ${st.busy ? "disabled" : ""}>确认写入信息库</button><button type="button" class="btn" data-cancel>先不写</button></div>` : ""}
        </section>` : `<p class="rd-rail-note">保存只记在工作台里。点「回填信息库」会先给你看要改的地方，确认后才把「入选第 ${data.issue} 期」写进信息库。只回填本期和上一期。</p>`}
      </div>`;
  };
  const call = async (fn) => {
    st.busy = true;
    paint();
    try {
      await fn();
    } catch (e) {
      toast(e.message, "error");
    } finally {
      st.busy = false;
      paint();
    }
  };

  app.onclick = (e) => {
    if (!app.querySelector(".pk")) return;
    const t = e.target.closest("[data-pick],[data-drop],[data-save],[data-plan],[data-apply],[data-cancel]");
    if (!t) return;
    if (t.dataset.pick) {
      const it = data.items.find((i) => i.id === t.dataset.pick);
      if (!it || it.type === t.dataset.type) return;
      it.type = t.dataset.type;
      st.dirty = true;
      st.plan = null;
      return paint();
    }
    if (t.dataset.drop) {
      data.items = data.items.filter((i) => i.id !== t.dataset.drop);
      st.dirty = true;
      st.plan = null;
      return paint();
    }
    if (t.hasAttribute("data-cancel")) {
      st.plan = null;
      return paint();
    }
    if (t.hasAttribute("data-save")) {
      return call(async () => {
        // 手动加的候选只有选中了才会留下
        data = await send("infobase/picks/save", { no: data.issue, items: data.items.filter((i) => i.type) });
        st.dirty = false;
        toast("选稿已保存", "ok");
      });
    }
    if (t.hasAttribute("data-plan")) {
      return call(async () => {
        st.plan = await send("infobase/backfill/plan", { no: data.issue });
      });
    }
    if (t.hasAttribute("data-apply")) {
      return call(async () => {
        await send("infobase/backfill/apply", { no: data.issue, base_sha: st.plan.base_sha });
        st.plan = null;
        data = await api(`infobase/picks?no=${data.issue}`);
        toast("已回填信息库", "ok");
      });
    }
  };
  app.onsubmit = (e) => {
    const f = e.target.closest("[data-add]");
    if (!f) return;
    e.preventDefault();
    const title = f.elements.title.value.replace(/\s+/g, " ").trim();
    if (!title) return;
    if (data.items.some((i) => i.title === title)) return toast("候选里已经有这一条了", "error");
    const col = f.dataset.add;
    data.items.push({ id: `manual:${Date.now().toString(36)}`, title, column: col, origin: "你加的", note: "手动加的候选", event_id: null, type: count(col) < data.max ? "快讯" : "" });
    st.dirty = true;
    st.plan = null;
    paint();
  };
  paint();
}
