// 企业微信在线文档：稿件页工具条上的「建在线文档 / 更新在线文档」。后端见 app/wecom_doc.py。
// 第一次点：确认标题和权限后新建并写入；以后再点：直接用最新主稿覆盖同一份文档。
// 在线版本被人改过、或要另建一份时，都要再确认一次。
import { api, send, esc, toast, ICONS } from "./util.js";

const PROMPT = `请帮我恢复企业微信连接器的授权，只做连接，不要创建、修改或删除任何文档，也不要发消息。
1. 刷新企业微信连接器的用户授权；需要我扫码或确认时，把二维码或入口给我。
2. 确认 ~/.workbuddy/cli-env/wecom-cli.sh 已更新（看修改时间即可），不要手改它，也不要显示任何 token 或密钥。
3. 加载这个文件后运行一次只读检查：wecom-cli doc search --json '{"keywords":["Roblox"],"limit":1}'，告诉我是否成功。`;

let cur = null; // { rid, st, timer }

const ICON_CLOUD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 13v8"/><path d="M4 14.9A7 7 0 1 1 15.7 8h1.8a4.5 4.5 0 0 1 2.5 8.2"/><path d="m8 17 4-4 4 4"/></svg>';

export function wecomButtonHtml() {
  return `<button type="button" class="btn tb-ic" id="btn-wecom" aria-label="在线文档" hidden>${ICON_CLOUD}</button>
    <a class="icon-btn" id="wecom-open" target="_blank" rel="noopener noreferrer" hidden title="打开在线文档" aria-label="打开在线文档">${ICONS.arrow}</a>`;
}

export function bindWecom(r) {
  disposeWecom();
  const btn = document.getElementById("btn-wecom");
  if (!btn) return;
  const me = (cur = { rid: r.id, st: null, timer: null });
  btn.addEventListener("click", () => {
    if (!me.st || me.st.job?.status === "running") return;
    if (me.st.bound) run(me, {});
    else openCreate(me, false);
  });
  load(me);
}

export function disposeWecom() {
  if (cur) clearTimeout(cur.timer);
  cur = null;
}

// 稿件内容变了（改字、Agent 改稿）：重新看一下在线文档是不是落后了
export function refreshWecom() {
  if (cur && cur.st?.job?.status !== "running") load(cur);
}

async function load(me) {
  try {
    const st = await api(`reports/${me.rid}/wecom`);
    if (cur !== me) return;
    me.st = st;
    paint(me);
    if (st.job?.status === "running") watch(me, st.job.id);
  } catch (e) {
    if (cur === me && e.status === 409) paint(me, e.message);
  }
}

function paint(me, error = "") {
  const btn = document.getElementById("btn-wecom");
  const open = document.getElementById("wecom-open");
  if (!btn || !open) return;
  const st = me.st || {};
  const busy = st.job?.status === "running";
  btn.hidden = false;
  btn.disabled = busy || Boolean(error);
  btn.setAttribute("aria-busy", String(busy));
  const label = busy ? `${st.job.step || "写入中"}…` : st.bound ? "更新在线文档" : "建在线文档";
  // 平时只留图标；写入中把进度字样跟在图标后面；主稿有改动还没写进去时，图标右上角一个小点
  btn.innerHTML = `${ICON_CLOUD}${busy ? `<span>${esc(label)}</span>` : ""}${!busy && st.stale ? '<span class="tb-dot" aria-hidden="true"></span>' : ""}`;
  btn.classList.toggle("is-busy", busy);
  btn.setAttribute("aria-label", `${label}${!busy && st.stale ? "（主稿有改动）" : ""}`);
  btn.title = error || (st.bound
    ? `${label}：用最新主稿覆盖企业微信在线文档${st.stale ? "（主稿有改动，还没写进去）" : ""}${st.synced_at ? `（上次写入 ${st.synced_at.slice(5, 16).replace("T", " ")}）` : ""}`
    : `${label}：新建一份企业微信智能文档，把最新主稿写进去`);
  open.hidden = !st.url;
  if (st.url) open.href = st.url;
}

async function run(me, body) {
  try {
    const { job } = await send(`reports/${me.rid}/wecom`, body);
    me.st = { ...me.st, job };
    if (cur === me) paint(me);
    watch(me, job.id);
  } catch (e) {
    fail(me, e.data?.code, e.message);
  }
}

