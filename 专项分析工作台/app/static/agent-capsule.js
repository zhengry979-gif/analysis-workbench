// 一站式分析工作台｜稿件页的 Agent 胶囊
// 稿件页不再把 Agent 面板固定在右侧：输入框是一条浮在页面上的玻璃胶囊，对话在另一个浮窗里。
//   空闲      半透明胶囊，始终只有一行输入；点进去或有字时变实心。模型、素材、权限、上下文收在左侧「+」弹出的菜单里
//   发出之后  胶囊缩成一个小状态条（正在思考／正在运行／等你确认 + 用时 + 停止）
//   有结果    对话浮窗弹出，半透明；鼠标移进去或在里面操作时变实心
// 胶囊和浮窗都能拖到浏览器里任何位置，拖边缘改大小；位置和大小记在浏览器里。浮窗标题栏双击＝回到胶囊上方。
// 做法：不改 agent-panel.js。面板照常渲染，这里把它的挂载点挪到 <body> 下、把头部和对话记录包进浮窗，
// 并包住面板实例的 _setBusy / _setActivity / _tickActivity 来得知状态。样式在 theme.css 末尾「Agent 胶囊」一段。
// 过程资料子页面里（/?embed=1）另记一份位置：那里的窗口小得多，和整页的胶囊互不影响
const LS = new URLSearchParams(location.search).get("embed") === "1" ? "wb.capsule.sub.v1" : "wb.capsule.v1";
const PILL_MIN_W = 320;
const WIN_MIN_W = 360;
const WIN_MIN_H = 220;
const MARGIN = 8;

const PHASE = { connecting: "正在连接", thinking: "正在思考", working: "正在运行", approval: "等你确认", writing: "正在输出" };

