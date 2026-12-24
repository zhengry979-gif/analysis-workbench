// 一站式分析工作台｜顶栏图标的悬停提示（v1.46）
// 顶栏和稿件页标签栏只留图标，名称靠这里弹出：鼠标悬停或键盘聚焦时，在按钮正下方显示 data-tip（和 data-kbd 快捷键）。
// 原生 title 要等一秒多才出，这里立即显示；同一按钮若还带 title（如重启图标在重启中改成「正在重启…」），就拿来用并去掉，免得出两个提示。
// 当前分区那一格已经写着名称，不再弹。
const SCOPE = "#site-header, #wb-tabs, .wb-toolbar";
const tip = document.createElement("div");
tip.className = "tb-tip";
tip.setAttribute("role", "tooltip");
tip.hidden = true;
document.body.appendChild(tip);
let cur = null;

function target(el) {
  const t = el?.closest?.("[data-tip], [title]");
  return t && t.closest(SCOPE) ? t : null;
}

function show(el) {
  if (el.title) {
    el.dataset.tip = el.title;
    el.removeAttribute("title");
  }
  const text = el.dataset.tip;
  if (!text || el.classList.contains("active")) return hide();
  cur = el;
  tip.textContent = text;
  if (el.dataset.kbd) {
    const k = document.createElement("kbd");
    k.textContent = el.dataset.kbd;
    tip.appendChild(k);
  }
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
  tip.style.left = `${left}px`;
  tip.style.top = `${r.bottom + 6}px`;
}

function hide() {
  cur = null;
  tip.hidden = true;
}

document.addEventListener("pointerover", (e) => {
  const t = target(e.target);
  if (t && t !== cur) show(t);
  else if (!t && cur) hide();
});
document.addEventListener("focusin", (e) => {
  const t = target(e.target);
  if (t && t.matches(":focus-visible")) show(t);
});
document.addEventListener("focusout", hide);
document.addEventListener("pointerdown", hide, true);
window.addEventListener("scroll", hide, true);
window.addEventListener("hashchange", hide);
