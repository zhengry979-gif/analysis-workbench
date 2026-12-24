// 专项分析工作台｜每周一游审稿（#/g/<期次 id>/review?n=轮次&p=页码&cmp=1）
// 逐页看实习生交来的一轮演示稿：点画面任意处记一条讨论要点（图钉），也可记整页、整体要点；
// 可和上一轮同一页并排对比，逐条勾上一轮的要点改了没有。修改意见由本人当面讨论：要点只给自己看，工作台不生成意见单、不发消息。
// 「讨论完了」记下这一轮已讨论、等下一轮；「通过」即交付（本人 12-21 定）：记下通过并写交付记录，期次显示已交付。
// 审稿页自己写的交付记录可以「重新打开」撤回。
// 演示稿仍由只读的演示稿端口提供（与工作台不同源），这里只在 iframe 上盖一层透明点选层，不碰稿件内容。
// 版式（2026-12-21）：演示稿按「窗口剩余高度」和「宽度」两头取小来定大小，右侧要点栏吃掉剩下的宽度，页列表改成演示稿下方一排页签，
// 一屏放下画面、页签和要点，不留大块空白。页面文案不在审稿页显示（本人 12-21 定）。
// 数据接口：GET/POST /api/weekly-game/<id>/review（app/wg_review.py）。
import { api, send, esc, toast } from "./util.js";

const fmtAt = (s) => (s ? s.replace("T", " ").slice(0, 16) : "");
const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const mark = (i) => CIRCLED[i] || `(${i + 1})`;

function frameUrl(port, id, rel) {
  if (!port || !rel) return "";
  const [path, query] = rel.split("?");
  return `http://${location.hostname}:${port}/wg/${id}/${path.split("/").map(encodeURIComponent).join("/")}${query ? `?${query}` : ""}`;
}

let keyHandler = null;
let resizeObs = null;
let fitHandler = null;
let msgHandler = null;