function watch(me, id) {
  clearTimeout(me.timer);
  me.timer = setTimeout(async () => {
    if (cur !== me) return;
    let st;
    try { st = await api(`reports/${me.rid}/wecom`); } catch { return watch(me, id); }
    if (cur !== me) return;
    me.st = st;
    paint(me);
    const job = st.job;
    if (!job) return toast("工作台重启过，这次写入没做完，请再点一次", "error");
    if (job.status === "running") return watch(me, id);
    if (job.status === "done") {
      if (job.warnings?.length) return openResult(me, job);
      return toast(job.created ? "在线文档已建好，点右边的箭头打开" : "在线文档已更新到最新稿", "ok");
    }
    if (job.status === "conflict") return openConflict(me, job.message);
    fail(me, job.code, job.message, job.renew);
  }, 900);
}

function fail(me, code, message, renew) {
  if (cur !== me) return;
  if (code === "auth") return openAuth(me, message, renew);
  if (code === "remote" && me.st?.bound) {
    return dialog("没有写入在线文档", `<p>${esc(message)}</p><p class="small muted">如果原来的文档已被删除，可以另建一份。</p>`,
      [["关闭"], ["另建一份…", () => openCreate(me, true)]]);
  }
  toast(message, "error");
}

// ---------------------------------------------------------------- 弹窗（复用全站的 dlg-panel）
function dialog(title, html, actions) {
  const dlg = document.getElementById("dlg-panel");
  const body = document.getElementById("dlg-panel-body");
  document.getElementById("dlg-panel-title").textContent = title;
  body.innerHTML = `<div class="wecom-dlg">${html}<div class="wecom-foot">${actions.map(([label], i) =>
    `<button type="button" class="btn${i === actions.length - 1 && actions.length > 1 ? " primary" : ""}" data-i="${i}">${esc(label)}</button>`).join("")}</div></div>`;
  body.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => {
    const fn = actions[Number(b.dataset.i)][1];
    if (fn?.keepOpen) return fn();
    dlg.close();
    fn?.();
  }));
  if (!dlg.open) dlg.showModal();
}

const list = (items) => (items?.length ? `<ul class="small">${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");

async function openCreate(me, fresh) {
  let st;
  try { st = await api(`reports/${me.rid}/wecom?plan=1`); } catch (e) { return toast(e.message, "error"); }
  if (cur !== me) return;
  const p = st.plan;
  dialog(fresh ? "另建一份在线文档" : "新建在线文档", `
    <dl class="wecom-facts">
      <dt>标题</dt><dd>${esc(p.title)}</dd>
      <dt>内容</dt><dd>${esc(st.file)}${p.images ? `，含 ${p.images} 张图` : ""}</dd>
      <dt>位置</dt><dd>你在 WorkBuddy 里授权的企业微信账号</dd>
      <dt>谁能看</dt><dd>企业内成员需申请，企业外禁止加入</dd>
    </dl>
    ${list(p.warnings)}
    ${fresh ? '<p class="small muted">原来的文档会保留，以后「更新在线文档」只更新新建的这份。</p>' : ""}`,
  [["取消"], ["新建并写入", () => run(me, { confirm: p.title, fresh })]]);
}

function openConflict(me, message) {
  dialog("在线文档被改过", `<p>${esc(message)}。</p><p><a href="${esc(me.st.url)}" target="_blank" rel="noopener noreferrer">先打开看看</a></p>`,
    [["取消"], ["另建一份…", () => openCreate(me, true)], ["覆盖在线文档", () => run(me, { force: true })]]);
}

function openAuth(me, message, renew) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(PROMPT); toast("已复制，发给 WorkBuddy 即可", "ok"); } catch { toast("复制失败", "error"); }
  };
  copy.keepOpen = true;
  // 续期页面只认企业微信自己的域名
  const ok = /^https:\/\/work\.weixin\.qq\.com\//.test(renew || "");
  const go = () => window.open(renew, "_blank", "noopener,noreferrer");
  go.keepOpen = true;
  dialog("需要重新授权企业微信", `<p>${esc(message)}。</p><p class="small muted">${ok
    ? "建议重新授权文档权限：读取和写入两项都要授权，有效期以授权页面显示的为准。网页打不开时，到企业微信「工作台 - 智能机器人」里授权。急用时也可以让 WorkBuddy 重新连接。"
    : "可以把一段现成的话发给 WorkBuddy，让它帮你连。"}</p>`,
  ok ? [["关闭"], ["复制给 WorkBuddy 的话", copy], ["打开授权页面", go]] : [["关闭"], ["复制给 WorkBuddy 的话", copy]]);
}

function openResult(me, job) {
  dialog(job.created ? "在线文档已建好" : "在线文档已更新", `<p><a href="${esc(job.url)}" target="_blank" rel="noopener noreferrer">打开在线文档</a></p>
    <p class="small muted">有几处和主稿不一样：</p>${list(job.warnings)}`, [["关闭"]]);
}
