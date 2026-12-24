// 一站式分析工作台｜顶栏的热点库同步时间。
// 后台在启动时和白天每小时的 30 分自动从 GitHub 拉热点库（app/radar_sync.py）；这里只显示最后一次同步成功的时间。
// 平时是一行灰字；只有同步失败才变成提示色，悬停看原因，点一下立刻再拉一次。
// 拉到新内容时刷新「线索」旁的数字；停在总览且没在输入时顺手重绘总览。
import { api, send, toast } from "./util.js";
import { refreshBadge } from "./radar.js";

const POLL_MS = 5 * 60 * 1000;
const CSS = `
.wb-sync{display:inline-flex;align-items:center;height:30px;padding:0 2px;border:0;background:none;color:var(--muted);font:inherit;font-size:12.5px;white-space:nowrap;cursor:pointer}
.wb-sync:hover{color:var(--text)}
.wb-sync:disabled{cursor:default}
.wb-sync[data-state="error"]{color:var(--danger,#b3261e)}
.wb-sync .num{margin:0 4px}
@media (max-width:1180px){.wb-sync[data-state="ok"]{display:none}}
@media print{.wb-sync{display:none!important}}
`;
let el, lastCommit, busy = false;

const pad = (n) => String(n).padStart(2, "0");
function when(iso) {
  const d = new Date(iso);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

function paint(s) {
  if (!s.exists) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  if (s.error) {
    el.dataset.state = "error";
    el.textContent = "热点库同步失败";
    el.title = `${s.error}\n${s.last_ok_at ? `上次成功是 ${when(s.last_ok_at)}。` : ""}点一下再拉一次。`;
  } else {
    el.dataset.state = "ok";
    el.innerHTML = s.last_ok_at ? `热点库<span class="num">${when(s.last_ok_at)}</span>同步` : "热点库还没同步过";
    el.title = `${s.auto ? "打开工作台时和白天每小时的 30 分自动从 GitHub 拉取。" : "自动同步已关闭。"}点一下立刻拉一次。`;
  }
}

function onNewData() {
  refreshBadge();
  const onHome = !location.hash || location.hash === "#/" || location.hash === "#";
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || "") || document.activeElement?.isContentEditable;
  if (onHome && !typing && !document.querySelector("dialog[open]")) window.dispatchEvent(new HashChangeEvent("hashchange"));
}

async function poll() {
  if (busy || document.hidden) return;
  try {
    const s = await api("radar/sync");
    paint(s);
    if (lastCommit !== undefined && s.last_commit && s.last_commit !== lastCommit) onNewData();
    lastCommit = s.last_commit;
  } catch { /* 网站正在重启或接口还没上线：保持原样 */ }
}

async function manual() {
  if (busy) return;
  busy = true;
  el.disabled = true;
  el.dataset.state = "ok";
  el.textContent = "同步中…";
  try {
    await send("radar/sync");
  } catch (e) {
    toast(e.message, "error");
  }
  busy = false;
  el.disabled = false;
  await poll();
}

export function initRadarSync() {
  const box = document.querySelector(".top-actions");
  if (!box || el) return;
  document.head.appendChild(Object.assign(document.createElement("style"), { textContent: CSS }));
  el = Object.assign(document.createElement("button"), { type: "button", className: "wb-sync", hidden: true });
  el.addEventListener("click", manual);
  box.prepend(el);
  poll();
  setInterval(poll, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
}
