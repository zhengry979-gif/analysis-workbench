// 专项分析工作台｜每周一游
// 列表页、单期页（演示稿查看器 + 底稿侧栏）、收稿对话框。
// 每周一游由实习生撰写、本人验收：这里只看稿和收稿，不提供编辑。
// 演示稿是带脚本的网页，由另一个端口的只读服务提供（与工作台不同源），在这里用 iframe 内嵌。
import { api, esc, relTime, toast } from "./util.js";

const fmtDay = (d) => (d ? `${Number(d.slice(5, 7))}.${d.slice(8, 10)}` : "");
const fmtSize = (n) => {
  if (!n) return "0";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n >= 100 ? 0 : 1) : n} ${u[i]}`;
};
const STATE_CLS = { review: "is-review", done: "is-done", active: "is-active", partial: "is-partial", returned: "is-returned", approved: "is-active" };

function deckUrl(port, id, rel) {
  if (!port) return "";
  return `http://${location.hostname}:${port}/wg/${id}/${rel.split("/").map(encodeURIComponent).join("/")}`;
}

function stateChip(r) {
  return `<span class="wg-state ${STATE_CLS[r.status] || ""}">${esc(r.status_label)}</span>`;
}

// ---------------------------------------------------------------- 列表页
export async function renderWeeklyGameList(app, { query } = {}) {
  document.title = "每周一游｜一站式分析工作台";
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await api("weekly-game");
  } catch (e) {
    app.innerHTML = `<p class="error">每周一游没加载出来：${esc(e.message)}。这个页面需要新版后端，重启工作台后再试。</p>`;
    return;
  }
  const items = data.items;
  const review = items.filter((r) => r.status === "review").length;
  app.innerHTML = `
    <header class="pl-head" data-module="weekly-game-head" data-module-label="每周一游页眉" data-source="app/static/weekly-game.js#renderWeeklyGameList">
      <div class="pl-head-main">
        <h1>每周一游</h1>
        <p class="pl-lede">每周一款爆款游戏的敏捷分析，16:9 演示稿。实习生撰写，这里收稿和看稿。${data.info.exists ? "" : `没找到目录 <code>${esc(data.info.root)}</code>。`}</p>
      </div>
      <label class="hb-search" aria-label="筛选每周一游">
        <input type="search" id="wg-search" placeholder="筛选游戏名或期号" value="${esc(query || "")}" autocomplete="off">
      </label>
      <button type="button" class="btn primary" id="btn-wg-upload">上传稿件</button>
    </header>
    <p class="pl-count">共 <span class="num">${items.length}</span> 期${review ? `，<span class="num">${review}</span> 期待验收` : ""}，最新在前</p>
    <div id="wg-list"></div>`;
  const row = (r) => {
    const bits = [];
    if (r.deck) bits.push("网页演示稿");
    else if (r.archive_pdf) bits.push("归档 PDF");
    if (r.pptx.length) bits.push("PPTX");
    if (r.rounds.length) bits.push(`收稿 ${r.rounds.length} 轮`);
    return `<a class="pr-row" href="#/g/${esc(r.id)}" data-module="weekly-game-row" data-module-label="${esc(r.title)}">
      <span class="pr-key"><span class="pr-no">${esc(r.issue)}</span><span class="pr-name">期</span></span>
      <span class="pr-title">${r.status === "done" ? "" : stateChip(r)}${esc(r.name)}${bits.length ? `<small>${esc(bits.join("，"))}</small>` : ""}</span>
      <span class="pr-span">${esc(r.week_label)}${r.week_start ? `，${fmtDay(r.week_start)}–${fmtDay(r.week_end)}` : ""}</span>
      <time class="pr-time">更新于 ${esc(relTime(r.mtime))}</time>
    </a>`;
  };
  const paint = () => {
    const q = (document.getElementById("wg-search")?.value || "").trim().toLowerCase();
    const shown = items.filter((r) => !q || `${r.title} ${r.key}`.toLowerCase().includes(q));
    const mount = document.getElementById("wg-list");
    if (!mount) return;
    mount.innerHTML = shown.length
      ? `<div class="pr-rows" data-kind="weekly_game">${shown.map(row).join("")}</div>`
      : `<p class="hb-clear">${q ? `没有游戏名或期号里带「${esc(q)}」的一期。` : "还没有每周一游。点「上传稿件」收第一份稿。"}</p>`;
  };
  paint();
  document.getElementById("wg-search")?.addEventListener("input", paint);
  document.getElementById("btn-wg-upload")?.addEventListener("click", () => openWgUpload());
}

