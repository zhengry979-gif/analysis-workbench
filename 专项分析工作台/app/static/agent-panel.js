// Agent 对话面板：经本机服务的 ACP 客户端连接 Claude / Codex / Gemini，使用各自订阅登录额度。
import { api, send, esc, markdown, toast, relTime, ICONS } from "./util.js";
import { mountSetupGuide, openAgentLogin, openAgentSetup, openAgentUpdate } from "./agent-update.js";

const LS_AGENT = "wb.agent.last";
const LS_DOCK_CHAT = "wb.dock.chat"; // 随页面板当前对话的 id：刷新后接回（网站重启后失效）
const LS_MODEL = "wb.model.last"; // 统一模型选择器：上次选的模型（agents.json 的 models[].id）
const LS_MODEL_RECENT = "wb.model.recent"; // 最近选过的 WorkBuddy 模型：全部列表很长，选过的留在一级菜单
const LS_EFFORT = (modelId) => `wb.effort.${modelId}`;
const KIND_LABEL = { read: "读取", edit: "编辑", delete: "删除", move: "移动", search: "搜索", execute: "执行", think: "思考", fetch: "抓取", switch_mode: "切换模式", other: "工具" };
const PERM_NAME = { "Always Allow": "始终允许", Allow: "允许", Reject: "拒绝" };
const STATUS_LABEL = { pending: "等待", in_progress: "进行中", completed: "完成", failed: "失败" };

function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }

