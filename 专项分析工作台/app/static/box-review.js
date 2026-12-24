// 专项分析工作台｜周报、月报审稿（#/s/<收稿 id>?n=轮次&cmp=1）
// 实习生经交稿箱（Google Drive 共享文件夹）交来的 md 稿，工作台每分钟扫一次、交完就收进 周报|月报/收稿/。
// 这一页看某一轮：正文按稿件版式显示，和上一轮相比改过的段落左边有一道线，「看改动」逐处列出删改；
// 选中一段文字记讨论要点，也可记整体要点；上一轮讨论过的要点逐条勾「已改／没改」。
// 修改意见由本人当面讨论：要点只给自己看，不写回交稿箱、不发消息。「通过」把这一轮复制成正式稿，之后到稿件页改和定稿。
// 稿子是别人写的：正文在这里再过一道白名单清洗（去脚本、内嵌页、事件属性），图片只从演示稿端口（另一个源）取收稿目录里的图，网页图片不加载。
// 数据接口：GET/POST /api/submit-box/<id>（app/submit_box.py）。
import { api, send, esc, toast } from "./util.js";

const fmtAt = (s) => (s ? s.replace("T", " ").slice(0, 16) : "");
const KIND_HOME = { weekly: ["周报", "#/p/weekly"], monthly: ["月报", "#/p/monthly"] };