export async function renderWgReview(app, id, { n, p, cmp } = {}) {
  app.innerHTML = '<p class="loading">加载中…</p>';
  let S;
  const load = async (rn) => {
    S = await api(`weekly-game/${id}/review${rn ? `?n=${rn}` : ""}`);
  };
  try {
    await load(Number(n) || 0);
  } catch (e) {
    app.innerHTML = `<p class="error">${e.status === 404 ? "没找到这一期或这一轮，目录可能改过名。" : esc(e.message)} <a href="#/g/${esc(id)}">回到这一期</a></p>`;
    return;
  }
  const ui = {
    page: Math.min(Math.max(1, Number(p) || 1), Math.max(1, S.pages.length)),
    cmp: cmp === "1",
    tab: "page", // page 本页 / all 全部
    draft: null, // {x, y, quote}
    focus: null,
  };
  const I = S.issue;
  document.title = `审稿 第 ${I.issue} 期 ${I.name}｜每周一游`;

  const href = (o = {}) => {
    const q = new URLSearchParams({ n: o.n ?? S.round.n });
    if ((o.p ?? ui.page) > 1) q.set("p", o.p ?? ui.page);
    if (o.cmp ?? ui.cmp) q.set("cmp", "1");
    return `#/g/${id}/review?${q}`;
  };
  const syncUrl = () => history.replaceState(null, "", href());

  const pageComments = (no) => S.comments.filter((c) => c.page === no && !c.doc);
  const pinsOf = (no) => pageComments(no).filter((c) => c.x != null).sort((a, b) => a.y - b.y || a.x - b.x);

  // ------------------------------------------------------------ 骨架
  const R = S.round;
  const prevN = S.prev?.n;
  const actions = () => {
    const b = [];
    if (prevN && S.round.has_deck) b.push(`<button type="button" class="btn${ui.cmp ? " is-on" : ""}" id="wr-cmp" aria-pressed="${ui.cmp}">对比第 ${prevN} 轮</button>`);
    if (S.editable) {
      b.push(`<button type="button" class="btn" id="wr-return">讨论完了，等下一轮</button>`);
      b.push(`<button type="button" class="btn primary" id="wr-approve">通过</button>`);
    } else if (S.latest && !S.delivered) {
      if (R.status === "approved") b.push(`<button type="button" class="btn primary" id="wr-deliver">标记已交付</button>`);
      b.push(`<button type="button" class="btn" id="wr-reopen">重新打开</button>`);
    } else if (S.latest && S.undo_deliver) {
      b.push(`<button type="button" class="btn" id="wr-reopen">重新打开</button>`);
    }
    return b.join("");
  };
  const roundsNav = () => `
        ${S.rounds.map((x) => `<a href="${href({ n: x.n, p: 1 })}" class="${x.n === R.n ? "active" : ""}"${x.n === R.n ? ' aria-current="page"' : ""}>第 ${x.n} 轮<small class="wr-rs is-${x.status}">${esc(x.status_label)}</small></a>`).join("")}
        <span class="wg-meta">收于 ${esc(fmtAt(R.at))}${R.source ? `，${esc(R.source)}` : ""}${R.note ? `，${esc(R.note)}` : ""}</span>`;
  const statusLine = () => {
    if (S.delivered) return R.status === "approved" && S.latest ? `${fmtAt(R.decided_at)} 已通过，这一期已交付。` : "这一期已交付，审稿记录只读。";
    if (R.status === "returned") return `${fmtAt(R.decided_at)} 已讨论${S.latest ? "，等实习生交下一轮" : ""}。`;
    if (R.status === "approved") return `${fmtAt(R.decided_at)} 已通过${S.latest ? "，交付后点「标记已交付」" : ""}。`;
    if (!S.latest) return "这一轮之后已有新稿，只读。";
    return "";
  };

  app.innerHTML = `
    <div class="wr" data-module="weekly-game-review" data-module-label="每周一游审稿" data-source="app/static/wg-review.js#renderWgReview">
      <header class="wg-head">
        <div class="wg-head-main">
          <p class="wg-crumb"><a href="#/g">每周一游</a><span aria-hidden="true">/</span><a href="#/g/${esc(id)}">第 ${I.issue} 期</a><span aria-hidden="true">/</span><span>审稿</span></p>
          <h1><span class="num">第 ${I.issue} 期</span> ${esc(I.name)}</h1>
        </div>
        <div class="wg-actions" id="wr-actions">${actions()}</div>
      </header>
      <nav class="wg-versions" aria-label="收稿轮次" id="wr-rounds">${roundsNav()}</nav>
      <p class="wr-status" id="wr-status"${statusLine() ? "" : " hidden"}>${esc(statusLine())}</p>
      ${(R.checks || []).length ? `<ul class="sb-checks" aria-label="收稿检查">${R.checks.map((c) => `<li class="is-${esc(c.level)}"><b>${({ error: "要改", warn: "留意", info: "说明" })[c.level] || ""}</b>${esc(c.text)}</li>`).join("")}</ul>` : ""}
      <div class="wr-body wr-fit" id="wr-body">
        <div class="wr-col">
          <section class="wr-main" aria-label="演示稿" id="wr-main"></section>
          <nav class="wr-strip" aria-label="页" id="wr-pages"></nav>
        </div>
        <aside class="wr-side" aria-label="讨论要点" id="wr-side"></aside>
      </div>
    </div>`;

  // ------------------------------------------------------------ 下：页签（演示稿下方一排）
  const shortTitle = (t) => (t || "").split(/[｜|]/)[0].trim() || "（无标题）";
  const paintPages = () => {
    const el = document.getElementById("wr-pages");
    if (!el) return;
    if (!S.pages.length) {
      el.innerHTML = "";
      return;
    }
    // 一排最多 12 个页签，页数多了折行
    el.style.setProperty("--wr-n", Math.min(S.pages.length, 12));
    el.innerHTML = `<ol>${S.pages.map((pg) => {
      const cnt = pageComments(pg.no).length;
      const chg = pg.changed === null ? "" : pg.changed ? `<em class="wr-chg">有改动</em>` : `<em class="wr-chg is-same">没改</em>`;
      return `<li><a href="${href({ p: pg.no })}" data-page="${pg.no}" class="${pg.no === ui.page ? "active" : ""}"${pg.no === ui.page ? ' aria-current="true"' : ""} title="${esc(pg.title || "")}">
        <span class="wr-pl"><span class="num wr-pno">P${String(pg.no).padStart(2, "0")}</span>${chg}${cnt ? `<b class="wr-cnt" aria-label="${cnt} 条要点">${cnt}</b>` : ""}</span><span class="wr-pt">${esc(shortTitle(pg.title))}</span></a></li>`;
    }).join("")}</ol>`;
  };

  // 演示稿大小：窗口剩余高度（扣掉上方标题区和下方说明、页签）与可用宽度两头取小，交给 CSS 变量
  const fitLayout = () => {
    const body = document.getElementById("wr-body");
    if (!body) return;
    body.classList.toggle("is-cmp", ui.cmp);
    const top = body.getBoundingClientRect().top + scrollY;
    const cap = body.querySelector(".wr-cap");
    const strip = document.getElementById("wr-pages");
    const below = (cap?.offsetHeight || 0) + (strip?.offsetHeight || 0) + 40;
    body.style.setProperty("--wr-top", `${Math.round(top)}px`);
    body.style.setProperty("--wr-below", `${Math.round(below)}px`);
  };

  // ------------------------------------------------------------ 中：演示稿＋图钉
  // 显示整份 index.html 并定位到这一页（pg.view），不用单页 slides/NN.html：词云等排版脚本只在 index 里。
  // 翻页时 iframe 不重载：演示稿端口在 ?wb=review 时加了翻页桥，这里发 {wb:"page", n} 让演示稿自己的 show() 翻；
  // 桥还没就绪（或旧版后台没有桥）就退回换地址重新加载。
  const deckOrigin = S.deck_port ? `http://${location.hostname}:${S.deck_port}` : "";
  const viewUrl = (view, rel) => {
    const u = frameUrl(S.deck_port, id, view || rel);
    return u ? `${u}${u.includes("?") ? "&" : "?"}wb=review` : "";
  };
  const live = {}; // cur / prev → { base, ready }
  let stageKey = "";
  const setFrame = (k, url, no) => {
    const f = document.querySelector(`#wr-main iframe[data-k="${k}"]`);
    if (!f || !url) return;
    const base = url.split("?")[0];
    const st = live[k];
    if (st && st.base === base && st.ready && f.contentWindow) {
      if (st.no !== no) f.contentWindow.postMessage({ wb: "page", n: no }, deckOrigin);
      st.no = no;
      return;
    }
    if (f.getAttribute("src") !== url) {
      live[k] = { base, ready: false, no };
      f.setAttribute("src", url);
    }
  };

  const paintStage = () => {
    const el = document.getElementById("wr-main");
    if (!el) return;
    const pg = S.pages[ui.page - 1];
    if (!pg) {
      el.innerHTML = `<div class="wg-empty"><p>${R.pdf ? "这一轮交的是 PDF，逐页记要点只支持网页演示稿。可以在右侧记整体要点。" : "这一轮没有可逐页查看的网页演示稿。可以在右侧记整体要点。"}</p></div>`;
      stageKey = "";
      return;
    }
    const cur = viewUrl(pg.view, pg.rel);
    const hasPrev = !!(ui.cmp && pg.prev_rel);
    const prev = hasPrev ? viewUrl(pg.prev_view, pg.prev_rel) : "";
    const curLabel = ui.cmp ? `第 ${R.n} 轮 P${String(pg.no).padStart(2, "0")}` : `P${pg.no}`;
    const prevLabel = hasPrev ? `第 ${prevN} 轮 P${String(pg.prev_no).padStart(2, "0")}` : `第 ${prevN} 轮`;
    const key = !S.deck_port ? "none" : ui.cmp ? `cmp-${hasPrev}` : "one";
    if (key !== stageKey || !el.querySelector(".wr-fig, .wg-empty")) {
      const one = (url, label, isCur) => `<figure class="wr-fig">
          ${ui.cmp ? `<figcaption data-cap="${isCur ? "cur" : "prev"}">${esc(label)}</figcaption>` : ""}
          <div class="wr-stage${isCur && S.editable ? " is-editable" : ""}" ${isCur ? 'id="wr-stage"' : ""}>
            <div class="wr-canvas"><iframe data-k="${isCur ? "cur" : "prev"}" src="${esc(url)}" title="${esc(label)}" tabindex="-1"></iframe></div>
            ${isCur ? '<div class="wr-hit" id="wr-hit" aria-hidden="true"></div><div class="wr-pins" id="wr-pins"></div>' : '<div class="wr-pins" id="wr-prev-pins"></div>'}
          </div></figure>`;
      let html = "";
      if (!S.deck_port) {
        html = `<div class="wg-empty"><p>演示稿服务没有启动，站内显示不了网页稿。重启工作台后再试。</p></div>`;
      } else if (ui.cmp) {
        html = `<div class="wr-cmp">${hasPrev ? one(prev, prevLabel, false) : `<figure class="wr-fig"><figcaption>${esc(prevLabel)}</figcaption><div class="wr-stage is-blank"><p>上一轮没有对应的这一页</p></div></figure>`}${one(cur, curLabel, true)}</div>`;
      } else {
        html = one(cur, curLabel, true);
      }
      el.innerHTML = `${html}<div class="wr-cap" id="wr-cap"></div>`;
      stageKey = key;
      for (const k of Object.keys(live)) delete live[k];
      el.querySelectorAll("iframe[data-k]").forEach((f) => { live[f.dataset.k] = { base: f.getAttribute("src").split("?")[0], ready: false, no: f.dataset.k === "cur" ? pg.no : pg.prev_no }; });
      const hit = document.getElementById("wr-hit");
      if (hit && S.editable) {
        hit.addEventListener("click", (e) => {
          const r = hit.getBoundingClientRect();
          ui.draft = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
          ui.tab = "page";
          paintPins();
          paintSide();
          document.getElementById("wr-text")?.focus();
        });
      }
    } else {
      setFrame("cur", cur, pg.no);
      if (hasPrev) setFrame("prev", prev, pg.prev_no);
      const cc = el.querySelector('figcaption[data-cap="cur"]');
      if (cc) cc.textContent = curLabel;
      const pc = el.querySelector('figcaption[data-cap="prev"]');
      if (pc) pc.textContent = prevLabel;
    }
    const cap = document.getElementById("wr-cap");
    if (cap) cap.innerHTML = `
        <p class="wr-cap-title"><span class="num">P${String(pg.no).padStart(2, "0")}</span>${esc(pg.title || "（无标题）")}${pg.changed === false ? `<span class="wr-same">和第 ${prevN} 轮相比没有改动</span>` : ""}</p>
        <p class="wr-cap-hint">${S.editable ? "点画面记一条要点，← → 翻页" : "← → 翻页"}</p>`;
    const pp = document.getElementById("wr-prev-pins");
    if (pp) pp.innerHTML = prevPins(pg);
    fitLayout();
    fitStages();
    paintPins();
  };

  const prevPins = (pg) => {
    const list = (S.prev?.comments || []).filter((c) => c.page === pg.prev_no && c.x != null).sort((a, b) => a.y - b.y || a.x - b.x);
    return list.map((c, i) => `<span class="wr-pin is-prev" style="left:${(c.x * 100).toFixed(2)}%;top:${(c.y * 100).toFixed(2)}%" title="${esc(c.text)}">${mark(i)}</span>`).join("");
  };

  const fitStages = () => {
    document.querySelectorAll(".wr-stage").forEach((st) => {
      const c = st.querySelector(".wr-canvas");
      if (c) c.style.transform = `scale(${st.clientWidth / 1920})`;
    });
  };

  const paintPins = () => {
    const el = document.getElementById("wr-pins");
    if (!el) return;
    const pins = pinsOf(ui.page);
    el.innerHTML = pins.map((c, i) => `<button type="button" class="wr-pin${ui.focus === c.id ? " is-focus" : ""}" style="left:${(c.x * 100).toFixed(2)}%;top:${(c.y * 100).toFixed(2)}%" data-cid="${esc(c.id)}" title="${esc(c.text)}">${mark(i)}</button>`).join("")
      + (ui.draft && ui.draft.x != null ? `<span class="wr-pin is-draft" style="left:${(ui.draft.x * 100).toFixed(2)}%;top:${(ui.draft.y * 100).toFixed(2)}%">+</span>` : "");
    el.querySelectorAll(".wr-pin[data-cid]").forEach((b) => b.addEventListener("click", () => {
      ui.focus = b.dataset.cid;
      ui.tab = "page";
      paintPins();
      paintSide();
      document.querySelector(`.wr-c[data-cid="${CSS.escape(b.dataset.cid)}"]`)?.scrollIntoView({ block: "nearest" });
    }));
  };

  // ------------------------------------------------------------ 右：意见
  const cItem = (c, label, num) => `<li class="wr-c${ui.focus === c.id ? " is-focus" : ""}" data-cid="${esc(c.id)}">
      <div class="wr-c-head">${num ? `<span class="wr-c-no">${num}</span>` : ""}<span class="wr-c-where">${esc(label)}</span>
        ${S.editable ? `<span class="wr-c-ops"><button type="button" class="linkish" data-edit="${esc(c.id)}">改</button><button type="button" class="linkish" data-del="${esc(c.id)}">删</button></span>` : ""}</div>
      ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ""}
      <p>${esc(c.text)}</p></li>`;

  const composer = () => {
    if (!S.editable) return "";
    const d = ui.draft;
    const where = d?.quote ? "文案引用" : d?.x != null ? `P${String(ui.page).padStart(2, "0")} 点选位置` : ui.tab === "page" && S.pages.length ? `P${String(ui.page).padStart(2, "0")} 整页` : "整体";
    return `<form class="wr-compose" id="wr-compose">
      <label for="wr-text">记要点 · ${esc(where)}${d ? ' <button type="button" class="linkish" id="wr-cancel">取消</button>' : ""}</label>
      ${d?.quote ? `<blockquote>${esc(d.quote)}</blockquote>` : ""}
      <textarea id="wr-text" rows="3" maxlength="2000" placeholder="${d?.x != null ? "这个位置要跟实习生说什么" : "要跟实习生说什么，⌘↩ 保存"}"></textarea>
      <div class="wr-compose-foot"><span class="muted small">⌘↩ 保存</span><button type="submit" class="btn primary">记下</button></div>
    </form>`;
  };

  const prevBlock = () => {
    if (!S.prev || !S.prev.comments.length) return "";
    const items = S.prev.comments;
    const open = items.filter((c) => !c.check).length;
    return `<section class="wr-prev">
      <h3>第 ${S.prev.n} 轮讨论过的 <span class="muted">${items.length} 条${open && S.editable ? `，${open} 条没勾` : ""}</span></h3>
      <p class="muted small">逐条看这一轮改了没有，没改的当面再提。</p>
      <ol>${items.map((c) => `<li class="wr-pc" data-cid="${esc(c.id)}">
        <div class="wr-c-head"><span class="wr-c-where">${esc(c.label)}</span>${c.now_page ? `<a href="${href({ p: c.now_page })}" class="linkish">看本轮这页</a>` : ""}
          ${c.page_changed === false ? '<em class="wr-chg is-same">这页没改</em>' : ""}</div>
        ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ""}
        <p>${esc(c.text)}</p>
        <div class="wr-check" role="group" aria-label="这一条改了没有">
          ${["done", "todo"].map((v) => `<button type="button" class="${c.check === v ? "is-on" : ""}" data-check="${v}" ${S.editable ? "" : "disabled"} aria-pressed="${c.check === v}">${v === "done" ? "已改" : "没改"}</button>`).join("")}
        </div></li>`).join("")}</ol></section>`;
  };

  const paintSide = () => {
    const el = document.getElementById("wr-side");
    if (!el) return;
    const here = pageComments(ui.page);
    const pins = pinsOf(ui.page);
    const tabs = [["page", `本页 ${here.length || ""}`], ["all", `全部 ${S.comments.length || ""}`]];
    let body = "";
    if (ui.tab === "page") {
      const list = here.map((c) => cItem(c, c.x != null ? "图钉" : "整页", c.x != null ? mark(pins.indexOf(c)) : ""));
      body = `${composer()}${list.length ? `<ol class="wr-list">${list.join("")}</ol>` : `<p class="wr-none">这一页还没有要点。</p>`}${prevBlock()}`;
    } else {
      const whole = S.comments.filter((c) => !c.page && !c.doc);
      const groups = [];
      if (whole.length) groups.push(`<li class="wr-g"><h4>整体</h4><ol class="wr-list">${whole.map((c) => cItem(c, "整体")).join("")}</ol></li>`);
      for (const pg of S.pages) {
        const cs = pageComments(pg.no);
        if (!cs.length) continue;
        const pp = pinsOf(pg.no);
        groups.push(`<li class="wr-g"><h4><a href="${href({ p: pg.no })}">${esc(cs[0].label)}</a></h4><ol class="wr-list">${cs.map((c) => cItem(c, c.x != null ? "图钉" : "整页", c.x != null ? mark(pp.indexOf(c)) : "")).join("")}</ol></li>`);
      }
      const cc = S.comments.filter((c) => c.doc === "copy");
      if (cc.length) groups.push(`<li class="wr-g"><h4>页面文案</h4><ol class="wr-list">${cc.map((c) => cItem(c, "文案")).join("")}</ol></li>`);
      const saveWhole = ui.draft ? "" : composer();
      body = `${S.editable ? saveWhole : ""}${groups.length ? `<ol class="wr-groups">${groups.join("")}</ol>` : `<p class="wr-none">这一轮还没有要点。</p>`}`;
    }
    el.innerHTML = `<nav class="wg-tabs" aria-label="要点范围">${tabs.map(([k, l]) => `<a href="#" data-tab="${k}" class="${ui.tab === k ? "active" : ""}"${ui.tab === k ? ' aria-current="true"' : ""}>${esc(l.trim())}</a>`).join("")}</nav><div class="wr-side-body">${body}</div>`;
    bindSide(el);
  };

  const bindSide = (el) => {
    el.querySelectorAll("[data-tab]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      ui.tab = a.dataset.tab;
      if (ui.tab !== "page" && ui.draft?.x != null) ui.draft = null;
      paintPins();
      paintSide();
    }));
    el.querySelector("#wr-cancel")?.addEventListener("click", () => { ui.draft = null; paintPins(); paintSide(); });
    const form = el.querySelector("#wr-compose");
    const ta = el.querySelector("#wr-text");
    ta?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
      if (e.key === "Escape" && ui.draft) { ui.draft = null; paintPins(); paintSide(); }
    });
    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return ta.focus();
      const d = ui.draft || {};
      const body = { action: "add", n: R.n, text };
      if (d.quote) body.quote = d.quote;
      else if (ui.tab === "page" && S.pages.length) Object.assign(body, { page: ui.page, x: d.x ?? null, y: d.y ?? null });
      try {
        const res = await send(`weekly-game/${id}/review`, body);
        ui.draft = null;
        ui.focus = res.comment.id;
        await refresh();
      } catch (err) {
        toast(err.message, "bad");
      }
    });
    el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await send(`weekly-game/${id}/review`, { action: "delete", n: R.n, id: b.dataset.del });
        await refresh();
      } catch (err) { toast(err.message, "bad"); }
    }));
    el.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => {
      const li = b.closest(".wr-c");
      const c = S.comments.find((x) => x.id === b.dataset.edit);
      const p = li.querySelector(":scope > p");
      p.outerHTML = `<form class="wr-edit"><textarea rows="3" maxlength="2000">${esc(c.text)}</textarea><div class="wr-compose-foot"><button type="button" class="btn" data-x>取消</button><button type="submit" class="btn primary">保存</button></div></form>`;
      const f = li.querySelector(".wr-edit");
      const t = f.querySelector("textarea");
      t.focus();
      t.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); f.requestSubmit(); } });
      f.querySelector("[data-x]").addEventListener("click", () => paintSide());
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          await send(`weekly-game/${id}/review`, { action: "edit", n: R.n, id: c.id, text: t.value });
          await refresh();
        } catch (err) { toast(err.message, "bad"); }
      });
    }));
    el.querySelectorAll(".wr-c[data-cid]").forEach((li) => li.addEventListener("click", (e) => {
      if (e.target.closest("button,a,form")) return;
      const c = S.comments.find((x) => x.id === li.dataset.cid);
      if (!c) return;
      ui.focus = c.id;
      if (c.page && c.page !== ui.page) return go(c.page);
      paintPins();
      el.querySelectorAll(".wr-c").forEach((x) => x.classList.toggle("is-focus", x === li));
    }));
    el.querySelectorAll(".wr-pc [data-check]").forEach((b) => b.addEventListener("click", async () => {
      const li = b.closest(".wr-pc");
      const c = S.prev.comments.find((x) => x.id === li.dataset.cid);
      const val = c.check === b.dataset.check ? "" : b.dataset.check;
      try {
        await send(`weekly-game/${id}/review`, { action: "check", n: R.n, id: c.id, check: val });
        c.check = val;
        paintSide();
      } catch (err) { toast(err.message, "bad"); }
    }));
  };

  // ------------------------------------------------------------ 动作
  const refresh = async () => {
    const keep = { page: ui.page };
    await load(R.n);
    Object.assign(R, S.round);
    ui.page = Math.min(keep.page, Math.max(1, S.pages.length));
    const act = document.getElementById("wr-actions");
    if (act) { act.innerHTML = actions(); bindActions(); }
    const rn = document.getElementById("wr-rounds");
    if (rn) rn.innerHTML = roundsNav();
    const st = document.getElementById("wr-status");
    if (st) { st.textContent = statusLine(); st.hidden = !statusLine(); }
    paintPages();
    fitLayout();
    paintPins();
    paintSide();
  };

  const go = (no) => {
    if (no < 1 || no > S.pages.length || no === ui.page) return;
    ui.page = no;
    if (ui.draft?.x != null) ui.draft = null;
    syncUrl();
    paintPages();
    paintStage();
    paintSide();
    document.querySelector(`#wr-pages a[data-page="${no}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const confirmBox = (title, html, okText) => new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "wb-dialog";
    d.innerHTML = `<form method="dialog"><div class="dlg-head"><h3>${esc(title)}</h3></div><div class="dlg-body">${html}</div>
      <div class="dlg-foot"><button value="no" class="btn">取消</button><button value="yes" class="btn primary">${esc(okText)}</button></div></form>`;
    document.body.appendChild(d);
    d.addEventListener("close", () => { resolve(d.returnValue === "yes"); d.remove(); });
    d.showModal();
  });

  const bindActions = () => {
    document.getElementById("wr-cmp")?.addEventListener("click", () => {
      ui.cmp = !ui.cmp;
      syncUrl();
      document.getElementById("wr-actions").innerHTML = actions();
      bindActions();
      paintStage();
    });
    document.getElementById("wr-return")?.addEventListener("click", async () => {
      const todo = S.prev ? S.prev.comments.filter((c) => c.check === "todo").length : 0;
      const ok = await confirmBox(`第 ${R.n} 轮讨论完了`, `
        <p>本轮要点 <b class="num">${S.comments.length}</b> 条${S.prev ? `，第 ${S.prev.n} 轮没改的 <b class="num">${todo}</b> 条` : ""}。</p>
        <p class="muted small">记下这一轮已当面讨论，期次显示「已讨论，等修改稿」。要点只留在工作台里，不会发给实习生。之后要补记先点「重新打开」。</p>`, "讨论完了");
      if (!ok) return;
      try {
        await send(`weekly-game/${id}/review`, { action: "return", n: R.n });
        await refresh();
        toast(`第 ${R.n} 轮已标为讨论过`, "ok");
      } catch (err) { toast(err.message, "bad"); }
    });
    document.getElementById("wr-approve")?.addEventListener("click", async () => {
      const unchecked = S.prev ? S.prev.comments.filter((c) => !c.check).length : 0;
      const ok = await confirmBox(`第 ${R.n} 轮通过`, `
        ${S.comments.length ? `<p class="wr-warn">这一轮还记着 ${S.comments.length} 条要点，确认都已解决再通过。</p>` : ""}
        ${unchecked ? `<p class="wr-warn">第 ${S.prev.n} 轮还有 ${unchecked} 条没勾改没改。</p>` : ""}
        <p>记下这一轮通过，这一期同时显示「已交付」（在本期 <code>90_本期交付/</code> 写一份交付记录，以第 ${R.n} 轮为准）。点错了可以「重新打开」撤回。</p>`, "通过");
      if (!ok) return;
      try {
        await send(`weekly-game/${id}/review`, { action: "approve", n: R.n });
        await refresh();
        toast(`第 ${R.n} 轮已通过，这一期已交付`, "ok");
      } catch (err) { toast(err.message, "bad"); }
    });
    document.getElementById("wr-reopen")?.addEventListener("click", async () => {
      if (S.delivered && !(await confirmBox(`重新打开第 ${R.n} 轮`, "<p>撤回这一期的交付记录，回到「待审」，可以继续记要点。</p>", "重新打开"))) return;
      try {
        await send(`weekly-game/${id}/review`, { action: "reopen", n: R.n });
        await refresh();
        toast(`第 ${R.n} 轮已重新打开，可以继续记要点`, "ok");
      } catch (err) { toast(err.message, "bad"); }
    });
    document.getElementById("wr-deliver")?.addEventListener("click", async () => {
      const ok = await confirmBox("标记已交付", `<p>在本期 <code>90_本期交付/</code> 新建交付记录，注明以第 ${R.n} 轮收稿为准。之后这一期显示「已交付」，审稿记录只读。</p>`, "标记已交付");
      if (!ok) return;
      try {
        await send(`weekly-game/${id}/review`, { action: "deliver", n: R.n });
        await refresh();
        toast("已标记交付", "ok");
      } catch (err) { toast(err.message, "bad"); }
    });
  };

  paintPages();
  paintStage();
  paintSide();
  bindActions();

  // 本轮内换页（页签、「看本轮这页」、全部要点里的页标题）不走路由重绘整页，只换演示稿那一页
  app.querySelector(".wr")?.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    const h = a.getAttribute("href");
    if (!h.startsWith(`#/g/${id}/review?`)) return;
    const q = new URLSearchParams(h.split("?")[1]);
    if (Number(q.get("n")) !== R.n || (q.get("cmp") === "1") !== ui.cmp) return;
    e.preventDefault();
    go(Number(q.get("p")) || 1);
  });

  // 键盘翻页（输入框里不翻）；窗口变化时重算演示稿缩放
  if (keyHandler) removeEventListener("keydown", keyHandler);
  keyHandler = (e) => {
    if (!document.getElementById("wr-main")) { removeEventListener("keydown", keyHandler); keyHandler = null; return; }
    if (e.target.closest?.("input,textarea,select,[contenteditable]") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector("dialog[open]")) return;
    if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "PageDown") { e.preventDefault(); go(ui.page + 1); }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp" || e.key === "PageUp") { e.preventDefault(); go(ui.page - 1); }
  };
  addEventListener("keydown", keyHandler);
  resizeObs?.disconnect();
  resizeObs = new ResizeObserver(fitStages);
  resizeObs.observe(document.getElementById("wr-main"));
  if (msgHandler) removeEventListener("message", msgHandler);
  msgHandler = (e) => {
    if (!document.getElementById("wr-main")) { removeEventListener("message", msgHandler); msgHandler = null; return; }
    if (e.origin !== deckOrigin || !e.data || e.data.wb !== "ready") return;
    const f = [...document.querySelectorAll("#wr-main iframe[data-k]")].find((x) => x.contentWindow === e.source);
    const st = f && live[f.dataset.k];
    if (!st) return;
    st.ready = !!e.data.fn;
    // 加载期间又翻过页：桥一就绪就补翻到要看的那页
    const want = f.dataset.k === "cur" ? ui.page : S.pages[ui.page - 1]?.prev_no;
    const loaded = Number(new URL(f.src).searchParams.get("page")) || 0;
    st.no = loaded;
    if (st.ready && want && want !== loaded) { f.contentWindow.postMessage({ wb: "page", n: want }, deckOrigin); st.no = want; }
  };
  addEventListener("message", msgHandler);
  if (fitHandler) removeEventListener("resize", fitHandler);
  fitHandler = () => {
    if (!document.getElementById("wr-body")) { removeEventListener("resize", fitHandler); fitHandler = null; return; }
    fitLayout();
  };
  addEventListener("resize", fitHandler);
}
