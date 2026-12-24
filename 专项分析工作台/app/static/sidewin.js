// 专项分析工作台｜Side Question 独立对话窗口（v1.40）
// 一个可以拖动、缩放的浮动窗口：拖标题栏移动，拖四边四角改尺寸，位置和尺寸记在浏览器里。
// 窗口里是一段独立的只读对话（不绑定稿件、不进主对话），可以连续追问；再选一段文字按 ⌘E 会换掉引用、对话接着用。
// 对外只有 openSideWindow / closeSideWindow / sideWindowOpen，网络与渲染函数由 app.js 传入。

const GEOM_KEY = "wb.sideq.geom";
const MIN_W = 320;
const MIN_H = 260;
const DEF_W = 440;
const DEF_H = 480;
const ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const ICON_GRIP = '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" aria-hidden="true"><path d="M11 5 5 11M11 9l-2 2"/></svg>';

let win = null; // { el, info, deps, chatId, es, busy, sentQuote, curAns, raw, ... }

function loadGeom() {
  try {
    const g = JSON.parse(localStorage.getItem(GEOM_KEY) || "null");
    if (g && [g.x, g.y, g.w, g.h].every((n) => Number.isFinite(n))) return g;
  } catch {}
  return null;
}
function saveGeom(g) {
  try { localStorage.setItem(GEOM_KEY, JSON.stringify(g)); } catch {}
}

// 尺寸不超过视口；标题栏始终留在视口里，保证拖得回来
function clampGeom(g) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.round(Math.max(Math.min(MIN_W, vw - 16), Math.min(g.w, vw - 16)));
  const h = Math.round(Math.max(Math.min(MIN_H, vh - 16), Math.min(g.h, vh - 16)));
  const x = Math.round(Math.max(96 - w, Math.min(g.x, vw - 96)));
  const y = Math.round(Math.max(0, Math.min(g.y, vh - 44)));
  return { x, y, w, h };
}
function applyGeom(el, g) {
  el.style.left = `${g.x}px`;
  el.style.top = `${g.y}px`;
  el.style.width = `${g.w}px`;
  el.style.height = `${g.h}px`;
}
function readGeom(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function bindMoveResize(el, head) {
  const start = (e, mode) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const g0 = readGeom(el);
    const px = e.clientX;
    const py = e.clientY;
    const target = e.currentTarget;
    try { target.setPointerCapture(e.pointerId); } catch {}
    el.classList.add("is-moving");
    document.documentElement.classList.add("wb-sqwin-dragging");
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const move = (ev) => {
      const dx = ev.clientX - px;
      const dy = ev.clientY - py;
      let { x, y, w, h } = g0;
      if (mode === "move") {
        x += dx;
        y += dy;
      } else {
        const maxW = vw - 16;
        const maxH = vh - 16;
        if (mode.includes("e")) w = Math.max(MIN_W, Math.min(maxW, g0.w + dx));
        if (mode.includes("s")) h = Math.max(MIN_H, Math.min(maxH, g0.h + dy));
        if (mode.includes("w")) {
          w = Math.max(MIN_W, Math.min(maxW, g0.w - dx));
          x = g0.x + g0.w - w;
        }
        if (mode.includes("n")) {
          h = Math.max(MIN_H, Math.min(maxH, g0.h - dy));
          y = g0.y + g0.h - h;
          if (y < 0) { h += y; y = 0; }
        }
      }
      applyGeom(el, mode === "move" ? clampGeom({ x, y, w, h }) : { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
    };
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", end);
      target.removeEventListener("pointercancel", end);
      el.classList.remove("is-moving");
      document.documentElement.classList.remove("wb-sqwin-dragging");
      const g = clampGeom(readGeom(el));
      applyGeom(el, g);
      saveGeom(g);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", end);
    target.addEventListener("pointercancel", end);
  };
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a, input, textarea")) return;
    start(e, "move");
  });
  // 双击标题栏：恢复默认尺寸
  head.addEventListener("dblclick", (e) => {
    if (e.target.closest("button")) return;
    const g = clampGeom({ ...readGeom(el), w: DEF_W, h: DEF_H });
    applyGeom(el, g);
    saveGeom(g);
  });
  el.querySelectorAll("[data-sq-rs]").forEach((h) => {
    h.addEventListener("pointerdown", (e) => start(e, h.dataset.sqRs));
  });
}