// ---------------------------------------------------------------- 单期页
export async function renderWeeklyGameIssue(app, id, { v, d } = {}) {
  app.innerHTML = '<p class="loading">加载中…</p>';
  let data;
  try {
    data = await api(`weekly-game/${id}`);
  } catch (e) {
    app.innerHTML = `<p class="error">${e.status === 404 ? "没找到这一期，目录可能改过名。" : esc(e.message)} <a href="#/g">回到每周一游列表</a></p>`;
    return;
  }
  const r = data.issue;
  const port = data.deck_port;
  document.title = `第 ${r.issue} 期 ${r.name}｜每周一游`;

  // 版本：正式稿（期目录里的稿）与各轮收稿
  const hasMain = !!(r.deck || r.archive_pdf || r.pptx.length || Object.keys(r.docs).length);
  const versions = [];
  if (hasMain || !r.rounds.length) versions.push({ key: "main", label: r.pptx.length ? "交付稿" : "期目录里的稿" });
  for (const x of r.rounds) versions.push({ key: `r${x.n}`, label: `第 ${x.n} 轮收稿`, round: x });
  let cur = versions.find((x) => x.key === v);
  // 默认看最新一轮收稿：待验收时，或期目录里本来就没有演示稿时
  if (!cur) cur = r.status === "review" || !(r.deck || r.archive_pdf || r.pptx.length) ? versions[versions.length - 1] : versions[0];
  const round = cur.round || null;

  // 主区域显示什么：演示稿 > PDF > 只有 PPTX 的说明 > 空
  const deck = round ? round.deck : r.deck;
  const pdfRel = round ? round.pdf[0]?.rel : (r.archive_pdf ? `@archive/${r.archive_pdf}` : null);
  const pptx = round ? round.pptx : r.pptx;
  let stage, openUrl = "";
  if (deck && port) {
    openUrl = deckUrl(port, r.id, deck.rel);
    stage = `<div class="wg-stage"><iframe class="wg-frame" id="wg-frame" src="${esc(openUrl)}" title="第 ${r.issue} 期演示稿" allow="fullscreen" allowfullscreen></iframe></div>
      <p class="wg-hint">点一下演示稿后可用 ← → 翻页。${round ? "这是上传来的原稿，未经修改。" : r.deck?.final ? "" : "这是制作目录里的网页稿，还没有移入本期交付。"}</p>`;
  } else if (deck && !port) {
    stage = `<div class="wg-empty"><p>演示稿服务没有启动（端口被占用），站内暂时显示不了网页稿。</p><p class="muted small">重启工作台后再试，或点「在访达中显示」直接打开文件。</p></div>`;
  } else if (pdfRel && port) {
    openUrl = deckUrl(port, r.id, pdfRel);
    stage = `<div class="wg-stage is-pdf"><iframe class="wg-frame" src="${esc(openUrl)}" title="第 ${r.issue} 期 PDF"></iframe></div>
      <p class="wg-hint">${round ? "这一轮交的是 PDF。" : "这一期本机没有网页稿，显示的是历史归档里的 PDF。"}</p>`;
  } else if (pptx.length) {
    stage = `<div class="wg-empty"><p>${round ? "这一轮只交了 PPTX" : "这一期只有 PPTX"}，浏览器不能直接显示。</p>
      <ul class="wg-files">${pptx.map((p) => `<li><span>${esc(p.name)}</span><span class="num">${fmtSize(p.size)}</span></li>`).join("")}</ul>
      <button type="button" class="btn" data-wg-reveal>在访达中显示</button></div>`;
  } else {
    stage = `<div class="wg-empty"><p>${round ? "这一轮的压缩包里没有找到演示稿网页、PDF 或 PPTX。" : "这一期本机没有演示稿。"}</p>
      <p class="muted small">${round ? "可以点「在访达中显示」看看包里有什么。" : r.docs.push ? "只留了群消息草稿，见右侧。完整稿如果在实习生手里，可以点「上传稿件」收进来。" : "点「上传稿件」把稿收进来。"}</p></div>`;
  }

  // 侧栏：底稿（页面文案不在页面上显示，本人 12-21 定；演示稿没有底稿时整宽显示）
  const docTabs = [];
  for (const k of ["brief", "verify", "push"]) {
    if (r.docs[k]) docTabs.push({ key: k, label: r.docs[k].label, q: `name=${k}` });
  }
  const curDoc = docTabs.find((x) => x.key === d) || docTabs[0];
  const href = (vk, dk) => `#/g/${r.id}?v=${vk}${dk ? `&d=${dk}` : ""}`;

  const roundMeta = round
    ? `<span class="wg-meta">收于 ${esc(round.at.replace("T", " "))}${round.source ? `，${esc(round.source)}` : ""}${round.files ? `，<span class="num">${round.files}</span> 个文件 ${fmtSize(round.bytes)}` : ""}</span>`
    : "";

  app.innerHTML = `
    <div class="wg" data-module="weekly-game-issue" data-module-label="每周一游单期" data-source="app/static/weekly-game.js#renderWeeklyGameIssue">
      <header class="wg-head">
        <div class="wg-head-main">
          <p class="wg-crumb"><a href="#/g">每周一游</a><span aria-hidden="true">/</span><span class="num">${esc(r.week_label)}</span></p>
          <h1><span class="num">第 ${r.issue} 期</span> ${esc(r.name)} ${stateChip(r)}</h1>
        </div>
        <div class="wg-actions">
          ${openUrl ? `<a class="btn" href="${esc(openUrl)}" target="_blank" rel="noopener">新窗口打开</a>` : ""}
          <button type="button" class="btn" data-wg-reveal>在访达中显示</button>
          <button type="button" class="btn${r.rounds.length ? "" : " primary"}" id="btn-wg-upload">上传稿件</button>
          ${r.rounds.length ? `<a class="btn primary" href="#/g/${esc(r.id)}/review?n=${round ? round.n : r.rounds[r.rounds.length - 1].n}">审稿</a>` : ""}
        </div>
      </header>
      ${versions.length > 1 || round ? `<nav class="wg-versions" aria-label="稿件版本">
        ${versions.map((x) => `<a href="${href(x.key, "")}" class="${x === cur ? "active" : ""}"${x === cur ? ' aria-current="page"' : ""}>${esc(x.label)}</a>`).join("")}
        ${roundMeta}
      </nav>` : ""}
      <div class="wg-body${docTabs.length ? "" : " no-side"}">
        <section class="wg-main" aria-label="演示稿">${stage}</section>
        ${docTabs.length ? `<aside class="wg-side" aria-label="底稿">
          <nav class="wg-tabs" aria-label="底稿">
            ${docTabs.map((x) => `<a href="${href(cur.key, x.key)}" class="${x === curDoc ? "active" : ""}"${x === curDoc ? ' aria-current="page"' : ""}>${esc(x.label)}</a>`).join("")}
          </nav>
          <div class="wg-doc" id="wg-doc" tabindex="0"><p class="loading">加载中…</p></div>
        </aside>` : ""}
      </div>
    </div>`;

  app.querySelectorAll("[data-wg-reveal]").forEach((b) => b.addEventListener("click", async () => {
    try {
      await api(`weekly-game/${r.id}/reveal`, { method: "POST", headers: { "Content-Type": "application/json", "X-Workbench": "1" }, body: JSON.stringify({ round: round?.n || 0 }) });
    } catch (e) {
      toast(e.message, "bad");
    }
  }));
  document.getElementById("btn-wg-upload")?.addEventListener("click", () => openWgUpload({ issueId: r.id }));

  if (curDoc) {
    const mount = document.getElementById("wg-doc");
    try {
      const doc = await api(`weekly-game/${r.id}/doc?${curDoc.q}`);
      if (!mount.isConnected) return;
      mount.innerHTML = `<p class="wg-doc-file">${esc(doc.file)}，更新于 ${esc(relTime(doc.mtime))}</p><article class="paper wg-paper">${doc.html}</article>`;
      mount.scrollTop = 0;
    } catch (e) {
      if (mount.isConnected) mount.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    }
  }
}