// ---------------------------------------------------------------- 清洗
const DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "FRAME", "FRAMESET", "OBJECT", "EMBED", "LINK", "META", "BASE", "FORM", "INPUT", "BUTTON", "TEXTAREA", "SELECT", "OPTION", "NOSCRIPT", "TEMPLATE", "SVG", "MATH", "VIDEO", "AUDIO", "SOURCE", "TRACK", "CANVAS", "DIALOG", "PORTAL"]);
const KEEP_ATTR = new Set(["class", "id", "href", "src", "alt", "title", "colspan", "rowspan", "align", "start", "type", "open", "data-src-start", "data-src-end", "data-callout", "data-lang", "width", "height", "loading", "lang", "dir"]);
const SAFE_STYLE = /^\s*(color|background-color|text-align|font-weight|font-style|text-decoration)\s*:\s*[#\w(),.%\s-]+;?\s*$/i;

function clean(html, assetPrefix) {
  const t = document.createElement("template");
  t.innerHTML = html;
  const walk = (node) => {
    for (const el of [...node.children]) {
      if (DROP.has(el.tagName.toUpperCase())) { el.remove(); continue; }
      for (const a of [...el.attributes]) {
        const n = a.name.toLowerCase();
        if (n === "style") { if (!SAFE_STYLE.test(a.value)) el.removeAttribute(a.name); continue; }
        if (!KEEP_ATTR.has(n)) { el.removeAttribute(a.name); continue; }
        if ((n === "href" || n === "src") && /^\s*(javascript|vbscript|data):/i.test(a.value)) el.removeAttribute(a.name);
      }
      if (el.tagName === "IMG") {
        const src = el.getAttribute("src") || "";
        if (!assetPrefix || !src.startsWith(assetPrefix)) {
          const span = document.createElement("span");
          span.className = "sb-noimg";
          span.textContent = /^https?:/i.test(src) ? `网页图片，没加载：${src.slice(0, 80)}` : `图片没加载：${(el.getAttribute("alt") || src).slice(0, 80)}`;
          el.replaceWith(span);
          continue;
        }
        el.setAttribute("loading", "lazy");
      }
      if (el.tagName === "A") {
        el.setAttribute("target", "_blank");
        el.setAttribute("rel", "noopener noreferrer");
      }
      walk(el);
    }
  };
  walk(t.content);
  return t.innerHTML;
}

let keyHandler = null;

export async function renderBoxReview(app, id, { n, cmp } = {}) {
  app.innerHTML = '<p class="loading">加载中…</p>';
  let S;
  const load = async (rn) => {
    S = await api(`submit-box/${id}${rn ? `?n=${rn}` : ""}`);
  };
  try {
    await load(Number(n) || 0);
  } catch (e) {
    app.innerHTML = `<p class="error">${e.status === 404 ? "没找到这一期的收稿，目录可能改过名。" : esc(e.message)} <a href="#/">回到总览</a></p>`;
    return;
  }
  const ui = { cmp: cmp === "1" && !!S.prev, draft: null, focus: null, tab: "this" };
  const I = S.item;
  const [homeLabel, homeHref] = KIND_HOME[I.kind];
  document.title = `审稿 ${I.label}｜${homeLabel}`;
  const assetPrefix = S.deck_port ? `http://${location.hostname}:${S.deck_port}/sb/${id}/` : "";

  const href = (o = {}) => {
    const q = new URLSearchParams({ n: o.n ?? S.round.n });
    if (o.cmp ?? ui.cmp) q.set("cmp", "1");
    return `#/s/${id}?${q}`;
  };
  const syncUrl = () => history.replaceState(null, "", href());

  const actions = () => {
    const R = S.round;
    const b = [];
    if (S.prev) b.push(`<button type="button" class="btn${ui.cmp ? " is-on" : ""}" id="sb-cmp" aria-pressed="${ui.cmp}">看改动（比第 ${S.prev.n} 轮）</button>`);
    if (S.promoted) {
      b.push(`<a class="btn primary" href="#/r/${esc(S.promoted.pid)}">去稿件页</a>`);
    } else if (S.editable) {
      b.push(`<button type="button" class="btn" id="sb-return">讨论完了，等下一轮</button>`);
      b.push(`<button type="button" class="btn primary" id="sb-approve">通过，转为正式稿</button>`);
    } else if (S.latest) {
      b.push(`<button type="button" class="btn" id="sb-reopen">重新打开</button>`);
    }
    return b.join("");
  };
  const statusLine = () => {
    const R = S.round;
    if (S.promoted) return `${fmtAt(S.promoted.at)} 第 ${S.promoted.round} 轮已通过，转成正式稿 ${S.promoted.file}，之后在稿件页改和定稿。审稿记录只读。`;
    if (R.status === "returned") return `${fmtAt(R.decided_at)} 已讨论${S.latest ? "，等实习生交下一轮" : ""}。`;
    if (!S.latest) return "这一轮之后已有新稿，只读。";
    if (I.official_exists) return `注意：${I.official} 已经有了，「通过」不会覆盖它，要先把它改名或移走。`;
    return "";
  };
  const checksHtml = () => {
    if (!S.checks.length) return "";
    const lv = { error: "要改", warn: "留意", info: "说明" };
    return `<ul class="sb-checks" aria-label="收稿检查">${S.checks.map((c) => `<li class="is-${esc(c.level)}"><b>${lv[c.level] || ""}</b>${esc(c.text)}</li>`).join("")}</ul>`;
  };
  const roundMeta = (R) => [R.submitted_at ? `交于 ${fmtAt(R.submitted_at)}` : "", `收于 ${fmtAt(R.at)}`, R.submitter, R.note].filter(Boolean).join("，");

  const paintShell = () => {
    const R = S.round;
    app.innerHTML = `
    <div class="wr sb" data-module="box-review" data-module-label="周报月报审稿" data-source="app/static/box-review.js#renderBoxReview">
      <header class="wg-head">
        <div class="wg-head-main">
          <p class="wg-crumb"><a href="${homeHref}">${homeLabel}</a><span aria-hidden="true">/</span><span>${esc(I.label)}</span><span aria-hidden="true">/</span><span>审稿</span></p>
          <h1>${esc(I.label)}<small class="sb-file">${esc(R.md || "（没有正文 md）")}</small></h1>
        </div>
        <div class="wg-actions" id="sb-actions">${actions()}</div>
      </header>
      <nav class="wg-versions" aria-label="收稿轮次">
        ${S.rounds.map((x) => `<a href="${href({ n: x.n, cmp: false })}" class="${x.n === R.n ? "active" : ""}"${x.n === R.n ? ' aria-current="page"' : ""}>第 ${x.n} 轮<small class="wr-rs is-${x.status}">${esc(x.status_label)}</small></a>`).join("")}
        <span class="wg-meta">${esc(roundMeta(R))}</span>
      </nav>
      <p class="wr-status" id="sb-status"${statusLine() ? "" : " hidden"}>${esc(statusLine())}</p>
      ${checksHtml()}
      <div class="wr-body sb-body">
        <nav class="sb-toc" aria-label="目录" id="sb-toc"></nav>
        <section class="sb-main" aria-label="正文" id="sb-main"></section>
        <aside class="wr-side" aria-label="讨论要点" id="sb-side"></aside>
      </div>
    </div>`;
    bindActions();
  };

  // ------------------------------------------------------------ 左：目录
  const paintToc = () => {
    const el = document.getElementById("sb-toc");
    if (!el) return;
    const hs = (S.headings || []).filter((h) => h.level >= 2 && h.level <= 3);
    const changed = new Set(S.diff?.changed || []);
    const ends = hs.map((h, i) => (hs[i + 1] ? hs[i + 1].line - 1 : Infinity));
    el.innerHTML = hs.length ? `<ol>${hs.map((h, i) => {
      let chg = false;
      if (S.diff) for (const ln of changed) if (ln >= h.line && ln <= ends[i]) { chg = true; break; }
      const cnt = S.comments.filter((c) => c.line >= h.line && c.line <= ends[i]).length;
      return `<li class="lv${h.level}"><a href="#" data-line="${h.line}"><span class="sb-tt">${esc(h.text)}</span>${chg && !ui.cmp ? '<em class="wr-chg">有改动</em>' : ""}${cnt ? `<b class="wr-cnt">${cnt}</b>` : ""}</a></li>`;
    }).join("")}</ol>` : '<p class="muted small">正文没有二、三级标题。</p>';
    el.querySelectorAll("[data-line]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      if (ui.cmp) { ui.cmp = false; syncUrl(); repaintAll(); }
      scrollToLine(Number(a.dataset.line));
    }));
  };

  // ------------------------------------------------------------ 中：正文 / 改动
  const blockOf = (line) => {
    const els = [...document.querySelectorAll("#sb-doc [data-src-start]")];
    let best = null;
    for (const b of els) {
      const s = Number(b.dataset.srcStart), e = Number(b.dataset.srcEnd || s);
      if (line >= s && line <= e && (!best || e - s <= Number(best.dataset.srcEnd) - Number(best.dataset.srcStart))) best = b;
    }
    return best;
  };
  const scrollToLine = (line, flash) => {
    const b = blockOf(line);
    if (!b) return;
    b.scrollIntoView({ block: "center" });
    if (flash) {
      b.classList.add("sb-flash");
      setTimeout(() => b.classList.remove("sb-flash"), 1200);
    }
  };
  const LEAF = "p, li, h1, h2, h3, h4, h5, h6, tr, pre, figure, .md-callout-title";
  const markBlocks = () => {
    const doc = document.getElementById("sb-doc");
    if (!doc) return;
    const changed = S.diff ? new Set(S.diff.changed) : null;
    const noted = S.comments.filter((c) => c.line).map((c) => c.line);
    doc.querySelectorAll("[data-src-start]").forEach((b) => {
      if (!b.matches(LEAF) || b.querySelector(LEAF)) return; // 只标最里层的块，免得一整个列表都画线
      const s = Number(b.dataset.srcStart), e = Number(b.dataset.srcEnd || s);
      let chg = false;
      if (changed) for (let i = s; i <= e; i++) if (changed.has(i)) { chg = true; break; }
      b.classList.toggle("sb-chg", chg);
      b.classList.toggle("sb-noted", noted.some((l) => l >= s && l <= e));
    });
  };
  const paintMain = () => {
    const el = document.getElementById("sb-main");
    if (!el) return;
    document.getElementById("sb-quote-btn")?.remove();
    if (ui.cmp && S.diff) {
      const D = S.diff;
      el.innerHTML = `<div class="sb-diff">
        <p class="sb-diff-sum">和第 ${S.prev.n} 轮相比：新增或改写 <span class="num">${D.added}</span> 行，删去或被改写 <span class="num">${D.removed}</span> 行。<span class="muted">点一处改动回到正文里的位置。</span></p>
        ${D.ops.filter((o) => o.t === "chg").length ? D.ops.map((o) => o.t === "eq"
          ? (o.n ? `<p class="sb-eq">没改的 ${o.n} 行</p>` : "")
          : `<a href="#" class="sb-op" data-line="${o.line}">${o.rows.map((r) => `${r.old != null ? `<div class="sb-old">${r.old}</div>` : ""}${r.new != null ? `<div class="sb-new">${r.new}</div>` : ""}`).join("")}</a>`).join("")
          : '<p class="wr-none">正文和上一轮一字没改。</p>'}
      </div>`;
      el.querySelectorAll(".sb-op").forEach((a) => a.addEventListener("click", (e) => {
        e.preventDefault();
        ui.cmp = false;
        syncUrl();
        repaintAll();
        scrollToLine(Number(a.dataset.line), true);
      }));
      return;
    }
    el.innerHTML = S.round.md
      ? `${S.prev ? `<p class="wg-hint">左边有竖线的段落是这一轮相比第 ${S.prev.n} 轮改过或新加的。${S.editable ? "选中一段文字可以记要点。" : ""}</p>` : S.editable ? '<p class="wg-hint">选中一段文字可以记要点。</p>' : ""}
         <article class="paper sb-paper" id="sb-doc">${clean(S.html, assetPrefix)}</article>`
      : '<div class="wg-empty"><p>这一轮没有正文 md。</p></div>';
    markBlocks();
    const doc = document.getElementById("sb-doc");
    if (doc && S.editable) {
      doc.addEventListener("mouseup", () => setTimeout(() => {
        document.getElementById("sb-quote-btn")?.remove();
        const sel = getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";
        if (!text || !doc.contains(sel.anchorNode)) return;
        const node = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
        const blk = node?.closest("[data-src-start]");
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = "sb-quote-btn";
        btn.className = "btn primary wr-quote-btn";
        btn.textContent = "记这段";
        btn.style.left = `${Math.max(8, rect.left + rect.width / 2 - 40)}px`;
        btn.style.top = `${rect.bottom + 6}px`;
        btn.addEventListener("mousedown", (e) => e.preventDefault());
        btn.addEventListener("click", () => {
          ui.draft = { quote: text.slice(0, 500), line: blk ? Number(blk.dataset.srcStart) : 0 };
          ui.tab = "this";
          btn.remove();
          paintSide();
          document.getElementById("sb-text")?.focus();
        });
        document.body.appendChild(btn);
      }, 0));
    }
  };

  // ------------------------------------------------------------ 右：要点
  const cItem = (c, i) => `<li class="wr-c${ui.focus === c.id ? " is-focus" : ""}" data-cid="${esc(c.id)}">
      <div class="wr-c-head"><span class="wr-c-no">${i + 1}</span><span class="wr-c-where">${c.line ? "正文" : "整体"}</span>
        ${S.editable ? `<span class="wr-c-ops"><button type="button" class="linkish" data-edit="${esc(c.id)}">改</button><button type="button" class="linkish" data-del="${esc(c.id)}">删</button></span>` : ""}</div>
      ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ""}
      <p>${esc(c.text)}</p></li>`;
  const composer = () => {
    if (!S.editable) return "";
    const d = ui.draft;
    return `<form class="wr-compose" id="sb-compose">
      <label for="sb-text">记要点 · ${d?.quote ? "选中的这段" : "整体"}${d ? ' <button type="button" class="linkish" id="sb-cancel">取消</button>' : ""}</label>
      ${d?.quote ? `<blockquote>${esc(d.quote)}</blockquote>` : ""}
      <textarea id="sb-text" rows="3" maxlength="2000" placeholder="要跟实习生说什么，⌘↩ 保存"></textarea>
      <div class="wr-compose-foot"><span class="muted small">⌘↩ 保存</span><button type="submit" class="btn primary">记下</button></div>
    </form>`;
  };
  const prevBlock = () => {
    if (!S.prev || !S.prev.comments.length) return `<p class="wr-none">${S.prev ? `第 ${S.prev.n} 轮没有记要点。` : "这是第 1 轮。"}</p>`;
    const items = S.prev.comments;
    const open = items.filter((c) => !c.check).length;
    return `<section class="wr-prev">
      <p class="muted small">逐条看这一轮改了没有${open && S.editable ? `，还有 ${open} 条没勾` : ""}。「原文还在」表示上一轮选中的那段文字这一轮原样还在。</p>
      <ol>${items.map((c) => `<li class="wr-pc" data-cid="${esc(c.id)}">
        <div class="wr-c-head"><span class="wr-c-where">${c.line ? "正文" : "整体"}</span>${c.still === true ? '<em class="wr-chg is-same">原文还在</em>' : c.still === false ? '<em class="wr-chg">原文已改</em>' : ""}</div>
        ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ""}
        <p>${esc(c.text)}</p>
        <div class="wr-check" role="group" aria-label="这一条改了没有">
          ${["done", "todo"].map((v) => `<button type="button" class="${c.check === v ? "is-on" : ""}" data-check="${v}" ${S.editable ? "" : "disabled"} aria-pressed="${c.check === v}">${v === "done" ? "已改" : "没改"}</button>`).join("")}
        </div></li>`).join("")}</ol></section>`;
  };
  const paintSide = () => {
    const el = document.getElementById("sb-side");
    if (!el) return;
    const tabs = [["this", `本轮要点 ${S.comments.length || ""}`]];
    if (S.prev) tabs.push(["prev", `第 ${S.prev.n} 轮讨论过的 ${S.prev.comments.length || ""}`]);
    const body = ui.tab === "prev" && S.prev
      ? prevBlock()
      : `${composer()}${S.comments.length ? `<ol class="wr-list">${S.comments.map(cItem).join("")}</ol>` : `<p class="wr-none">这一轮还没有要点。${S.editable ? "直接写是整体要点；选中正文一段再写，就记在那一段上。" : ""}</p>`}`;
    el.innerHTML = `<nav class="wg-tabs" aria-label="要点">${tabs.map(([k, l]) => `<a href="#" data-tab="${k}" class="${ui.tab === k ? "active" : ""}"${ui.tab === k ? ' aria-current="true"' : ""}>${esc(l.trim())}</a>`).join("")}</nav><div class="wr-side-body">${body}</div>`;
    bindSide(el);
  };
  const post = (body) => send(`submit-box/${id}`, { n: S.round.n, ...body });
  const bindSide = (el) => {
    el.querySelectorAll("[data-tab]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      ui.tab = a.dataset.tab;
      paintSide();
    }));
    el.querySelector("#sb-cancel")?.addEventListener("click", () => { ui.draft = null; paintSide(); });
    const form = el.querySelector("#sb-compose");
    const ta = el.querySelector("#sb-text");
    ta?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
      if (e.key === "Escape" && ui.draft) { ui.draft = null; paintSide(); }
    });
    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = ta.value.trim();
      if (!text) return ta.focus();
      try {
        const res = await post({ action: "add", text, quote: ui.draft?.quote || "", line: ui.draft?.line || 0 });
        ui.draft = null;
        ui.focus = res.comment?.id || null;
        apply(res);
      } catch (err) { toast(err.message, "bad"); }
    });
    el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
      try { apply(await post({ action: "delete", id: b.dataset.del })); } catch (err) { toast(err.message, "bad"); }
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
        try { apply(await post({ action: "edit", id: c.id, text: t.value })); } catch (err) { toast(err.message, "bad"); }
      });
    }));
    el.querySelectorAll(".wr-c[data-cid], .wr-pc[data-cid]").forEach((li) => li.addEventListener("click", (e) => {
      if (e.target.closest("button,a,form")) return;
      const mine = li.classList.contains("wr-c");
      const c = (mine ? S.comments : S.prev?.comments || []).find((x) => x.id === li.dataset.cid);
      if (!c) return;
      ui.focus = c.id;
      el.querySelectorAll(".wr-c, .wr-pc").forEach((x) => x.classList.toggle("is-focus", x === li));
      if (ui.cmp) { ui.cmp = false; syncUrl(); repaintMainOnly(); }
      if (mine && c.line) scrollToLine(c.line, true);
      else if (!mine && c.quote) findQuote(c.quote);
    }));
    el.querySelectorAll(".wr-pc [data-check]").forEach((b) => b.addEventListener("click", async () => {
      const li = b.closest(".wr-pc");
      const c = S.prev.comments.find((x) => x.id === li.dataset.cid);
      const val = c.check === b.dataset.check ? "" : b.dataset.check;
      try {
        await post({ action: "check", id: c.id, check: val });
        c.check = val;
        paintSide();
      } catch (err) { toast(err.message, "bad"); }
    }));
  };
  // 上一轮要点的引用：在这一轮正文里找同样的文字（忽略空白），找到就滚过去
  const findQuote = (q) => {
    const want = q.replace(/\s+/g, "");
    if (!want) return;
    const blocks = [...document.querySelectorAll("#sb-doc [data-src-start]")].filter((b) => b.matches(LEAF) && !b.querySelector(LEAF));
    const hit = blocks.find((b) => b.textContent.replace(/\s+/g, "").includes(want.slice(0, 40)));
    if (hit) {
      hit.scrollIntoView({ block: "center" });
      hit.classList.add("sb-flash");
      setTimeout(() => hit.classList.remove("sb-flash"), 1200);
    } else toast("这一轮正文里找不到这段原文，可能已经改写或删掉了");
  };

  // ------------------------------------------------------------ 动作
  const apply = (res) => {
    const keepN = S.round.n;
    S = res;
    if (S.round.n !== keepN) return;
    const act = document.getElementById("sb-actions");
    if (act) { act.innerHTML = actions(); bindActions(); }
    const st = document.getElementById("sb-status");
    if (st) { st.textContent = statusLine(); st.hidden = !statusLine(); }
    document.querySelectorAll(".wg-versions a").forEach((a, i) => {
      const x = S.rounds[i];
      const sm = a.querySelector(".wr-rs");
      if (x && sm) { sm.className = `wr-rs is-${x.status}`; sm.textContent = x.status_label; }
    });
    markBlocks();
    paintToc();
    paintSide();
  };
  const repaintMainOnly = () => {
    const act = document.getElementById("sb-actions");
    if (act) { act.innerHTML = actions(); bindActions(); }
    paintMain();
    paintToc();
  };
  const repaintAll = () => { repaintMainOnly(); paintSide(); };

  const confirmBox = (title, html, okText) => new Promise((resolve) => {
    const d = document.createElement("dialog");
    d.className = "wb-dialog";
    d.innerHTML = `<form method="dialog"><div class="dlg-head"><h3>${esc(title)}</h3></div><div class="dlg-body">${html}</div>
      <div class="dlg-foot"><button value="no" class="btn">取消</button><button value="yes" class="btn primary">${esc(okText)}</button></div></form>`;
    document.body.appendChild(d);
    d.addEventListener("close", () => { resolve(d.returnValue === "yes"); d.remove(); });
    d.showModal();
  });

  function bindActions() {
    document.getElementById("sb-cmp")?.addEventListener("click", () => {
      ui.cmp = !ui.cmp;
      syncUrl();
      repaintMainOnly();
    });
    document.getElementById("sb-return")?.addEventListener("click", async () => {
      const todo = S.prev ? S.prev.comments.filter((c) => c.check === "todo").length : 0;
      const ok = await confirmBox(`第 ${S.round.n} 轮讨论完了`, `
        <p>记下这一轮已经当面讨论过，等实习生交第 ${S.round.n + 1} 轮。这一期在总览里不再显示待审，下一轮交到交稿箱后会自动收进来。</p>
        <p class="muted small">本轮记了 ${S.comments.length} 条要点${todo ? `，上一轮有 ${todo} 条标了没改` : ""}。要点只给你自己看，不会发给实习生。</p>`, "讨论完了");
      if (!ok) return;
      try { apply(await post({ action: "return" })); toast(`第 ${S.round.n} 轮已讨论`); } catch (err) { toast(err.message, "bad"); }
    });
    document.getElementById("sb-approve")?.addEventListener("click", async () => {
      const errs = S.checks.filter((c) => c.level === "error").length;
      const ok = await confirmBox("通过，转为正式稿", `
        <p>把第 ${S.round.n} 轮的正文复制成 <code>${esc(I.official)}</code>，图片放进旁边的 <code>assets/</code> 子目录、正文里的图片路径跟着改，然后这一期标成撰写中，你在稿件页里改和定稿。</p>
        <p class="muted small">交稿箱和收稿目录里的文件都不动。正式稿已存在时不会覆盖。${errs ? `收稿检查还有 ${errs} 项要改，转过去后可以在稿件页里补。` : ""}</p>`, "通过并转为正式稿");
      if (!ok) return;
      try {
        const res = await post({ action: "approve" });
        apply(res);
        toast(`已转为正式稿 ${res.promoted?.file || ""}`);
      } catch (err) { toast(err.message, "bad"); }
    });
    document.getElementById("sb-reopen")?.addEventListener("click", async () => {
      try { apply(await post({ action: "reopen" })); } catch (err) { toast(err.message, "bad"); }
    });
  }

  paintShell();
  paintToc();
  paintMain();
  paintSide();
  if (keyHandler) document.removeEventListener("keydown", keyHandler);
  keyHandler = (e) => {
    if (!document.querySelector(".sb")) { document.removeEventListener("keydown", keyHandler); keyHandler = null; return; }
    if (e.key === "Escape") document.getElementById("sb-quote-btn")?.remove();
  };
  document.addEventListener("keydown", keyHandler);
}

