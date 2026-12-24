// 一站式分析工作台｜稿件页底部状态栏（v1.54；v1.55 按样稿改成：页码、字数、模式、上下文、缩放）
// 只读页面上已有的东西（纸面、编辑按钮、Agent 的上下文用量），不改别的模块；离开稿件页就隐藏。
const A4 = 297 / 210; // 页数按 A4 高宽比折算，不是真分页，所以写「约」
const PAPER_W = 794; // A4 在 96dpi 下的宽度，和 fluent.css 的纸宽一致
const LS_ZOOM = "wb.paper.zoom";
const STEPS = [70, 80, 90, 100, 110, 125, 150];
const bar = document.createElement("div");
bar.className = "fl-status";
bar.hidden = true;
bar.innerHTML = `<span data-k="page" title="按 A4 纸折算，打印时会有出入"></span><span data-k="words"></span><span data-k="mode"></span><span class="fl-sp"></span>
  <button type="button" data-k="ctx" title="当前对话的上下文用量" hidden></button>
  <span class="fl-zoom" role="group" aria-label="纸面缩放"><button type="button" data-zoom="-1" aria-label="缩小">−</button><button type="button" data-zoom="0" title="点一下回到 100%"></button><button type="button" data-zoom="1" aria-label="放大">+</button></span>`;
document.body.appendChild(bar);
const $ = (k) => bar.querySelector(`[data-k="${k}"]`);
const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };

const paper = () => (document.body.classList.contains("dsh") ? document.querySelector(".wb-doc .paper") : null);

function countWords(text) {
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const latin = (text.match(/[A-Za-z0-9]+(?:[.'’-][A-Za-z0-9]+)*/g) || []).length;
  return cjk + latin;
}

function mode() {
  const e = document.getElementById("btn-edit");
  if (!e) return "";
  if (e.disabled) return "只读";
  return e.getAttribute("aria-pressed") === "true" ? "编辑中" : "阅读";
}

function pages(p) {
  const r = p.getBoundingClientRect();
  // 窗口窄时纸会变窄，按面积折回 A4 宽度，页数不随窗口变
  const base = PAPER_W * (zoom / 100);
  const h = r.width ? (base * base * A4) / Math.min(r.width, base) : 0;
  if (!h) return "";
  const n = Math.max(1, Math.ceil(r.height / h - 0.02));
  const view = p.parentElement.getBoundingClientRect();
  const at = Math.min(n, Math.max(1, Math.floor((view.top + view.height / 2 - r.top) / h) + 1));
  return `第 ${at} 页，约 ${n} 页`;
}

let zoom = 100;
try { zoom = Number(localStorage.getItem(LS_ZOOM)) || 100; } catch {}
function applyZoom() {
  document.documentElement.style.setProperty("--paper-zoom", String(zoom / 100));
  put(bar.querySelector('[data-zoom="0"]'), `${zoom}%`);
}
bar.addEventListener("click", (e) => {
  const z = e.target.closest("[data-zoom]");
  if (z) {
    const d = Number(z.dataset.zoom);
    zoom = d === 0 ? 100 : d > 0 ? STEPS.find((x) => x > zoom) || zoom : [...STEPS].reverse().find((x) => x < zoom) || zoom;
    try { localStorage.setItem(LS_ZOOM, String(zoom)); } catch {}
    // 缩放后仍停在原来看的那一段
    const sc = document.querySelector(".wb-shell > .wb-doc");
    const f = sc ? (sc.scrollTop + sc.clientHeight / 2) / sc.scrollHeight : 0;
    applyZoom();
    if (sc) sc.scrollTop = f * sc.scrollHeight - sc.clientHeight / 2;
    refresh(false);
  } else if (e.target.closest('[data-k="ctx"]')) {
    // 明细用输入框旁那个圆环的浮层；Agent 收着时先打开
    if (document.getElementById("wb-shell")?.classList.contains("agent-collapsed")) document.getElementById("btn-agent-toggle")?.click();
    document.querySelector("#agent-mount [data-ctx-ring]")?.click();
  }
});
applyZoom();

function refresh(full) {
  const p = paper();
  const on = !!p;
  if (bar.hidden === on) bar.hidden = !on;
  document.body.classList.toggle("has-fl-status", on);
  if (!on) return;
  if (full) put($("words"), `${countWords(p.innerText || "").toLocaleString("zh-CN")} 字`);
  put($("page"), pages(p));
  put($("mode"), mode());
  const pct = /\((\d+)%\)/.exec(document.querySelector("#agent-mount [data-ctx-ring]")?.title || "")?.[1];
  $("ctx").hidden = !pct;
  if (pct) put($("ctx"), `上下文 ${pct}%`);
}

let t = 0;
let wantFull = false;
function soon(full) {
  wantFull = wantFull || full;
  clearTimeout(t);
  t = setTimeout(() => { const f = wantFull; wantFull = false; refresh(f); }, wantFull ? 300 : 60);
}
new MutationObserver(() => soon(true)).observe(document.getElementById("app") || document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-pressed", "disabled", "title"] });
new MutationObserver(() => soon(true)).observe(document.body, { attributes: true, attributeFilter: ["class"] });
addEventListener("hashchange", () => soon(true));
addEventListener("resize", () => soon(false));
document.addEventListener("scroll", () => soon(false), { passive: true, capture: true });
soon(true);

// 打印一律用浅色：深色外观下直接打印，正文会印成浅灰字
const root = document.documentElement;
let themeBefore = "";
addEventListener("beforeprint", () => {
  if (root.dataset.theme !== "dark") return;
  themeBefore = "dark";
  root.dataset.theme = "light";
});
addEventListener("afterprint", () => {
  if (themeBefore) root.dataset.theme = themeBefore;
  themeBefore = "";
});