function onViewportResize() {
  if (!win) return;
  applyGeom(win.el, clampGeom(readGeom(win.el)));
}

export function sideWindowOpen() {
  return Boolean(win);
}

export function closeSideWindow() {
  if (!win) return;
  const w = win;
  win = null;
  w.es?.close();
  if (w.chatId) w.deps.send(`chats/${w.chatId}`, {}, "DELETE").catch(() => {});
  window.removeEventListener("resize", onViewportResize);
  w.el.remove();
}

function setQuote(info) {
  win.info = info;
  const q = win.el.querySelector("[data-sq-quote]");
  q.textContent = info.text;
  q.title = info.label || "";
  win.el.querySelector("[data-sq-label]").textContent = info.label || "";
}

function setStatus(text) {
  if (win) win.el.querySelector("[data-sq-status]").textContent = text;
}

function setBusy(on) {
  if (!win) return;
  win.busy = on;
  win.el.querySelector("[data-sq-send]").disabled = on;
}

function scrollLog() {
  const log = win.el.querySelector("[data-sq-log]");
  log.scrollTop = log.scrollHeight;
}

async function ask() {
  const w = win;
  if (!w || w.busy) return;
  const inp = w.el.querySelector("[data-sq-in]");
  const q = inp.value.trim();
  if (!q) return;
  const { api, send, markdown } = w.deps;
  const log = w.el.querySelector("[data-sq-log]");
  setBusy(true);

  const quoteChanged = w.sentQuote !== w.info.text;
  if (quoteChanged && w.sentQuote !== null) {
    const sep = document.createElement("div");
    sep.className = "wb-sq-newquote";
    sep.textContent = `换了引用：${w.info.label || "新选中的文字"}`;
    log.appendChild(sep);
  }
  const qEl = document.createElement("div");
  qEl.className = "wb-sq-q";
  qEl.textContent = q;
  const aEl = document.createElement("div");
  aEl.className = "wb-sq-a";
  log.append(qEl, aEl);
  w.curAns = aEl;
  w.raw = "";
  inp.value = "";
  autoGrow(inp);
  scrollLog();

  try {
    if (!w.chatId) {
      setStatus("连接中…");
      const { chat } = await send("chats", { agent: w.agentId, report: null });
      if (win !== w) { send(`chats/${chat.id}`, {}, "DELETE").catch(() => {}); return; }
      w.chatId = chat.id;
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        const d = await api(`chats/${w.chatId}`);
        if (win !== w) return;
        if (d.chat.status === "ready") break;
        if (d.chat.status === "error") throw new Error(d.chat.error || "连接失败");
        await new Promise((r) => setTimeout(r, 400));
      }
      w.es = new EventSource(`/api/chats/${encodeURIComponent(w.chatId)}/events?after=0`);
      w.es.onmessage = (m) => {
        if (win !== w) return;
        let ev;
        try { ev = JSON.parse(m.data); } catch { return; }
        if (ev.type === "thought") setStatus("思考中…");
        else if (ev.type === "message") {
          setStatus("回答中…");
          w.raw += ev.text;
          if (w.curAns) w.curAns.innerHTML = markdown(w.raw);
          const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
          if (near) scrollLog();
        } else if (ev.type === "error") {
          setStatus(ev.message || "出错");
          setBusy(false);
        } else if (ev.type === "turn_end") {
          setStatus("可继续追问");
          setBusy(false);
        }
      };
    }
    setStatus("思考中…");
    const text = quoteChanged
      ? `请简明扼要回答下面关于选中文本的侧边提问（不要修改任何文件）：\n\n【${w.info.label}】\n${w.info.text}\n\n问题：${q}`
      : `继续追问（仍然只回答、不要修改任何文件）：${q}`;
    await send(`chats/${w.chatId}/prompt`, { text, context: "" });
    w.sentQuote = w.info.text;
  } catch (err) {
    if (win !== w) return;
    aEl.classList.add("is-error");
    aEl.textContent = err.message || "提问失败";
    setStatus("提问失败，可以再发一次");
    inp.value = q;
    setBusy(false);
  }
}