// ---------------------------------------------------------------- 周报、月报列表页上方：实习生交来的稿
export async function mountBoxInbox(kind, listEl) {
  if (!listEl) return;
  let data;
  try {
    data = await api("submit-box");
  } catch {
    return; // 旧后端没有这个接口时不显示
  }
  const items = (data.items || []).filter((x) => x.kind === kind);
  const pend = (data.box?.pending || []).filter((r) => r.kind === kind);
  if (!items.length && !pend.length) return;
  const sec = document.createElement("section");
  sec.className = "sb-inbox";
  sec.setAttribute("aria-label", "实习生交来的稿");
  const row = (it) => {
    const last = it.rounds[it.rounds.length - 1];
    const st = it.promoted ? "已转为正式稿" : it.status === "open" ? `第 ${last.n} 轮待审` : `第 ${last.n} 轮${it.status_label}`;
    return `<a class="sb-in-row${it.status === "open" && !it.promoted ? " is-open" : ""}" href="#/s/${esc(it.id)}">
      <span class="sb-in-name">${esc(it.label)}</span>
      <span class="sb-in-title">${esc(it.title)}</span>
      <span class="sb-in-st">${esc(st)}</span>
      <span class="sb-in-who">${esc([last.submitter, fmtAt(last.submitted_at || last.at)].filter(Boolean).join(" · "))}</span>
    </a>`;
  };
  sec.innerHTML = `<h2>实习生交来的稿 <button type="button" class="linkish" id="sb-scan">现在就查交稿箱</button></h2>
    ${items.map(row).join("")}
    ${pend.map((r) => `<p class="sb-in-pend${r.state === "bad" ? " is-bad" : ""}">交稿箱 ${esc(r.src)}：${esc(r.reason || "等待中")}</p>`).join("")}`;
  const cnt = listEl.previousElementSibling;
  (cnt?.classList.contains("pl-count") ? cnt : listEl).before(sec);
  sec.querySelector("#sb-scan").addEventListener("click", async (e) => {
    e.target.disabled = true;
    try {
      const res = await send("submit-box/scan", {});
      const got = (res.box?.rounds || []).length;
      toast(got ? "交稿箱已查过" : "交稿箱里还没有稿");
      sec.remove();
      mountBoxInbox(kind, listEl);
    } catch (err) {
      toast(err.message, "bad");
      e.target.disabled = false;
    }
  });
}