const ICON_GRIP = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.4"/><circle cx="15" cy="6" r="1.4"/><circle cx="9" cy="12" r="1.4"/><circle cx="15" cy="12" r="1.4"/><circle cx="9" cy="18" r="1.4"/><circle cx="15" cy="18" r="1.4"/></svg>';
const ICON_CHAT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.2-2.9A8 8 0 1 1 21 12z"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>';
const ICON_STOP = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(LS)) || {};
  } catch {
    return {};
  }
};
const save = (v) => {
  try {
    localStorage.setItem(LS, JSON.stringify(v));
  } catch {}
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

let current = null; // { mount, cleanup }

export function unmountAgentCapsule() {
  current?.cleanup();
  current = null;
}

export function setAgentCapsuleHidden(hidden) {
  current?.mount.classList.toggle("is-hidden", Boolean(hidden));
}

export function mountAgentCapsule(panel, { hidden = false } = {}) {
  unmountAgentCapsule();
  const mount = panel.mount;
  const section = mount.querySelector(".wb-agent");
  const pill = mount.querySelector(".ag-input");
  if (!section || !pill) return;

  // ---------------------------------------------------------- 搭骨架
  mount.classList.add("cap-mount");
  mount.classList.toggle("is-hidden", hidden);
  const win = document.createElement("div");
  win.className = "cap-win";
  win.hidden = true;
  for (const sel of [".ag-head", ".ag-sub", ".ag-log", ".ag-scroll-btn"]) {
    const el = section.querySelector(`:scope > ${sel}`);
    if (el) win.appendChild(el);
  }
  section.insertBefore(win, pill);
  pill.classList.add("cap-pill");
  document.body.appendChild(mount);

  const head = win.querySelector(".ag-head");
  head.title = "拖动移动；双击回到胶囊上方";
  head.insertAdjacentHTML("beforeend", `<button type="button" class="icon-btn" data-cap="close" title="收起对话（Esc）" aria-label="收起对话">${ICON_CLOSE}</button>`);
  win.insertAdjacentHTML("beforeend", ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((d) => `<span class="cap-rz" data-rz="${d}" aria-hidden="true"></span>`).join(""));

  const card = pill.querySelector(".ag-compose-card");
  const ta = pill.querySelector("textarea");
  ta.rows = 1;
  ta.placeholder = "问 Agent，或让它改这份稿（/ 命令，Enter 发送，Shift+Enter 换行）";
  card.insertAdjacentHTML("afterbegin", `<span class="cap-grip" data-cap="grip" title="拖动移动" aria-hidden="true">${ICON_GRIP}</span><button type="button" class="cap-plus" data-cap="menu" title="模型、素材、权限" aria-label="模型、素材、权限" aria-expanded="false">${ICON_PLUS}</button>`);
  // 原来点进胶囊才露出的那一行（素材、模型、权限、上下文、发送）改成「+」弹出的菜单；发送用 Enter
  const bar = card.querySelector(".ag-compose-bar");
  bar?.querySelector(".ag-bar-plus")?.insertAdjacentHTML("beforeend", '<span class="cap-menu-lbl">添加图片、文件</span>');
  bar?.querySelector(".ag-ctx-ring")?.insertAdjacentHTML("beforeend", '<span class="cap-menu-lbl">上下文用量</span>');
  bar?.querySelector(".ag-model-group")?.insertAdjacentHTML("afterbegin", '<span class="cap-menu-key">模型</span>');
  card.insertAdjacentHTML("beforeend", `<button type="button" class="cap-open" data-cap="toggle" title="展开或收起对话" aria-label="展开或收起对话" aria-expanded="false">${ICON_CHAT}</button>`);
  pill.insertAdjacentHTML("beforeend", `
    <div class="cap-mini" role="status" hidden>
      <span class="cap-grip" data-cap="grip" title="拖动移动" aria-hidden="true">${ICON_GRIP}</span>
      <button type="button" class="cap-mini-main" data-cap="toggle" title="展开或收起对话">
        <span class="ag-spinner" aria-hidden="true"></span><span class="cap-mini-phase">正在思考</span><span class="cap-mini-time num"></span>
      </button>
      <button type="button" class="cap-mini-stop" data-cap="stop" title="停止本轮" aria-label="停止本轮">${ICON_STOP}</button>
    </div>
    <span class="cap-rz" data-rz="e" aria-hidden="true"></span><span class="cap-rz" data-rz="w" aria-hidden="true"></span>`);
  const mini = pill.querySelector(".cap-mini");
  // v1.43.6：运行中输入框照常可用（发出的消息排队到这一轮结束），状态条放进输入框右侧
  card.insertBefore(mini, card.querySelector(".cap-open"));
  const PH_IDLE = ta.placeholder;
  const PH_BUSY = "正在处理，也可以接着发，这一轮结束后按顺序处理";

  // ---------------------------------------------------------- 位置与大小
  let busy = false;
  const pos = load(); // { pill: {x, b, w}, win: {x, y, w, h} | undefined }
  const vw = () => document.documentElement.clientWidth;
  const vh = () => window.innerHeight;
  const defaultPillW = () => clamp(Math.round(vw() * 0.42), 440, 720);

  function placePill() {
    const w = clamp(pos.pill?.w || defaultPillW(), PILL_MIN_W, vw() - MARGIN * 2);
    const x = clamp(pos.pill?.x ?? Math.round((vw() - w) / 2), MARGIN, vw() - w - MARGIN);
    const h = pill.offsetHeight || 48;
    const b = clamp(pos.pill?.b ?? 22, MARGIN, Math.max(MARGIN, vh() - h - MARGIN));
    // 运行中缩成小状态条：宽度随内容，摆在胶囊原来位置的正中
    pill.style.width = `${w}px`;
    const mw = w;
    pill.style.left = `${Math.round(x + (w - mw) / 2)}px`;
    pill.style.bottom = `${b}px`;
  }
  function placeWin() {
    if (win.hidden) return;
    if (pos.win) {
      const w = clamp(pos.win.w, WIN_MIN_W, vw() - MARGIN * 2);
      const h = clamp(pos.win.h, WIN_MIN_H, vh() - MARGIN * 2);
      win.classList.remove("is-auto");
      Object.assign(win.style, { width: `${w}px`, height: `${h}px`, maxHeight: "", bottom: "", left: `${clamp(pos.win.x, MARGIN, vw() - w - MARGIN)}px`, top: `${clamp(pos.win.y, MARGIN, vh() - h - MARGIN)}px` });
    } else {
      // 没拖过：贴在胶囊上方，上方不够高就放到下方
      const p = pill.getBoundingClientRect();
      const w = clamp(Math.max(p.width, 560), WIN_MIN_W, vw() - MARGIN * 2);
      const above = p.top - 10 - MARGIN;
      const below = vh() - p.bottom - 10 - MARGIN;
      const up = above >= 260 || above >= below;
      // 高度随对话内容，最高到这个数；在上方时底边贴着胶囊
      const maxH = clamp(Math.min(up ? above : below, Math.round(vh() * 0.62)), 160, 640);
      win.classList.add("is-auto");
      Object.assign(win.style, { width: `${w}px`, height: "", maxHeight: `${maxH}px`, left: `${clamp(p.left + p.width / 2 - w / 2, MARGIN, vw() - w - MARGIN)}px`,
        top: up ? "" : `${p.bottom + 10}px`, bottom: up ? `${vh() - p.top + 10}px` : "" });
    }
  }
  const place = () => {
    placePill();
    placeWin();
  };

  // ---------------------------------------------------------- 状态
  const setOpen = (open, { scroll = false } = {}) => {
    win.hidden = !open;
    mount.querySelectorAll('[data-cap="toggle"]').forEach((b) => b.setAttribute("aria-expanded", String(open)));
    if (open) {
      placeWin();
      if (scroll) {
        const log = win.querySelector(".ag-log");
        log.scrollTop = log.scrollHeight;
      }
    }
  };
  const syncText = () => pill.classList.toggle("has-text", Boolean(ta.value.trim()) || Boolean(card.querySelector(".ag-chip, .ag-att")));
  const paintMini = () => {
    const phase = panel.actPhase || (busy ? "working" : "");
    mini.dataset.phase = phase;
    mini.querySelector(".cap-mini-phase").textContent = PHASE[phase] || "正在运行";
    const s = panel.actStart ? Math.max(0, Math.round((Date.now() - panel.actStart) / 1000)) : 0;
    mini.querySelector(".cap-mini-time").textContent = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : s ? `${s}s` : "";
    // 要本人点确认时，把对话浮窗弹出来，按钮在里面
    if (phase === "approval" && win.hidden) setOpen(true, { scroll: true });
  };
  const setMenu = (open) => {
    pill.classList.toggle("bar-open", open);
    card.querySelector('[data-cap="menu"]')?.setAttribute("aria-expanded", String(open));
  };
  const setBusy = (b) => {
    const was = busy;
    busy = Boolean(b);
    if (busy) setMenu(false);
    pill.classList.toggle("is-busy", busy);
    mini.hidden = !busy;
    ta.placeholder = busy ? PH_BUSY : PH_IDLE;
    syncText(); // 发出后输入框已清空
    if (busy) paintMini();
    if (was && !busy) setOpen(true, { scroll: true }); // 这一轮结束：把结果弹出来
    requestAnimationFrame(place);
  };

  const wrap = (name, after) => {
    const orig = panel[name];
    if (typeof orig !== "function") return;
    panel[name] = function (...a) {
      const out = orig.apply(this, a);
      try {
        after(...a);
      } catch {}
      return out;
    };
  };
  wrap("_setBusy", (b) => setBusy(b));
  wrap("_setActivity", () => busy && paintMini());
  wrap("_tickActivity", () => busy && paintMini());
  // 带上的引用、素材有增减时，胶囊跟着展开或收回
  const cardWatch = new MutationObserver(syncText);
  for (const el of card.querySelectorAll(".ag-chips, .ag-atts")) cardWatch.observe(el, { childList: true });
  setBusy(panel.busy);

  // 连接出错（登录、重新连接按钮在浮窗里）时把浮窗弹出来
  const sub = win.querySelector(".ag-sub");
  const subWatch = sub ? new MutationObserver(() => !sub.hidden && win.hidden && setOpen(true)) : null;
  subWatch?.observe(sub, { attributes: true, attributeFilter: ["hidden"] });
  // 输入框长高、胶囊展开时，浮窗跟着让位
  const sizeWatch = "ResizeObserver" in window ? new ResizeObserver(() => !pos.win && placeWin()) : null;
  sizeWatch?.observe(pill);

  // ---------------------------------------------------------- 点按
  const onClick = (e) => {
    const b = e.target.closest("[data-cap]");
    if (!b) return;
    const act = b.dataset.cap;
    if (act === "close") setOpen(false);
    else if (act === "toggle") setOpen(win.hidden, { scroll: true });
    else if (act === "stop") pill.querySelector('[data-act="stop"]')?.click();
    else if (act === "menu") setMenu(!pill.classList.contains("bar-open"));
  };
  // 菜单里点了「添加图片、文件」就收起菜单（选文件的对话框接着弹出）
  bar?.querySelector(".ag-bar-plus")?.addEventListener("click", () => setMenu(false));
  // 点菜单和胶囊以外的地方收起菜单；菜单里弹出的模型、权限浮层在胶囊里面，不算外面
  const onDocDown = (e) => {
    if (pill.classList.contains("bar-open") && !pill.contains(e.target)) setMenu(false);
  };
  document.addEventListener("pointerdown", onDocDown, true);
  mount.addEventListener("click", onClick);
  ta.addEventListener("input", syncText);
  const onKey = (e) => {
    // Esc 先关菜单里弹出的浮层（浏览器自己关），再关菜单，最后才关对话浮窗
    if (e.key === "Escape" && pill.classList.contains("bar-open")) {
      // 有浮层开着时不能 preventDefault，否则浏览器不关浮层
      if (!bar?.querySelector(":popover-open")) {
        setMenu(false);
        e.preventDefault();
      }
      return;
    }
    if (e.key === "Escape" && !win.hidden && mount.contains(document.activeElement) && !e.defaultPrevented) setOpen(false);
  };
  document.addEventListener("keydown", onKey);

  // ---------------------------------------------------------- 拖动与改大小
  let drag = null;
  const onDown = (e) => {
    if (e.button !== 0) return;
    const rz = e.target.closest(".cap-rz");
    const inWin = win.contains(e.target);
    const box = inWin ? win : pill;
    if (rz) {
      drag = { kind: "rz", dir: rz.dataset.rz, box };
    } else if (inWin) {
      if (!e.target.closest(".ag-head") || e.target.closest("button, a, input, [popover]")) return;
      drag = { kind: "move", box };
    } else if (pill.contains(e.target)) {
      const onGrip = e.target.closest(".cap-grip");
      const onBare = e.target === pill || e.target === card || e.target === mini;
      if (!onGrip && !onBare) return;
      drag = { kind: "move", box };
    } else {
      return;
    }
    const r = box.getBoundingClientRect();
    Object.assign(drag, { sx: e.clientX, sy: e.clientY, r: { x: r.left, y: r.top, w: r.width, h: r.height }, moved: false });
    e.preventDefault();
    document.body.classList.add("cap-dragging");
  };
  const onMove = (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    let { x, y, w, h } = drag.r;
    const isPill = drag.box === pill;
    if (drag.kind === "move") {
      x = clamp(x + dx, MARGIN, vw() - w - MARGIN);
      y = clamp(y + dy, MARGIN, vh() - h - MARGIN);
    } else {
      const minW = isPill ? PILL_MIN_W : WIN_MIN_W;
      const d = drag.dir;
      if (d.includes("e")) w = clamp(w + dx, minW, vw() - MARGIN - x);
      if (d.includes("w")) {
        const nw = clamp(w - dx, minW, x + w - MARGIN);
        x += w - nw;
        w = nw;
      }
      if (!isPill && d.includes("s")) h = clamp(h + dy, WIN_MIN_H, vh() - MARGIN - y);
      if (!isPill && d.includes("n")) {
        const nh = clamp(h - dy, WIN_MIN_H, y + h - MARGIN);
        y += h - nh;
        h = nh;
      }
    }
    if (isPill) {
      // 小状态条比胶囊窄：按胶囊的整条宽度来记位置，状态条居中
      const fullW = drag.kind === "rz" ? w : (pos.pill?.w || parseFloat(pill.style.width) || w);
      const cx = x + w / 2;
      pos.pill = { w: Math.round(fullW), x: Math.round(drag.kind === "rz" ? x : cx - fullW / 2), b: Math.round(vh() - y - h) };
      placePill();
      if (!pos.win) placeWin();
    } else {
      pos.win = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
      placeWin();
    }
  };
  const onUp = () => {
    if (!drag) return;
    if (drag.moved) save(pos);
    drag = null;
    document.body.classList.remove("cap-dragging");
  };
  mount.addEventListener("pointerdown", onDown);
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
  const onDbl = (e) => {
    if (!e.target.closest(".ag-head") || e.target.closest("button")) return;
    delete pos.win;
    save(pos);
    placeWin();
  };
  win.addEventListener("dblclick", onDbl);
  window.addEventListener("resize", place);

  syncText();
  place();
  requestAnimationFrame(place);

  current = {
    mount,
    cleanup() {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDocDown, true);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("resize", place);
      subWatch?.disconnect();
      cardWatch.disconnect();
      sizeWatch?.disconnect();
      document.body.classList.remove("cap-dragging");
      mount.remove();
    },
  };
}