// ---------------------------------------------------------------- 收稿对话框
let dlg = null;

function ensureDialog() {
  if (dlg) return dlg;
  dlg = document.createElement("dialog");
  dlg.className = "wb-dialog wg-dlg";
  dlg.setAttribute("aria-labelledby", "wg-dlg-title");
  dlg.innerHTML = `
    <form id="wg-form" novalidate>
      <div class="dlg-head"><h3 id="wg-dlg-title">上传每周一游稿件</h3></div>
      <div class="dlg-body">
        <label class="wg-drop" id="wg-drop">
          <input type="file" id="wg-file" accept=".zip,.pptx,.pdf,.html,.htm,.md,.docx,.key" class="visually-hidden">
          <strong id="wg-drop-main">把实习生发来的压缩包拖到这里，或点击选择</strong>
          <span id="wg-drop-sub">支持 .zip（会自动解压），也可以是单个 .pptx / .pdf / .html</span>
        </label>
        <label class="field">
          <span>归入哪一期</span>
          <select id="wg-issue"></select>
        </label>
        <div class="wg-new" id="wg-new">
          <label class="field"><span>期号</span><input id="wg-no" type="number" min="1" max="999" inputmode="numeric"></label>
          <label class="field"><span>工作周</span><input id="wg-week" placeholder="2026-W50" autocomplete="off"></label>
          <label class="field wg-new-name"><span>游戏名</span><input id="wg-name" maxlength="40" placeholder="正式中文简称，如：深空当铺" autocomplete="off"></label>
        </div>
        <label class="field">
          <span>备注（可不填）</span>
          <input id="wg-note" maxlength="200" placeholder="例如：按周三意见修改后的第二稿" autocomplete="off">
        </label>
        <p class="field-error" id="wg-error" role="alert" hidden></p>
        <div class="wg-progress" id="wg-progress" hidden><div class="wg-progress-bar"><i id="wg-bar"></i></div><span id="wg-progress-text"></span></div>
        <p class="muted small">稿件存到这一期的 <code>05_收稿/第N轮_日期/</code>，保留原包并记录每个文件的校验值。再次上传会另存一轮，不覆盖上一轮，也不改动这一期已有的文件。</p>
      </div>
      <div class="dlg-foot">
        <button type="button" class="btn" id="wg-cancel">取消</button>
        <button type="submit" class="btn primary" id="wg-submit">上传</button>
      </div>
    </form>`;
  document.body.appendChild(dlg);
  return dlg;
}