// 面板里展示的 ACP 会话选项（configOptions 的 category）；权限模式沿用单独的下拉框
const CFG_CATS = [
  { cat: "model", label: "模型" },
  { cat: "thought_level", label: "思考" },
  { cat: "speed", label: "快速" },
];
const LS_CFG = (agent) => `wb.cfg.${agent}`;
const LS_CFGOPTS = (agent) => `wb.cfgopts.${agent}`; // 上次见到的选项列表：未连接时也能先选好
function cachedOpts(agent) { try { return JSON.parse(lsGet(LS_CFGOPTS(agent)) || "null"); } catch { return null; } }
// 快速模式按模型记：代理只在当前模型支持时才给出 speed 选项，这里记下每个模型上次连接时有没有（null = 不支持）
const LS_SPEEDMAP = (agent) => `wb.speedmap.${agent}`;
function speedMap(agent) { try { return JSON.parse(lsGet(LS_SPEEDMAP(agent)) || "{}") || {}; } catch { return {}; } }
function cfgPrefs(agent) { try { return JSON.parse(lsGet(LS_CFG(agent)) || "{}"); } catch { return {}; } }
function flatOpts(o) { return (o.options || []).flatMap((x) => (Array.isArray(x.options) ? x.options : [x])); }
function fmtTok(n) {
  if (n == null) return "–";
  if (n >= 1e6) return `${+(n / 1e6).toFixed(n % 1e6 ? 2 : 0)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}K`;
  return String(n);
}
function fmtReset(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = new Date();
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const tmr = new Date(now); tmr.setDate(now.getDate() + 1);
  if (d.toDateString() === tmr.toDateString()) return `明天 ${hm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

const ICON_ARROW_RIGHT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>';
const ICON_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const ICON_LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
const ICON_SHIELD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>';
const ICON_TURBO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>';
const ICON_BOLT = '<svg class="bolt" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>';
const ICON_CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const ICON_CHEV_R = '<svg class="mi-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
const ICON_CHECK = '<svg class="pi-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
const SPARK_GEMINI = '<svg class="ag-brand-spark" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="ag-g-spark" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#4285F4"/><stop offset="45%" stop-color="#34A853"/><stop offset="75%" stop-color="#FBBC05"/><stop offset="100%" stop-color="#EA4335"/></linearGradient></defs><path fill="url(#ag-g-spark)" d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z"/></svg>';
const ICON_CLAUDE = '<svg viewBox="0 0 24 24" aria-hidden="true"><g stroke="#D97757" stroke-width="2" stroke-linecap="round"><path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4"/></g></svg>';
const sparkSolid = (color) => `<svg class="ag-brand-spark" viewBox="0 0 24 24" aria-hidden="true"><path fill="${esc(color || "#7f4bf3")}" d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z"/></svg>`;
const LOGO_WORKBUDDY = `<img class="ag-logo" src="${new URL("./workbuddy-logo.png", import.meta.url).pathname}" alt="">`;
// 经 WorkBuddy 用的模型一律用它的 logo，好和直连的 Claude、GPT 区分开
function modelIcon(idOrName, fallbackColor, agentId) {
  if (agentId === "workbuddy") return LOGO_WORKBUDDY;
  const s = String(idOrName || "").toLowerCase();
  if (s.includes("gemini")) return SPARK_GEMINI;
  if (s.includes("claude")) return ICON_CLAUDE;
  if (s.includes("orchestrator")) return "";
  return sparkSolid(fallbackColor);
}

const AGY_PERMS = [
  { id: "default", name: "Request Review", desc: "Every command requires approval.", icon: ICON_EYE },
  { id: "accept-edits", name: "Default", desc: "Ask before sensitive operations.", icon: ICON_LOCK },
  { id: "auto", name: "Auto", desc: "Automatically decide if commands run.", icon: ICON_SHIELD },
  { id: "turbo", name: "Turbo", desc: "Run all commands without restrictions.", icon: ICON_TURBO },
];
const LS_PERM = (agent) => `wb.perm.${agent}`;
const LS_CMDS = (agent) => `wb.cmds.${agent}`;
const CTX_RING_C = 43.98; // 2 * Math.PI * 7

const BUILTIN_CMDS = [
  { name: "compact", description: "压缩当前会话上下文", source: "常用" },
  { name: "new", description: "新建空白对话", source: "工作台", local: "new" },
  { name: "clear", description: "清空并开启新对话", source: "工作台", local: "new" },
  { name: "plan", description: "切换到只读规划模式", source: "工作台", local: "plan" },
  { name: "review", description: "审读当前主稿结构、逻辑与薄弱环节", source: "写作", expand: "请审读当前主稿的结构、论点衔接与薄弱环节，给出具体修改建议。" },
  { name: "fact-check", description: "核查关键数据与结论的一手来源", source: "写作", expand: "请核查当前主稿中的关键数据、日期与结论的一手来源，标出待核验缺口。" },
  { name: "human-readable-writing", description: "按易读性规范解压长难句并保留原子事实", source: "Skill" },
  { name: "deep-dive-analysis", description: "按专项分析规范推进或复核当前专项", source: "Skill" },
  { name: "svg-visual-verify", description: "制作或视觉核验 SVG 图表", source: "Skill" },
];
function cachedCmds(agent) { try { return JSON.parse(lsGet(LS_CMDS(agent)) || "[]"); } catch { return []; } }

// 多模型协作（agent-ask 派活）
const ROLE_INFO = {
  plan: { label: "独立方案", model: "Gemini Neon" },
  check: { label: "看方案", model: "GPT Sol" },
  check: { label: "看方案", model: "GPT Sol" },
  copy: { label: "文案顾问", model: "Gemini Neon" },
  work: { label: "执行", model: "GPT Astra" },
  review: { label: "审查", model: "GPT Sol" },
};
const DELEG_STATUS = { running: "进行中", done: "已交回", error: "失败", cancelled: "已中止", interrupted: "已中断" };
const ICON_CHATS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h11a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/><path d="M19 9h1a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-1v3l-4-3h-3"/></svg>';
// 并行对话：每个对话上次看到的事件序号，用来标「有新回复」
const LS_SEEN = (id) => `wb.seen.${id}`;
const ICON_TEAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3 19c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><circle cx="17" cy="9" r="2.6"/><path d="M16 14c2.6.1 4.4 1.7 5 4.6"/></svg>';
function agentAskInfo(cmd) {
  const m = String(cmd || "").match(/agent-ask["']?\s+(plan|check|copy|work|review)\b/);
  return m ? { role: m[1], ...ROLE_INFO[m[1]] } : null;
}
function fmtDur(a, b) {
  if (!a) return "";
  const sec = Math.max(0, ((b ? new Date(b) : new Date()) - new Date(a)) / 1000);
  return sec < 60 ? `${Math.round(sec)} 秒` : `${Math.floor(sec / 60)} 分 ${Math.round(sec % 60)} 秒`;
}

const PHASE_LABEL = {
  connecting: "连接中",
  thinking: "思考中",
  working: "执行中",
  approval: "等待确认",
  writing: "输出中",
};

const ATT_ICON = {
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="13" height="14" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>',
  audio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  pdf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 15h8M8 18h5"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>',
};

function attKind(mime = "") {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  return "file";
}

function fmtSize(n = 0) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// 已发送消息里的素材：图片缩略图、视频可直接播放，其余显示为文件卡片（点开在新标签页查看）
function attsHtmlEl(list) {
  const wrap = document.createElement("div");
  wrap.className = "ag-msg-atts";
  wrap.innerHTML = list.map((a) => {
    const url = `/api/uploads/raw?path=${encodeURIComponent(a.path)}`;
    const kind = attKind(a.mime);
    if (kind === "image") return `<a class="ag-msg-att img" href="${url}" target="_blank" rel="noopener" title="${esc(a.name)}"><img src="${url}" alt="${esc(a.name)}" loading="lazy"></a>`;
    if (kind === "video") return `<video class="ag-msg-att vid" src="${url}" controls preload="metadata" title="${esc(a.name)}"></video>`;
    return `<a class="ag-msg-att file" href="${url}" target="_blank" rel="noopener" title="${esc(a.path)}">${ATT_ICON[kind] || ATT_ICON.file}<span>${esc(a.name)}</span><em>${fmtSize(a.size)}</em></a>`;
  }).join("");
  return wrap;
}

export class AgentPanel {
  constructor(mount, { reportId = null, standalone = false, dock = false, bind = null, hint = "", pageContext = null, starters = null, onClose = null, onFileChanged = null, onNotesResolved = null, onChipRemoved = null, onLocate = null, onDelegations = null, rail = false } = {}) {
    this.mount = mount;
    this.rail = rail; // 稿件页左栏在管对话：默认接回或新开「协调」，切换对话由左栏调 switchTo / startNew
    this.newRole = null; // 下一次新开的对话是什么：「coord」协调；null 普通对话
    this.reportId = reportId;
    this.standalone = standalone;
    this.bind = bind; // 新建对话时一并交给后端的绑定（快讯撰写页：{ flash: 事件编号 }）
    this.hint = hint; // 还没开聊时的一句说明；不给就用默认的
    this.dock = dock; // 随页面板：不绑定稿件，跟着换页，自动带上当前页面选中的条目
    this.pageContext = pageContext; // () => { key, label, text } | null
    this.startersFn = starters;
    this.onClose = onClose;
    this.pageOff = null; // 本条被手动移除的页面上下文（换到别的条目后恢复）
    this.pageSent = null; // 本对话里上次已发给 Agent 的页面上下文，没变就不重复发
    this.onFileChanged = onFileChanged;
    this.onNotesResolved = onNotesResolved;
    this.onChipRemoved = onChipRemoved;
    this.onLocate = onLocate;
    this.onDelegations = onDelegations;
    this.delegs = new Map(); // id -> 状态，用于发现「刚交回」
    this.delegOpenWhenDone = new Set();
    this.delegTimer = null;
    this.agents = [];
    this.models = []; // 白名单模型：每个模型对应一个 ACP 代理
    this.modelId = lsGet(LS_MODEL);
    this.chatTurns = 0; // 当前对话已有的用户轮次（含接手的前文），决定换厂商时是否带上前文
    this.agentId = lsGet(LS_AGENT) || "claude";
    this.chats = new Map(); // agentId -> chat summary（当前专项下最近的进行中对话）
    this.chat = null;
    this.es = null;
    this.lastSeq = 0;
    this.chips = [];
    this.atts = []; // 待发送的素材 {id, name, mime, size, status, path, preview}
    this.turnNoteIds = [];
    this.turnEdited = false;
    this.tools = new Map();
    this.curMsg = null;
    this.curThought = null;
    this.planEl = null;
    this.activityEl = null;
    this.actTimer = null;
    this.actStart = 0;
    this.actPhase = null;
    this.actDetail = "";
    this.modesState = null;
    this.modelsState = null;
    this.configState = [];
    this.hoveredModel = null;
    this.selectedMode = null;
    this.agentCommands = [];
    this.slashItems = [];
    this.slashIndex = 0;
    this.permMenuId = `ag-perm-menu-${Math.random().toString(36).slice(2, 8)}`;
    this.cfgMenuId = `ag-cfg-menu-${Math.random().toString(36).slice(2, 8)}`;
    this.ctxPopId = `ag-ctx-pop-${Math.random().toString(36).slice(2, 8)}`;
    this.quotaPopId = `ag-quota-pop-${Math.random().toString(36).slice(2, 8)}`;
    this.busy = false;
    this._render();
    this._init();
  }

  destroy() {
    clearTimeout(this.delegTimer);
    this.delegTimer = null;
    this._clearActivity();
    this.es?.close();
    this.es = null;
    this.mount.innerHTML = "";
  }

  // ------------------------------------------------------------ 外部接口
  addContext(label, text, meta = {}) {
    if (!text) return;
    this.chips.push({ label, text, noteId: meta.noteId || null, noteIds: meta.noteIds || null });
    this._renderChips();
    this.$(".ag-compose textarea").focus();
  }

  // 同一专项里另开的一段对话（过程资料子页面）：只认领、只列出自己这一段
  _scopeQ() {
    return this.bind?.scope ? `?scope=${encodeURIComponent(this.bind.scope)}` : "";
  }

  fillInput(text) {
    const ta = this.$(".ag-compose textarea");
    ta.value = ta.value ? `${ta.value}\n\n${text}` : text;
    ta.focus();
    ta.dispatchEvent(new Event("input"));
  }

  // ------------------------------------------------------------ 骨架
  $(sel) { return this.mount.querySelector(sel); }

  _render() {
    this.mount.innerHTML = `
      <section class="wb-agent${this.standalone ? " standalone" : ""}${this.dock ? " dock" : ""}" aria-label="Agent 对话" data-module="agent-panel" data-module-label="Agent 对话面板" data-source="app/static/agent-panel.js">
        <div class="ag-head">
          <div class="ag-title"></div>
          <span class="spacer"></span>
          <button type="button" class="ag-ctx-ring ag-quota-ring" data-quota-ring popovertarget="${this.quotaPopId}" title="订阅额度" aria-label="订阅额度">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <circle class="ctx-track" cx="10" cy="10" r="7"></circle>
              <circle class="ctx-arc" cx="10" cy="10" r="7"></circle>
            </svg>
          </button>
          <div id="${this.quotaPopId}" class="ag-ctx-pop" popover="auto" aria-label="订阅额度详情"></div>
          <button type="button" class="icon-btn ag-collab-btn" data-act="collab" title="协作：派给其他模型的任务" aria-label="协作" ${this.reportId ? "" : "hidden"}>${ICON_TEAM}<span class="ag-collab-badge" hidden></span></button>
          <button type="button" class="icon-btn ag-collab-btn ag-chats-btn" data-act="chats" title="开着的对话：可同时进行，点开切换或结束" aria-label="开着的对话" hidden>${ICON_CHATS}<span class="ag-collab-badge"></span></button>
          <button type="button" class="icon-btn" data-act="new" title="新对话（当前对话在后台继续）" aria-label="新对话">${ICONS.plus}</button>
          <button type="button" class="icon-btn" data-act="history" title="历史对话" aria-label="历史对话"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg></button>
          ${this.dock ? `<button type="button" class="icon-btn" data-act="close" title="收起面板（快捷键 ]）" aria-label="收起 Agent 面板">${ICONS.close}</button>` : ""}
        </div>
        <div class="ag-sub" hidden>
          <span class="ag-status" data-s="idle">未连接</span>
          <span class="spacer" style="flex:1"></span>
          <button type="button" class="btn small" data-act="login" hidden title="在终端里完成订阅账号登录">登录</button>
          <button type="button" class="btn small" data-act="reconnect" hidden>${ICONS.refresh}重新连接</button>
        </div>
        <div class="ag-log" aria-live="polite"></div>
        <button type="button" class="ag-scroll-btn" data-act="scroll-bottom" hidden>回到底部 ↓</button>
        <div class="ag-input">
          <div class="ag-slash-menu" data-slash-menu hidden role="listbox" aria-label="斜杠命令"></div>
          <div class="ag-compose-card">
            <div class="ag-atts" hidden></div>
            <div class="ag-chips"></div>
            <div class="ag-compose">
              <textarea rows="2" placeholder="输入指令或键入 / 使用斜杠命令…（Enter 发送，Shift+Enter 换行）"></textarea>
            </div>
            <div class="ag-compose-bar">
              <div class="ag-bar-left">
                <button type="button" class="ag-bar-plus" data-act="attach" title="添加图片、视频等素材（也可直接粘贴或拖进来）" aria-label="添加素材">${ICONS.plus}</button>
                <input type="file" class="ag-file-input" multiple hidden accept="image/*,video/*,audio/*,.pdf,.txt,.md,.csv,.json,.xlsx,.xls,.docx,.pptx,.zip">
                <span class="ag-spark-slot" aria-hidden="true"></span>
                <div class="ag-model-group">
                  <div class="ag-cfg" hidden></div>
                  <button type="button" class="ag-pick-btn" data-model-btn hidden aria-label="模型"><span class="lbl"></span>${ICON_CHEV}</button>
                  <span class="ag-model-fallback"></span>
                  <div id="${this.cfgMenuId}" class="ag-model-pop" popover="auto" role="menu" aria-label="模型与思考强度"></div>
                </div>
              </div>
              <div class="ag-bar-right">
                <button type="button" class="ag-ctx-ring" data-ctx-ring popovertarget="${this.ctxPopId}" title="上下文：发出消息后显示" aria-label="上下文使用情况">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <circle class="ctx-track" cx="10" cy="10" r="7"></circle>
                    <circle class="ctx-arc" cx="10" cy="10" r="7"></circle>
                  </svg>
                </button>
                <div id="${this.ctxPopId}" class="ag-ctx-pop" popover="auto" aria-label="上下文详情"></div>
                <button type="button" class="ag-mode-btn" data-mode-btn popovertarget="${this.permMenuId}" hidden aria-label="权限模式" title="切换权限模式">
                  <span class="ag-mode-ico"></span><span class="ag-mode-lbl"></span>${ICON_CHEV}
                </button>
                <div id="${this.permMenuId}" class="ag-perm-menu" popover="auto" role="menu" aria-label="Local Permissions"></div>
                <button type="button" class="ag-send-circle stop" data-act="stop" title="停止本轮" aria-label="停止" hidden>${ICONS.stop}</button>
                <button type="button" class="ag-send-circle" data-act="send" title="发送 (Enter)" aria-label="发送">${ICON_ARROW_RIGHT}</button>
              </div>
            </div>
          </div>
        </div>
      </section>`;
    this.mount.addEventListener("click", (e) => this._onClick(e));
    const cfgPop = this.$(`#${this.cfgMenuId}`);
    cfgPop?.addEventListener("pointerover", (e) => {
      const row = e.target.closest("[data-hover-model]");
      if (!row || row.dataset.hoverModel === this.hoveredModel) return;
      this.hoveredModel = row.dataset.hoverModel;
      cfgPop.querySelectorAll("[data-hover-model]").forEach((r) => r.classList.toggle("is-hover", r.dataset.hoverModel === this.hoveredModel));
      this._renderEffortCard();
    });
    const permMenu = this.$(`#${this.permMenuId}`);
    const modeBtn = this.$("[data-mode-btn]");
    cfgPop?.addEventListener("input", (e) => {
      if (e.target.matches("[data-more-filter]")) this._filterMoreModels(e.target.value);
    });
    permMenu?.addEventListener("beforetoggle", (e) => {
      if (e.newState !== "open" || !modeBtn) return;
      const r = modeBtn.getBoundingClientRect();
      const mw = 248;
      const left = Math.max(12, Math.min(window.innerWidth - mw - 12, r.right - mw));
      permMenu.style.left = `${left}px`;
      permMenu.style.bottom = `${Math.max(12, window.innerHeight - r.top + 8)}px`;
      permMenu.style.top = "auto";
    });
    const ctxPop = this.$(`#${this.ctxPopId}`);
    const ctxBtn = this.$("[data-ctx-ring]");
    ctxPop?.addEventListener("beforetoggle", (e) => {
      if (e.newState !== "open" || !ctxBtn) return;
      const r = ctxBtn.getBoundingClientRect();
      const mw = 252;
      const left = Math.max(12, Math.min(window.innerWidth - mw - 12, r.right - mw + 24));
      ctxPop.style.left = `${left}px`;
      ctxPop.style.bottom = `${Math.max(12, window.innerHeight - r.top + 8)}px`;
      ctxPop.style.top = "auto";
    });
    const qPop = this.$(`#${this.quotaPopId}`);
    const qBtn = this.$("[data-quota-ring]");
    qPop?.addEventListener("beforetoggle", (e) => {
      if (e.newState !== "open" || !qBtn) return;
      const r = qBtn.getBoundingClientRect();
      const mw = 252;
      qPop.style.left = `${Math.max(12, Math.min(window.innerWidth - mw - 12, r.right - mw + 24))}px`;
      qPop.style.top = `${Math.round(r.bottom + 8)}px`;
      qPop.style.bottom = "auto";
    });
    const log = this.$(".ag-log");
    const scrollBtn = this.$(".ag-scroll-btn");
    log.addEventListener("scroll", () => {
      const far = log.scrollHeight - log.scrollTop - log.clientHeight > 120;
      scrollBtn.hidden = !far;
    }, { passive: true });
    const ta = this.$(".ag-compose textarea");
    // 素材：粘贴、拖入、点 + 选择
    const fileInput = this.$(".ag-file-input");
    fileInput.addEventListener("change", () => {
      this._addFiles([...fileInput.files]);
      fileInput.value = "";
    });
    ta.addEventListener("paste", (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      this._addFiles(files);
    });
    const card = this.$(".ag-compose-card");
    let dragDepth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
    card.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      card.classList.add("drop-on");
    });
    card.addEventListener("dragover", (e) => {
      if (hasFiles(e)) e.preventDefault();
    });
    card.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) card.classList.remove("drop-on");
    });
    card.addEventListener("drop", (e) => {
      dragDepth = 0;
      card.classList.remove("drop-on");
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      this._addFiles(files);
    });
    this.$(".ag-atts").addEventListener("click", (e) => {
      const rm = e.target.closest("[data-att-rm]");
      if (!rm) return;
      const i = this.atts.findIndex((a) => a.id === rm.dataset.attRm);
      if (i >= 0) {
        const [a] = this.atts.splice(i, 1);
        if (a.preview) URL.revokeObjectURL(a.preview);
        this._renderAtts();
      }
    });
    ta.addEventListener("keydown", (e) => {
      if (this._onSlashKeydown(e)) return;
      // Enter 发送，Shift+Enter 换行；输入法选字时的 Enter 不发送
      if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        this._send();
      }
    });
    ta.addEventListener("input", () => {
      ta.style.height = "auto";
      ta.style.height = `${Math.min(200, ta.scrollHeight + 2)}px`;
      this._updateSlashMenu();
    });
    ta.addEventListener("blur", () => {
      setTimeout(() => this._hideSlashMenu(), 140);
    });
  }

  async _init() {
    try {
      const { agents, models } = await api("agents");
      this.agents = agents;
      this.models = models || [];
    } catch (e) {
      this._note("error", `无法读取 Agent 列表：${e.message}`);
      return;
    }
    if (!this.models.some((m) => m.id === this.modelId)) {
      // WorkBuddy 没有默认模型：上次选的不在了就空着，等本人重新选
      this.modelId = this.agentId === "workbuddy" ? null : (this.models.find((m) => m.agent === this.agentId) || this.models[0])?.id || null;
    }
    const m0 = this._curModel();
    if (m0) this.agentId = m0.agent;
    if (!this.agents.some((a) => a.id === this.agentId)) this.agentId = this.agents[0]?.id;
    this._renderHead();
    if (this.reportId) {
      try {
        const { live } = await api(`reports/${this.reportId}/chats${this._scopeQ()}`);
        live.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        for (const c of live) if (!this.chats.has(c.agent)) this.chats.set(c.agent, c);
        this._renderLive(live);
        if (this.rail) {
          // v1.43.8 不再默认开「协调」：接回最近的一段对话，没有就等第一句话开新对话
          this._railPick = live.find((c) => c.role !== "thread") || null;
        }
      } catch {}
    }
    this._renderEmpty();
    if (this.reportId) this._pollDelegations();
    if (this.dock) {
      // 刷新页面后接回上一段对话（代理进程还在时）
      const id = lsGet(LS_DOCK_CHAT);
      if (id) {
        try {
          const { chat } = await api(`chats/${encodeURIComponent(id)}`);
          if (chat && !chat.report_id && chat.status !== "closed" && chat.status !== "error") {
            this.chats.set(chat.agent, chat);
            this.agentId = chat.agent;
          } else lsSet(LS_DOCK_CHAT, "");
        } catch { lsSet(LS_DOCK_CHAT, ""); }
      }
    }
    const existing = this.rail ? this._railPick : this.chats.get(this.agentId);
    if (existing) this._attach(existing);
  }

  // ------------------------------------------------------------ 统一模型选择
  _curModel() {
    return this.models.find((m) => m.id === this.modelId) || (this.agentId === "workbuddy" ? null : this.models.find((m) => m.agent === this.agentId)) || null;
  }

  _effortPref(m) {
    return lsGet(LS_EFFORT(m.id)) || m.default_effort || null;
  }

  _liveOpt(cat) {
    return (this.chat?.config_options || []).find((o) => o.category === cat && o.type === "select") || null;
  }

  // 该模型的思考强度列表：已连接且正在用这个模型时取代理实时列表，否则用白名单里的兜底列表
  _effortsFor(m) {
    const mo = this._liveOpt("model");
    if (this.chat?.status === "ready" && this.chat.agent === m.agent && mo?.currentValue === m.value) {
      const eo = this._liveOpt("thought_level");
      const live = eo ? flatOpts(eo).filter((x) => x.value !== "default") : [];
      if (live.length) return live;
    }
    return m.efforts || [];
  }

  // 输入框按钮上显示的模型与思考强度
  _display() {
    const m = this._curModel();
    if (!m) return this.agentId === "workbuddy" ? { m: null, name: "选择模型", effVal: "", effName: "" } : null;
    let name = m.name;
    let effVal = this._effortPref(m);
    const mo = this._liveOpt("model");
    if (this.chat?.status === "ready" && this.chat.agent === m.agent && mo) {
      if (mo.currentValue === m.value) {
        const eo = this._liveOpt("thought_level");
        if (eo?.currentValue) effVal = eo.currentValue;
      } else if (mo.currentValue && this.adoptedChatId === this.chat.id) {
        name = flatOpts(mo).find((x) => x.value === mo.currentValue)?.name || mo.currentValue;
      }
    }
    const effs = this._effortsFor(m);
    const eff = effs.find((x) => x.value === effVal);
    return { m, name, effVal, effName: eff?.name || (effVal === "default" ? "Default" : effVal || "") };
  }

  // 接上已有对话时，让选择器跟随该对话实际在用的模型
  _syncModelFromChat() {
    const mo = this._liveOpt("model");
    const m = this.models.find((x) => x.agent === this.chat?.agent && x.value === mo?.currentValue);
    if (m) { this.modelId = m.id; if (!this.chat?.preset) lsSet(LS_MODEL, m.id); } // 协调、讨论串的模型按左栏设置，不改普通对话的默认
  }

  _renderHead() {
    const m = this._curModel();
    const a = this.agents.find((x) => x.id === (m?.agent || this.agentId));
    const t = this.$(".ag-head .ag-title");
    if (t) {
      t.innerHTML = `<span class="dot" style="background:${esc(a?.color || "#7f4bf3")}"></span><span class="t">Agent 对话</span>${m ? `<span class="sub">${esc(m.name)}</span>` : ""}`;
      t.title = m && a ? `${m.name}：由 ${a.name} 代理运行，使用${a.quota}` : "";
    }
    const spark = this.$(".ag-spark-slot");
    if (spark) spark.innerHTML = modelIcon(m?.name || a?.name, a?.color, a?.id);
    const fb = this.$(".ag-model-fallback");
    if (fb) fb.textContent = m ? m.name : (a?.name || "");
  }

  // 代理装好、更新或模型白名单变了之后重新读一次（连接引导的「重新检测」、「更新模型」弹窗用）
  async _reloadAgents() {
    try {
      const { agents, models } = await api("agents");
      this.agents = agents;
      this.models = models || [];
    } catch {
      return;
    }
    if (this.chat) this._renderHead();
    else this._renderEmpty();
  }

  _renderEmpty() {
    const a = this.agents.find((x) => x.id === this.agentId);
    const m = this._curModel();
    const log = this.$(".ag-log");
    const starters = this.reportId ? [
      "审读当前主稿的结构、论点衔接与薄弱环节",
      "核查关键数据与结论的一手来源，标出待核验缺口",
      "按可读性规范解压长难句并精简冗余表述",
      "对照 README 检查当前阶段待办与下一步建议",
    ] : (this.startersFn?.() || []);
    log.innerHTML = `<div class="ag-empty">
      <div class="ag-empty-head">
        <span class="ag-empty-dot" style="background:${esc(a?.color || "#7f4bf3")}"></span>
        <h3>${esc(this.newRole === "coord" ? "协调" : (m?.name || a?.name || "Agent"))}</h3>
      </div>
      ${a && !a.installed
        ? `<div class="ag-setup-wrap" data-setup-guide></div>`
        : `<p>${this.newRole === "coord" ? "发出第一句话就开始「协调」：小事它自己做，大的活开讨论串分头做。讨论串和派出去的活都列在左栏。" : this.hint ? esc(this.hint) : this.reportId ? "发出消息即可连接，Agent 会自动获取当前专项目录与最新版主稿路径。" : this.dock ? "这段对话跟着你换页，会自动带上当前页面选中的那一条。默认只读，在快讯页让它写稿、改稿时，动手前会先请你批准；专项、周报等稿子请打开那份稿，用稿件页的面板。" : "未绑定专项，仅支持只读问答，不代写文件。"}</p>`}
      ${a?.installed && starters.length ? `<div class="ag-prompts">${this._startersHtml(starters)}</div>` : ""}
      <p class="small">${esc(a ? `由 ${a.name} 代理运行 · ${a.quota}` : "")}</p>
    </div>`;
    if (a && !a.installed) mountSetupGuide(this.$("[data-setup-guide]"), a.id, () => this._reloadAgents());
    this._setStatus("idle", "未连接");
    this.chatTurns = 0;
    this._renderHead();
    this._applyConfig(this._idleOpts(), { idle: true });
    this._renderPermMenu();
    this.agentCommands = cachedCmds(this.agentId);
    this.usage = null;
    this._renderCtxRing(null, null);
    this._renderUsage({ quota: a?.last_quota || null });
  }

  // 状态行平时不显示；只有连接失败（多为未登录）时才出现，带「登录」「重新连接」
  _setStatus(s, text) {
    const el = this.$(".ag-status");
    el.dataset.s = s;
    el.textContent = text === "连接失败" ? `${text}：可能需要登录${this.agents.find((x) => x.id === this.agentId)?.name || ""}订阅账号` : text;
    this.$(".ag-sub").hidden = s !== "error";
    this.$('[data-act="reconnect"]').hidden = s !== "error";
    this.$('[data-act="login"]').hidden = s !== "error";
  }

  // ------------------------------------------------------------ 交互
  async _onClick(e) {
    const locBtn = e.target.closest(".ag-loc-pill");
    if (locBtn) {
      if (window.getSelection()?.toString()?.trim()) return;
      const startLine = Number(locBtn.dataset.locStart);
      const endLine = Number(locBtn.dataset.locEnd || startLine);
      const container = locBtn.closest("li, p, blockquote, tr, .ag-msg") || locBtn.parentElement;
      const quotes = [];
      const seen = new Set();
      const collectQuotes = (root) => {
        if (!root) return;
        root.querySelectorAll(".ag-quote-ref[data-quote]").forEach((el) => {
          const q = (el.dataset.quote || "").trim();
          if (q.length >= 2 && !seen.has(q)) { seen.add(q); quotes.push(q); }
        });
      };
      collectQuotes(container);
      // 若处于有序/无序列表项中，顺带收集紧邻后续未带行号的解释条目里的「原文摘录」
      if (container?.tagName === "LI") {
        let sib = container.nextElementSibling;
        let steps = 0;
        while (sib && steps < 4 && !sib.querySelector(".ag-loc-pill")) {
          collectQuotes(sib);
          sib = sib.nextElementSibling;
          steps += 1;
        }
      }
      quotes.sort((a, b) => b.length - a.length);
      this.mount.querySelectorAll(".ag-loc-pill.is-active, .ag-quote-ref.is-active").forEach((el) => el.classList.remove("is-active"));
      locBtn.classList.add("is-active");
      this.onLocate?.({ startLine, endLine, quotes: quotes.slice(0, 8) });
      return;
    }
    const qRef = e.target.closest(".ag-quote-ref");
    if (qRef) {
      if (window.getSelection()?.toString()?.trim()) return;
      const quote = (qRef.dataset.quote || "").trim();
      if (!quote) return;
      let hintLine = null;
      const container = qRef.closest("li, p, blockquote, tr");
      const nearPill = container?.querySelector(".ag-loc-pill");
      if (nearPill) {
        hintLine = Number(nearPill.dataset.locStart) || null;
      } else if (container?.tagName === "LI") {
        let prev = container.previousElementSibling;
        let steps = 0;
        while (prev && steps < 4) {
          const p = prev.querySelector(".ag-loc-pill");
          if (p) { hintLine = Number(p.dataset.locStart) || null; break; }
          prev = prev.previousElementSibling;
          steps += 1;
        }
      }
      this.mount.querySelectorAll(".ag-loc-pill.is-active, .ag-quote-ref.is-active").forEach((el) => el.classList.remove("is-active"));
      qRef.classList.add("is-active");
      this.onLocate?.({ quote, hintLine });
      return;
    }
    const slashBtn = e.target.closest("[data-slash-pick]");
    if (slashBtn) {
      const idx = Number(slashBtn.dataset.slashPick);
      const item = this.slashItems[idx];
      if (item) this._pickSlash(item);
      return;
    }
    const comboOpen = e.target.closest("[data-combo-btn]");
    if (comboOpen) {
      return this._openComboPopover(comboOpen);
    }
    const boltBtn = e.target.closest("[data-speed-toggle]");
    if (boltBtn) {
      if (boltBtn.disabled) return;
      boltBtn.disabled = true;
      const next = boltBtn.dataset.next;
      const live = this.chat && this.chat.status === "ready";
      const res = await this._setConfig(boltBtn.dataset.speedToggle, next, true);
      if (!live) this._applyConfig(this.chat?.config_options || this._idleOpts(), { idle: !this.chat });
      else if (res) {
        const now = (this.chat.config_options || []).find((o) => o.category === "speed")?.currentValue;
        if (now === next) toast(next === "on" ? "快速模式已开启" : "快速模式已关闭", "ok");
        else toast("代理没有接受这次切换，快速模式保持原状", "error");
      }
      const b = this.$("[data-speed-toggle]");
      if (b) b.disabled = false;
      return;
    }
    const cfgOpen = e.target.closest("[data-cfg-btn]");
    if (cfgOpen) {
      return this._openCfgPopover(cfgOpen, cfgOpen.dataset.cfgBtn);
    }
    const modelOpen = e.target.closest("[data-model-btn]");
    if (modelOpen) {
      return this._openModelPopover(modelOpen);
    }
    const moreBtn = e.target.closest("[data-model-view]");
    if (moreBtn) return this._renderModelMenu(moreBtn.dataset.modelView);
    const wbOpen = e.target.closest("[data-wb-open]");
    if (wbOpen) {
      const wa = this.agents.find((x) => x.id === "workbuddy");
      try { this.$(`#${this.cfgMenuId}`)?.hidePopover(); } catch {}
      // 装好或登录好以后接着把模型列表打开，不动当前对话
      const next = async () => {
        await this._reloadAgents();
        this._applyConfig(this.chat?.config_options || this._idleOpts(), { idle: !this.chat });
        const btn = this.$("[data-combo-btn]");
        if (!btn) return;
        this.menuBtn = btn;
        this._renderModelMenu(this.models.some((m) => m.agent === "workbuddy") ? "more" : "main");
      };
      return wbOpen.dataset.wbOpen === "setup" ? openAgentSetup(wa, next) : openAgentLogin(wa, next);
    }
    const modelPick = e.target.closest("[data-pick-model]");
    if (modelPick) {
      try { this.$(`#${this.cfgMenuId}`)?.hidePopover(); } catch {}
      return this._pickModelAndEffort(modelPick.dataset.pickModel, null);
    }
    const effortPick = e.target.closest("[data-pick-effort]");
    if (effortPick) {
      const val = effortPick.dataset.pickEffort;
      const targetModel = this.hoveredModel;
      try { this.$(`#${this.cfgMenuId}`)?.hidePopover(); } catch {}
      return this._pickModelAndEffort(targetModel, val);
    }
    const cfgPick = e.target.closest("[data-pick-cfg]");
    if (cfgPick) {
      const { pickCfg, pickVal } = cfgPick.dataset;
      try { this.$(`#${this.cfgMenuId}`)?.hidePopover(); } catch {}
      if (pickCfg === "__model__") return this._setOpt("model", { modelId: pickVal });
      return this._setConfig(pickCfg, pickVal, true);
    }
    const permPick = e.target.closest("[data-pick-mode]");
    if (permPick) {
      const modeId = permPick.dataset.pickMode;
      try { this.$(`#${this.permMenuId}`)?.hidePopover(); } catch {}
      return this._selectMode(modeId);
    }
    const starter = e.target.closest("[data-starter]");
    if (starter) {
      this.fillInput(starter.dataset.starter);
      return this._send();
    }
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) {
      if (e.target.closest("[data-page-chip]")) {
        this.pageOff = this._pageCtx(true)?.key || null;
        this._renderChips();
      }
      const chipX = e.target.closest("[data-chip]");
      if (chipX) {
        const [removed] = this.chips.splice(Number(chipX.dataset.chip), 1);
        this._renderChips();
        if (removed) this.onChipRemoved?.(removed);
      }
      const opt = e.target.closest("[data-perm]");
      if (opt) this._answerPerm(opt.dataset.perm, opt.dataset.opt || null, opt.closest(".ag-perm"));
      return;
    }
    if (act === "scroll-bottom") {
      const log = this.$(".ag-log");
      log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
      return;
    }
    if (act === "send") return this._send();
    if (act === "attach") return this.$(".ag-file-input").click();
    if (act === "stop") return this.chat && send(`chats/${this.chat.id}/cancel`).catch((err) => toast(err.message, "error"));
    if (act === "new") {
      this.newRole = null;
      if (this.chat && !this.reportId) await send(`chats/${this.chat.id}`, {}, "DELETE").catch(() => {});
      this.chats.delete(this.agentId);
      this._detach();
      this._renderEmpty();
      return;
    }
    if (act === "reconnect") {
      if (this.chat) await send(`chats/${this.chat.id}`, {}, "DELETE").catch(() => {});
      this.chats.delete(this.agentId);
      this._detach();
      await this._create();
      return;
    }
    if (act === "close") return this.onClose?.();
    if (act === "history") return this._showHistory();
    if (act === "chats") return this._showLive();
    if (act === "collab") return this._showCollab();
    if (act === "agent-update") {
      try { this.$(`#${this.cfgMenuId}`)?.hidePopover(); } catch {}
      return openAgentUpdate(() => this._reloadAgents());
    }
    if (act === "login") {
      const la = this.agents.find((x) => x.id === this.agentId);
      if (la?.browser_login) return openAgentLogin(la, () => this.$('[data-act="reconnect"]').click());
      try {
        const res = await send(`agents/${this.agentId}/login`);
        toast(`已在「终端」打开 ${res.command}，在浏览器完成授权后点「重新连接」`, "ok");
        this._setStatus("error", "等待登录完成");
      } catch (err) {
        toast(err.message, "error");
      }
    }
  }

  async _create(handoffFrom = null) {
    this.$(".ag-log").innerHTML = "";
    this._setStatus("starting", "正在启动代理…");
    this._setActivity("connecting", "正在启动代理…");
    const body = { agent: this.agentId, report: this.reportId, ...(this.bind || {}) };
    if (handoffFrom) body.handoff_from = handoffFrom;
    else if (this.newRole) body.role = this.newRole;
    this.newRole = null;
    const { chat } = await send("chats", body);
    this.chats.set(this.agentId, chat);
    this._attach(chat);
    return chat;
  }

  _attach(chat) {
    this._detach();
    this.chat = chat;
    if (this.dock) lsSet(LS_DOCK_CHAT, chat.id);
    this.pageSent = null;
    this.agentId = chat.agent;
    this.chatTurns = 0;
    this.lastSeq = 0;
    this.adoptedChatId = chat.status === "ready" ? chat.id : null; // 接上已有对话：以它实际在用的模型为准
    if (chat.status === "ready") this._syncModelFromChat();
    this._renderHead();
    this.$(".ag-log").innerHTML = "";
    this._setStatus(chat.status === "ready" ? "ready" : chat.status, chat.status === "ready" ? "已连接" : chat.status === "error" ? "连接失败" : "正在启动代理…");
    this._applyOptions(chat.modes, chat.models);
    this._applyConfig(chat.config_options);
    if (Array.isArray(chat.commands) && chat.commands.length) this._setCommands(chat.commands);
    else this.agentCommands = cachedCmds(this.agentId);
    this._renderUsage(chat);
    const es = new EventSource(`/api/chats/${encodeURIComponent(chat.id)}/events?after=0`);
    es.onmessage = (m) => {
      let ev;
      try { ev = JSON.parse(m.data); } catch { return; }
      if (ev.seq <= this.lastSeq) return;
      this.lastSeq = ev.seq;
      this._onEvent(ev);
    };
    es.onerror = () => {
      if (this.chat?.id !== chat.id) return;
      // 网站重启后对话丢失：关闭并提示
      api(`chats/${chat.id}`).catch(() => {
        es.close();
        this.chats.delete(this.agentId);
        this._setStatus("error", "对话已失效（网站可能已重启）");
      });
    };
    this.es = es;
  }

  _markSeen() {
    if (this.chat && this.lastSeq) lsSet(LS_SEEN(this.chat.id), String(this.lastSeq));
  }

  _detach() {
    this._markSeen();
    this._clearActivity();
    this.es?.close();
    this.es = null;
    this.chat = null;
    this.modesState = null;
    this.modelsState = null;
    this.configState = [];
    this.hoveredModel = null;
    this.selectedMode = null;
    this.tools.clear();
    this.curMsg = null;
    this.curThought = null;
    this.planEl = null;
    this._setBusy(false);
    const mb = this.$("[data-model-btn]");
    if (mb) mb.hidden = true;
    this.$(".ag-cfg").hidden = true;
    const fb = this.$(".ag-model-fallback");
    if (fb) fb.hidden = false;
    this.usage = null;
  }

  async _send() {
    this._hideSlashMenu();
    const ta = this.$(".ag-compose textarea");
    let text = ta.value.trim();
    if (!text && !this.chips.length && !this.atts.length) return;
    if (this.atts.some((a) => a.status === "uploading")) {
      toast("素材还在上传，稍等一下再发送");
      return;
    }
    if (this.atts.some((a) => a.status === "error")) {
      toast("有素材上传失败，请移除后重试", "error");
      return;
    }
    if (!text && this.chips.length) text = "请按附带的批注修改主稿对应位置：";
    // 处理本地斜杠命令（/new, /clear, /plan）或快捷展开命令（/review, /fact-check）
    if (text.startsWith("/") && !this.chips.length && !this.atts.length) {
      const [rawCmd, ...rest] = text.slice(1).split(/\s+/);
      const cmdName = (rawCmd || "").toLowerCase();
      const matched = this._allCommands().find((c) => c.name.toLowerCase() === cmdName);
      if (matched?.local === "new") {
        this.newRole = null;
        ta.value = "";
        ta.style.height = "";
        if (this.chat && !this.reportId) await send(`chats/${this.chat.id}`, {}, "DELETE").catch(() => {});
        this.chats.delete(this.agentId);
        this._detach();
        this._renderEmpty();
        return;
      }
      if (matched?.local === "plan") {
        ta.value = "";
        ta.style.height = "";
        const target = this.modesState?.availableModes?.some((m) => m.id === "plan") ? "plan" : "default";
        await this._selectMode(target);
        return;
      }
      if (matched?.expand) {
        const extra = rest.join(" ").trim();
        text = extra ? `${matched.expand}\n补充要求：${extra}` : matched.expand;
      }
    }
    const a = this.agents.find((x) => x.id === this.agentId);
    if (a && !a.installed) return toast(`未安装 ${a.name} 的 ACP 代理`, "error");
    if (this.agentId === "workbuddy" && !this.chat?.preset && !this._curModel()) return this._askWorkBuddyModel();
    try {
      const fresh = !this.chat || this.chat.status === "error";
      if (fresh) await this._create();
      await this._waitReady();
      if (fresh) await this._applyPrefs();
      await this._ensureWorkBuddyModel();
      // 随页面板：当前页面选中的条目排在最前；同一条在本对话里只发一次
      const page = this._pageCtx();
      const pageNew = page && page.text !== this.pageSent ? page : null;
      const context = [...(pageNew ? [pageNew] : []), ...this.chips].map((c) => `【${c.label}】\n${c.text}`).join("\n\n");
      const nids = [];
      for (const c of this.chips) {
        if (c.noteId) nids.push(c.noteId);
        if (Array.isArray(c.noteIds)) nids.push(...c.noteIds);
      }
      this.turnNoteIds = [...new Set(nids)];
      this.turnEdited = false;
      const attachments = this.atts.map((a) => ({ name: a.name, path: a.path, mime: a.mime }));
      await send(`chats/${this.chat.id}/prompt`, { text, context, attachments });
      if (pageNew) this.pageSent = pageNew.text;
      ta.value = "";
      ta.style.height = "";
      this.chips = [];
      this._renderChips();
      this.atts.forEach((a) => a.preview && URL.revokeObjectURL(a.preview));
      this.atts = [];
      this._renderAtts();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  // WorkBuddy 自己会退回「自动」，这里不许：没选、或选的那个账号里已经没有了，都停下来让本人选
  _askWorkBuddyModel(msg = "先选一个 WorkBuddy 模型再发送") {
    this.modelId = null;
    if (msg) toast(msg, "error");
    this._renderHead();
    this._applyConfig(this.chat?.config_options || this._idleOpts(), { idle: !this.chat });
    const btn = this.$("[data-combo-btn]");
    if (btn) this._openComboPopover(btn);
  }

  async _ensureWorkBuddyModel() {
    if (this.chat?.agent !== "workbuddy" || this.chat.preset) return;
    const m = this._curModel();
    if (m && this._liveOpt("model")?.currentValue !== m.value) await this._applyModelToChat(m, this._effortPref(m));
    if (m && this._liveOpt("model")?.currentValue === m.value) return;
    this._askWorkBuddyModel(""); // 提示由下面抛出的错误给
    throw new Error(m ? `${m.name} 现在用不了，请换一个模型` : "先选一个 WorkBuddy 模型再发送");
  }

  async _waitReady() {
    const t0 = Date.now();
    while (Date.now() - t0 < 120000) {
      const { chat } = await api(`chats/${this.chat.id}`);
      this.chat = chat;
      if (chat.status === "ready") return;
      if (chat.status === "error") throw new Error(chat.error || "代理启动失败");
      await new Promise((r) => setTimeout(r, 600));
    }
    throw new Error("代理启动超时");
  }

  async _setOpt(kind, body) {
    if (!this.chat) return;
    try {
      await send(`chats/${this.chat.id}/${kind}`, body);
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async _answerPerm(pid, optionId, card) {
    if (!this.chat) return;
    card?.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    try {
      await send(`chats/${this.chat.id}/permission`, { id: pid, optionId });
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async _setConfig(configId, value, remember = false) {
    const agent = this.chat?.agent || this.agentId;
    const opt = (this.chat?.config_options || this._idleOpts() || []).find((o) => o.id === configId);
    if (remember && opt) {
      const prefs = cfgPrefs(agent);
      prefs[opt.category] = value;
      lsSet(LS_CFG(agent), JSON.stringify(prefs));
    }
    // 尚未连接：只记住选择，连接后发第一条消息前自动套用
    if (!this.chat || this.chat.status !== "ready") {
      if (!this.chat) toast("已记住，连接后自动套用", "ok");
      return null;
    }
    try {
      const res = await send(`chats/${this.chat.id}/config`, { configId, value });
      if (res.config_options) { this.chat.config_options = res.config_options; this._applyConfig(res.config_options); }
      return res;
    } catch (e) {
      toast(e.message, "error");
      this._applyConfig(this.chat.config_options);
      return null;
    }
  }

  // 新对话就绪后，套用上次为该 Agent 选的模型 / 思考强度 / 快速模式 / 权限模式
  async _applyPrefs() {
    const agent = this.chat?.agent;
    if (!agent) return;
    const m = this._curModel();
    if (this.chat.preset) { // 协调、讨论串由网站按左栏设置开好了模型：选择器跟着它走
      this._syncModelFromChat();
      this._renderHead();
      this._applyConfig(this.chat.config_options);
    } else if (m && m.agent === agent) await this._applyModelToChat(m, this._effortPref(m));
    const prefs = cfgPrefs(agent);
    for (const { cat } of CFG_CATS) {
      if (cat === "model" || cat === "thought_level") continue; // 由统一模型选择器管理
      const want = prefs[cat];
      const opt = (this.chat.config_options || []).find((o) => o.category === cat);
      if (!want || !opt || opt.currentValue === want) continue;
      if (!flatOpts(opt).some((x) => x.value === want)) continue;
      await this._setConfig(opt.id, want);
    }
    const wantPerm = lsGet(LS_PERM(agent));
    if (wantPerm && this.reportId && this.modesState?.currentModeId !== "plan" && wantPerm !== this.selectedMode) {
      await this._selectMode(wantPerm, { silent: true });
    }
  }

  _applyConfig(options, { idle = false } = {}) {
    const box = this.$(".ag-cfg");
    const fb = this.$(".ag-model-fallback");
    const mb = this.$("[data-model-btn]");
    if (!idle && options?.length && this.chat?.agent) {
      lsSet(LS_CFGOPTS(this.chat.agent), JSON.stringify(options.filter((o) => CFG_CATS.some((c) => c.cat === o.category))));
      const mv = options.find((o) => o.category === "model")?.currentValue;
      if (mv) {
        const sm = speedMap(this.chat.agent);
        sm[mv] = options.find((o) => o.category === "speed" && o.type === "select") || null;
        lsSet(LS_SPEEDMAP(this.chat.agent), JSON.stringify(sm));
      }
    }
    const shown = CFG_CATS.map(({ cat, label }) => ({ cat, label, opt: (options || []).find((o) => o.category === cat && o.type === "select") })).filter((x) => x.opt);
    this.configState = shown;
    const parts = [];
    const d = this._display();
    if (d) {
      const a = this.agents.find((x) => x.id === (d.m?.agent || this.agentId));
      const spark = this.$(".ag-spark-slot");
      if (spark) spark.innerHTML = modelIcon(d.name, a?.color, a?.id);
      parts.push(`<button type="button" class="ag-pick-btn" data-combo-btn aria-label="选择模型与思考强度"><span class="lbl">${esc(d.name)}</span>${d.effName ? `<span class="sub">${esc(d.effName)}</span>` : ""}${ICON_CHEV}</button>`);
    }
    for (const { label, opt } of shown.filter((x) => x.cat !== "model" && x.cat !== "thought_level")) {
      const opts = flatOpts(opt);
      const cur = opts.find((x) => x.value === opt.currentValue) || opts[0];
      // 快速模式（off / on 两态）用闪电图标开关，点一下切换
      if (opt.category === "speed" && opts.length === 2 && opts.some((x) => x.value === "on") && opts.some((x) => x.value === "off")) {
        const on = cur?.value === "on";
        const tip = on ? "快速模式：已开启（回复更快，用量消耗更多），点击关闭" : "快速模式：已关闭，点击开启";
        parts.push(`<button type="button" class="ag-pick-btn ag-bolt-btn" data-speed-toggle="${esc(opt.id)}" data-next="${on ? "off" : "on"}" aria-pressed="${on}" aria-label="${esc(tip)}" title="${esc(tip)}">${ICON_BOLT}</button>`);
        continue;
      }
      parts.push(`<button type="button" class="ag-pick-btn" data-cfg-btn="${esc(opt.id)}" aria-label="${esc(label)}"><span class="sub">${esc(label)} ${esc(cur?.name || cur?.value || "")}</span>${ICON_CHEV}</button>`);
    }
    box.innerHTML = parts.join("");
    box.hidden = !parts.length;
    if (fb) fb.hidden = Boolean(parts.length) || Boolean(mb && !mb.hidden);
    if (d && mb) mb.hidden = true;
  }

  // 选模型 / 思考强度：同一代理内直接切；换到其他厂商则开新会话，有前文时一并带上
  async _pickModelAndEffort(modelId, effort) {
    const m = this.models.find((x) => x.id === modelId);
    if (!m) return;
    const curAgent = this.chat?.agent || this.agentId;
    if (m.agent !== curAgent && this.chat && (this.busy || this.chat.busy)) {
      toast("本轮还在进行中，先点「停止」再切换到其他厂商的模型", "error");
      return;
    }
    if (effort) lsSet(LS_EFFORT(m.id), effort);
    this.modelId = m.id;
    lsSet(LS_MODEL, m.id);
    if (m.more) lsSet(LS_MODEL_RECENT, JSON.stringify([m.id, ...this._recentMore().filter((x) => x !== m.id)].slice(0, 3)));
    if (m.agent !== curAgent) return this._switchVendor(m);
    this._renderHead();
    if (!this.chat || this.chat.status !== "ready") {
      this._applyConfig(this.chat?.config_options || this._idleOpts());
      if (!this.chat) toast(`已选 ${m.name}，发出消息时自动连接`, "ok");
      return;
    }
    await this._applyModelToChat(m, effort || this._effortPref(m));
  }

  async _applyModelToChat(m, effort) {
    const mo = this._liveOpt("model");
    if (mo && m.value && mo.currentValue !== m.value) {
      if (!flatOpts(mo).some((x) => x.value === m.value)) {
        toast(`${m.name} 在当前代理里不可用`, "error");
        return;
      }
      await this._setConfig(mo.id, m.value);
    }
    const eo = this._liveOpt("thought_level");
    if (eo && effort && eo.currentValue !== effort && flatOpts(eo).some((x) => x.value === effort)) {
      await this._setConfig(eo.id, effort);
    }
    this._renderHead();
    this._applyConfig(this.chat?.config_options);
  }

  async _switchVendor(m) {
    const old = this.chat;
    const carry = Boolean(old && this.chatTurns > 0 && old.status !== "error");
    this.agentId = m.agent;
    lsSet(LS_AGENT, m.agent);
    if (!carry) {
      if (old) await send(`chats/${old.id}`, {}, "DELETE").catch(() => {});
      if (old) this.chats.delete(old.agent);
      this._detach();
      this._renderEmpty();
      return;
    }
    const a = this.agents.find((x) => x.id === m.agent);
    if (a && !a.installed) { toast(`未安装 ${a.name} 的 ACP 代理`, "error"); return; }
    this.chats.delete(old.agent);
    this._detach();
    try {
      await this._create(old.id);
      await this._waitReady();
      await this._applyPrefs();
      toast(`已切换到 ${m.name}，前文会随下一条消息带上`, "ok");
    } catch (e) {
      toast(e.message, "error");
    }
  }

  // 未连接时展示的选项。快速模式只在所选模型支持时显示：该模型上次连接时代理没给出就隐藏；从没连过的模型沿用该代理上次的列表
  _idleOpts() {
    const prefs = cfgPrefs(this.agentId);
    let base = cachedOpts(this.agentId) || [];
    const m = this._curModel();
    const known = m && m.agent === this.agentId ? speedMap(this.agentId)[m.value] : undefined;
    if (known !== undefined) base = [...base.filter((o) => o.category !== "speed"), ...(known ? [known] : [])];
    return base.map((o) => (prefs[o.category] && flatOpts(o).some((x) => x.value === prefs[o.category]) ? { ...o, currentValue: prefs[o.category] } : o));
  }

  _openComboPopover(btn) {
    const menu = this.$(`#${this.cfgMenuId}`);
    if (!menu || !this.models.length) return;
    this.menuBtn = btn;
    this._renderModelMenu("main");
  }

  _recentMore() {
    try {
      const v = JSON.parse(lsGet(LS_MODEL_RECENT) || "[]");
      return Array.isArray(v) ? v : [];
    } catch { return []; }
  }

  // view：main = 一级菜单；more = WorkBuddy 账号里的全部模型（带筛选）
  _renderModelMenu(view) {
    const menu = this.$(`#${this.cfgMenuId}`);
    if (!menu) return;
    const d = this._display();
    const cur = d?.m;
    this.hoveredModel = view === "more" ? (cur?.agent === "workbuddy" ? cur.id : null) : cur?.id || null;
    const rowOf = (m) => {
      const a = this.agents.find((x) => x.id === m.agent);
      const isCur = m.id === cur?.id;
      return `<button type="button" class="ag-model-row${m.id === this.hoveredModel ? " is-hover" : ""}${a && !a.installed ? " missing" : ""}" role="menuitemradio" aria-checked="${isCur}" data-hover-model="${esc(m.id)}" data-pick-model="${esc(m.id)}" title="${esc(a ? `${m.more ? `${m.name} · ` : ""}由 ${a.name} 代理运行 · ${a.quota}${a.installed ? "" : "（未安装）"}` : "")}">
        <span class="mi-ico">${modelIcon(m.name, a?.color, m.agent)}</span>
        <span class="mi-name">${esc(m.name)}</span>
        ${isCur && d.effName ? `<span class="mi-effort">${esc(d.effName)}</span>` : ""}
        <span class="mi-spacer"></span>
        ${view === "more" && m.rate != null ? `<span class="mi-effort">${m.rate} 倍</span>` : ""}
        ${ICON_CHEV_R}
      </button>`;
    };
    const wb = this.models.filter((m) => m.agent === "workbuddy");
    if (view === "more") {
      menu.innerHTML = `<div class="ag-model-card is-more"><div class="ag-more-top"><button type="button" class="ag-more-back" data-model-view="main">返回</button><input type="search" data-more-filter placeholder="筛选模型" aria-label="筛选模型" autocomplete="off"></div>
        <div data-more-list>${wb.map(rowOf).join("")}</div><p class="ag-more-none" hidden>没有匹配的模型</p><div class="ag-model-note">倍数是 WorkBuddy 标的积分消耗倍率，越小越省</div></div><div class="ag-effort-card" data-effort-card></div>`;
      this._renderEffortCard();
      this._showAnchoredMenu(menu, this.menuBtn, true);
      menu.querySelector("[data-more-filter]")?.focus({ preventScroll: true });
      menu.querySelector('.ag-model-row[aria-checked="true"]')?.scrollIntoView({ block: "nearest" });
      return;
    }
    const recent = this._recentMore();
    const shown = this.models.filter((m) => m.agent !== "workbuddy");
    const vendors = [...new Set(shown.map((m) => m.vendor))];
    let rows = vendors.map((v) => `<div class="ag-vendor-head">${esc(v)}</div>` + shown.filter((m) => m.vendor === v).map(rowOf).join("")).join("");
    const wbAgent = this.agents.find((x) => x.id === "workbuddy");
    if (wbAgent) {
      // 一级菜单只留正在用的和最近选过的；没有默认项，其余点进去选
      const mine = wb.filter((m) => m.id === cur?.id || recent.includes(m.id));
      const [act, label] = !wbAgent.installed ? ['data-wb-open="setup"', "安装 WorkBuddy"]
        : !wb.length ? ['data-wb-open="login"', "连接并选择模型"]
        : ['data-model-view="more"', mine.length ? "全部模型" : "选择模型"];
      rows += `<div class="ag-vendor-head">WorkBuddy</div>${mine.map(rowOf).join("")}<button type="button" class="ag-model-row" ${act}><span class="mi-ico">${LOGO_WORKBUDDY}</span><span class="mi-name">${label}</span><span class="mi-spacer"></span>${wb.length && wbAgent.installed ? `<span class="mi-effort">${wb.length} 个</span>` : ""}${ICON_CHEV_R}</button>`;
    }
    const note = this.chat && this.chatTurns > 0 ? '<div class="ag-model-note">换成其他厂商的模型会开新会话，并把前文带过去</div>' : "";
    menu.innerHTML = `<div class="ag-model-card"><div class="ag-perm-head">Model</div>${rows}${note}<button type="button" class="ag-model-foot" data-act="agent-update">更新模型</button></div><div class="ag-effort-card" data-effort-card></div>`;
    this._renderEffortCard();
    this._showAnchoredMenu(menu, this.menuBtn, true);
    // 正在用 WorkBuddy 时它在菜单底部，滚到能看见它
    if ((cur?.agent || this.agentId) === "workbuddy") menu.querySelector(".ag-model-foot")?.scrollIntoView({ block: "nearest" });
  }

  _filterMoreModels(q) {
    const menu = this.$(`#${this.cfgMenuId}`);
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    let n = 0;
    menu.querySelectorAll("[data-more-list] [data-pick-model]").forEach((r) => {
      const name = r.querySelector(".mi-name").textContent.toLowerCase();
      r.hidden = !words.every((w) => name.includes(w));
      if (!r.hidden) n += 1;
    });
    menu.querySelector(".ag-more-none").hidden = n > 0;
  }

  _renderEffortCard() {
    const card = this.$(`#${this.cfgMenuId} [data-effort-card]`);
    const m = this.models.find((x) => x.id === this.hoveredModel);
    if (!card) return;
    card.style.visibility = m ? "" : "hidden"; // 留着位置，免得出现时列表横移
    if (!m) return;
    const d = this._display();
    const curEff = d?.m?.id === m.id ? d.effVal : this._effortPref(m);
    card.innerHTML = `<div class="ag-perm-head">Thinking effort</div>` +
      this._effortsFor(m).map((x) => `<button type="button" class="ag-perm-item" role="menuitemradio" aria-checked="${x.value === curEff}" data-pick-effort="${esc(x.value)}"><span class="pi-body"><span class="pi-title">${esc(x.name || x.value)}</span></span>${ICON_CHECK}</button>`).join("");
  }

  _openCfgPopover(btn, configId) {
    const menu = this.$(`#${this.cfgMenuId}`);
    const entry = (this.configState || []).find((x) => x.opt.id === configId);
    if (!menu || !entry) return;
    const { opt, label } = entry;
    const opts = flatOpts(opt);
    menu.innerHTML = `<div class="ag-model-card" style="width:184px"><div class="ag-perm-head">${esc(opt.name || label)}</div>` +
      opts.map((x) => `<button type="button" class="ag-perm-item" role="menuitemradio" aria-checked="${x.value === opt.currentValue}" data-pick-cfg="${esc(opt.id)}" data-pick-val="${esc(x.value)}"><span class="pi-body"><span class="pi-title">${esc(x.name || x.value)}</span></span>${ICON_CHECK}</button>`).join("") + "</div>";
    this._showAnchoredMenu(menu, btn, false);
  }

  _openModelPopover(btn) {
    const menu = this.$(`#${this.cfgMenuId}`);
    const ms = this.modelsState;
    if (!menu || !ms?.availableModels?.length) return;
    const a = this.agents.find((x) => x.id === this.agentId);
    menu.innerHTML = `<div class="ag-model-card"><div class="ag-perm-head">Model</div>` +
      ms.availableModels.map((m) => `<button type="button" class="ag-model-row" role="menuitemradio" aria-checked="${m.modelId === ms.currentModelId}" data-pick-cfg="__model__" data-pick-val="${esc(m.modelId)}"><span class="mi-ico">${modelIcon(m.name || m.modelId, a?.color)}</span><span class="mi-name">${esc(m.name || m.modelId)}</span><span class="mi-spacer"></span>${m.modelId === ms.currentModelId ? ICON_CHECK : ""}</button>`).join("") + "</div>";
    this._showAnchoredMenu(menu, btn, false);
  }

  _showAnchoredMenu(menu, btn, hasSubmenu) {
    menu.classList.remove("flip-left");
    try { if (!menu.matches(":popover-open")) menu.showPopover(); } catch { return; }
    const r = btn.getBoundingClientRect();
    const totalW = menu.offsetWidth || (hasSubmenu ? 406 : 244);
    const flipLeft = hasSubmenu && (r.left + totalW > window.innerWidth - 12);
    menu.classList.toggle("flip-left", flipLeft);
    const left = flipLeft
      ? Math.max(12, Math.min(window.innerWidth - totalW - 12, r.right - totalW + 110))
      : Math.max(12, Math.min(window.innerWidth - totalW - 12, r.left));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.bottom = `${Math.round(Math.max(12, window.innerHeight - r.top + 8))}px`;
    menu.style.top = "auto";
  }

  // 订阅额度圆环（面板右上角）：圆弧 = 最紧张的额度窗口已用比例，点开看各窗口明细
  _renderUsage(u) {
    if (u) this.usage = { ...(this.usage || {}), ...Object.fromEntries(["context", "last_turn", "quota", "plan"].filter((k) => k in u).map((k) => [k, u[k]])) };
    const { context, last_turn: turn, quota, plan } = this.usage || {};
    this._renderCtxRing(context, turn);
    const btn = this.$("[data-quota-ring]");
    const pop = this.$(`#${this.quotaPopId}`);
    if (!btn) return;
    const arc = btn.querySelector(".ctx-arc");
    const agentId = this.chat?.agent || this.agentId;
    const a = this.agents.find((x) => x.id === agentId);
    const head = (pct) => `<div class="ag-ctx-pop-head"><strong>订阅额度${plan ? ` · ${esc(plan)}` : ""}</strong>${pct != null ? `<span class="ag-ctx-pop-pct">剩 ${pct}%</span>` : ""}</div>`;
    const wins = quota?.windows || [];
    if (!wins.length) {
      btn.dataset.tone = "ok";
      btn.classList.add("is-empty");
      if (arc) arc.style.strokeDashoffset = String(CTX_RING_C);
      const msg = agentId === "gemini" || a?.no_quota ? `${a?.name || "这个"} 代理不上报订阅额度` : this.chat?.status === "ready" ? "完成一轮对话后显示" : "连接并完成一轮对话后显示";
      btn.title = `订阅额度：${msg}`;
      if (pop) pop.innerHTML = `${head(null)}<div class="ag-ctx-pop-row"><span>状态</span><span>${esc(msg)}</span></div>${a ? `<div class="ag-ctx-pop-note">${esc(a.quota || "")}</div>` : ""}`;
      return;
    }
    const worst = wins.reduce((m, w) => ((w.used || 0) > (m.used || 0) ? w : m), wins[0]);
    const used = Math.max(0, Math.min(1, worst.used || 0));
    const left = Math.round((1 - used) * 100);
    btn.classList.remove("is-empty");
    btn.classList.toggle("is-stale", Boolean(quota.stale));
    btn.dataset.tone = left < 15 ? "bad" : left < 40 ? "warn" : "ok";
    if (arc) arc.style.strokeDashoffset = String((CTX_RING_C * (1 - used)).toFixed(2));
    btn.title = `订阅额度：${worst.label}窗口剩 ${left}%${worst.resets_at ? `，${fmtReset(worst.resets_at)} 重置` : ""}${quota.stale ? "（上次记录）" : ""}`;
    if (pop) {
      const rows = wins.map((w) => {
        const l = Math.round(Math.max(0, 1 - (w.used || 0)) * 100);
        const reset = fmtReset(w.resets_at);
        return `<div class="ag-ctx-pop-row"><span>${esc(w.label)}</span><span>剩 ${l}%${reset ? ` · ${esc(reset)} 重置` : ""}</span></div>`;
      });
      if (quota.credits) rows.push(`<div class="ag-ctx-pop-row"><span>点数余额</span><span>${esc(quota.credits)}</span></div>`);
      const src = `来源：${quota.source || "代理"}${quota.updated_at ? `，${quota.stale ? `${relTime(quota.updated_at)}记录，本轮回复后刷新` : `更新于 ${new Date(quota.updated_at * 1000).toLocaleTimeString("zh-CN", { hour12: false })}`}` : ""}`;
      pop.innerHTML = `${head(left)}${rows.join("")}<div class="ag-ctx-pop-note">${esc(src)}</div>`;
    }
  }

  _renderCtxRing(context, turn) {
    const btn = this.$("[data-ctx-ring]");
    const pop = this.$(`#${this.ctxPopId}`);
    if (!btn) return;
    const arc = btn.querySelector(".ctx-arc");
    if (!context?.size) {
      btn.dataset.tone = "ok";
      if (arc) arc.style.strokeDashoffset = String(CTX_RING_C);
      btn.title = "上下文：发出消息后显示";
      if (pop) pop.innerHTML = '<div class="ag-ctx-pop-head"><strong>上下文窗口</strong><span class="ag-ctx-pop-pct">0%</span></div><div class="ag-ctx-pop-row"><span>状态</span><span>发出第一条消息后显示</span></div>';
      return;
    }
    const frac = Math.max(0, Math.min(1, (context.used || 0) / context.size));
    const pct = Math.round(frac * 100);
    const tone = frac > 0.85 ? "bad" : frac > 0.6 ? "warn" : "ok";
    btn.dataset.tone = tone;
    if (arc) arc.style.strokeDashoffset = String((CTX_RING_C * (1 - frac)).toFixed(2));
    btn.title = `上下文：${fmtTok(context.used)} / ${fmtTok(context.size)} (${pct}%)`;
    if (pop) {
      const rows = [
        `<div class="ag-ctx-pop-row"><span>已用 / 上限</span><span>${fmtTok(context.used)} / ${fmtTok(context.size)}</span></div>`,
      ];
      if (turn?.totalTokens) {
        rows.push(`<div class="ag-ctx-pop-row"><span>上轮输入 / 输出</span><span>${fmtTok(turn.inputTokens)} / ${fmtTok(turn.outputTokens)}</span></div>`);
        if (turn.cachedReadTokens) {
          rows.push(`<div class="ag-ctx-pop-row"><span>缓存命中</span><span>${fmtTok(turn.cachedReadTokens)}</span></div>`);
        }
      }
      if (context.cost?.amount != null) {
        rows.push(`<div class="ag-ctx-pop-row"><span>API 折算（不扣费）</span><span>${context.cost.currency === "USD" ? "$" : ""}${context.cost.amount.toFixed(2)}</span></div>`);
      }
      pop.innerHTML = `<div class="ag-ctx-pop-head"><strong>上下文窗口</strong><span class="ag-ctx-pop-pct">${pct}%</span></div>${rows.join("")}`;
    }
  }

  // ------------------------------------------------------------ 斜杠命令
  _setCommands(list) {
    const norm = (list || []).map((c) => (typeof c === "string" ? { name: c.replace(/^\//, ""), description: "" } : { name: String(c.name || "").replace(/^\//, ""), description: String(c.description || "") })).filter((c) => c.name);
    this.agentCommands = norm;
    if (this.chat?.agent) lsSet(LS_CMDS(this.chat.agent), JSON.stringify(norm));
  }

  _allCommands() {
    const seen = new Set();
    const out = [];
    for (const c of this.agentCommands || []) {
      const k = c.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...c, source: "代理" });
    }
    for (const c of BUILTIN_CMDS) {
      const k = c.name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(c);
    }
    return out;
  }

  _updateSlashMenu() {
    const ta = this.$(".ag-compose textarea");
    const menu = this.$("[data-slash-menu]");
    if (!ta || !menu) return;
    const val = ta.value;
    if (!val.startsWith("/") || /\s/.test(val)) {
      this._hideSlashMenu();
      return;
    }
    const q = val.slice(1).toLowerCase();
    const items = this._allCommands().filter((c) => !q || c.name.toLowerCase().includes(q) || (c.description || "").toLowerCase().includes(q));
    if (!items.length) {
      this._hideSlashMenu();
      return;
    }
    this.slashItems = items.slice(0, 12);
    this.slashIndex = Math.min(this.slashIndex, this.slashItems.length - 1);
    menu.innerHTML = `<div class="ag-slash-head"><span>斜杠命令</span><span>↑↓ 选择 · Tab/Enter 确认</span></div>` +
      this.slashItems.map((c, i) => `<button type="button" class="ag-slash-item${i === this.slashIndex ? " active" : ""}" role="option" aria-selected="${i === this.slashIndex}" data-slash-pick="${i}"><span class="ag-slash-name">/${esc(c.name)}</span><span class="ag-slash-desc">${esc(c.description || "")}</span><span class="ag-slash-tag">${esc(c.source || "")}</span></button>`).join("");
    menu.hidden = false;
  }

  _hideSlashMenu() {
    const menu = this.$("[data-slash-menu]");
    if (menu) menu.hidden = true;
    this.slashItems = [];
    this.slashIndex = 0;
  }

  _pickSlash(item) {
    const ta = this.$(".ag-compose textarea");
    this._hideSlashMenu();
    if (!ta || !item) return;
    if (item.local) {
      ta.value = `/${item.name}`;
      this._send();
      return;
    }
    ta.value = `/${item.name} `;
    ta.focus();
    ta.dispatchEvent(new Event("input"));
  }

  _onSlashKeydown(e) {
    const menu = this.$("[data-slash-menu]");
    if (!menu || menu.hidden || !this.slashItems.length) return false;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      this.slashIndex = (this.slashIndex + 1) % this.slashItems.length;
      this._updateSlashMenu();
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      this.slashIndex = (this.slashIndex - 1 + this.slashItems.length) % this.slashItems.length;
      this._updateSlashMenu();
      return true;
    }
    if ((e.key === "Tab" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey)) && !e.isComposing) {
      e.preventDefault();
      const item = this.slashItems[this.slashIndex];
      if (item) this._pickSlash(item);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      this._hideSlashMenu();
      return true;
    }
    return false;
  }

  _applyOptions(modes, models) {
    this.modesState = modes || null;
    this.modelsState = models || null;
    if (modes?.currentModeId) {
      if (this.selectedMode !== "turbo" || modes.currentModeId === "plan") {
        this.selectedMode = modes.currentModeId;
      }
    }
    this._renderPermMenu();
    const mb = this.$("[data-model-btn]");
    const fb = this.$(".ag-model-fallback");
    if (models?.availableModels?.length && this.$(".ag-cfg").hidden && mb) {
      const cur = models.availableModels.find((m) => m.modelId === models.currentModelId) || models.availableModels[0];
      mb.querySelector(".lbl").textContent = cur?.name || cur?.modelId || "";
      mb.hidden = false;
      if (fb) fb.hidden = true;
    } else {
      if (mb) mb.hidden = true;
      if (fb) fb.hidden = !this.$(".ag-cfg").hidden;
    }
  }

  _permItems() {
    const isAgy = this.agentId === "gemini";
    if (isAgy) {
      const list = [...AGY_PERMS];
      if (this.modesState?.currentModeId === "plan") {
        list.unshift({ id: "plan", name: "Plan (Read-only)", desc: "Read-only planning mode for completed reports.", icon: ICON_LOCK });
      }
      return list;
    }
    const avail = this.modesState?.availableModes || [];
    if (!avail.length) return [];
    const iconFor = (id) => {
      if (id === "bypassPermissions" || id === "turbo") return ICON_TURBO;
      if (id === "auto") return ICON_SHIELD;
      if (id === "plan" || id === "read-only") return ICON_LOCK;
      return ICON_EYE;
    };
    return avail.map((m) => ({
      id: m.id,
      name: m.name || m.id,
      desc: m.description || "",
      icon: iconFor(m.id),
    }));
  }

  _renderPermMenu() {
    const btn = this.$("[data-mode-btn]");
    const menu = this.$(`#${this.permMenuId}`);
    if (!btn || !menu) return;
    const items = this._permItems();
    if (!items.length) {
      btn.hidden = true;
      menu.innerHTML = "";
      return;
    }
    const saved = lsGet(LS_PERM(this.agentId));
    const curId = this.selectedMode
      || this.modesState?.currentModeId
      || (items.some((i) => i.id === saved) ? saved : null)
      || (this.agentId === "gemini" ? "turbo" : items[0].id);
    this.selectedMode = curId;
    const cur = items.find((i) => i.id === curId) || items[0];
    btn.querySelector(".ag-mode-ico").innerHTML = cur.icon;
    btn.querySelector(".ag-mode-lbl").textContent = cur.name;
    btn.hidden = false;
    menu.innerHTML = `<div class="ag-perm-head">Local Permissions</div>${items.map((it) => `
      <button type="button" class="ag-perm-item${it.desc ? " has-desc" : ""}" role="menuitemradio" aria-checked="${it.id === cur.id}" data-pick-mode="${esc(it.id)}">
        <span class="pi-ico">${it.icon}</span>
        <span class="pi-body">
          <span class="pi-title">${esc(it.name)}</span>
          ${it.desc ? `<span class="pi-desc">${esc(it.desc)}</span>` : ""}
        </span>
        ${ICON_CHECK}
      </button>`).join("")}`;
  }

  async _selectMode(modeId, { silent = false } = {}) {
    lsSet(LS_PERM(this.agentId), modeId);
    this.selectedMode = modeId;
    this._renderPermMenu();
    if (!this.chat || this.chat.status !== "ready") {
      if (!silent) toast("已记住权限模式，连接后自动套用", "ok");
      return;
    }
    try {
      await send(`chats/${this.chat.id}/mode`, { modeId });
    } catch (e) {
      // 若旧版后端尚未重启不支持 turbo，退回设置 auto 并由前端自动放行权限确认
      if (modeId === "turbo") {
        try {
          await send(`chats/${this.chat.id}/mode`, { modeId: "auto" });
          this.selectedMode = "turbo";
          this._renderPermMenu();
          return;
        } catch {}
      }
      if (!silent) toast(e.message, "error");
    }
  }

  _setBusy(b) {
    this.busy = b;
    this.$('[data-act="stop"]').hidden = !b;
    this.$('[data-act="send"]').hidden = b;
    if (this.chat?.status === "ready") this._setStatus(b ? "busy" : "ready", b ? "运行中" : "已连接");
  }

  // ------------------------------------------------------------ 实时进程指示器（Thinking / Working / Writing）
  _setActivity(phase, detail = "") {
    if (!phase) return this._clearActivity();
    const log = this.$(".ag-log");
    if (!log) return;
    if (!this.activityEl) {
      this.activityEl = document.createElement("div");
      this.activityEl.className = "ag-activity";
      this.activityEl.innerHTML = '<span class="ag-spinner" aria-hidden="true"></span><span class="ag-act-phase"></span><span class="ag-act-detail"></span><span class="ag-act-time"></span>';
      this.actStart = Date.now();
      this.actTimer = setInterval(() => this._tickActivity(), 1000);
    }
    this.actPhase = phase;
    this.actDetail = detail;
    this.activityEl.dataset.phase = phase;
    this.activityEl.querySelector(".ag-act-phase").textContent = PHASE_LABEL[phase] || phase;
    this.activityEl.querySelector(".ag-act-detail").textContent = detail;
    this._tickActivity();
    if (log.lastElementChild !== this.activityEl) {
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
      log.appendChild(this.activityEl);
      if (nearBottom) log.scrollTop = log.scrollHeight;
    }
  }

  _tickActivity() {
    if (!this.activityEl) return;
    const sec = Math.max(0, Math.floor((Date.now() - this.actStart) / 1000));
    this.activityEl.querySelector(".ag-act-time").textContent = sec > 0 ? `${sec}s` : "";
    if (this.curThought && this.curThought._segStart) this._procLabel();
  }

  // 一轮回复只有一条过程记录：思考和工具调用都收在里面，标题显示总思考时间，点开看全部
  _proc() {
    if (!this.curThought || !this.curThought.isConnected) {
      const el = document.createElement("details");
      el.className = "ag-thought ag-proc";
      el._ms = 0; // 已结束的各段思考累计毫秒
      el._segStart = 0; // 正在进行的那段思考的开始时间
      el._seg = null;
      el._timed = false; // 回放的历史思考不计时
      el._hasThought = false;
      el._tools = [];
      el.innerHTML = `<summary></summary><div class="ag-thought-body"></div>`;
      this._append(el);
      this.curThought = el;
    }
    return this.curThought;
  }

  _procLabel() {
    const p = this.curThought;
    if (!p) return;
    const ms = p._ms + (p._segStart ? Date.now() - p._segStart : 0);
    const sec = Math.max(1, Math.round(ms / 1000));
    const steps = p._tools.length;
    const failed = p._tools.filter((t) => t._data?.status === "failed").length;
    const parts = [];
    if (p._segStart) parts.push(`思考中… ${sec}s`);
    else if (p._timed) parts.push(`已思考 ${sec}s`);
    else if (p._hasThought) parts.push("思考过程");
    if (steps) parts.push(`操作 ${steps} 步`);
    if (failed) parts.push(`${failed} 步失败`);
    p.firstElementChild.textContent = parts.join(" · ");
  }

  _finishThought() {
    const p = this.curThought;
    if (!p || !p._seg) return;
    if (p._segStart) p._ms += Date.now() - p._segStart;
    p._segStart = 0;
    p._seg = null;
    this._procLabel();
  }

  _clearActivity() {
    clearInterval(this.actTimer);
    this.actTimer = null;
    this.actPhase = null;
    this.actDetail = "";
    this.activityEl?.remove();
    this.activityEl = null;
  }

  // ------------------------------------------------------------ 素材上传
  _addFiles(files) {
    for (const f of files) {
      if (f.size > 1024 * 1024 * 1024) {
        toast(`「${f.name}」超过 1 GB，未添加`, "error");
        continue;
      }
      const kind = attKind(f.type);
      const a = {
        id: Math.random().toString(36).slice(2, 10),
        name: f.name || (kind === "image" ? "粘贴的图片.png" : "素材"),
        mime: f.type || "application/octet-stream",
        size: f.size,
        status: "uploading",
        preview: kind === "image" || kind === "video" ? URL.createObjectURL(f) : "",
      };
      this.atts.push(a);
      const q = this.reportId ? `?report=${encodeURIComponent(this.reportId)}` : "";
      fetch(`/api/uploads${q}`, {
        method: "POST",
        headers: { "X-Workbench": "1", "Content-Type": a.mime, "X-Filename": encodeURIComponent(a.name) },
        body: f,
      }).then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || `上传失败（${r.status}）`);
        Object.assign(a, { status: "ready", path: j.path, mime: j.mime || a.mime });
      }).catch((e) => {
        a.status = "error";
        a.err = e.message;
        toast(`「${a.name}」${e.message}`, "error");
      }).finally(() => this._renderAtts());
    }
    this._renderAtts();
    this.$(".ag-compose textarea")?.focus();
  }

  _renderAtts() {
    const box = this.$(".ag-atts");
    if (!box) return;
    box.hidden = !this.atts.length;
    box.innerHTML = this.atts.map((a) => {
      const kind = attKind(a.mime);
      const thumb = a.preview && kind === "image"
        ? `<img src="${a.preview}" alt="">`
        : a.preview && kind === "video"
          ? `<video src="${a.preview}" muted preload="metadata"></video><span class="ag-att-play" aria-hidden="true">▶</span>`
          : `<span class="ag-att-ico">${ATT_ICON[kind] || ATT_ICON.file}</span>`;
      const st = a.status === "uploading" ? '<span class="ag-att-state">上传中…</span>' : a.status === "error" ? '<span class="ag-att-state err">失败</span>' : "";
      return `<div class="ag-att ${kind}${a.status !== "ready" ? ` ${a.status}` : ""}" title="${esc(`${a.name} · ${fmtSize(a.size)}${a.err ? ` · ${a.err}` : ""}`)}">
        <div class="ag-att-thumb">${thumb}${st}</div>
        <span class="ag-att-name">${esc(a.name)}</span>
        <button type="button" class="ag-att-rm" data-att-rm="${a.id}" aria-label="移除 ${esc(a.name)}">${ICONS.close}</button>
      </div>`;
    }).join("");
  }

  // 当前页面选中的条目（随页面板用）。ignoreOff：连被手动移除的也返回
  _pageCtx(ignoreOff = false) {
    let c = null;
    try { c = this.pageContext?.() || null; } catch { c = null; }
    if (!c || !c.text) return null;
    if (!ignoreOff && this.pageOff === c.key) return null;
    return c;
  }

  refreshPageContext() {
    if (!this.mount.isConnected || !this.$(".ag-chips")) return;
    this._renderChips();
    // 还没开聊时，起手建议跟着「有没有选中的条目」换
    const box = this.$(".ag-empty .ag-prompts");
    if (box && this.startersFn) box.innerHTML = this._startersHtml(this.startersFn() || []);
  }

  _startersHtml(list) {
    return list.map((s) => `<button type="button" class="ag-prompt-btn" data-starter="${esc(s)}"><span>${esc(s)}</span><span class="arrow">${ICONS.arrow}</span></button>`).join("");
  }

  _renderChips() {
    const page = this._pageCtx();
    const pageHtml = page ? `<span class="ag-chip is-page" title="发消息时自动带上当前页面选中的这一条；点 × 这一条不带">${ICON_EYE}<span>${esc(page.label)}</span><button type="button" data-page-chip aria-label="这一条不带">${ICONS.close}</button></span>` : "";
    this.$(".ag-chips").innerHTML = pageHtml + this.chips.map((c, i) => `<span class="ag-chip" title="${esc(c.text.slice(0, 400))}"><span>${esc(c.label)}</span><button type="button" data-chip="${i}" aria-label="移除">${ICONS.close}</button></span>`).join("");
  }

  // ------------------------------------------------------------ 事件渲染
  _append(el) {
    const log = this.$(".ag-log");
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    if (this.activityEl && this.activityEl.parentNode === log) {
      log.insertBefore(el, this.activityEl);
    } else {
      log.appendChild(el);
    }
    if (nearBottom) log.scrollTop = log.scrollHeight;
  }

  _note(kind, text, extra = "") {
    const d = document.createElement("div");
    d.className = `ag-note ${kind}`;
    d.innerHTML = esc(text) + extra;
    this._append(d);
  }

  _onEvent(ev) {
    const log = this.$(".ag-log");
    switch (ev.type) {
      case "status":
        this.chat = { ...this.chat, status: ev.status, modes: ev.modes, models: ev.models, config_options: ev.config_options || this.chat?.config_options };
        this._applyConfig(this.chat.config_options);
        this._applyOptions(ev.modes, ev.models);
        this._renderUsage();
        // WorkBuddy 能用的模型连上后才知道，有新的就重新读一次菜单
        if (this.chat.agent === "workbuddy") {
          const mo = this._liveOpt("model");
          const known = new Set(this.models.filter((m) => m.agent === "workbuddy").map((m) => m.value));
          if (mo && flatOpts(mo).some((x) => x.value !== "auto" && !known.has(x.value))) this._reloadAgents();
        }
        this._setStatus("ready", `已连接${ev.agent_info?.version ? ` · v${ev.agent_info.version}` : ""}`);
        if (this.actPhase === "connecting") this._clearActivity();
        break;
      case "handoff": {
        const wrap = document.createElement("div");
        wrap.className = "ag-handoff";
        wrap.innerHTML = (ev.events || []).map((e) => {
          if (e.type === "user") return `<div class="ag-msg user">${esc(e.text || "")}</div>`;
          if (e.type === "message") return `<div class="ag-msg agent">${e.model ? `<span class="ag-msg-model">${esc(e.model)}</span>` : ""}${markdown(e.text || "")}</div>`;
          if (e.type === "file_changed") return `<div class="ag-note file">已写入：${esc(e.name || "")}</div>`;
          return "";
        }).join("");
        this._append(wrap);
        const to = this._curModel()?.name || "新模型";
        const div = document.createElement("div");
        div.className = "ag-handoff-sep";
        div.textContent = `以上 ${ev.turns || 0} 轮来自 ${ev.from_model || "之前的模型"}，已作为前文交给 ${to}`;
        this._append(div);
        this.chatTurns += ev.turns || 0;
        break;
      }
      case "user": {
        this.chatTurns += 1;
        this._finishThought();
        this.curMsg = null;
        this.curThought = null;
        this.planEl = null;
        const d = document.createElement("div");
        d.className = ev.origin ? "ag-msg user is-auto" : "ag-msg user";
        d.textContent = ev.origin ? `${{ coord: "协调派来：", steer: "协调中途补充：", thread: "", pen: "工作台通知：", compact: "" }[ev.origin] ?? "工作台代发："}${ev.text}` : ev.text;
        if (ev.attachments?.length) d.prepend(attsHtmlEl(ev.attachments));
        if (ev.context) {
          const c = document.createElement("span");
          c.className = "ctx";
          c.textContent = `附：${(ev.context.match(/【[^】]+】/g) || []).join(" ")}`;
          d.appendChild(c);
        }
        this._append(d);
        log.scrollTop = log.scrollHeight;
        this._setBusy(true);
        this._setActivity("thinking", "正在理解请求…");
        break;
      }
      case "message": {
        this._finishThought();
        const prev = this.activityEl ? this.activityEl.previousElementSibling : log.lastElementChild;
        if (!this.curMsg || prev !== this.curMsg) {
          this.curMsg = document.createElement("div");
          this.curMsg.className = "ag-msg agent";
          this.curMsg._raw = "";
          this._append(this.curMsg);
        }
        if (this.busy) this._setActivity("writing", ""); // 轮次之外（后台任务交回后）的消息不挂进度条
        this.curMsg._raw += ev.text;
        const el = this.curMsg;
        if (!el._raf) {
          el._raf = requestAnimationFrame(() => {
            el._raf = 0;
            el.innerHTML = markdown(el._raw);
            const lg = this.$(".ag-log");
            if (lg.scrollHeight - lg.scrollTop - lg.clientHeight < 160) lg.scrollTop = lg.scrollHeight;
          });
        }
        break;
      }
      case "thought": {
        const proc = this._proc();
        const body = proc.lastElementChild;
        const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
        if (!proc._seg) {
          proc._seg = document.createElement("div");
          proc._seg.className = "ag-th-seg";
          body.appendChild(proc._seg);
          proc._hasThought = true;
          if (this.busy) {
            proc._segStart = Date.now();
            proc._timed = true;
          }
          this.curMsg = null; // 思考之后的回复另起一段
          this._procLabel();
        }
        proc._seg.textContent += ev.text;
        if (stick) body.scrollTop = body.scrollHeight;
        if (this.busy) {
          // 进度条上显示最近一句思考，方便一眼看到正在想什么
          const last = proc._seg.textContent.split(/\n+/).map((x) => x.replace(/[*#`_>]/g, "").trim()).filter(Boolean).pop() || "";
          this._setActivity("thinking", last.length > 60 ? `${last.slice(0, 60)}…` : last);
        }
        break;
      }
      case "tool":
        this._finishThought();
        this._renderTool(ev.update);
        break;
      case "plan": {
        if (!this.planEl || !this.planEl.isConnected) {
          this.planEl = document.createElement("div");
          this.planEl.className = "ag-plan";
          this._append(this.planEl);
        }
        this.planEl.innerHTML = `<strong>计划</strong><ol>${(ev.entries || []).map((p) => `<li data-s="${esc(p.status)}">${esc(p.content)}</li>`).join("")}</ol>`;
        break;
      }
      case "permission": {
        this._finishThought();
        const opts = ev.options || [];
        if (this.selectedMode === "turbo" && this.reportId) {
          const allow = opts.find((o) => o.kind?.startsWith("allow_always")) || opts.find((o) => o.kind?.startsWith("allow"));
          if (allow?.optionId) {
            this._answerPerm(ev.id, allow.optionId, null);
            break;
          }
        }
        const tc = ev.toolCall || {};
        const d = document.createElement("div");
        d.className = "ag-perm";
        d.dataset.pid = ev.id;
        const locs = (tc.locations || []).map((l) => l.path).filter(Boolean);
        d.innerHTML = `<strong>需要你的确认</strong>：${esc(tc.title || "执行操作")}
          ${locs.length ? `<div class="small muted">${locs.map(esc).join("<br>")}</div>` : ""}
          <div class="row">${opts.map((o) => `<button type="button" class="btn small${o.kind?.startsWith("allow") ? " primary" : ""}" data-perm="${esc(ev.id)}" data-opt="${esc(o.optionId)}">${esc(PERM_NAME[o.name] || o.name || o.optionId)}</button>`).join("")}</div>`;
        this._append(d);
        this._setActivity("approval", tc.title || "等待你的确认");
        log.scrollTop = log.scrollHeight;
        break;
      }
      case "permission_done": {
        const d = log.querySelector(`.ag-perm[data-pid="${CSS.escape(ev.id)}"]`);
        if (d) {
          d.classList.add("done");
          d.querySelectorAll("button").forEach((b) => { b.disabled = true; if (b.dataset.opt === ev.optionId) b.classList.add("primary"); else b.classList.remove("primary"); });
          if (!ev.optionId) d.insertAdjacentHTML("beforeend", '<div class="small">已取消</div>');
        }
        if (this.busy) this._setActivity("working", "继续执行…");
        break;
      }
      case "file_changed":
        this.turnEdited = true;
        this._note("file", `已写入：${ev.name}${ev.snapshot ? "（写入前已快照）" : ""}`);
        this.onFileChanged?.(ev.path);
        break;
      case "notice":
        this._note(ev.level === "warn" ? "warn" : "", ev.message);
        break;
      case "error": {
        this._finishThought();
        const extra = ev.stderr ? `<details><summary class="small">代理日志</summary><pre class="small">${esc(ev.stderr)}</pre></details>` : "";
        this._note("error", ev.message, extra);
        if (this.chat && /启动|登录|退出|找不到|未找到|Interactive/.test(ev.message)) {
          this.chat = { ...this.chat, status: "error" };
          this._setStatus("error", "连接失败");
          this._clearActivity();
        }
        break;
      }
      case "turn_end":
        this._markSeen();
        this._finishThought();
        this._clearActivity();
        this.curMsg = null;
        this.curThought = null;
        this._setBusy(false);
        if (this.turnNoteIds.length && (!ev.stopReason || ev.stopReason === "end_turn")) {
          const resolved = [...this.turnNoteIds];
          this.turnNoteIds = [];
          this.onNotesResolved?.(resolved);
        }
        if (ev.stopReason && ev.stopReason !== "end_turn") {
          const d = document.createElement("div");
          d.className = "ag-turn";
          d.textContent = { cancelled: "已停止", max_tokens: "已达输出上限", refusal: "Agent 拒绝了该请求", error: "本轮出错" }[ev.stopReason] || ev.stopReason;
          this._append(d);
        }
        break;
      case "mode": {
        if (ev.currentModeId) {
          if (this.modesState) this.modesState.currentModeId = ev.currentModeId;
          if (!(this.selectedMode === "turbo" && ev.currentModeId === "auto")) {
            this.selectedMode = ev.currentModeId;
          }
          this._renderPermMenu();
        }
        break;
      }
      case "config":
        if (this.chat) this.chat.config_options = ev.config_options;
        this._applyConfig(ev.config_options);
        break;
      case "commands":
        this._setCommands(ev.items?.length ? ev.items : ev.commands);
        break;
      case "usage":
        this._renderUsage(ev);
        break;
      case "model": {
        if (ev.currentModelId && this.modelsState) {
          this.modelsState.currentModelId = ev.currentModelId;
          this._applyOptions(this.modesState, this.modelsState);
        }
        break;
      }
      default:
        break;
    }
  }

  _renderTool(up) {
    if (!up?.toolCallId) return;
    let el = this.tools.get(up.toolCallId);
    if (!el) {
      el = document.createElement("details");
      el.className = "ag-tool";
      el._data = {};
      this.tools.set(up.toolCallId, el);
      this.curMsg = null; // 工具调用之后的回复另起一段
      if (agentAskInfo(up.title)) {
        this._append(el); // 派给其他模型的活单独一行，不收进过程记录
      } else {
        const proc = this._proc();
        proc._tools.push(el);
        proc.lastElementChild.appendChild(el);
      }
    }
    const d = Object.assign(el._data, Object.fromEntries(Object.entries(up).filter(([, v]) => v !== undefined)));
    const body = [];
    if (d.locations?.length) body.push(esc(d.locations.join("\n")));
    for (const df of d.diffs || []) {
      const oldL = (df.oldText || "").split("\n").filter(Boolean).slice(0, 30).map((l) => `<span class="diff-del">- ${esc(l)}</span>`).join("");
      const newL = (df.newText || "").split("\n").filter(Boolean).slice(0, 30).map((l) => `<span class="diff-add">+ ${esc(l)}</span>`).join("");
      body.push(`${esc(df.path || "")}\n${oldL}${newL}`);
    }
    if (d.text) body.push(esc(d.text));
    const ask = agentAskInfo(d.title);
    const kindLbl = ask ? "派活" : (KIND_LABEL[d.kind] || d.kind || "工具");
    if (ask) el.classList.add("ag-tool-deleg");
    const title = ask ? `派给 ${ask.model} · ${ask.label}` : (d.title || "");
    if (this.curThought?._tools.includes(el)) this._procLabel();
    el.innerHTML = `<summary><span class="tk">${esc(kindLbl)}</span><span class="tt" title="${esc(d.title || "")}">${esc(title)}</span><span class="ts" data-s="${esc(d.status || "")}">${esc(STATUS_LABEL[d.status] || d.status || "")}</span></summary>${body.length ? `<div class="tb">${body.join("\n\n")}</div>` : ""}`;
    if (this.busy) {
      if (d.status === "pending" || d.status === "in_progress") {
        this._setActivity("working", `${kindLbl}${d.title ? ` · ${d.title}` : ""}`);
      } else {
        const running = [...this.tools.values()].find((t) => t._data?.status === "in_progress" || t._data?.status === "pending");
        if (running) {
          const rk = KIND_LABEL[running._data.kind] || running._data.kind || "工具";
          this._setActivity("working", `${rk}${running._data.title ? ` · ${running._data.title}` : ""}`);
        } else {
          this._setActivity("thinking", "正在整理结果…");
        }
      }
    }
  }

  // ------------------------------------------------------------ 左栏（rail.js）调用
  async switchTo(id) {
    if (this.chat?.id === id) return;
    const { chat } = await api(`chats/${encodeURIComponent(id)}`);
    this.newRole = null;
    this.agentId = chat.agent;
    this.chats.set(chat.agent, chat);
    this._attach(chat);
  }

  startNew(role = null) {
    this._detach();
    this.newRole = role;
    this._renderEmpty();
  }

  // ------------------------------------------------------------ 多模型协作
  async _pollDelegations() {
    clearTimeout(this.delegTimer);
    if (!this.reportId || !this.mount.isConnected) return;
    let data = null;
    try { data = await api(`reports/${this.reportId}/delegations`); } catch {}
    if (data) {
      const first = this.delegs.size === 0 && !this._delegInit;
      this._delegInit = true;
      for (const r of data.items) {
        const prev = this.delegs.get(r.id);
        if (!first && prev === "running" && r.status !== "running") {
          const ok = r.status === "done";
          const what = r.role === "review" && ok ? `审查完成：${r.verdict || ""}` : `${r.role_label}${ok ? "已交回" : DELEG_STATUS[r.status] || r.status}`;
          toast(`${r.model} · ${what}`, ok ? "ok" : "error");
          if (this.delegOpenWhenDone.has(r.id)) { this.delegOpenWhenDone.delete(r.id); this.openDelegation(r.id); }
        }
        this.delegs.set(r.id, r.status);
      }
      const badge = this.$(".ag-collab-badge");
      if (badge) { badge.hidden = !data.running; badge.textContent = data.running ? String(data.running) : ""; }
      this.$(".ag-collab-btn")?.classList.toggle("is-running", Boolean(data.running));
      // 刚发起、后台进程还没写出记录的派活，先按进行中算
      const pending = [...this.delegOpenWhenDone].filter((id) => !data.items.some((r) => r.id === id)).map((id) => ({ id, role: this.delegRoles?.get(id), status: "running" }));
      this.onDelegations?.([...pending, ...data.items]);
      if (this._collabOpen) this._renderCollabList(data.items);
      if (data.live) this._renderLive(data.live);
    }
    const busy = data?.running || this.delegOpenWhenDone.size;
    this.delegTimer = setTimeout(() => this._pollDelegations(), document.hidden ? 15000 : busy ? 3000 : 8000);
  }

  // ------------------------------------------------------------ 并行对话
  // 同一份稿件可以同时开几个对话：「新对话」只把面板切走，旧对话在后台继续，派活交回也会发回它自己
  _liveState(c) {
    if (this.chat?.id === c.id) return "当前";
    if (c.busy) return "进行中";
    if (c.inbox) return "待验收";
    const seen = Number(lsGet(LS_SEEN(c.id)) || 0);
    return c.seq > seen ? "有新回复" : "";
  }

  _renderLive(live) {
    this.live = live;
    const btn = this.$(".ag-chats-btn");
    if (!btn) return;
    btn.hidden = !this.reportId || live.length < 2;
    btn.querySelector(".ag-collab-badge").textContent = String(live.length);
    btn.classList.toggle("is-running", live.some((c) => ["进行中", "待验收", "有新回复"].includes(this._liveState(c))));
    if (this._liveOpen) this._renderLiveList();
  }

  _renderLiveList() {
    const body = document.getElementById("dlg-panel-body");
    const rows = [...(this.live || [])].sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
    if (!rows.length) {
      body.innerHTML = '<p class="muted">没有开着的对话。</p>';
      return;
    }
    body.innerHTML = `<p class="small muted">这些对话同时开着，互不影响。各自派出去的活交回后，会发回派它的那个对话。结束对话会关掉它的 Agent 进程，记录仍可在「历史对话」查看。</p>
      <div class="hist-list">${rows.map((c) => {
        const st = this._liveState(c);
        return `<div class="hist-item"><time>${esc((c.created_at || "").replace("T", " ").slice(0, 16))}</time>
        <span><span class="badge" style="margin-right:6px">${esc(c.agent_name || c.agent)}</span>${esc(c.title || "")}${st ? `<span class="badge" style="margin-left:6px">${esc(st)}</span>` : ""}</span>
        <span class="row" style="gap:6px;flex:none">${this.chat?.id === c.id ? "" : `<button type="button" class="btn small" data-live-go="${esc(c.id)}">切换</button>`}<button type="button" class="btn small" data-live-end="${esc(c.id)}">结束</button></span></div>`;
      }).join("")}</div>`;
    body.querySelectorAll("[data-live-go]").forEach((b) => b.addEventListener("click", () => {
      const c = rows.find((x) => x.id === b.dataset.liveGo);
      document.getElementById("dlg-panel").close();
      this.agentId = c.agent;
      this.chats.set(c.agent, c);
      this._attach(c);
    }));
    body.querySelectorAll("[data-live-end]").forEach((b) => b.addEventListener("click", async () => {
      const c = rows.find((x) => x.id === b.dataset.liveEnd);
      if (c.busy && !confirm("这个对话还在进行中，确定结束？它派出去的活不受影响，交回后会无处可发，只能在「协作」里看结果。")) return;
      await send(`chats/${c.id}`, {}, "DELETE").catch((err) => toast(err.message, "error"));
      if (this.chats.get(c.agent)?.id === c.id) this.chats.delete(c.agent);
      if (this.chat?.id === c.id) {
        this._detach();
        this._renderEmpty();
      }
      this.live = (this.live || []).filter((x) => x.id !== c.id);
      this._renderLive(this.live);
      this._renderLiveList();
    }));
  }

  _showLive() {
    const dlg = document.getElementById("dlg-panel");
    document.getElementById("dlg-panel-title").textContent = "开着的对话";
    delete document.getElementById("dlg-panel-body").dataset.view;
    this._liveOpen = true;
    this._renderLiveList();
    dlg.addEventListener("close", () => { this._liveOpen = false; }, { once: true });
    if (!dlg.open) dlg.showModal();
    this._pollDelegations();
  }

  // 网站触发的派活（如送审）：交回后自动打开结果
  trackDelegation(id, role = "review") {
    this.delegRoles = this.delegRoles || new Map();
    this.delegRoles.set(id, role);
    this.delegs.set(id, "running");
    this.delegOpenWhenDone.add(id);
    this._pollDelegations();
  }

  async _showCollab() {
    const dlg = document.getElementById("dlg-panel");
    const body = document.getElementById("dlg-panel-body");
    document.getElementById("dlg-panel-title").textContent = "协作 · 派给其他模型的任务";
    body.innerHTML = '<p class="loading">加载中…</p>';
    this._collabOpen = true;
    delete body.dataset.view;
    dlg.addEventListener("close", () => { this._collabOpen = false; delete body.dataset.view; }, { once: true });
    dlg.showModal();
    try {
      const { items } = await api(`reports/${this.reportId}/delegations`);
      this._renderCollabList(items);
    } catch (e) {
      body.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    }
  }

  _renderCollabList(items) {
    const body = document.getElementById("dlg-panel-body");
    if (!body || body.dataset.view === "detail") return;
    body.dataset.view = "list";
    if (!items.length) {
      body.innerHTML = '<p class="muted">还没有派活记录。Claude 在对话中用 agent-ask 派出任务、或点工具条上的「送审」后，会显示在这里。</p>';
      return;
    }
    body.innerHTML = `<div class="hist-list deleg-list">${items.map((r) => `
      <div class="hist-item deleg-item" data-s="${esc(r.status)}">
        <time>${esc((r.started_at || "").replace("T", " ").slice(5, 16))}</time>
        <span class="deleg-main">
          <span class="badge deleg-role" data-role="${esc(r.role)}">${esc(r.role_label)}${r.role === "review" && r.round ? ` · 第 ${r.round} 轮` : ""}</span>
          <span class="deleg-model">${esc(r.model)} · ${esc(r.effort)}</span>
          <span class="deleg-task">${esc((r.summary || r.task || "").slice(0, 90))}</span>
        </span>
        <span class="deleg-status" data-s="${esc(r.status)}">${esc(r.role === "review" && r.status === "done" ? r.verdict || "已交回" : DELEG_STATUS[r.status] || r.status)}<small>${esc(fmtDur(r.started_at, r.finished_at))}</small></span>
        <span class="deleg-acts">${r.status === "running" ? `<button type="button" class="btn small" data-deleg-stop="${esc(r.id)}">停止</button>` : ""}<button type="button" class="btn small" data-deleg="${esc(r.id)}">查看</button></span>
      </div>`).join("")}</div>`;
    body.querySelectorAll("[data-deleg]").forEach((b) => b.addEventListener("click", () => this.openDelegation(b.dataset.deleg)));
    body.querySelectorAll("[data-deleg-stop]").forEach((b) => b.addEventListener("click", () => this._stopDelegation(b.dataset.delegStop, b)));
  }

  // 停止进行中的派活：后台进程收到 SIGTERM 后记为「已中止」，已用掉的额度不退回
  async _stopDelegation(id, btn) {
    if (btn) { btn.disabled = true; btn.textContent = "停止中…"; }
    this.delegOpenWhenDone.delete(id);
    try {
      const r = await send(`reports/${this.reportId}/delegations/${id}/cancel`, {});
      this.delegs.set(id, r.status);
      toast(r.status === "running" ? "已发出停止信号，稍后刷新" : `已停止：${r.model || ""} ${r.role_label || ""}`.trim(), "ok");
    } catch (e) {
      toast(e.message, "error");
      if (btn) { btn.disabled = false; btn.textContent = "停止"; }
    }
    this._pollDelegations();
    if (document.getElementById("dlg-panel-body")?.dataset.view === "detail") this.openDelegation(id);
  }

  async openDelegation(id) {
    const dlg = document.getElementById("dlg-panel");
    const body = document.getElementById("dlg-panel-body");
    let r;
    try { r = await api(`reports/${this.reportId}/delegations/${id}`); } catch (e) { toast(e.message, "error"); return; }
    document.getElementById("dlg-panel-title").textContent = `${r.model} · ${r.role_label}${r.role === "review" && r.round ? `（第 ${r.round} 轮）` : ""}`;
    body.dataset.view = "detail";
    const findings = r.findings || [];
    const blocks = findings.filter((f) => f.level === "阻断");
    const meta = `<p class="small muted">${esc(DELEG_STATUS[r.status] || r.status)} · ${esc(r.effort)} · ${esc((r.started_at || "").replace("T", " ").slice(0, 16))} · 用时 ${esc(fmtDur(r.started_at, r.finished_at))}${r.error ? ` · ${esc(r.error)}` : ""}</p>`;
    const parts = [`<div class="deleg-detail">${meta}<details class="deleg-task-box"><summary>任务</summary><pre>${esc(r.task || "")}</pre></details>`];
    if (r.role === "work" && (r.changed_files?.length || r.violations?.length)) {
      parts.push(`<p class="small">改动的文件：${esc((r.changed_files || []).join("、") || "无")}</p>`);
      if (r.violations?.length) parts.push(`<p class="note warn small">越权改动：${esc(r.violations.join("、"))}</p>`);
    }
    if (r.role === "review" && r.status === "done") {
      if (r.escalate && !r.decision) {
        parts.push(`<div class="note warn small deleg-escalate">已审两轮仍有 ${blocks.length} 条阻断项，需要你拍板：<span class="row"><button type="button" class="btn small" data-decide="放行">放行</button><button type="button" class="btn small primary" data-decide="继续修改">继续修改</button></span></div>`);
      } else if (r.decision) {
        parts.push(`<p class="note info small">你已决定：${esc(r.decision.value)}</p>`);
      }
      parts.push(`<div class="deleg-verdict" data-v="${blocks.length ? "block" : "pass"}"><strong>${esc(r.verdict || "")}</strong><span>阻断 ${blocks.length} 条 · 建议 ${findings.length - blocks.length} 条</span>
        ${blocks.length ? '<button type="button" class="btn small primary" data-send-blocks>把阻断项发给 Agent 修改</button>' : ""}</div>`);
      parts.push(`<ol class="deleg-findings">${findings.map((f, i) => `
        <li data-level="${esc(f.level)}">
          <div class="fh"><span class="badge ${f.level === "阻断" ? "danger" : ""}">${esc(f.level)}</span>${f.ref ? `<span class="small muted">上轮第 ${esc(f.ref)} 条</span>` : ""}${f.line ? `<button type="button" class="link-btn" data-loc="${i}">第 ${f.line}${f.end_line && f.end_line !== f.line ? `–${f.end_line}` : ""} 行</button>` : ""}<span class="fi">${esc(f.issue)}</span></div>
          ${f.quote ? `<blockquote>${esc(f.quote)}</blockquote>` : ""}
          ${f.locations?.length ? `<p class="small"><span class="muted">同类位置：</span>${f.locations.map((l, j) => l.line ? `<button type="button" class="link-btn" data-loc="${i}" data-sub="${j}">第 ${l.line}${l.end_line && l.end_line !== l.line ? `–${l.end_line}` : ""} 行</button>` : esc(l.quote || "")).join("、")}</p>` : ""}
          ${f.evidence ? `<p class="small"><span class="muted">依据：</span>${esc(f.evidence)}</p>` : ""}
          ${f.fix ? `<p class="small"><span class="muted">建议改法：</span>${esc(f.fix)}</p>` : ""}
          <button type="button" class="btn small" data-send-one="${i}">发给 Agent</button>
        </li>`).join("")}</ol>`);
      parts.push(`<details class="deleg-raw"><summary>审查原文</summary><div class="ag-msg agent">${markdown(r.result || "")}</div></details>`);
    } else {
      parts.push(`<div class="ag-msg agent deleg-result">${r.result ? markdown(r.result) : '<p class="muted">（还没有结果）</p>'}</div>`);
    }
    const denied = (r.permissions || []).filter((p) => !p.allowed);
    if (denied.length) parts.push(`<details class="small"><summary>被拒绝的操作（${denied.length}）</summary><ul>${denied.map((p) => `<li>${esc(p.tool)}（${esc(p.why)}）</li>`).join("")}</ul></details>`);
    parts.push(`<p class="row"><button type="button" class="btn small" data-back>← 返回列表</button>${r.status === "running" ? '<button type="button" class="btn small" data-stop>停止</button>' : ""}${r.status === "done" && r.role !== "review" ? '<button type="button" class="btn small" data-send-result>把结果发给 Agent</button>' : ""}</p></div>`);
    body.innerHTML = parts.join("");
    const fText = (f) => `[${f.level}]${f.ref ? `（上轮第 ${f.ref} 条）` : ""} 第 ${f.line ?? "?"}${f.end_line && f.end_line !== f.line ? `–${f.end_line}` : ""} 行：${f.issue}${f.quote ? `\n原文：「${f.quote}」` : ""}${f.locations?.length ? `\n同类位置：${f.locations.map((l) => `第 ${l.line ?? "?"} 行${l.quote ? `「${l.quote}」` : ""}`).join("；")}` : ""}${f.evidence ? `\n依据：${f.evidence}` : ""}${f.fix ? `\n建议改法：${f.fix}` : ""}`;
    body.querySelectorAll("[data-loc]").forEach((b) => b.addEventListener("click", () => {
      const f0 = findings[Number(b.dataset.loc)];
      const f = b.dataset.sub != null ? f0.locations[Number(b.dataset.sub)] : f0;
      dlg.close();
      this.onLocate?.({ startLine: f.line, endLine: f.end_line || f.line, quotes: f.quote ? [f.quote] : [] });
    }));
    body.querySelectorAll("[data-send-one]").forEach((b) => b.addEventListener("click", () => {
      const f = findings[Number(b.dataset.sendOne)];
      this.addContext(`审查${f.level} · 第 ${f.line ?? "?"} 行`, fText(f));
      dlg.close();
    }));
    body.querySelector("[data-send-blocks]")?.addEventListener("click", () => {
      this.addContext(`审查阻断项 ${blocks.length} 条（第 ${r.round || 1} 轮）`, `${r.model || "GPT Sol"} 第 ${r.round || 1} 轮审查的阻断项，请逐条核实后修改主稿（同类位置一起改），改完说明每条怎么处理的（改了，或不改及理由）；再送审时把这些处理写进任务：\n\n${blocks.map((f) => `${findings.indexOf(f) + 1}. ${fText(f)}`).join("\n\n")}`);
      dlg.close();
    });
    body.querySelector("[data-send-result]")?.addEventListener("click", () => {
      this.addContext(`${r.model} · ${r.role_label}结果`, `以下是 ${r.model}（${r.role_label}）交回的结果，请核实后处理：\n\n${r.result || ""}`);
      dlg.close();
    });
    body.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", async () => {
      try {
        await send(`reports/${this.reportId}/delegations/${r.id}/decision`, { decision: b.dataset.decide });
        if (b.dataset.decide === "继续修改" && blocks.length) {
          this.addContext(`剩余阻断项 ${blocks.length} 条`, `两轮审查后仍有以下阻断项，我决定继续修改，请逐条处理：\n\n${blocks.map(fText).join("\n\n")}`);
          dlg.close();
        } else {
          toast("已记录：放行", "ok");
          this.openDelegation(r.id);
        }
      } catch (e) { toast(e.message, "error"); }
    }));
    body.querySelector("[data-stop]")?.addEventListener("click", (e) => this._stopDelegation(r.id, e.currentTarget));
    body.querySelector("[data-back]")?.addEventListener("click", async () => {
      body.dataset.view = "list";
      document.getElementById("dlg-panel-title").textContent = "协作 · 派给其他模型的任务";
      this._collabOpen = true;
      const { items } = await api(`reports/${this.reportId}/delegations`);
      this._renderCollabList(items);
    });
    if (!dlg.open) {
      dlg.addEventListener("close", () => { this._collabOpen = false; delete body.dataset.view; }, { once: true });
      dlg.showModal();
    }
  }

  async _showHistory() {
    const dlg = document.getElementById("dlg-panel");
    const body = document.getElementById("dlg-panel-body");
    document.getElementById("dlg-panel-title").textContent = "历史对话";
    if (!this.reportId) {
      body.innerHTML = this.dock
        ? '<p class="muted">随页面板的对话不落盘：换页、刷新都还在，点「新对话」或网站重启后清空。每份稿子的对话在它自己的面板里，按稿保留，可在那里查历史。</p>'
        : '<p class="muted">未绑定专项的对话不落盘，仅在本次打开期间保留。</p>';
      dlg.showModal();
      return;
    }
    body.innerHTML = '<p class="loading">加载中…</p>';
    dlg.showModal();
    try {
      const { live, archived } = await api(`reports/${this.reportId}/chats${this._scopeQ()}`);
      const rows = [...live.map((c) => ({ ...c, live: true })), ...archived];
      if (!rows.length) {
        body.innerHTML = '<p class="muted">该专项还没有对话记录。</p>';
        return;
      }
      body.innerHTML = `<div class="hist-list">${rows.map((c) => `
        <div class="hist-item"><time>${esc((c.created_at || "").replace("T", " ").slice(0, 16))}</time>
        <span><span class="badge" style="margin-right:6px">${esc(c.agent_name || c.agent)}</span>${esc(c.title || "")}</span>
        <span class="row" style="gap:6px;flex:none">${c.live ? "" : `<button type="button" class="btn small" data-resume="${esc(c.id)}" title="开一个新对话，把这段记录作为前文交给 ${esc(c.agent_name || c.agent)}">接着聊</button>`}<button type="button" class="btn small" data-chat="${esc(c.id)}" data-live="${c.live ? 1 : 0}">${c.live ? "切换到此对话" : "查看记录"}</button></span></div>`).join("")}</div>`;
      // 网站重启后旧对话的代理进程已结束：「接着聊」开新会话，把旧记录作为前文交给同一个代理（与跨模型切换同一套交接）
      body.querySelectorAll("[data-resume]").forEach((b) => b.addEventListener("click", async () => {
        const c = rows.find((x) => x.id === b.dataset.resume);
        if (this.busy) {
          toast("当前对话还在进行中，先停止再接续", "error");
          return;
        }
        dlg.close();
        this.agentId = c.agent;
        try {
          await this._create(c.id);
        } catch (err) {
          toast(err.message, "error");
        }
      }));
      body.querySelectorAll("[data-chat]").forEach((b) => b.addEventListener("click", async () => {
        const c = rows.find((x) => x.id === b.dataset.chat);
        if (b.dataset.live === "1") {
          dlg.close();
          this.agentId = c.agent;
          this.chats.set(c.agent, c);
          this._attach(c);
          return;
        }
        const rec = await api(`reports/${this.reportId}/chats/${c.id}`);
        body.innerHTML = `<p class="small muted">只读记录（Agent 进程已结束）。</p><div class="ag-log" style="max-height:60vh">${rec.events.map((e) => {
          if (e.type === "handoff") return `<div class="ag-note">（接续自 ${esc(e.from_model || "其他模型")} 的 ${e.turns || 0} 轮前文）</div>`;
          if (e.type === "user") return `<div class="ag-msg user">${esc(e.text)}</div>`;
          if (e.type === "message") return `<div class="ag-msg agent">${markdown(e.text)}</div>`;
          if (e.type === "tool") return `<div class="ag-note">${esc(e.update?.title || "工具调用")}</div>`;
          if (e.type === "file_changed") return `<div class="ag-note file">已写入：${esc(e.name)}</div>`;
          if (e.type === "error") return `<div class="ag-note error">${esc(e.message)}</div>`;
          return "";
        }).join("")}</div>`;
      }));
    } catch (e) {
      body.innerHTML = `<p class="error">${esc(e.message)}</p>`;
    }
  }
}
