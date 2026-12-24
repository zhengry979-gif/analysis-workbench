// 一站式分析工作台｜热点资讯「问 AI」（2026-12-22）
// 随页面板在热点资讯页的样子：每条资讯一段自己的对话，页面选到哪条，面板就换到哪条。
// 换走时没答完的在后台接着答；内容由后端 hotask.py 按资讯存在本机，网站重启后仍能看到并接着问。
// 其他页面（快讯、每周一游、选稿）照旧共用一段跟着换页的对话。
import { AgentPanel } from "./agent-panel.js";
import { api, send, esc, markdown } from "./util.js";

const LS_DOCK_CHAT = "wb.dock.chat"; // 与 agent-panel.js 一致：其他页面那段对话的 id
const LS_MODEL = "wb.model.last";
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} };
const changed = () => document.dispatchEvent(new CustomEvent("wb:asks-changed"));

const HINT = "关于这条资讯，想知道什么直接问。会自动带上它的内容和来源链接；只回答，不改文件。";

export const ASK_STARTERS = [
  "打开原文，说清楚它到底新在哪，跟以前的做法差在哪",
  "哪些是官方自己的说法，哪些有第三方验证",
  "有没有同类产品或类似的事，放在一起比一比",
  "我们以前写过相关内容吗，列出处",
];

// 发给 Agent 的资讯全文：页面上看不到的来源网址、采集端原文也一起带上
export function askText(ev, g) {
  const lines = [
    `本人正在看的资讯：${g.title || ev.title}`,
    g.title && g.title !== ev.title ? `采集端原标题：${ev.title}` : "",
    `栏目：${ev.category}　资讯日期：${ev.event_date || "未写"}　采集日期：${ev.date}　AI 预评：${ev.stars} 星`,
    g.region ? `主体 / 地区：${g.region}` : "",
    g.brief ? `\n事件简介：${g.brief}` : "",
    g.points.length ? `\n具体介绍：\n${g.points.map((p) => `- ${p.title ? `${p.title}：` : ""}${p.text}`).join("\n")}` : "",
    ev.why ? `\n采集端打星理由：${ev.why}` : "",
    ev.summary ? `\n采集端核心事实：${ev.summary}` : "",
    ev.sources.length ? `\n来源链接：\n${ev.sources.map((s) => `- ${s.name ? `${s.name}：` : ""}${s.url}`).join("\n")}` : "\n来源链接：无",
  ];
  return lines.filter(Boolean).join("\n");
}

export class DockPanel extends AgentPanel {
  // ctx.thread：资讯键；其他页面没有这个字段，归到共用的那段
  _want() {
    try { return this.pageContext?.()?.thread || ""; } catch { return ""; }
  }

  async _init() {
    await super._init();
    this._ready = true;
    this.syncThread();
  }

  refreshPageContext() {
    super.refreshPageContext();
    this.syncThread();
  }

  // 正在发送时页面换了条：问题和附带内容都按发送那一刻的算，发完再换
  _pageCtx(ignoreOff = false) {
    return this._frozen ? this._frozen.ctx : super._pageCtx(ignoreOff);
  }

  async _send() {
    if (this._sending) return;
    this._sending = true;
    try {
      if (this._switching) await this._switching;
      this._frozen = { ctx: super._pageCtx() };
      await super._send();
      if (this.chat) (this._sentCtx ||= new Map()).set(this.chat.id, this.pageSent);
    } finally {
      this._sending = false;
      this._frozen = null;
      if (this._thread) changed();
      this.refreshPageContext();
    }
  }

  syncThread() {
    if (!this._ready || this._sending || this._switching) return;
    const want = this._want();
    if (want === (this._thread || "")) return;
    this._switching = this._switchThread(want).catch(() => {}).finally(() => {
      this._switching = null;
      this.syncThread(); // 换的过程中又选了别的条
    });
  }