export async function openWgUpload({ issueId, file } = {}) {
  let data;
  try {
    data = await api("weekly-game");
  } catch (e) {
    toast(`打不开上传：${e.message}`, "bad");
    return;
  }
  const el = ensureDialog();
  const $ = (id) => el.querySelector(`#${id}`);
  const form = $("wg-form");
  let picked = file || null;
  let xhr = null;

  const sel = $("wg-issue");
  sel.innerHTML = `<option value="new">新的一期（第 ${data.suggest.issue} 期）</option>` +
    data.items.map((r) => `<option value="${esc(r.id)}">第 ${r.issue} 期　${esc(r.name)}（${esc(r.status_label)}）</option>`).join("");
  sel.value = issueId && data.items.some((r) => r.id === issueId) ? issueId : "new";
  $("wg-no").value = data.suggest.issue;
  $("wg-week").value = data.suggest.week;
  $("wg-name").value = "";
  $("wg-note").value = "";
  $("wg-file").value = "";
  $("wg-progress").hidden = true;
  $("wg-submit").disabled = false;
  $("wg-submit").textContent = "上传";

  const err = (msg) => { $("wg-error").textContent = msg || ""; $("wg-error").hidden = !msg; };
  const syncNew = () => { $("wg-new").hidden = sel.value !== "new"; };
  const showFile = () => {
    $("wg-drop").classList.toggle("has-file", !!picked);
    $("wg-drop-main").textContent = picked ? picked.name : "把实习生发来的压缩包拖到这里，或点击选择";
    $("wg-drop-sub").textContent = picked ? `${fmtSize(picked.size)}，点击可重新选择` : "支持 .zip（会自动解压），也可以是单个 .pptx / .pdf / .html";
    // 新建一期时，用文件名猜一下游戏名，省一次输入
    if (picked && sel.value === "new" && !$("wg-name").value) {
      const stem = picked.name.replace(/\.[^.]+$/, "").replace(/【每周一游】|每周一游/g, "").replace(/第?\s*\d+\s*期/g, "").replace(/\d{6,8}/g, "").replace(/[-_—\s]+/g, " ").trim();
      if (stem && stem.length <= 30) $("wg-name").value = stem;
    }
  };
  err("");
  syncNew();
  showFile();

  sel.onchange = syncNew;
  $("wg-file").onchange = (e) => { picked = e.target.files[0] || picked; err(""); showFile(); };
  const drop = $("wg-drop");
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("is-over"); };
  drop.ondragleave = () => drop.classList.remove("is-over");
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove("is-over");
    if (e.dataTransfer.files[0]) { picked = e.dataTransfer.files[0]; err(""); showFile(); }
  };
  $("wg-cancel").onclick = () => { xhr?.abort(); el.close(); };
  el.oncancel = (e) => { if (xhr) { e.preventDefault(); } };

  form.onsubmit = (e) => {
    e.preventDefault();
    if (xhr) return;
    if (!picked) return err("先选一个文件。");
    const qs = new URLSearchParams({ issue: sel.value, note: $("wg-note").value.trim() });
    if (sel.value === "new") {
      const no = Number($("wg-no").value), week = $("wg-week").value.trim().toUpperCase(), name = $("wg-name").value.trim();
      if (!no) return err("填一下期号。");
      if (!/^\d{4}-W\d{2}$/.test(week)) return err("工作周写成 2026-W50 这样。");
      if (!name) return err("填一下游戏名，会用作目录名。");
      qs.set("no", no); qs.set("week", week); qs.set("name", name);
    }
    err("");
    $("wg-submit").disabled = true;
    $("wg-progress").hidden = false;
    $("wg-bar").style.width = "0%";
    xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/weekly-game/upload?${qs}`);
    xhr.setRequestHeader("X-Workbench", "1");
    xhr.setRequestHeader("X-Filename", encodeURIComponent(picked.name));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const p = ev.loaded / ev.total;
      $("wg-bar").style.width = `${(p * 100).toFixed(1)}%`;
      $("wg-progress-text").textContent = p < 1 ? `上传中 ${fmtSize(ev.loaded)} / ${fmtSize(ev.total)}` : "正在解压和校验，大包要等一会儿…";
    };
    const fail = (msg) => {
      xhr = null;
      $("wg-submit").disabled = false;
      $("wg-progress").hidden = true;
      err(msg);
    };
    xhr.onerror = () => fail("上传没成功，确认工作台服务还在运行后重试。");
    xhr.onabort = () => { xhr = null; };
    xhr.onload = () => {
      let res = {};
      try { res = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 300) return fail(res.error || `上传失败（${xhr.status}）`);
      xhr = null;
      el.close();
      toast(`已收稿：第 ${res.issue.issue} 期第 ${res.round} 轮，${res.files} 个文件`, "ok");
      const target = `#/g/${res.issue.id}?v=r${res.round}`;
      if (location.hash === target) window.dispatchEvent(new HashChangeEvent("hashchange"));
      else location.hash = target;
    };
    xhr.send(picked);
  };
  if (!el.open) el.showModal();
}
