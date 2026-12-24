// 一站式分析工作台｜「重启网站」图标（顶栏最右；稿件页在标签栏最右）。
// 点击后请求 POST /api/restart：服务端原地重启并载入最新后台代码（进程号、终端窗口不变）；
// 这里等 /api/meta 的 boot 标识变了（说明新进程已起来）再刷新当前页。
// 有 Agent 对话正在回复、或有写入／发送没做完时，服务端拒绝重启并说明原因。
// 标签栏会整段重绘，所以用事件委托：任何带 data-restart 的按钮都生效。
import { api, send, toast } from "./util.js";

const TITLE = "重启网站";
export const RESTART_BTN = `<button type="button" class="wb-restart-btn" data-restart aria-label="${TITLE}" title="${TITLE}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg></button>`;
let busy = false;

function mark(on, title) {
  document.querySelectorAll("[data-restart]").forEach((b) => {
    b.classList.toggle("is-busy", on);
    b.disabled = on;
    b.title = title;
  });
}

export function initRestart() {
  if (document.documentElement.dataset.restartBound) return;
  document.documentElement.dataset.restartBound = "1";
  document.addEventListener("click", async (ev) => {
    if (!ev.target.closest?.("[data-restart]") || busy) return;
    busy = true;
    mark(true, "正在重启…");
    let boot;
    try {
      boot = (await send("restart")).boot;
    } catch (e) {
      busy = false;
      mark(false, TITLE);
      toast(e.message, "error");
      return;
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 30000) {
      await new Promise((r) => setTimeout(r, 600));
      try {
        const meta = await api("meta");
        if (meta.boot && meta.boot !== boot) {
          location.reload();
          return;
        }
      } catch { /* 新进程还没起来 */ }
    }
    busy = false;
    mark(false, TITLE);
    toast("30 秒内没有恢复，请双击「启动工作台.command」重新启动。", "error");
  });
}