function autoGrow(ta) {
  ta.style.height = "auto";
  ta.style.height = `${Math.min(120, ta.scrollHeight + 2)}px`;
}

// info: { text, label, rect }；deps: { api, send, markdown, agentId, agentName, onPromote(info, draft) }
export function openSideWindow(info, deps) {
  if (win) {
    // 窗口已开着：只换引用，位置、尺寸、对话都留着
    setQuote(info);
    win.el.querySelector("[data-sq-in]").focus();
    return;
  }
  const el = document.createElement("section");
  el.className = "wb-sideq wb-sqwin";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Side Question");
  el.innerHTML = `
    <div class="wb-sideq-head" data-sq-head title="拖动移动窗口，双击恢复默认尺寸">
      <div class="wb-sideq-title">Side Question <span class="sub" data-sq-agent></span></div>
      <button type="button" class="wb-sq-x" data-sq-close aria-label="关闭" title="关闭（Esc）">${ICON_X}</button>
    </div>
    <div class="wb-sq-quotebar">
      <div class="wb-sq-label" data-sq-label></div>
      <div class="wb-sideq-quote" data-sq-quote></div>
    </div>
    <div class="wb-sq-log" data-sq-log aria-live="polite"></div>
    <form class="wb-sideq-form" data-sq-form>
      <textarea data-sq-in rows="1" placeholder="针对这段内容提问，Enter 发送，Shift+Enter 换行" autocomplete="off"></textarea>
      <button type="submit" class="btn primary small" data-sq-send>提问</button>
    </form>
    <div class="wb-sideq-foot">
      <span data-sq-status>独立只读问答，不进主对话</span>
      <button type="button" data-sq-promote>转入主对话</button>
    </div>
    ${["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((d) => `<i class="wb-sq-rs rs-${d}" data-sq-rs="${d}" aria-hidden="true"></i>`).join("")}
    <span class="wb-sq-grip" aria-hidden="true">${ICON_GRIP}</span>`;
  el.querySelector("[data-sq-agent]").textContent = `· ${deps.agentName}`;
  document.body.appendChild(el);

  win = { el, info, deps, agentId: deps.agentId, chatId: null, es: null, busy: false, sentQuote: null, curAns: null, raw: "" };
  setQuote(info);

  // 位置：记过就用记过的；第一次开，放在选区下方
  let g = loadGeom();
  if (!g) {
    const r = info.rect || { left: window.innerWidth / 2 - DEF_W / 2, bottom: 120 };
    g = { x: r.left, y: r.bottom + 10, w: DEF_W, h: DEF_H };
    if (g.y + g.h > window.innerHeight - 12) g.y = Math.max(64, window.innerHeight - g.h - 12);
    if (g.x + g.w > window.innerWidth - 12) g.x = window.innerWidth - g.w - 12;
    g.x = Math.max(12, g.x);
  }
  // 打开时整个窗口都放回视口里（拖动时才允许部分出界）
  g = clampGeom(g);
  g.x = Math.max(8, Math.min(g.x, window.innerWidth - g.w - 8));
  g.y = Math.max(8, Math.min(g.y, window.innerHeight - g.h - 8));
  applyGeom(el, g);
  bindMoveResize(el, el.querySelector("[data-sq-head]"));
  window.addEventListener("resize", onViewportResize);

  const inp = el.querySelector("[data-sq-in]");
  inp.focus();
  inp.addEventListener("input", () => autoGrow(inp));
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      ask();
    }
  });
  el.querySelector("[data-sq-form]").addEventListener("submit", (e) => {
    e.preventDefault();
    ask();
  });
  el.querySelector("[data-sq-close]").addEventListener("click", closeSideWindow);
  el.querySelector("[data-sq-promote]").addEventListener("click", () => {
    const cur = win.info;
    const draft = inp.value.trim();
    closeSideWindow();
    deps.onPromote?.(cur, draft);
  });
  // Esc 只在焦点位于窗口里时关闭，免得在别处按 Esc 把对话关掉
  el.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      e.stopPropagation();
      closeSideWindow();
    }
  });
}