  async _switchThread(want) {
    const ta = this.$(".ag-compose textarea");
    const typed = (this._typed ||= new Map());
    let live = null;
    let saved = null;
    try {
      if (want) ({ live, saved } = await api(`hotask/${encodeURIComponent(want)}`));
      else {
        const id = lsGet(LS_DOCK_CHAT);
        if (id) live = (await api(`chats/${encodeURIComponent(id)}`)).chat;
        if (live && (live.report_id || live.status === "closed" || live.status === "error")) live = null;
      }
    } catch { live = null; }
    typed.set(this._thread || "", ta.value); // 没发出去的字留在原来那条
    this._thread = want;
    this.chats.clear();
    this._detach();
    this.newRole = null;
    this.bind = want ? { hot: want } : null;
    this.hint = want ? HINT : "";
    this._savedId = null;
    ta.value = typed.get(want) || "";
    this._ph ||= ta.placeholder;
    ta.placeholder = want ? "就这条资讯提问（Enter 发送，Shift+Enter 换行）" : this._ph;
    ta.dispatchEvent(new Event("input"));
    if (live) {
      this.agentId = live.agent;
      this.chats.set(live.agent, live);
      this._attach(live);
      return;
    }
    // 看过用别的模型答的那条之后，新的一条仍用本人平时选的模型
    const m = this.models.find((x) => x.id === lsGet(LS_MODEL));
    if (m) { this.modelId = m.id; this.agentId = m.agent; }
    this._renderEmpty();
    if (saved?.events?.length) this._showSaved(saved);
  }

  // 代理进程已经收掉（问的条数多了、网站重启过）：先把存下来的问答摆出来，再发消息时作为前文带上
  _showSaved(saved) {
    this._savedId = saved.id;
    this.chatTurns = 0;
    const one = (e) => {
      if (e.type === "handoff") return (e.events || []).map(one).join("");
      if (e.type === "user") return `<div class="ag-msg user">${esc(e.text || "")}</div>`;
      if (e.type === "message") return `<div class="ag-msg agent">${markdown(e.text || "")}</div>`;
      if (e.type === "error" && /代理进程已退出/.test(e.message || "")) return ""; // 网站重启、收掉进程都会留下这句，不算出错
      if (e.type === "error") return `<div class="ag-note error">${esc(e.message || "")}</div>`;
      return "";
    };
    const log = this.$(".ag-log");
    log.innerHTML = `${saved.events.map(one).join("")}<div class="ag-handoff-sep">之前问过的，接着问会带上前文</div>`;
    log.scrollTop = log.scrollHeight;
  }

  async _create(handoffFrom = null) {
    const from = handoffFrom || (this._thread && this._savedId) || null;
    this._savedId = null;
    return super._create(from);
  }

  _attach(chat) {
    const keep = lsGet(LS_DOCK_CHAT);
    super._attach(chat);
    if (this._thread) lsSet(LS_DOCK_CHAT, keep); // 资讯的对话不占其他页面那段的位置
    this.pageSent = this._sentCtx?.get(chat.id) ?? null;
  }

  _syncModelFromChat() {
    const keep = lsGet(LS_MODEL);
    super._syncModelFromChat();
    if (this._thread) lsSet(LS_MODEL, keep);
  }

  _onEvent(ev) {
    super._onEvent(ev);
    // 这一轮可能改过页面上正开着的稿子（Agent 用自带工具写盘，网站收不到「已写入」），告诉页面重新读一次
    if (["turn_end", "file_changed", "error"].includes(ev.type)) document.dispatchEvent(new CustomEvent("wb:agent-turn"));
    if (this._thread && (ev.type === "turn_end" || ev.type === "error")) changed();
  }

  async _onClick(e) {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "new" && this._thread) {
      if (this._sending) return;
      await send(`hotask/${encodeURIComponent(this._thread)}`, {}, "DELETE").catch(() => {});
      this._savedId = null;
      await super._onClick(e);
      changed();
      return;
    }
    return super._onClick(e);
  }

  async _showHistory() {
    if (!this._thread) return super._showHistory();
    document.getElementById("dlg-panel-title").textContent = "历史对话";
    document.getElementById("dlg-panel-body").innerHTML = '<p class="muted">每条资讯各有一段对话，存在这台电脑上。回到那条资讯就能看到，也能接着问。点「新对话」会清掉这一条的问答。</p>';
    document.getElementById("dlg-panel").showModal();
  }
}
